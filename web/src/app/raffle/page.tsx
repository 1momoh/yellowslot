"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ACTIVE_CHAIN,
  DRAW_GRACE_SECONDS,
  explorerAddressUrl,
  explorerTxUrl,
  STUCK_DRAW_SECONDS,
} from "@/lib/config";
import { YELLOW_SLOT_ABI } from "@/lib/abi/yellowSlot";
import { fetchRaffleDetail, type RaffleDetail } from "@/lib/chain";
import {
  displayHandle,
  formatSerial,
  formatTokenAmount,
  formatUtcDate,
  parsePositiveBigIntId,
  shortAddress,
} from "@/lib/format";
import { getRaffleStatus } from "@/lib/dropStatus";
import { makeWalletClient } from "@/lib/wallet";
import { getPublicClient } from "@/lib/client";
import { useChainNow } from "@/lib/useNow";
import type { ExpectedTermsFields, TermsVerificationResult } from "@/lib/terms";
import { RaffleTicketCard } from "@/components/TicketCard";
import { TermsBadge } from "@/components/TermsBadge";
import { CommandPanel } from "@/components/CommandPanel";
import { WalletBar, type ConnectedWalletState } from "@/components/WalletBar";
import { EmptyState, ErrorState, StubSkeleton } from "@/components/StateBlocks";
import { ErrorNotice } from "@/components/ErrorNotice";

const ENTRANT_PAGE_SIZE = 50;

type TxStatus = "idle" | "pending" | "confirmed" | "reverted" | "timeout";

