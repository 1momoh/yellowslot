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
import {
  fetchRaffleDetail,
  getRaffleAvailability,
  type RaffleDetail,
} from "@/lib/chain";
import {
  displayHandle,
  formatSerial,
  formatTokenAmount,
  formatUtcDate,
  parsePositiveBigIntId,
  shortAddress,
} from "@/lib/format";
import { makeWalletClient } from "@/lib/wallet";
import { getPublicClient } from "@/lib/client";
import { useChainNow } from "@/lib/useNow";
import type { ExpectedTermsFields, TermsVerificationResult } from "@/lib/terms";
import { RaffleStub } from "@/components/TicketStub";
import { TermsBadge } from "@/components/TermsBadge";
import { BawPanel } from "@/components/BawPanel";
import { WalletBar, type ConnectedWalletState } from "@/components/WalletBar";
import { EmptyState, ErrorState, StubSkeleton } from "@/components/StateBlocks";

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
  const [error, setError] = useState<string | null>(null);

  const [wallet, setWallet] = useState<ConnectedWalletState | null>(null);
  const [txBusy, setTxBusy] = useState(false);
  const [txStatus, setTxStatus] = useState<TxStatus>("idle");
  const [txHash, setTxHash] = useState<string | null>(null);
  const [txError, setTxError] = useState<string | null>(null);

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
          setError(err instanceof Error ? err.message : String(err));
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

  async function runAction(
    fnName:
      | "requestDraw"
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
          setTxError("Transaction was mined but reverted on-chain.");
        } else {
          setTxStatus("confirmed");
          await load(true);
        }
      } catch (waitErr) {
        const name = (waitErr as { name?: string })?.name ?? "";
        if (name.includes("Timeout")) {
          setTxStatus("timeout");
        } else {
          setTxError(waitErr instanceof Error ? waitErr.message : String(waitErr));
        }
      }
    } catch (err) {
      setTxError(err instanceof Error ? err.message : String(err));
    } finally {
      setTxBusy(false);
    }
  }

  if (!raffleId) {
    return (
      <EmptyState
        message="Missing or invalid raffle ID. Choose a raffle from the drops rack."
        showCreateLink={false}
      />
    );
  }

  if (loading) return <StubSkeleton count={2} />;
  if (error) return <ErrorState message={error} onRetry={() => load(false)} />;
  if (!raffle) {
    return (
      <EmptyState
        message={`Raffle #${raffleId.toString()} does not exist on this contract.`}
        showCreateLink={false}
      />
    );
  }

  const availability = getRaffleAvailability(raffle, nowSec, raffle.paused);
  const needsTopUp =
    !raffle.subCanceled &&
    !raffle.fundingError &&
    (raffle.state === 1 || raffle.state === 2) &&
    raffle.fundingRequired > raffle.fundingAvailable;
  const topUpShortfall = needsTopUp ? raffle.fundingRequired - raffle.fundingAvailable : 0n;

  const drawWindowOpen = raffle.state === 1 && nowSec >= raffle.endTime && raffle.entrants > 0;
  const canRequestDraw = drawWindowOpen && !needsTopUp && !raffle.fundingError;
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
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <Link href="/drops" className="inline-link muted" style={{ fontSize: 14 }}>
          Back to drops
        </Link>
        <span className="mono muted" style={{ fontSize: 13 }}>
          {formatSerial("raffle", raffle.id)}
        </span>
      </div>

      <RaffleStub
        raffle={raffle}
        nowSec={nowSec}
        paused={raffle.paused}
        description={description}
      />

      {!raffle.tokenAllowed && (
        <div className="notice">
          Note: this prize token has been delisted for new drops. Entries remain open and the
          escrowed prize is unaffected.
        </div>
      )}

      <div className="detail-grid">
        {/* Left column: verified terms, winner, VRF deposit, entrants */}
        <div style={{ display: "flex", flexDirection: "column", gap: 20, minWidth: 0 }}>
          <TermsBadge
            termsHash={raffle.termsHash}
            expected={expectedTerms}
            onVerified={handleTermsVerified}
          />

          {/* Winner block */}
          {raffle.state === 4 && (
            <section className="panel" style={{ borderColor: "var(--yellow)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
                <h2 className="display" style={{ fontSize: 32 }}>
                  Winner
                </h2>
                <span className="stamp stamp-solid">Settled</span>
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
                      Settlement tx
                    </a>
                  )}
                  {raffle.fulfillTxHash && (
                    <a
                      href={explorerTxUrl(raffle.fulfillTxHash)}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-link"
                    >
                      VRF fulfillment tx
                    </a>
                  )}
                </div>
              </div>
            </section>
          )}

          {/* Deposit & contract facts */}
          <section className="panel">
            <h2 className="display" style={{ fontSize: 28, marginBottom: 12 }}>
              Raffle details and VRF deposit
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
                <span className="muted">Entry closes</span>
                <span className="mono tabular">{formatUtcDate(raffle.endTime)}</span>
              </li>
              <li className="data-row">
                <span className="muted">Creator VRF deposit paid</span>
                <span className="mono tabular">{formatTokenAmount(raffle.drawFeePaid)}</span>
              </li>
              <li className="data-row">
                <span className="muted">VRF subscription status</span>
                <span className="mono tabular wrap-anywhere">
                  {raffle.subCanceled ? (
                    "Closed (unused BNB reclaimed)"
                  ) : raffle.fundingError ? (
                    <span className="text-error">
                      Unavailable (RPC error){" "}
                      <button
                        type="button"
                        className="inline-link"
                        style={{ background: "none", border: "none", color: "var(--yellow)", cursor: "pointer", padding: 0 }}
                        onClick={() => load(false)}
                      >
                        Retry
                      </button>
                    </span>
                  ) : (
                    `${formatTokenAmount(raffle.fundingAvailable)} available / ${formatTokenAmount(
                      raffle.fundingRequired
                    )} required`
                  )}
                </span>
              </li>
              {raffle.vrfRequestId > 0n && (
                <li className="data-row">
                  <span className="muted">VRF request ID</span>
                  <span className="mono wrap-anywhere" style={{ fontSize: 12 }}>
                    {raffle.vrfRequestId.toString()}
                  </span>
                </li>
              )}
            </ul>
          </section>

          {/* Permissionless actions */}
          <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div>
              <h2 className="display" style={{ fontSize: 28 }}>
                Permissionless actions
              </h2>
              <p className="muted" style={{ margin: "4px 0 0", fontSize: 14 }}>
                Anyone with a browser wallet can advance a raffle once its on-chain condition is met.
              </p>
            </div>

            {!hasAnyAction ? (
              <p className="muted" style={{ margin: 0, fontSize: 14 }}>
                {raffle.state === 1
                  ? `No actions eligible yet. Draw opens at ${formatUtcDate(raffle.endTime)}.`
                  : raffle.state === 2
                  ? "Waiting for Chainlink VRF v2.5 fulfillment."
                  : "All lifecycle steps for this raffle are complete."}
              </p>
            ) : (
              <>
                <WalletBar wallet={wallet} onChange={setWallet} compact />
                {drawWindowOpen && needsTopUp && (
                  <div className="notice">
                    VRF subscription is short by {formatTokenAmount(topUpShortfall, undefined, { exact: true })}.
                    Top up VRF funding before requesting the draw.
                  </div>
                )}
                {drawWindowOpen && raffle.fundingError && (
                  <div className="notice notice-error">
                    Could not verify VRF funding balance. Refresh before requesting the draw.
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
                      Request draw (VRF)
                    </button>
                  )}
                  {canSettle && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={!wallet || !!wrongChain || txBusy}
                      onClick={() => runAction("settle")}
                    >
                      Settle and push prize
                    </button>
                  )}
                  {canReclaim && (
                    <button
                      type="button"
                      className="btn"
                      disabled={!wallet || !!wrongChain || txBusy}
                      onClick={() => runAction("reclaimDrawFee")}
                    >
                      Reclaim unused VRF deposit
                    </button>
                  )}
                  {canRefundEmpty && (
                    <button
                      type="button"
                      className="btn"
                      disabled={!wallet || !!wrongChain || txBusy}
                      onClick={() => runAction("refundEmpty")}
                    >
                      Refund empty raffle
                    </button>
                  )}
                  {canRefundUndrawn && (
                    <button
                      type="button"
                      className="btn"
                      disabled={!wallet || !!wrongChain || txBusy}
                      onClick={() => runAction("refundUndrawn")}
                    >
                      Refund undrawn (14d grace elapsed)
                    </button>
                  )}
                  {canAbortStuck && (
                    <button
                      type="button"
                      className="btn"
                      disabled={!wallet || !!wrongChain || txBusy}
                      onClick={() => runAction("abortStuckDraw")}
                    >
                      Abort stuck draw (30d elapsed)
                    </button>
                  )}
                  {needsTopUp && (
                    <button
                      type="button"
                      className="btn"
                      disabled={!wallet || !!wrongChain || txBusy}
                      onClick={() => runAction("topUpDraw", topUpShortfall)}
                    >
                      Top up VRF ({formatTokenAmount(topUpShortfall, undefined, { exact: true })})
                    </button>
                  )}
                </div>

                {txHash && (
                  <div className={txStatus === "reverted" ? "notice notice-error" : "notice"}>
                    {txStatus === "pending" && "Transaction pending confirmation: "}
                    {txStatus === "confirmed" && "Transaction confirmed: "}
                    {txStatus === "reverted" && "Transaction reverted on-chain: "}
                    {txStatus === "timeout" && "Still pending (timed out waiting for receipt): "}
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
                {txError && <div className="notice notice-error">{txError}</div>}
              </>
            )}
          </section>

          {/* Entrants list */}
          <section className="panel">
            <div
              style={{
                display: "flex",
                alignItems: "baseline",
                justifyContent: "space-between",
                gap: 12,
                flexWrap: "wrap",
                marginBottom: 10,
              }}
            >
              <h2 className="display" style={{ fontSize: 28 }}>
                Entrants ({raffle.entrants})
              </h2>
              {raffle.entrants > 0 && (
                <span className="mono muted" style={{ fontSize: 12 }}>
                  Showing {rangeStart}–{rangeEnd} of {raffle.entrants}
                </span>
              )}
            </div>

            {raffle.logsError && (
              <div className="notice" style={{ marginBottom: 12 }}>
                Some event logs could not be loaded from RPC; transaction links may be incomplete.{" "}
                <button
                  type="button"
                  className="inline-link"
                  style={{ background: "none", border: "none", color: "var(--yellow)", cursor: "pointer", padding: 0 }}
                  onClick={() => load(false)}
                >
                  Retry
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
                            Tx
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

        {/* Right column: Enter with your agent */}
        <BawPanel
          kind="raffle"
          dropId={raffle.id}
          isOpen={availability.isOpen}
          unavailableReason={availability.reason}
        />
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
