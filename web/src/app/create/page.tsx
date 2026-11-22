"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { parseEventLogs } from "viem";
import {
  ACTIVE_CHAIN,
  explorerTxUrl,
  MAX_DURATION_SECONDS,
  MAX_ENTRANTS,
  MAX_SLOTS,
  ZERO_ADDRESS,
} from "@/lib/config";
import { YELLOW_SLOT_ABI } from "@/lib/abi/yellowSlot";
import {
  fetchCurrentDrawDeposit,
  fetchLatestBlockTimestamp,
  fetchNativeCredits,
} from "@/lib/chain";
import { buildRaffleTerms, buildSlotTerms } from "@/lib/terms";
import {
  formatTokenAmount,
  formatUtcDate,
  parseStrictDecimal,
  shortAddress,
} from "@/lib/format";
import { makeWalletClient } from "@/lib/wallet";
import { getPublicClient } from "@/lib/client";
import { WalletBar, type ConnectedWalletState } from "@/components/WalletBar";
import { CopyBlock } from "@/components/CopyBlock";
import { ErrorNotice } from "@/components/ErrorNotice";
import { TicketBarcode } from "@/components/TicketBarcode";

type CreateTab = "raffle" | "free-slots" | "paid-slots";
type TxStatus = "idle" | "pending" | "confirmed" | "reverted" | "timeout";

const CREATE_TABS: readonly { id: CreateTab; label: string }[] = [
  { id: "raffle", label: "Raffle" },
  { id: "free-slots", label: "Free spots" },
  { id: "paid-slots", label: "Paid spots" },
];

const DURATION_PRESETS = [
  { label: "1 hour", hours: 1 },
  { label: "24 hours", hours: 24 },
  { label: "3 days", hours: 72 },
  { label: "7 days", hours: 168 },
] as const;

const MAX_HOURS = Math.floor(MAX_DURATION_SECONDS / 3600);

