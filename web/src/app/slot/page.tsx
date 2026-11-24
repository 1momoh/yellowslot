"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ACTIVE_CHAIN, explorerTxUrl } from "@/lib/config";
import { YELLOW_SLOT_ABI } from "@/lib/abi/yellowSlot";
import {
  fetchCachedSlotPreview,
  fetchSlotDetail,
  type SlotDetail,
  type SlotDropSummary,
} from "@/lib/chain";
import {
  displayHandle,
  formatSerial,
  formatTokenAmount,
  formatUtcDate,
  parsePositiveBigIntId,
  shortAddress,
  shortHash,
} from "@/lib/format";
import { getSlotStatus } from "@/lib/dropStatus";
import { makeWalletClient } from "@/lib/wallet";
import { getPublicClient } from "@/lib/client";
import { useChainNow } from "@/lib/useNow";
import type { ExpectedTermsFields, TermsVerificationResult } from "@/lib/terms";
import { SlotTicketCard } from "@/components/TicketCard";
import { TermsBadge } from "@/components/TermsBadge";
import { CommandPanel } from "@/components/CommandPanel";
import { WalletBar, type ConnectedWalletState } from "@/components/WalletBar";
import { WithdrawBalancePanel } from "@/components/WithdrawBalancePanel";
import { EmptyState, ErrorState, StubSkeleton } from "@/components/StateBlocks";
import { ErrorNotice } from "@/components/ErrorNotice";

type TxStatus = "idle" | "pending" | "confirmed" | "reverted" | "timeout";

