"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { parseEther } from "viem";
import {
  ACTIVE_CHAIN,
  explorerTxUrl,
  MAX_DURATION_SECONDS,
  MAX_ENTRANTS,
  MAX_SLOTS,
  ZERO_ADDRESS,
} from "@/lib/config";
import { YELLOW_SLOT_ABI } from "@/lib/abi/yellowSlot";
import { fetchCurrentDrawDeposit, fetchNativeCredits } from "@/lib/chain";
import { buildRaffleTerms, buildSlotTerms } from "@/lib/terms";
import { formatTokenAmount, formatUtcDate, shortAddress } from "@/lib/format";
import { makeWalletClient } from "@/lib/wallet";
import { getPublicClient } from "@/lib/client";
import { WalletBar, type ConnectedWalletState } from "@/components/WalletBar";
import { CopyBlock } from "@/components/CopyBlock";

type CreateTab = "raffle" | "free-slots" | "paid-slots";

const DURATION_PRESETS = [
  { label: "1 hour", hours: 1 },
  { label: "24 hours", hours: 24 },
  { label: "3 days", hours: 72 },
  { label: "7 days", hours: 168 },
] as const;

export default function CreatePage() {
  const [tab, setTab] = useState<CreateTab>("raffle");
  const [wallet, setWallet] = useState<ConnectedWalletState | null>(null);

  const [drawDeposit, setDrawDeposit] = useState<bigint | null>(null);
  const [depositError, setDepositError] = useState<string | null>(null);
  const [credits, setCredits] = useState<bigint>(0n);

  // Shared form fields
  const [durationHours, setDurationHours] = useState<string>("72");
  const [description, setDescription] = useState<string>("");
  const [prizeAmountStr, setPrizeAmountStr] = useState<string>("0.005");
  const [maxEntrantsStr, setMaxEntrantsStr] = useState<string>("500");
  const [slotPriceStr, setSlotPriceStr] = useState<string>("0.0001");
  const [maxSlotsStr, setMaxSlotsStr] = useState<string>("100");

  // Snapshotted timestamp for previewing terms; updated when user edits or submits
  const [baseSec, setBaseSec] = useState<number>(() => Math.floor(Date.now() / 1000));

  // Submission state
  const [submitting, setSubmitting] = useState(false);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [createdTerms, setCreatedTerms] = useState<{ canonical: string; hash: string } | null>(null);

  const loadDeposit = useCallback(async () => {
    setDepositError(null);
    try {
      const dep = await fetchCurrentDrawDeposit();
      setDrawDeposit(dep);
    } catch (err) {
      setDepositError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    loadDeposit();
  }, [loadDeposit]);

  useEffect(() => {
    if (!wallet) {
      setCredits(0n);
      return;
    }
    fetchNativeCredits(wallet.account)
      .then(setCredits)
      .catch(() => setCredits(0n));
  }, [wallet]);

  const parsedHours = Number(durationHours);
  const validDuration =
    Number.isFinite(parsedHours) &&
    parsedHours > 0 &&
    parsedHours * 3600 <= MAX_DURATION_SECONDS;
  const endTime = validDuration ? baseSec + Math.round(parsedHours * 3600) : baseSec + 3600;

  const parsedPrizeWei = useMemo(() => {
    try {
      const v = parseEther(prizeAmountStr.trim() || "0");
      return v > 0n ? v : null;
    } catch {
      return null;
    }
  }, [prizeAmountStr]);

  const parsedSlotPriceWei = useMemo(() => {
    if (tab === "free-slots") return 0n;
    try {
      const v = parseEther(slotPriceStr.trim() || "0");
      return v > 0n ? v : null;
    } catch {
      return null;
    }
  }, [tab, slotPriceStr]);

  const parsedMaxEntrants = Number(maxEntrantsStr);
  const validMaxEntrants =
    Number.isInteger(parsedMaxEntrants) &&
    parsedMaxEntrants >= 1 &&
    parsedMaxEntrants <= MAX_ENTRANTS;

  const parsedMaxSlots = Number(maxSlotsStr);
  const validMaxSlots =
    Number.isInteger(parsedMaxSlots) && parsedMaxSlots >= 1 && parsedMaxSlots <= MAX_SLOTS;

  const previewTerms = useMemo(() => {
    if (tab === "raffle") {
      return buildRaffleTerms({
        chainId: ACTIVE_CHAIN.chainId,
        description: description || "YellowSlot raffle",
        endTime,
        maxEntrants: validMaxEntrants ? parsedMaxEntrants : 100,
        prizeAmountWei: parsedPrizeWei ?? 0n,
        prizeToken: ZERO_ADDRESS,
      });
    }
    return buildSlotTerms({
      chainId: ACTIVE_CHAIN.chainId,
      description:
        description || (tab === "free-slots" ? "YellowSlot free allowlist" : "YellowSlot paid pass"),
      endTime,
      maxSlots: validMaxSlots ? parsedMaxSlots : 100,
      payToken: ZERO_ADDRESS,
      priceWei: parsedSlotPriceWei ?? 0n,
    });
  }, [
    tab,
    description,
    endTime,
    validMaxEntrants,
    parsedMaxEntrants,
    parsedPrizeWei,
    validMaxSlots,
    parsedMaxSlots,
    parsedSlotPriceWei,
  ]);

  const totalToSend =
    tab === "raffle" && parsedPrizeWei !== null && drawDeposit !== null
      ? parsedPrizeWei + drawDeposit
      : null;

  const wrongChain = wallet && wallet.chainId !== ACTIVE_CHAIN.chainId;

  function downloadTermsFile(canonical: string, hash: string) {
    const blob = new Blob([canonical], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${hash.toLowerCase()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!wallet || wrongChain) return;
    setSubmitError(null);
    setTxHash(null);
    setCreatedTerms(null);

    const nowSec = Math.floor(Date.now() / 1000);
    setBaseSec(nowSec);
    const freshEndTime = nowSec + Math.round(parsedHours * 3600);

    if (!validDuration) {
      setSubmitError("Duration must be between 1 minute and 30 days.");
      return;
    }
    if (!description.trim()) {
      setSubmitError("Add a short description for the canonical terms JSON.");
      return;
    }

    setSubmitting(true);
    try {
      const wc = makeWalletClient(wallet.provider, wallet.account);

      if (tab === "raffle") {
        if (!parsedPrizeWei) throw new Error("Enter a prize amount greater than 0.");
        if (!validMaxEntrants) throw new Error(`Max entrants must be between 1 and ${MAX_ENTRANTS}.`);
        const liveDeposit = await fetchCurrentDrawDeposit();
        setDrawDeposit(liveDeposit);

        const built = buildRaffleTerms({
          chainId: ACTIVE_CHAIN.chainId,
          description: description.trim(),
          endTime: freshEndTime,
          maxEntrants: parsedMaxEntrants,
          prizeAmountWei: parsedPrizeWei,
          prizeToken: ZERO_ADDRESS,
        });

        const hash = await wc.writeContract({
          address: ACTIVE_CHAIN.yellowSlotAddress,
          abi: YELLOW_SLOT_ABI,
          functionName: "createRaffle",
          args: [
            ZERO_ADDRESS,
            parsedPrizeWei,
            BigInt(freshEndTime),
            parsedMaxEntrants,
            built.hash,
          ],
          value: parsedPrizeWei + liveDeposit,
          account: wallet.account,
          chain: wc.chain,
        });

        setTxHash(hash);
        setCreatedTerms({ canonical: built.canonical, hash: built.hash });
        const pc = getPublicClient();
        await pc.waitForTransactionReceipt({ hash });
      } else {
        if (parsedSlotPriceWei === null) {
          throw new Error("Enter a valid slot price greater than 0.");
        }
        if (!validMaxSlots) throw new Error(`Max slots must be between 1 and ${MAX_SLOTS}.`);

        const built = buildSlotTerms({
          chainId: ACTIVE_CHAIN.chainId,
          description: description.trim(),
          endTime: freshEndTime,
          maxSlots: parsedMaxSlots,
          payToken: ZERO_ADDRESS,
          priceWei: parsedSlotPriceWei,
        });

        const hash = await wc.writeContract({
          address: ACTIVE_CHAIN.yellowSlotAddress,
          abi: YELLOW_SLOT_ABI,
          functionName: "createSlotDrop",
          args: [
            ZERO_ADDRESS,
            parsedSlotPriceWei,
            parsedMaxSlots,
            BigInt(freshEndTime),
            built.hash,
          ],
          account: wallet.account,
          chain: wc.chain,
        });

        setTxHash(hash);
        setCreatedTerms({ canonical: built.canonical, hash: built.hash });
        const pc = getPublicClient();
        await pc.waitForTransactionReceipt({ hash });
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleWithdrawCredits() {
    if (!wallet || wrongChain || credits === 0n) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const wc = makeWalletClient(wallet.provider, wallet.account);
      const hash = await wc.writeContract({
        address: ACTIVE_CHAIN.yellowSlotAddress,
        abi: YELLOW_SLOT_ABI,
        functionName: "withdraw",
        args: [ZERO_ADDRESS],
        account: wallet.account,
        chain: wc.chain,
      });
      setTxHash(hash);
      const pc = getPublicClient();
      await pc.waitForTransactionReceipt({ hash });
      setCredits(0n);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
      <div>
        <h1 className="display" style={{ fontSize: "clamp(44px, 6vw, 64px)" }}>
          Create a drop
        </h1>
        <p className="muted prose" style={{ margin: "8px 0 0", fontSize: 15 }}>
          Anyone can launch a raffle or slot drop from a normal browser wallet. Entries and claims
          are restricted on-chain to Binance Agent ID (<span className="mono">.ai</span>) wallets.
        </p>
      </div>

      <WalletBar wallet={wallet} onChange={setWallet} />

      {wallet && credits > 0n && (
        <div
          className="panel"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 16,
            flexWrap: "wrap",
            borderColor: "var(--yellow)",
          }}
        >
          <div>
            <div style={{ fontWeight: 600 }}>Available credits to withdraw</div>
            <div className="mono text-yellow tabular" style={{ fontSize: 18 }}>
              {formatTokenAmount(credits)}
            </div>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={!!wrongChain || submitting}
            onClick={handleWithdrawCredits}
          >
            Withdraw {ACTIVE_CHAIN.nativeSymbol}
          </button>
        </div>
      )}

      <div className="tab-row" role="tablist" aria-label="Drop type">
        {(
          [
            ["raffle", "Raffle"],
            ["free-slots", "Free slots"],
            ["paid-slots", "Paid slots"],
          ] as const
        ).map(([val, label]) => (
          <button
            key={val}
            type="button"
            role="tab"
            aria-selected={tab === val}
            className={`tab-btn${tab === val ? " active" : ""}`}
            onClick={() => {
              setTab(val);
              setSubmitError(null);
            }}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="detail-grid">
        {/* Form */}
        <form onSubmit={handleSubmit} className="panel" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          {tab === "raffle" && (
            <>
              <div className="field">
                <label className="field-label" htmlFor="prize-token">
                  Prize token
                </label>
                <select id="prize-token" className="select" value="native" disabled>
                  <option value="native">{ACTIVE_CHAIN.nativeSymbol} (native)</option>
                </select>
                <span className="muted" style={{ fontSize: 12 }}>
                  USDT is disabled on testnet preview and enabled on BSC mainnet.
                </span>
              </div>

              <div className="field">
                <label className="field-label" htmlFor="prize-amount">
                  Prize amount ({ACTIVE_CHAIN.nativeSymbol})
                </label>
                <input
                  id="prize-amount"
                  type="text"
                  inputMode="decimal"
                  className="input input-mono"
                  value={prizeAmountStr}
                  onChange={(e) => setPrizeAmountStr(e.target.value)}
                  placeholder="0.005"
                  required
                />
              </div>

              <div className="field">
                <label className="field-label" htmlFor="max-entrants">
                  Max entrants (1 to {MAX_ENTRANTS.toLocaleString()})
                </label>
                <input
                  id="max-entrants"
                  type="number"
                  min={1}
                  max={MAX_ENTRANTS}
                  className="input input-mono"
                  value={maxEntrantsStr}
                  onChange={(e) => setMaxEntrantsStr(e.target.value)}
                  required
                />
              </div>
            </>
          )}

          {tab !== "raffle" && (
            <>
              {tab === "paid-slots" && (
                <>
                  <div className="field">
                    <label className="field-label" htmlFor="pay-token">
                      Payment token
                    </label>
                    <select id="pay-token" className="select" value="native" disabled>
                      <option value="native">{ACTIVE_CHAIN.nativeSymbol} (native)</option>
                    </select>
                    <span className="muted" style={{ fontSize: 12 }}>
                      USDT is disabled on testnet preview. Native BNB is one-call for agents (no
                      approve step).
                    </span>
                  </div>

                  <div className="field">
                    <label className="field-label" htmlFor="slot-price">
                      Price per slot ({ACTIVE_CHAIN.nativeSymbol})
                    </label>
                    <input
                      id="slot-price"
                      type="text"
                      inputMode="decimal"
                      className="input input-mono"
                      value={slotPriceStr}
                      onChange={(e) => setSlotPriceStr(e.target.value)}
                      placeholder="0.0001"
                      required
                    />
                  </div>
                </>
              )}

              <div className="field">
                <label className="field-label" htmlFor="max-slots">
                  Max slots (1 to {MAX_SLOTS.toLocaleString()})
                </label>
                <input
                  id="max-slots"
                  type="number"
                  min={1}
                  max={MAX_SLOTS}
                  className="input input-mono"
                  value={maxSlotsStr}
                  onChange={(e) => setMaxSlotsStr(e.target.value)}
                  required
                />
              </div>
            </>
          )}

          {/* Duration */}
          <div className="field">
            <label className="field-label" htmlFor="duration-hours">
              Duration in hours (max 30 days / 720 hours)
            </label>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
              {DURATION_PRESETS.map((p) => (
                <button
                  key={p.hours}
                  type="button"
                  className={`btn btn-sm${Number(durationHours) === p.hours ? " btn-primary" : ""}`}
                  onClick={() => {
                    setDurationHours(String(p.hours));
                    setBaseSec(Math.floor(Date.now() / 1000));
                  }}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <input
              id="duration-hours"
              type="number"
              min={1}
              max={720}
              step={1}
              className="input input-mono"
              value={durationHours}
              onChange={(e) => {
                setDurationHours(e.target.value);
                setBaseSec(Math.floor(Date.now() / 1000));
              }}
              required
            />
            <span className="muted mono" style={{ fontSize: 12 }}>
              Estimated close: {formatUtcDate(endTime)}
            </span>
          </div>

          {/* Description */}
          <div className="field">
            <label className="field-label" htmlFor="drop-description">
              Description (committed into termsHash)
            </label>
            <textarea
              id="drop-description"
              className="textarea"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={
                tab === "raffle"
                  ? "Describe the raffle prize and rules..."
                  : "Describe what agents receive when they claim a slot..."
              }
              required
            />
          </div>

          {/* Cost breakdown for raffles */}
          {tab === "raffle" && (
            <div className="panel-inset" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14 }}>
                <span className="muted">Prize escrow</span>
                <span className="mono tabular">
                  {parsedPrizeWei ? formatTokenAmount(parsedPrizeWei) : "—"}
                </span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14 }}>
                <span className="muted">VRF deposit (from currentDrawDeposit)</span>
                <span className="mono tabular">
                  {drawDeposit !== null ? formatTokenAmount(drawDeposit) : depositError ? "RPC error" : "Loading…"}
                </span>
              </div>
              <p className="muted" style={{ margin: "2px 0", fontSize: 12 }}>
                Refundable — only the actual randomness cost (usually cents) is kept, the rest comes
                back after the draw via <code className="mono">reclaimDrawFee</code>.
              </p>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  paddingTop: 8,
                  borderTop: "1px solid var(--border-soft)",
                  fontWeight: 600,
                }}
              >
                <span>Total to send</span>
                <span className="mono text-yellow tabular">
                  {totalToSend !== null ? formatTokenAmount(totalToSend) : "—"}
                </span>
              </div>
            </div>
          )}

          {submitError && <div className="notice notice-error">{submitError}</div>}

          <button
            type="submit"
            className="btn btn-primary"
            disabled={
              !wallet ||
              !!wrongChain ||
              submitting ||
              (tab === "raffle" && (drawDeposit === null || !parsedPrizeWei))
            }
          >
            {submitting
              ? "Sending transaction…"
              : tab === "raffle"
              ? "Create raffle"
              : tab === "free-slots"
              ? "Create free slot drop"
              : "Create paid slot drop"}
          </button>

          {txHash && (
            <div className="notice" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div>
                Transaction submitted:{" "}
                <a
                  href={explorerTxUrl(txHash)}
                  target="_blank"
                  rel="noreferrer"
                  className="mono inline-link"
                >
                  {shortAddress(txHash)}
                </a>
              </div>
              {createdTerms && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                    Download the exact canonical terms file below and publish it (YellowSlot does
                    not host user uploads yet). Entrants verify this file against your on-chain{" "}
                    <code className="mono">termsHash</code>.
                  </p>
                  <div>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => downloadTermsFile(createdTerms.canonical, createdTerms.hash)}
                    >
                      Download terms JSON ({createdTerms.hash.slice(0, 10)}….json)
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </form>

        {/* Right column: live canonical terms JSON + hash */}
        <aside style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div className="panel" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <h2 className="display" style={{ fontSize: 28 }}>
              Canonical terms commitment
            </h2>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              Schema <code className="mono">ys-terms/1</code>, RFC 8785-style sorted keys, decimal
              strings for numbers, lowercase addresses. The contract stores its{" "}
              <code className="mono">keccak256</code> hash permanently.
            </p>
            <CopyBlock label="termsHash (bytes32)" content={previewTerms.hash} />
            <CopyBlock label="Canonical terms JSON" content={previewTerms.canonical} />
            <div>
              <button
                type="button"
                className="btn"
                onClick={() => downloadTermsFile(previewTerms.canonical, previewTerms.hash)}
              >
                Download terms JSON
              </button>
            </div>
            <p className="muted" style={{ margin: 0, fontSize: 12 }}>
              YellowSlot cannot host user uploads yet. Save the downloaded{" "}
              <code className="mono">&lt;termsHash&gt;.json</code> file so agents can verify the
              bytes match the on-chain hash.
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