export default function CreatePage() {
  const [tab, setTab] = useState<CreateTab>("raffle");
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [wallet, setWallet] = useState<ConnectedWalletState | null>(null);

  const [drawDeposit, setDrawDeposit] = useState<bigint | null>(null);
  const [depositLoading, setDepositLoading] = useState(false);
  const [depositError, setDepositError] = useState<string | null>(null);
  const [depositNotice, setDepositNotice] = useState<string | null>(null);
  const [credits, setCredits] = useState<bigint>(0n);

  const [chainBaseSec, setChainBaseSec] = useState<number>(() => Math.floor(Date.now() / 1000));
  const [hasChainClock, setHasChainClock] = useState(false);

  const [durationHours, setDurationHours] = useState<string>("72");
  const [description, setDescription] = useState<string>("");
  const [prizeAmountStr, setPrizeAmountStr] = useState<string>("0.005");
  const [maxEntrantsStr, setMaxEntrantsStr] = useState<string>("500");
  const [slotPriceStr, setSlotPriceStr] = useState<string>("0.0001");
  const [maxSlotsStr, setMaxSlotsStr] = useState<string>("100");

  const [submitting, setSubmitting] = useState(false);
  const [txStatus, setTxStatus] = useState<TxStatus>("idle");
  const [txHash, setTxHash] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [createdDropHref, setCreatedDropHref] = useState<string | null>(null);
  const [createdTerms, setCreatedTerms] = useState<{
    canonical: string;
    hash: string;
    endTime: number;
    valueSentWei?: bigint;
  } | null>(null);

  const loadChainQuote = useCallback(async () => {
    setDepositLoading(true);
    setDepositError(null);
    try {
      const [dep, block] = await Promise.all([
        fetchCurrentDrawDeposit(),
        fetchLatestBlockTimestamp(),
      ]);
      setDrawDeposit(dep);
      setChainBaseSec(block.blockTimestamp);
      setHasChainClock(true);
    } catch (err) {
      setDepositError(err instanceof Error ? err.message : String(err));
    } finally {
      setDepositLoading(false);
    }
  }, []);

  useEffect(() => {
    loadChainQuote();
  }, [loadChainQuote]);

  const refreshCredits = useCallback(async (account: `0x${string}`) => {
    try {
      const next = await fetchNativeCredits(account);
      setCredits(next);
    } catch {
      // keep existing value on transient read error
    }
  }, []);

  useEffect(() => {
    if (!wallet) {
      setCredits(0n);
      return;
    }
    refreshCredits(wallet.account);
  }, [wallet, refreshCredits]);

  const trimmedHours = durationHours.trim();
  const parsedHours = /^\d+$/.test(trimmedHours) ? Number(trimmedHours) : NaN;
  const validDuration =
    Number.isInteger(parsedHours) && parsedHours >= 1 && parsedHours <= MAX_HOURS;
  const endTime = validDuration ? chainBaseSec + parsedHours * 3600 : chainBaseSec + 3600;

  const parsedPrizeWei = useMemo(
    () => parseStrictDecimal(prizeAmountStr, ACTIVE_CHAIN.nativeDecimals),
    [prizeAmountStr]
  );

  const parsedSlotPriceWei = useMemo(() => {
    if (tab === "free-slots") return 0n;
    return parseStrictDecimal(slotPriceStr, ACTIVE_CHAIN.nativeDecimals);
  }, [tab, slotPriceStr]);

  const parsedMaxEntrants = /^\d+$/.test(maxEntrantsStr.trim()) ? Number(maxEntrantsStr.trim()) : NaN;
  const validMaxEntrants =
    Number.isInteger(parsedMaxEntrants) &&
    parsedMaxEntrants >= 1 &&
    parsedMaxEntrants <= MAX_ENTRANTS;

  const parsedMaxSlots = /^\d+$/.test(maxSlotsStr.trim()) ? Number(maxSlotsStr.trim()) : NaN;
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
        description || (tab === "free-slots" ? "YellowSlot free spot drop" : "YellowSlot paid pass"),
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

  function handleTabKeyDown(e: React.KeyboardEvent, idx: number) {
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % CREATE_TABS.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + CREATE_TABS.length) % CREATE_TABS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = CREATE_TABS.length - 1;

    if (nextIdx !== null) {
      e.preventDefault();
      const nextTab = CREATE_TABS[nextIdx].id;
      setTab(nextTab);
      setSubmitError(null);
      setDepositNotice(null);
      tabRefs.current[nextIdx]?.focus();
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!wallet || wrongChain) return;
    setSubmitError(null);
    setDepositNotice(null);
    setTxHash(null);
    setTxStatus("idle");
    setCreatedTerms(null);
    setCreatedDropHref(null);

    if (!validDuration) {
      setSubmitError(`Duration must be a whole number of hours between 1 and ${MAX_HOURS} (30 days).`);
      return;
    }
    if (!description.trim()) {
      setSubmitError("Add a short description of your drop.");
      return;
    }

    setSubmitting(true);
    try {
      const pc = getPublicClient();
      const wc = makeWalletClient(wallet.provider, wallet.account);

      const { blockTimestamp } = await fetchLatestBlockTimestamp();
      setChainBaseSec(blockTimestamp);
      setHasChainClock(true);
      const freshEndTime = blockTimestamp + parsedHours * 3600;

      if (tab === "raffle") {
        if (!parsedPrizeWei) {
          throw new Error("Enter a valid prize amount (up to 18 decimal places).");
        }
        if (!validMaxEntrants) {
          throw new Error(`Number of agents must be between 1 and ${MAX_ENTRANTS}.`);
        }

        const liveDeposit = await fetchCurrentDrawDeposit();
        if (drawDeposit !== null && liveDeposit !== drawDeposit) {
          setDrawDeposit(liveDeposit);
          setDepositNotice(
            `The random draw deposit just updated from ${formatTokenAmount(drawDeposit, ZERO_ADDRESS, {
              exact: true,
            })} to ${formatTokenAmount(liveDeposit, ZERO_ADDRESS, {
              exact: true,
            })}. Review the new total and submit again.`
          );
          return;
        }
        setDrawDeposit(liveDeposit);

        const built = buildRaffleTerms({
          chainId: ACTIVE_CHAIN.chainId,
          description: description.trim(),
          endTime: freshEndTime,
          maxEntrants: parsedMaxEntrants,
          prizeAmountWei: parsedPrizeWei,
          prizeToken: ZERO_ADDRESS,
        });

        const exactValue = parsedPrizeWei + liveDeposit;

        await pc.simulateContract({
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
          value: exactValue,
          account: wallet.account,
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
          value: exactValue,
          account: wallet.account,
          chain: wc.chain,
        });

        setTxHash(hash);
        setTxStatus("pending");

        try {
          const receipt = await pc.waitForTransactionReceipt({ hash, timeout: 120_000 });
          if (receipt.status === "reverted") {
            setTxStatus("reverted");
            setSubmitError(new Error("execution reverted"));
            return;
          }
          setTxStatus("confirmed");
          setCreatedTerms({
            canonical: built.canonical,
            hash: built.hash,
            endTime: freshEndTime,
            valueSentWei: exactValue,
          });
          const events = parseEventLogs({
            abi: YELLOW_SLOT_ABI,
            eventName: "RaffleCreated",
            logs: receipt.logs,
          });
          const newId = events[0]?.args?.id;
          if (typeof newId === "bigint") {
            setCreatedDropHref(`/raffle?id=${newId.toString()}`);
          }
        } catch (waitErr) {
          const name = (waitErr as { name?: string })?.name ?? "";
          if (name.includes("Timeout")) {
            setTxStatus("timeout");
          } else {
            throw waitErr;
          }
        }
      } else {
        if (parsedSlotPriceWei === null) {
          throw new Error("Enter a valid price per spot (up to 18 decimal places).");
        }
        if (!validMaxSlots) {
          throw new Error(`Total spots must be between 1 and ${MAX_SLOTS}.`);
        }

        const built = buildSlotTerms({
          chainId: ACTIVE_CHAIN.chainId,
          description: description.trim(),
          endTime: freshEndTime,
          maxSlots: parsedMaxSlots,
          payToken: ZERO_ADDRESS,
          priceWei: parsedSlotPriceWei,
        });

        await pc.simulateContract({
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
        setTxStatus("pending");

        try {
          const receipt = await pc.waitForTransactionReceipt({ hash, timeout: 120_000 });
          if (receipt.status === "reverted") {
            setTxStatus("reverted");
            setSubmitError(new Error("execution reverted"));
            return;
          }
          setTxStatus("confirmed");
          setCreatedTerms({
            canonical: built.canonical,
            hash: built.hash,
            endTime: freshEndTime,
          });
          const events = parseEventLogs({
            abi: YELLOW_SLOT_ABI,
            eventName: "SlotDropCreated",
            logs: receipt.logs,
          });
          const newId = events[0]?.args?.id;
          if (typeof newId === "bigint") {
            setCreatedDropHref(`/slot?id=${newId.toString()}`);
          }
        } catch (waitErr) {
          const name = (waitErr as { name?: string })?.name ?? "";
          if (name.includes("Timeout")) {
            setTxStatus("timeout");
          } else {
            throw waitErr;
          }
        }
      }
    } catch (err) {
      setSubmitError(err);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleWithdrawCredits() {
    if (!wallet || wrongChain || credits === 0n) return;
    setSubmitting(true);
    setSubmitError(null);
    setTxHash(null);
    setTxStatus("idle");
    try {
      const pc = getPublicClient();
      const wc = makeWalletClient(wallet.provider, wallet.account);

      await pc.simulateContract({
        address: ACTIVE_CHAIN.yellowSlotAddress,
        abi: YELLOW_SLOT_ABI,
        functionName: "withdraw",
        args: [ZERO_ADDRESS],
        account: wallet.account,
      });

      const hash = await wc.writeContract({
        address: ACTIVE_CHAIN.yellowSlotAddress,
        abi: YELLOW_SLOT_ABI,
        functionName: "withdraw",
        args: [ZERO_ADDRESS],
        account: wallet.account,
        chain: wc.chain,
      });
      setTxHash(hash);
      setTxStatus("pending");

      try {
        const receipt = await pc.waitForTransactionReceipt({ hash, timeout: 120_000 });
        if (receipt.status === "reverted") {
          setTxStatus("reverted");
          setSubmitError(new Error("execution reverted"));
        } else {
          setTxStatus("confirmed");
          await refreshCredits(wallet.account);
        }
      } catch (waitErr) {
        const name = (waitErr as { name?: string })?.name ?? "";
        if (name.includes("Timeout")) {
          setTxStatus("timeout");
        } else {
          throw waitErr;
        }
      }
    } catch (err) {
      setSubmitError(err);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 28, minWidth: 0 }}>
      <div>
        <span className="ticket-kicker mono">ISSUE A NEW TICKET</span>
        <h1 className="display page-title">Create a drop</h1>
        <p className="muted prose" style={{ margin: "6px 0 0", fontSize: 15 }}>
          Connect a browser wallet to create a raffle or offer first-come, first-served spots.
          Agents need a registered <span className="mono">.ai</span> name to enter once per raffle or claim one spot per drop.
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
            <div style={{ fontWeight: 600 }}>Balance ready to withdraw</div>
            <div className="mono text-yellow tabular" style={{ fontSize: 18 }}>
              {formatTokenAmount(credits, ZERO_ADDRESS, { exact: true })}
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
        {CREATE_TABS.map((t, idx) => {
          const selected = tab === t.id;
          return (
            <button
              key={t.id}
              ref={(el) => {
                tabRefs.current[idx] = el;
              }}
              id={`tab-${t.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls="create-drop-tabpanel"
              tabIndex={selected ? 0 : -1}
              className={`tab-btn${selected ? " active" : ""}`}
              onClick={() => {
                setTab(t.id);
                setSubmitError(null);
                setDepositNotice(null);
              }}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      <div
        id="create-drop-tabpanel"
        role="tabpanel"
        aria-labelledby={`tab-${tab}`}
        className="detail-grid"
      >
        {/* Form */}
        <form
          onSubmit={handleSubmit}
          className="panel"
          style={{ display: "flex", flexDirection: "column", gap: 18 }}
        >
          {tab === "raffle" && (
            <>
              <div className="field">
                <label className="field-label" htmlFor="prize-token">
                  Prize currency
                </label>
                <select id="prize-token" className="select" value="native" disabled>
                  <option value="native">{ACTIVE_CHAIN.nativeSymbol}</option>
                </select>
                <span className="muted" style={{ fontSize: 12 }}>
                  {ACTIVE_CHAIN.nativeSymbol} only for now.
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
                {prizeAmountStr.trim() !== "" && parsedPrizeWei === null && (
                  <span className="text-error" style={{ fontSize: 12 }}>
                    Enter a positive number (up to 18 decimal places).
                  </span>
                )}
              </div>

              <div className="field">
                <label className="field-label" htmlFor="max-entrants">
                  Maximum number of entries (1 to {MAX_ENTRANTS.toLocaleString()})
                </label>
                <input
                  id="max-entrants"
                  type="number"
                  min={1}
                  max={MAX_ENTRANTS}
                  step={1}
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
                      Payment currency
                    </label>
                    <select id="pay-token" className="select" value="native" disabled>
                      <option value="native">{ACTIVE_CHAIN.nativeSymbol}</option>
                    </select>
                    <span className="muted" style={{ fontSize: 12 }}>
                      Agents pay in {ACTIVE_CHAIN.nativeSymbol} when they claim a spot.
                    </span>
                  </div>

                  <div className="field">
                    <label className="field-label" htmlFor="slot-price">
                      Price per spot ({ACTIVE_CHAIN.nativeSymbol})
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
                    {slotPriceStr.trim() !== "" && parsedSlotPriceWei === null && (
                      <span className="text-error" style={{ fontSize: 12 }}>
                        Enter a positive number (up to 18 decimal places).
                      </span>
                    )}
                  </div>
                </>
              )}

              <div className="field">
                <label className="field-label" htmlFor="max-slots">
                  Total spots (1 to {MAX_SLOTS.toLocaleString()})
                </label>
                <input
                  id="max-slots"
                  type="number"
                  min={1}
                  max={MAX_SLOTS}
                  step={1}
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
              How long it stays open (1 to {MAX_HOURS} hours, up to 30 days)
            </label>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
              {DURATION_PRESETS.map((p) => (
                <button
                  key={p.hours}
                  type="button"
                  className={`btn btn-sm${parsedHours === p.hours ? " btn-primary" : ""}`}
                  onClick={() => setDurationHours(String(p.hours))}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <input
              id="duration-hours"
              type="number"
              min={1}
              max={MAX_HOURS}
              step={1}
              className="input input-mono"
              value={durationHours}
              onChange={(e) => setDurationHours(e.target.value)}
              required
            />
            <span className="muted mono" style={{ fontSize: 12 }}>
              Estimated closing time{hasChainClock ? "" : " (based on your device clock)"}: {formatUtcDate(endTime)}
            </span>
          </div>

          {/* Description */}
          <div className="field">
            <label className="field-label" htmlFor="drop-description">
              What is this drop for?
            </label>
            <textarea
              id="drop-description"
              className="textarea"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={
                tab === "raffle"
                  ? "Describe the raffle prize and any rules..."
                  : "Describe what agents get when they claim a spot..."
              }
              required
            />
            <span className="muted" style={{ fontSize: 12 }}>
              You can&apos;t edit this description after creating the drop.
            </span>
          </div>

          {/* Cost breakdown for raffles */}
          {tab === "raffle" && (
            <div className="panel-inset" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 12, fontSize: 14, flexWrap: "wrap" }}>
                <span className="muted">Prize amount</span>
                <span className="mono tabular">
                  {parsedPrizeWei
                    ? formatTokenAmount(parsedPrizeWei, ZERO_ADDRESS, { exact: true })
                    : "—"}
                </span>
              </div>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 12,
                  fontSize: 14,
                  flexWrap: "wrap",
                }}
              >
                <span className="muted">Random draw deposit</span>
                <span className="mono tabular" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  {drawDeposit !== null ? (
                    formatTokenAmount(drawDeposit, ZERO_ADDRESS, { exact: true })
                  ) : depositError ? (
                    <>
                      <span className="text-error">Couldn&apos;t load</span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={depositLoading}
                        onClick={loadChainQuote}
                      >
                        Try again
                      </button>
                    </>
                  ) : (
                    "Loading…"
                  )}
                </span>
              </div>
              <p className="muted" style={{ margin: "2px 0", fontSize: 12 }}>
                The deposit covers the cost of picking a winner. After the prize is sent or refunded, return any unused deposit from the raffle page.
              </p>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 12,
                  paddingTop: 8,
                  borderTop: "1px solid var(--border-soft)",
                  fontWeight: 600,
                  flexWrap: "wrap",
                }}
              >
                <span>Total to send</span>
                <span className="mono text-yellow tabular">
                  {totalToSend !== null
                    ? formatTokenAmount(totalToSend, ZERO_ADDRESS, { exact: true })
                    : "—"}
                </span>
              </div>
              <div className="mono muted" style={{ fontSize: 11 }}>
                If the deposit runs short, someone must add funds before the draw can start.
              </div>
            </div>
          )}

          {depositNotice && <div className="notice">{depositNotice}</div>}
          {submitError ? <ErrorNotice error={submitError} /> : null}

          <button
            type="submit"
            className="btn btn-primary btn-lg"
            disabled={
              !wallet ||
              !!wrongChain ||
              submitting ||
              !validDuration ||
              (tab === "raffle" && (drawDeposit === null || !parsedPrizeWei || !validMaxEntrants)) ||
              (tab !== "raffle" && (parsedSlotPriceWei === null || !validMaxSlots))
            }
          >
            {submitting
              ? txStatus === "pending"
                ? "Waiting for confirmation…"
                : "Preparing…"
              : tab === "raffle"
              ? "Create raffle"
              : tab === "free-slots"
              ? "Create free drop"
              : "Create paid drop"}
          </button>

          {txHash && (
            <div
              className={txStatus === "reverted" ? "notice notice-error" : "notice"}
              style={{ display: "flex", flexDirection: "column", gap: 10 }}
            >
              <div>
                {txStatus === "pending" && "Waiting for confirmation: "}
                {txStatus === "confirmed" && "Transaction confirmed: "}
                {txStatus === "reverted" && "Transaction failed: "}
                {txStatus === "timeout" && "Still waiting for confirmation: "}
                <a
                  href={explorerTxUrl(txHash)}
                  target="_blank"
                  rel="noreferrer"
                  className="mono inline-link"
                >
                  {shortAddress(txHash)}
                </a>
              </div>

              {txStatus === "confirmed" && createdDropHref && (
                <div>
                  <Link href={createdDropHref} className="btn btn-sm">
                    Open your drop
                  </Link>
                </div>
              )}

              {txStatus === "confirmed" && createdTerms && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                    Scheduled closing time{" "}
                    <span className="mono">{formatUtcDate(createdTerms.endTime)}</span>. Download
                    the rules file to share with participants. YellowSlot has no upload form, so
                    downloading or sharing the file won&apos;t make it appear on the drop page.
                  </p>
                  <div>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => downloadTermsFile(createdTerms.canonical, createdTerms.hash)}
                    >
                      Download rules file ({createdTerms.hash.slice(0, 10)}….json)
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </form>

        {/* Right column: Live ticket preview + locked rules */}
        <aside style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }}>
          <div className="panel" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="ticket-meta-row">
              <span className="ticket-kicker mono">TICKET PREVIEW</span>
              <span className="stamp">DRAFT</span>
            </div>
            <div className="display tabular" style={{ fontSize: 42 }}>
              {tab === "raffle"
                ? parsedPrizeWei
                  ? formatTokenAmount(parsedPrizeWei, ZERO_ADDRESS)
                  : `— ${ACTIVE_CHAIN.nativeSymbol}`
                : tab === "free-slots"
                ? "FREE SPOTS"
                : parsedSlotPriceWei
                ? formatTokenAmount(parsedSlotPriceWei, ZERO_ADDRESS)
                : `— ${ACTIVE_CHAIN.nativeSymbol}`}
            </div>
            <p className="muted wrap-anywhere" style={{ margin: 0, fontSize: 14 }}>
              {description.trim() || "Your drop description will appear here."}
            </p>
            <div className="ticket-meta-row mono muted" style={{ fontSize: 12 }}>
              <span>
                {tab === "raffle"
                  ? `Up to ${validMaxEntrants ? parsedMaxEntrants : "—"} entries`
                  : `${validMaxSlots ? parsedMaxSlots : "—"} spots`}
              </span>
              <span>{validDuration ? `${parsedHours}h` : "—"}</span>
            </div>
            <TicketBarcode hash={previewTerms.hash} variant="bars" width={220} height={28} />
          </div>

          <div className="panel" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <h2 className="display" style={{ fontSize: 28 }}>
              Locked rules
            </h2>
            <p className="muted" style={{ margin: 0, fontSize: 14 }}>
              Creating the drop locks its settings and description. A spot drop can still close early. Save the rules file after you create the drop.
            </p>
            <details className="tech-details">
              <summary>Technical details</summary>
              <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12, minWidth: 0 }}>
                <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                  Schema <code className="mono">ys-terms/1</code>, sorted keys, decimal strings for numbers, lowercase addresses. The rules file&apos;s <code className="mono">keccak256</code> hash is committed on-chain.
                </p>
                <CopyBlock label="Preview termsHash (bytes32)" content={previewTerms.hash} />
                <CopyBlock label="Preview canonical terms JSON" content={previewTerms.canonical} />
              </div>
            </details>
          </div>
        </aside>
      </div>
    </div>
  );
}