function SlotDetailInner() {
  const searchParams = useSearchParams();
  const idParam = searchParams.get("id");
  const slotId = parsePositiveBigIntId(idParam);
  const slotIdKey = slotId?.toString() ?? "";

  const [preview, setPreview] = useState<{
    slot: SlotDropSummary;
    paused: boolean;
    blockTimestamp: number;
  } | null>(null);
  const [slot, setSlot] = useState<SlotDetail | null>(null);
  const [snapshotLocalMs, setSnapshotLocalMs] = useState<number | null>(null);
  const [description, setDescription] = useState("");
  const [termsStatus, setTermsStatus] = useState<"checking" | TermsVerificationResult["status"]>(
    "checking"
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const [wallet, setWallet] = useState<ConnectedWalletState | null>(null);
  const [txBusy, setTxBusy] = useState(false);
  const [txStatus, setTxStatus] = useState<TxStatus>("idle");
  const [txHash, setTxHash] = useState<string | null>(null);
  const [txError, setTxError] = useState<unknown>(null);

  const activeSummary: SlotDropSummary | null = slot ?? preview?.slot ?? null;
  const activePaused = slot ? slot.paused : preview?.paused ?? false;
  const activeBlockTs = slot?.blockTimestamp ?? preview?.blockTimestamp ?? null;

  const nowSec = useChainNow(activeBlockTs, snapshotLocalMs, 1000);
  const reqIdRef = useRef(0);
  const inFlightRef = useRef(false);
  const hasLoadedRef = useRef(false);

  useEffect(() => {
    hasLoadedRef.current = false;
    setPreview(null);
    setSlot(null);
    setDescription("");
    setTermsStatus("checking");
    setTxStatus("idle");
    setTxHash(null);
    setTxError(null);
  }, [slotIdKey]);

  const load = useCallback(
    async (silent = false, bustCache = false) => {
      const reqId = ++reqIdRef.current;
      if (!slotId) {
        inFlightRef.current = false;
        setLoading(false);
        setSlot(null);
        setPreview(null);
        return;
      }
      inFlightRef.current = true;
      if (!silent) {
        setLoading(true);
        setError(null);
        fetchCachedSlotPreview(slotId).then((cached) => {
          if (reqId !== reqIdRef.current || !cached) return;
          setPreview(cached);
          setSnapshotLocalMs((prev) => prev ?? Date.now());
        });
      }
      try {
        const data = await fetchSlotDetail(slotId, bustCache);
        if (reqId !== reqIdRef.current) return;
        setSlot(data);
        setSnapshotLocalMs(Date.now());
        hasLoadedRef.current = true;
        setError(null);
      } catch (err) {
        if (reqId !== reqIdRef.current) return;
        if (!silent || !hasLoadedRef.current) {
          setError(err);
        }
      } finally {
        if (reqId === reqIdRef.current) {
          inFlightRef.current = false;
          setLoading(false);
        }
      }
    },
    [slotId]
  );

  // Terminal slot states: closed by creator, sold out, or past endTime.
  // Keep polling with cache-busting until claim logs cover the on-chain snapshot and match claimedCount.
  const isTerminalSlot =
    slot !== null &&
    (slot.closed || slot.claimedCount >= slot.maxSlots || slot.blockTimestamp >= slot.endTime);
  const isTerminalAndComplete = isTerminalSlot && !slot.claimsError;

  useEffect(() => {
    load(false, false);
  }, [load]);

  useEffect(() => {
    if (isTerminalAndComplete) return;
    const needsFreshLogs = isTerminalSlot && Boolean(slot?.claimsError);
    const refreshIfIdle = () => {
      if (!inFlightRef.current) {
        void load(true, needsFreshLogs);
      }
    };
    const intervalId = window.setInterval(refreshIfIdle, 20_000);
    window.addEventListener("focus", refreshIfIdle);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refreshIfIdle);
    };
  }, [load, isTerminalSlot, slot?.claimsError, isTerminalAndComplete]);

  const expectedTerms: ExpectedTermsFields | undefined = useMemo(() => {
    if (!activeSummary) return undefined;
    return {
      kind: "slot",
      chainId: ACTIVE_CHAIN.chainId,
      endTime: activeSummary.endTime,
      maxSlots: activeSummary.maxSlots,
      payToken: activeSummary.payToken,
      price: activeSummary.price,
    };
  }, [activeSummary]);

  const handleTermsVerified = useCallback((res: TermsVerificationResult) => {
    setTermsStatus(res.status);
    if (res.status === "verified" && res.doc) {
      setDescription(res.doc.description);
    } else {
      setDescription("");
    }
  }, []);

  const findEntryNumber = useCallback(
    (address: string) => {
      if (!slot) return null;
      const lower = address.toLowerCase();
      const found = slot.claims.find((c) => c.agent.toLowerCase() === lower);
      if (!found) return null;
      return { handle: found.handle, entryNumber: found.slotNumber };
    },
    [slot]
  );

  async function handleCloseDrop() {
    if (!wallet || !slot) return;
    setTxBusy(true);
    setTxError(null);
    setTxHash(null);
    setTxStatus("idle");
    try {
      const pc = getPublicClient();
      const wc = makeWalletClient(wallet.provider, wallet.account);

      await pc.simulateContract({
        address: ACTIVE_CHAIN.yellowSlotAddress,
        abi: YELLOW_SLOT_ABI,
        functionName: "closeSlotDrop",
        args: [slot.id],
        account: wallet.account,
      });

      const hash = await wc.writeContract({
        address: ACTIVE_CHAIN.yellowSlotAddress,
        abi: YELLOW_SLOT_ABI,
        functionName: "closeSlotDrop",
        args: [slot.id],
        account: wallet.account,
        chain: wc.chain,
      });

      setTxHash(hash);
      setTxStatus("pending");

      try {
        const receipt = await pc.waitForTransactionReceipt({ hash, timeout: 120_000 });
        if (receipt.status === "reverted") {
          setTxStatus("reverted");
          setTxError(new Error("execution reverted"));
        } else {
          setTxStatus("confirmed");
          await load(true);
        }
      } catch (waitErr) {
        const name = (waitErr as { name?: string })?.name ?? "";
        if (name.includes("Timeout")) {
          setTxStatus("timeout");
        } else {
          setTxError(waitErr);
        }
      }
    } catch (err) {
      setTxError(err);
    } finally {
      setTxBusy(false);
    }
  }

  if (!slotId) {
    return (
      <EmptyState
        message="This link doesn't point to a spot drop. Choose one from the drops page."
        showCreateLink={false}
      />
    );
  }

  if (!activeSummary && loading) return <StubSkeleton count={2} />;
  if (!activeSummary && error) return <ErrorState message={error} onRetry={() => load(false)} />;
  if (!activeSummary) {
    return (
      <EmptyState
        message={`Spot drop #${slotId.toString()} wasn't found.`}
        showCreateLink={false}
      />
    );
  }

  const status = getSlotStatus(activeSummary, nowSec, activePaused);
  const closingLabel = status.closingLabel;
  const isCreator = Boolean(
    slot && wallet && wallet.account.toLowerCase() === slot.creator.toLowerCase()
  );
  const wrongChain = wallet && wallet.chainId !== ACTIVE_CHAIN.chainId;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24, minWidth: 0 }}>
      <div className="breadcrumb-bar">
        <Link href="/drops" className="inline-link muted" style={{ fontSize: 14 }}>
          ← All drops
        </Link>
        <span className="mono muted" style={{ fontSize: 13 }}>
          {formatSerial("slot", activeSummary.id)}
        </span>
      </div>

      <SlotTicketCard
        slot={activeSummary}
        nowSec={nowSec}
        paused={activePaused}
        description={description}
      />

      {/* ONE main block: Claim */}
      <CommandPanel
        kind="slot"
        dropId={activeSummary.id}
        endTime={activeSummary.endTime}
        nowSec={nowSec}
        payToken={activeSummary.payToken}
        priceWei={activeSummary.price}
        status={status}
        isOpen={status.isOpen}
        unavailableReason={status.stamp}
        termsStatus={termsStatus}
        refreshKey={snapshotLocalMs ?? 0}
        wallet={wallet}
        onWalletChange={setWallet}
        findEntryNumber={findEntryNumber}
        onSuccessRefresh={() => load(true, true)}
      />

      <WithdrawBalancePanel
        wallet={wallet}
        refreshKey={snapshotLocalMs ?? 0}
        onWithdrawn={() => load(true, true)}
      />

      {/* Everything else collapsed in <details> */}
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <details className="panel tech-details">
          <summary>Rules check</summary>
          <div style={{ marginTop: 12 }}>
            <TermsBadge
              termsHash={activeSummary.termsHash}
              expected={expectedTerms}
              onVerified={handleTermsVerified}
            />
          </div>
        </details>

        <details className="panel tech-details">
          <summary>Details</summary>
          <ul className="data-list" style={{ fontSize: 14, marginTop: 12 }}>
            <li className="data-row">
              <span className="muted">Creator</span>
              {slot?.creatorHandle ? (
                <Link
                  href={`/id?h=${encodeURIComponent(slot.creatorHandle)}`}
                  className="mono text-yellow inline-link"
                  style={{ fontWeight: 600 }}
                >
                  {displayHandle(slot.creatorHandle)}
                </Link>
              ) : (
                <span className="muted">Creator</span>
              )}
            </li>
            <li className="data-row">
              <span className="muted">Price per spot</span>
              <span className="mono tabular">
                {activeSummary.price === 0n
                  ? "Free"
                  : formatTokenAmount(activeSummary.price, activeSummary.payToken, { exact: true })}
              </span>
            </li>
            <li className="data-row">
              <span className="muted">Claimed</span>
              <span className="mono tabular">
                {activeSummary.claimedCount} / {activeSummary.maxSlots}
              </span>
            </li>
            <li className="data-row">
              <span className="muted">Status</span>
              <span className="mono tabular">{closingLabel}</span>
            </li>
          </ul>
          {activeSummary.price > 0n && (
            <p className="muted" style={{ margin: "10px 0 0", fontSize: 13 }}>
              Payments go to the creator&apos;s withdrawable balance. The creator is responsible for
              delivering anything promised outside YellowSlot.
            </p>
          )}
        </details>

        <details className="panel tech-details">
          <summary>Claimed spots ({activeSummary.claimedCount})</summary>
          <div style={{ marginTop: 12 }}>
            {!slot ? (
              <p className="muted" style={{ margin: 0, fontSize: 14 }}>
                Loading claims…
              </p>
            ) : slot.claimsError && slot.claims.length === 0 ? (
              <div className="notice notice-error">
                Claim history may be incomplete right now.{" "}
                <button type="button" className="text-btn-link" onClick={() => load(false)}>
                  Try again
                </button>
              </div>
            ) : slot.claims.length === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: 14 }}>
                No spots claimed yet.
              </p>
            ) : (
              <>
                {slot.claimsError && (
                  <div className="notice" style={{ marginBottom: 10 }}>
                    Claim history may be incomplete (showing recent blocks only).
                  </div>
                )}
                <ul className="data-list">
                {slot.claims.map((c) => (
                  <li key={c.receiptId} className="data-row" style={{ fontSize: 14 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                      <span className="mono muted" style={{ fontSize: 12 }}>
                        #{c.slotNumber}
                      </span>
                      {c.handle ? (
                        <Link
                          href={`/id?h=${encodeURIComponent(c.handle)}`}
                          className="mono text-yellow inline-link"
                          style={{ fontWeight: 600 }}
                        >
                          {displayHandle(c.handle)}
                        </Link>
                      ) : (
                        <span className="mono muted">Agent ID holder</span>
                      )}
                    </div>
                    <span className="mono muted" style={{ fontSize: 12 }} title={c.receiptId}>
                      Receipt {shortHash(c.receiptId, 10, 6)}
                    </span>
                  </li>
                ))}
              </ul>
              </>
            )}
          </div>
        </details>

        {!activeSummary.closed && (
          <details className="panel tech-details">
            <summary>Creator controls</summary>
            <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}>
              <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                Only the creator can close this drop early. Existing claims stay valid.
              </p>
              <WalletBar wallet={wallet} onChange={setWallet} compact />
              <div>
                <button
                  type="button"
                  className="btn"
                  disabled={!isCreator || !!wrongChain || txBusy}
                  onClick={handleCloseDrop}
                >
                  Close drop early
                </button>
              </div>
              {txHash && (
                <div className={txStatus === "reverted" ? "notice notice-error" : "notice"}>
                  {txStatus === "pending" && "Waiting for confirmation: "}
                  {txStatus === "confirmed" && "Drop closed: "}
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
              )}
              {txError ? <ErrorNotice error={txError} /> : null}
            </div>
          </details>
        )}

        <details className="panel tech-details">
          <summary>Technical details</summary>
          <ul className="data-list" style={{ fontSize: 12, marginTop: 10 }}>
            <li className="data-row">
              <span className="muted">Scheduled end time</span>
              <span className="mono tabular">{formatUtcDate(activeSummary.endTime)}</span>
            </li>
          </ul>
        </details>
      </div>
    </div>
  );
}

export default function SlotPage() {
  return (
    <Suspense fallback={<StubSkeleton count={2} />}>
      <SlotDetailInner />
    </Suspense>
  );
}