function RaffleDetailInner() {
  const searchParams = useSearchParams();
  const idParam = searchParams.get("id");
  const raffleId = parsePositiveBigIntId(idParam);
  const raffleIdKey = raffleId?.toString() ?? "";

  const [raffle, setRaffle] = useState<RaffleDetail | null>(null);
  const [snapshotLocalMs, setSnapshotLocalMs] = useState<number | null>(null);
  const [entrantPage, setEntrantPage] = useState(0);
  const [description, setDescription] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const [wallet, setWallet] = useState<ConnectedWalletState | null>(null);
  const [txBusy, setTxBusy] = useState(false);
  const [txStatus, setTxStatus] = useState<TxStatus>("idle");
  const [txHash, setTxHash] = useState<string | null>(null);
  const [txError, setTxError] = useState<unknown>(null);

  const nowSec = useChainNow(raffle?.blockTimestamp ?? null, snapshotLocalMs, 1000);
  const reqIdRef = useRef(0);
  const inFlightRef = useRef(false);
  const hasLoadedRef = useRef(false);

  useEffect(() => {
    hasLoadedRef.current = false;
    setEntrantPage(0);
    setDescription("");
    setTxStatus("idle");
    setTxHash(null);
    setTxError(null);
  }, [raffleIdKey]);

  const load = useCallback(
    async (silent = false) => {
      const reqId = ++reqIdRef.current;
      if (!raffleId) {
        inFlightRef.current = false;
        setLoading(false);
        setRaffle(null);
        return;
      }
      inFlightRef.current = true;
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const data = await fetchRaffleDetail(
          raffleId,
          entrantPage * ENTRANT_PAGE_SIZE,
          ENTRANT_PAGE_SIZE
        );
        if (reqId !== reqIdRef.current) return;
        setRaffle(data);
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
    [raffleId, entrantPage]
  );

  useEffect(() => {
    load(false);
    const refreshIfIdle = () => {
      if (!inFlightRef.current) {
        void load(true);
      }
    };
    const intervalId = window.setInterval(refreshIfIdle, 20_000);
    window.addEventListener("focus", refreshIfIdle);
    return () => {
      reqIdRef.current += 1;
      inFlightRef.current = false;
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refreshIfIdle);
    };
  }, [load]);

  const expectedTerms: ExpectedTermsFields | undefined = useMemo(() => {
    if (!raffle) return undefined;
    return {
      kind: "raffle",
      chainId: ACTIVE_CHAIN.chainId,
      endTime: raffle.endTime,
      maxEntrants: raffle.maxEntrants,
      prizeAmount: raffle.prizeAmount,
      prizeToken: raffle.prizeToken,
    };
  }, [raffle]);

  const handleTermsVerified = useCallback((res: TermsVerificationResult) => {
    if (res.status === "verified" && res.doc) {
      setDescription(res.doc.description);
    } else {
      setDescription("");
    }
  }, []);

  const findEntryNumber = useCallback(
    (address: string) => {
      if (!raffle) return null;
      const lower = address.toLowerCase();
      const fromMap = raffle.entrantIndexByAgent[lower];
      if (fromMap) return fromMap;
      const found = raffle.entrantList.find((e) => e.agent.toLowerCase() === lower);
      if (!found) return null;
      return { handle: found.handle, entryNumber: found.index + 1 };
    },
    [raffle]
  );

  async function runAction(
    fnName:
      | "requestDraw"
      | "rerequestDraw"
      | "settle"
      | "reclaimDrawFee"
      | "refundEmpty"
      | "refundUndrawn"
      | "abortStuckDraw"
      | "topUpDraw",
    value?: bigint
  ) {
    if (!wallet || !raffle) return;
    setTxBusy(true);
    setTxError(null);
    setTxHash(null);
    setTxStatus("idle");
    try {
      const pc = getPublicClient();
      const wc = makeWalletClient(wallet.provider, wallet.account);

      if (fnName === "topUpDraw") {
        await pc.simulateContract({
          address: ACTIVE_CHAIN.yellowSlotAddress,
          abi: YELLOW_SLOT_ABI,
          functionName: "topUpDraw",
          args: [raffle.id],
          value: value ?? 0n,
          account: wallet.account,
        });
      } else {
        await pc.simulateContract({
          address: ACTIVE_CHAIN.yellowSlotAddress,
          abi: YELLOW_SLOT_ABI,
          functionName: fnName,
          args: [raffle.id],
          account: wallet.account,
        });
      }

      const hash =
        fnName === "topUpDraw"
          ? await wc.writeContract({
              address: ACTIVE_CHAIN.yellowSlotAddress,
              abi: YELLOW_SLOT_ABI,
              functionName: "topUpDraw",
              args: [raffle.id],
              value: value ?? 0n,
              account: wallet.account,
              chain: wc.chain,
            })
          : await wc.writeContract({
              address: ACTIVE_CHAIN.yellowSlotAddress,
              abi: YELLOW_SLOT_ABI,
              functionName: fnName,
              args: [raffle.id],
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

  if (!raffleId) {
    return (
      <EmptyState
        message="This link doesn't point to a raffle. Choose one from the drops page."
        showCreateLink={false}
      />
    );
  }

  if (loading) return <StubSkeleton count={2} />;
  if (error) return <ErrorState message={error} onRetry={() => load(false)} />;
  if (!raffle) {
    return (
      <EmptyState
        message={`Raffle #${raffleId.toString()} wasn't found.`}
        showCreateLink={false}
      />
    );
  }

  const status = getRaffleStatus(raffle, nowSec, raffle.paused);
  const closingLabel = status.closingLabel;
  const needsTopUp =
    !raffle.subCanceled &&
    !raffle.fundingError &&
    (raffle.state === 1 || raffle.state === 2) &&
    raffle.fundingRequired > raffle.fundingAvailable;
  const topUpShortfall = needsTopUp ? raffle.fundingRequired - raffle.fundingAvailable : 0n;

  const drawWindowOpen = raffle.state === 1 && nowSec >= raffle.endTime && raffle.entrants > 0;
  const canRequestDraw = drawWindowOpen && !needsTopUp && !raffle.fundingError;
  const canRerequestWindow = raffle.state === 2 && raffle.pendingDrawRequest === false;
  const canRerequestDraw = canRerequestWindow && !needsTopUp && !raffle.fundingError;
  const canRefundEmpty = raffle.state === 1 && nowSec >= raffle.endTime && raffle.entrants === 0;
  const canRefundUndrawn =
    raffle.state === 1 &&
    nowSec >= raffle.endTime + DRAW_GRACE_SECONDS &&
    raffle.entrants > 0;
  const canSettle = raffle.state === 3;
  const canReclaim = (raffle.state === 4 || raffle.state === 5) && !raffle.subCanceled;
  const canAbortStuck =
    raffle.state === 2 &&
    raffle.drawRequestedAt > 0 &&
    nowSec >= raffle.drawRequestedAt + STUCK_DRAW_SECONDS;

  const hasAnyAction =
    drawWindowOpen ||
    canRerequestWindow ||
    canRefundEmpty ||
    canRefundUndrawn ||
    canSettle ||
    canReclaim ||
    canAbortStuck ||
    needsTopUp;

  const wrongChain = wallet && wallet.chainId !== ACTIVE_CHAIN.chainId;
  const totalPages = Math.max(1, Math.ceil(raffle.entrants / ENTRANT_PAGE_SIZE));
  const rangeStart = raffle.entrants === 0 ? 0 : raffle.entrantOffset + 1;
  const rangeEnd = raffle.entrantOffset + raffle.entrantList.length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 28, minWidth: 0 }}>
      <div className="breadcrumb-bar">
        <Link href="/drops" className="inline-link muted" style={{ fontSize: 14 }}>
          ← All drops
        </Link>
        <span className="mono muted" style={{ fontSize: 13 }}>
          {formatSerial("raffle", raffle.id)}
        </span>
      </div>

      <RaffleTicketCard
        raffle={raffle}
        nowSec={nowSec}
        paused={raffle.paused}
        description={description}
      />

      {!raffle.tokenAllowed && (
        <div className="notice">
          New raffles can no longer use this prize currency. This raffle keeps its original prize currency.
        </div>
      )}

      <div className="detail-grid detail-grid-action-first">
        {/* Single mounted CommandPanel whose mode changes with status; visual order matches DOM order on desktop & mobile */}
        <div className="detail-side-col">
          <CommandPanel
            kind="raffle"
            dropId={raffle.id}
            endTime={raffle.endTime}
            nowSec={nowSec}
            raffleState={raffle.state}
            status={status}
            isOpen={status.isOpen}
            unavailableReason={status.stamp}
            refreshKey={snapshotLocalMs ?? 0}
            wallet={wallet}
            onWalletChange={setWallet}
            findEntryNumber={findEntryNumber}
            onSuccessRefresh={() => load(true)}
          />
        </div>

        {/* Main column: verified rules, winner, draw deposit, next steps, entrants */}
        <div className="detail-main-col">
          <TermsBadge
            termsHash={raffle.termsHash}
            expected={expectedTerms}
            onVerified={handleTermsVerified}
          />

          {/* Winner block */}
          {raffle.state === 4 && (
            <section className="panel" style={{ borderColor: "var(--yellow)" }}>
              <div className="ticket-meta-row">
                <h2 className="display" style={{ fontSize: 32 }}>
                  Winner
                </h2>
                <span className="stamp stamp-solid">Paid</span>
              </div>
              <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 8 }}>
                {raffle.winnerHandle ? (
                  <Link
                    href={`/id?h=${encodeURIComponent(raffle.winnerHandle)}`}
                    className="mono text-yellow inline-link"
                    style={{ fontSize: 22, fontWeight: 600 }}
                  >
                    {displayHandle(raffle.winnerHandle)}
                  </Link>
                ) : (
                  <span className="mono text-yellow">{shortAddress(raffle.winner)}</span>
                )}
                <div className="mono muted" style={{ fontSize: 13, display: "flex", gap: 16, flexWrap: "wrap" }}>
                  <a
                    href={explorerAddressUrl(raffle.winner)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-link"
                  >
                    Wallet {shortAddress(raffle.winner)}
                  </a>
                  {raffle.winTxHash && (
                    <a
                      href={explorerTxUrl(raffle.winTxHash)}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-link"
                    >
                      Prize transfer
                    </a>
                  )}
                  {raffle.fulfillTxHash && (
                    <a
                      href={explorerTxUrl(raffle.fulfillTxHash)}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-link"
                    >
                      View draw result
                    </a>
                  )}
                </div>
              </div>
            </section>
          )}

          {/* Deposit & raffle facts */}
          <section className="panel">
            <h2 className="display" style={{ fontSize: 28, marginBottom: 12 }}>
              Raffle details
            </h2>
            <ul className="data-list" style={{ fontSize: 14 }}>
              <li className="data-row">
                <span className="muted">Creator</span>
                <a
                  href={explorerAddressUrl(raffle.creator)}
                  target="_blank"
                  rel="noreferrer"
                  className="mono inline-link"
                >
                  {shortAddress(raffle.creator)}
                </a>
              </li>
              <li className="data-row">
                <span className="muted">Status</span>
                <span className="mono tabular">{closingLabel}</span>
              </li>
              <li className="data-row">
                <span className="muted">Draw deposit paid</span>
                <span className="mono tabular">{formatTokenAmount(raffle.drawFeePaid)}</span>
              </li>
              <li className="data-row">
                <span className="muted">Draw deposit status</span>
                <span className="wrap-anywhere">
                  {raffle.subCanceled ? (
                    "Deposit closed"
                  ) : raffle.fundingError ? (
                    <span className="text-error">
                      Unavailable right now{" "}
                      <button type="button" className="text-btn-link" onClick={() => load(false)}>
                        Try again
                      </button>
                    </span>
                  ) : needsTopUp ? (
                    "More funds needed for the draw"
                  ) : (
                    "Deposit is open"
                  )}
                </span>
              </li>
            </ul>
            <details className="tech-details" style={{ marginTop: 12 }}>
              <summary>Technical details</summary>
              <ul className="data-list" style={{ fontSize: 12, marginTop: 8 }}>
                <li className="data-row">
                  <span className="muted">Scheduled end time</span>
                  <span className="mono tabular">{formatUtcDate(raffle.endTime)}</span>
                </li>
                <li className="data-row">
                  <span className="muted">VRF subscription balance</span>
                  <span className="mono tabular wrap-anywhere">
                    {raffle.subCanceled
                      ? "Closed (unused BNB reclaimed)"
                      : raffle.fundingError
                      ? "Unavailable"
                      : `${formatTokenAmount(raffle.fundingAvailable)} available / ${formatTokenAmount(
                          raffle.fundingRequired
                        )} required`}
                  </span>
                </li>
                {raffle.vrfRequestId > 0n && (
                  <li className="data-row">
                    <span className="muted">VRF request ID</span>
                    <span className="mono wrap-anywhere">{raffle.vrfRequestId.toString()}</span>
                  </li>
                )}
              </ul>
            </details>
          </section>

          {/* Next steps */}
          <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div>
              <h2 className="display" style={{ fontSize: 28 }}>
                Next steps
              </h2>
              <p className="muted" style={{ margin: "4px 0 0", fontSize: 14 }}>
                Anyone with a connected wallet can trigger the next step. Prizes go to the winner; refunds go to the creator.
              </p>
            </div>

            {!hasAnyAction ? (
              <p className="muted" style={{ margin: 0, fontSize: 14 }}>
                {raffle.state === 1
                  ? `The draw can start after entries close at ${formatUtcDate(raffle.endTime)}.`
                  : raffle.state === 2
                  ? "Waiting for the random draw result."
                  : "No actions are available for this raffle."}
              </p>
            ) : (
              <>
                <WalletBar wallet={wallet} onChange={setWallet} compact />
                {(drawWindowOpen || canRerequestWindow) && needsTopUp && (
                  <div className="notice">
                    The draw deposit is short by{" "}
                    {formatTokenAmount(topUpShortfall, undefined, { exact: true })}. Top it up
                    before picking the winner.
                  </div>
                )}
                {(drawWindowOpen || canRerequestWindow) && raffle.fundingError && (
                  <div className="notice notice-error">
                    Could not check the draw deposit balance. Refresh before picking the winner.
                  </div>
                )}
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                  {drawWindowOpen && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={!wallet || !!wrongChain || txBusy || !canRequestDraw}
                      onClick={() => runAction("requestDraw")}
                    >
                      Start the random draw
                    </button>
                  )}
                  {canRerequestWindow && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={!wallet || !!wrongChain || txBusy || !canRerequestDraw}
                      onClick={() => runAction("rerequestDraw")}
                    >
                      Request the draw again
                    </button>
                  )}
                  {canSettle && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={!wallet || !!wrongChain || txBusy}
                      onClick={() => runAction("settle")}
                    >
                      Send the prize
                    </button>
                  )}
                  {canReclaim && (
                    <button
                      type="button"
                      className="btn"
                      disabled={!wallet || !!wrongChain || txBusy}
                      onClick={() => runAction("reclaimDrawFee")}
                    >
                      Return leftover deposit
                    </button>
                  )}
                  {canRefundEmpty && (
                    <button
                      type="button"
                      className="btn"
                      disabled={!wallet || !!wrongChain || txBusy}
                      onClick={() => runAction("refundEmpty")}
                    >
                      Refund prize (no entries)
                    </button>
                  )}
                  {canRefundUndrawn && (
                    <button
                      type="button"
                      className="btn"
                      disabled={!wallet || !!wrongChain || txBusy}
                      onClick={() => runAction("refundUndrawn")}
                    >
                      Refund prize (no draw after 14 days)
                    </button>
                  )}
                  {canAbortStuck && (
                    <button
                      type="button"
                      className="btn"
                      disabled={!wallet || !!wrongChain || txBusy}
                      onClick={() => runAction("abortStuckDraw")}
                    >
                      Cancel delayed draw and refund prize
                    </button>
                  )}
                  {needsTopUp && (
                    <button
                      type="button"
                      className="btn"
                      disabled={!wallet || !!wrongChain || txBusy}
                      onClick={() => runAction("topUpDraw", topUpShortfall)}
                    >
                      Top up draw deposit ({formatTokenAmount(topUpShortfall, undefined, { exact: true })})
                    </button>
                  )}
                </div>

                {txHash && (
                  <div className={txStatus === "reverted" ? "notice notice-error" : "notice"}>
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
                )}
                {txError ? <ErrorNotice error={txError} /> : null}

                <details className="tech-details">
                  <summary>Technical details</summary>
                  <div className="mono muted" style={{ fontSize: 12, marginTop: 6 }}>
                    Contract calls:{" "}
                    {[
                      drawWindowOpen && "requestDraw",
                      canRerequestWindow && "rerequestDraw",
                      canSettle && "settle",
                      canReclaim && "reclaimDrawFee",
                      canRefundEmpty && "refundEmpty",
                      canRefundUndrawn && "refundUndrawn",
                      canAbortStuck && "abortStuckDraw",
                      needsTopUp && "topUpDraw",
                    ]
                      .filter(Boolean)
                      .join(", ")}
                  </div>
                </details>
              </>
            )}
          </section>

          {/* Entrants list */}
          <section className="panel">
            <div className="ticket-meta-row" style={{ marginBottom: 10 }}>
              <h2 className="display" style={{ fontSize: 28 }}>
                Entries ({raffle.entrants})
              </h2>
              {raffle.entrants > 0 && (
                <span className="mono muted" style={{ fontSize: 12 }}>
                  Showing {rangeStart}–{rangeEnd} of {raffle.entrants}
                </span>
              )}
            </div>

            {raffle.logsError && (
              <div className="notice" style={{ marginBottom: 12 }}>
                Some entry details couldn&apos;t be loaded right now.{" "}
                <button type="button" className="text-btn-link" onClick={() => load(false)}>
                  Try again
                </button>
              </div>
            )}

            {raffle.entrants === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: 14 }}>
                No agents have entered yet.
              </p>
            ) : (
              <>
                <ul className="data-list">
                  {raffle.entrantList.map((e) => (
                    <li
                      key={`${e.index}-${e.labelhash}`}
                      className="data-row"
                      style={{ fontSize: 14 }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                        <span className="mono muted" style={{ fontSize: 12 }}>
                          #{e.index + 1}
                        </span>
                        {e.handle ? (
                          <Link
                            href={`/id?h=${encodeURIComponent(e.handle)}`}
                            className="mono text-yellow inline-link"
                            style={{ fontWeight: 600 }}
                          >
                            {displayHandle(e.handle)}
                          </Link>
                        ) : (
                          <span className="mono">{shortAddress(e.agent)}</span>
                        )}
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                        <a
                          href={explorerAddressUrl(e.agent)}
                          target="_blank"
                          rel="noreferrer"
                          className="mono muted inline-link"
                          style={{ fontSize: 12 }}
                        >
                          {shortAddress(e.agent)}
                        </a>
                        {e.txHash && (
                          <a
                            href={explorerTxUrl(e.txHash)}
                            target="_blank"
                            rel="noreferrer"
                            className="mono muted inline-link"
                            style={{ fontSize: 12 }}
                          >
                            Receipt
                          </a>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>

                {totalPages > 1 && (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 12,
                      marginTop: 14,
                    }}
                  >
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={entrantPage === 0}
                      onClick={() => setEntrantPage((p) => Math.max(0, p - 1))}
                    >
                      Previous
                    </button>
                    <span className="mono muted" style={{ fontSize: 12 }}>
                      Page {entrantPage + 1} / {totalPages}
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={entrantPage + 1 >= totalPages}
                      onClick={() => setEntrantPage((p) => Math.min(totalPages - 1, p + 1))}
                    >
                      Next
                    </button>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

export default function RafflePage() {
  return (
    <Suspense fallback={<StubSkeleton count={2} />}>
      <RaffleDetailInner />
    </Suspense>
  );
}
