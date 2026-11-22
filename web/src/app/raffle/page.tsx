"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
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
import { fetchRaffleDetail, isRaffleOpenNow, type RaffleDetail } from "@/lib/chain";
import {
  displayHandle,
  formatSerial,
  formatTokenAmount,
  formatUtcDate,
  shortAddress,
} from "@/lib/format";
import { makeWalletClient } from "@/lib/wallet";
import { getPublicClient } from "@/lib/client";
import { useNow } from "@/lib/useNow";
import { RaffleStub } from "@/components/TicketStub";
import { TermsBadge } from "@/components/TermsBadge";
import { BawPanel } from "@/components/BawPanel";
import { WalletBar, type ConnectedWalletState } from "@/components/WalletBar";
import { EmptyState, ErrorState, StubSkeleton } from "@/components/StateBlocks";

function RaffleDetailInner() {
  const searchParams = useSearchParams();
  const idParam = searchParams.get("id");
  const raffleId = idParam ? Number(idParam) : NaN;

  const nowSec = useNow(1000);
  const [raffle, setRaffle] = useState<RaffleDetail | null>(null);
  const [description, setDescription] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [wallet, setWallet] = useState<ConnectedWalletState | null>(null);
  const [txBusy, setTxBusy] = useState(false);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [txError, setTxError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!Number.isInteger(raffleId) || raffleId <= 0) {
      setLoading(false);
      setRaffle(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await fetchRaffleDetail(raffleId);
      setRaffle(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [raffleId]);

  useEffect(() => {
    load();
  }, [load]);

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
    try {
      const wc = makeWalletClient(wallet.provider, wallet.account);
      const hash =
        fnName === "topUpDraw"
          ? await wc.writeContract({
              address: ACTIVE_CHAIN.yellowSlotAddress,
              abi: YELLOW_SLOT_ABI,
              functionName: "topUpDraw",
              args: [BigInt(raffle.id)],
              value: value ?? 0n,
              account: wallet.account,
              chain: wc.chain,
            })
          : await wc.writeContract({
              address: ACTIVE_CHAIN.yellowSlotAddress,
              abi: YELLOW_SLOT_ABI,
              functionName: fnName,
              args: [BigInt(raffle.id)],
              account: wallet.account,
              chain: wc.chain,
            });
      setTxHash(hash);
      const pc = getPublicClient();
      await pc.waitForTransactionReceipt({ hash });
      await load();
    } catch (err) {
      setTxError(err instanceof Error ? err.message : String(err));
    } finally {
      setTxBusy(false);
    }
  }

  if (!Number.isInteger(raffleId) || raffleId <= 0) {
    return (
      <EmptyState message="Missing or invalid raffle ID. Choose a raffle from the drops rack." showCreateLink={false} />
    );
  }

  if (loading) return <StubSkeleton count={2} />;
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!raffle) {
    return (
      <EmptyState message={`Raffle #${raffleId} does not exist on this contract.`} showCreateLink={false} />
    );
  }

  const openNow = isRaffleOpenNow(raffle, nowSec);
  const canRequestDraw = raffle.state === 1 && nowSec >= raffle.endTime && raffle.entrants > 0;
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
  const needsTopUp =
    (raffle.state === 1 || raffle.state === 2) &&
    raffle.fundingRequired > raffle.fundingAvailable;
  const topUpShortfall = needsTopUp ? raffle.fundingRequired - raffle.fundingAvailable : 0n;

  const hasAnyAction =
    canRequestDraw ||
    canRefundEmpty ||
    canRefundUndrawn ||
    canSettle ||
    canReclaim ||
    canAbortStuck ||
    needsTopUp;

  const wrongChain = wallet && wallet.chainId !== ACTIVE_CHAIN.chainId;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <Link href="/drops" className="inline-link muted" style={{ fontSize: 14 }}>
          Back to drops
        </Link>
        <span className="mono muted" style={{ fontSize: 13 }}>
          {formatSerial("raffle", raffle.id)}
        </span>
      </div>

      <RaffleStub raffle={raffle} nowSec={nowSec} description={description} />

      <div className="detail-grid">
        {/* Left column: verified terms, winner, VRF deposit, entrants */}
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          <TermsBadge
            termsHash={raffle.termsHash}
            onVerified={(res) => {
              if (res.status === "verified" && res.doc) setDescription(res.doc.description);
            }}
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
                <span className="mono tabular">
                  {raffle.subCanceled
                    ? "Closed (unused BNB reclaimed)"
                    : `${formatTokenAmount(raffle.fundingAvailable)} available / ${formatTokenAmount(
                        raffle.fundingRequired
                      )} required`}
                </span>
              </li>
              {raffle.vrfRequestId > 0n && (
                <li className="data-row">
                  <span className="muted">VRF request ID</span>
                  <span className="mono" style={{ fontSize: 12, wordBreak: "break-all" }}>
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
                <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                  {canRequestDraw && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={!wallet || !!wrongChain || txBusy}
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
                      Top up VRF ({formatTokenAmount(topUpShortfall)})
                    </button>
                  )}
                </div>
                {txHash && (
                  <div className="notice">
                    Transaction sent:{" "}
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
            <h2 className="display" style={{ fontSize: 28, marginBottom: 10 }}>
              Entrants ({raffle.entrants})
            </h2>
            {raffle.entrantList.length === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: 14 }}>
                No agents have entered yet.
              </p>
            ) : (
              <ul className="data-list">
                {raffle.entrantList.map((e) => (
                  <li key={`${e.index}-${e.labelhash}`} className="data-row" style={{ fontSize: 14 }}>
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
            )}
          </section>
        </div>

        {/* Right column: Enter with your agent */}
        <BawPanel kind="raffle" dropId={raffle.id} isOpen={openNow && !raffle.paused} />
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
