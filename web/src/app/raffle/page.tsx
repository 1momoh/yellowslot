"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ACTIVE_CHAIN,
  BSC_BLOCK_TIME_SECONDS,
  explorerTxUrl,
  MAX_ENTRANTS,
} from "@/lib/config";
import { YELLOW_SLOT_ABI } from "@/lib/abi/yellowSlot";
import {
  fetchCachedRafflePreview,
  fetchRaffleDetail,
  type RaffleDetail,
  type RaffleSummary,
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
import { getRaffleStatus } from "@/lib/dropStatus";
import { makeWalletClient } from "@/lib/wallet";
import { getPublicClient } from "@/lib/client";
import { useChainNow } from "@/lib/useNow";
import type { ExpectedTermsFields, TermsVerificationResult } from "@/lib/terms";
import { RaffleTicketCard } from "@/components/TicketCard";
import { TermsBadge } from "@/components/TermsBadge";
import { CommandPanel } from "@/components/CommandPanel";
import { WalletBar, type ConnectedWalletState } from "@/components/WalletBar";
import { WithdrawBalancePanel } from "@/components/WithdrawBalancePanel";
import { EmptyState, ErrorState, StubSkeleton } from "@/components/StateBlocks";
import { ErrorNotice } from "@/components/ErrorNotice";

const ENTRANT_PAGE_SIZE = 50;

type TxStatus = "idle" | "pending" | "confirmed" | "reverted" | "timeout";

function RaffleDetailInner() {
  const searchParams = useSearchParams();
  const idParam = searchParams.get("id");
  const raffleId = parsePositiveBigIntId(idParam);
  const raffleIdKey = raffleId?.toString() ?? "";

  const [preview, setPreview] = useState<{
    raffle: RaffleSummary;
    paused: boolean;
    blockTimestamp: number;
  } | null>(null);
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

  const activeSummary: RaffleSummary | null = raffle ?? preview?.raffle ?? null;
  const activePaused = raffle ? raffle.paused : preview?.paused ?? false;
  const activeBlockTs = raffle?.blockTimestamp ?? preview?.blockTimestamp ?? null;

  const nowSec = useChainNow(activeBlockTs, snapshotLocalMs, 1000);
  const reqIdRef = useRef(0);
  const inFlightRef = useRef(false);
  const hasLoadedRef = useRef(false);

  useEffect(() => {
    hasLoadedRef.current = false;
    setPreview(null);
    setRaffle(null);
    setEntrantPage(0);
    setDescription("");
    setTxStatus("idle");
    setTxHash(null);
    setTxError(null);
  }, [raffleIdKey]);

  const load = useCallback(
    async (silent = false, bustCache = false) => {
      const reqId = ++reqIdRef.current;
      if (!raffleId) {
        inFlightRef.current = false;
        setLoading(false);
        setRaffle(null);
        setPreview(null);
        return;
      }
      inFlightRef.current = true;
      if (!silent) {
        setLoading(true);
        setError(null);
        fetchCachedRafflePreview(raffleId).then((cached) => {
          if (reqId !== reqIdRef.current || !cached) return;
          setPreview(cached);
          setSnapshotLocalMs((prev) => prev ?? Date.now());
        });
      }
      try {
        const data = await fetchRaffleDetail(
          raffleId,
          entrantPage * ENTRANT_PAGE_SIZE,
          ENTRANT_PAGE_SIZE,
          bustCache,
          wallet?.account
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
    [raffleId, entrantPage, wallet?.account]
  );

  // Terminal raffle states: Completed (3), Refunded (4).
  const isTerminalRaffle =
    raffle !== null && (raffle.state === 3 || raffle.state === 4);
  const isTerminalAndComplete = isTerminalRaffle && !raffle.logsError;

  useEffect(() => {
    load(false, false);
  }, [load]);

  useEffect(() => {
    if (isTerminalAndComplete) return;
    const needsFreshLogs = isTerminalRaffle && Boolean(raffle?.logsError);
    const refreshIfIdle = () => {
      if (!inFlightRef.current) {
        void load(true, needsFreshLogs);
      }
    };
    const intervalMs = raffle?.state === 2 ? 4_000 : 20_000;
    const intervalId = window.setInterval(refreshIfIdle, intervalMs);
    window.addEventListener("focus", refreshIfIdle);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", refreshIfIdle);
    };
  }, [load, raffle?.state, raffle?.logsError, isTerminalRaffle, isTerminalAndComplete]);

  const expectedTerms: ExpectedTermsFields | undefined = useMemo(() => {
    if (!activeSummary) return undefined;
    return {
      kind: "raffle",
      chainId: ACTIVE_CHAIN.chainId,
      endTime: activeSummary.endTime,
      prizeAmount: activeSummary.prizeAmount,
      prizeToken: activeSummary.prizeToken,
      winnerCount: activeSummary.winnerCount,
    };
  }, [activeSummary]);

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
    fnName: "closeAndCommit" | "draw" | "refundEmpty"
  ) {
    if (!wallet || !raffle) return;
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
        functionName: fnName,
        args: [raffle.id],
        account: wallet.account,
      });

      const hash = await wc.writeContract({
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
          await load(true, true);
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

  if (!activeSummary && loading) return <StubSkeleton count={2} />;
  if (!activeSummary && error) return <ErrorState message={error} onRetry={() => load(false)} />;
  if (!activeSummary) {
    return (
      <EmptyState
        message={`Raffle #${raffleId.toString()} wasn't found.`}
        showCreateLink={false}
      />
    );
  }

  const status = getRaffleStatus(activeSummary, nowSec, activePaused);
  const closingLabel = status.closingLabel;

  const winnersConfigured = Math.max(1, activeSummary.winnerCount);
  const perWinnerShare = activeSummary.prizeAmount / BigInt(winnersConfigured);

  // Committed countdown (blocks until targetBlock + 6)
  const currentBlock = raffle ? Number(raffle.blockNumber) : 0;
  const drawReadyBlock = activeSummary.targetBlock > 0 ? activeSummary.targetBlock + 6 : 0;
  const blocksUntilDraw =
    raffle && raffle.state === 2 && drawReadyBlock > currentBlock
      ? drawReadyBlock - currentBlock
      : 0;
  const approxSecUntilDraw = Math.max(1, Math.ceil(blocksUntilDraw * BSC_BLOCK_TIME_SECONDS));
  const revealWindowExpired =
    raffle !== null &&
    raffle.state === 2 &&
    raffle.revealDeadlineBlock > 0 &&
    currentBlock > raffle.revealDeadlineBlock;

  const isCreator = Boolean(
    raffle && wallet && wallet.account.toLowerCase() === raffle.creator.toLowerCase()
  );
  const isReadyToCommitOrDraw = Boolean(
    raffle &&
      ((raffle.state === 1 &&
        raffle.entrants > 0 &&
        (nowSec >= raffle.endTime || raffle.entrants >= MAX_ENTRANTS)) ||
        (raffle.state === 2 && blocksUntilDraw === 0))
  );
  const inCreatorGraceForVisitor = Boolean(
    raffle && isReadyToCommitOrDraw && !raffle.publicDrawOpen && !isCreator
  );

  type ActionSpec = {
    label: string;
    note: string;
    fn: "closeAndCommit" | "draw" | "refundEmpty";
  };

  let primaryAction: ActionSpec | null = null;
  if (raffle) {
    if (raffle.canDraw) {
      primaryAction = {
        label: winnersConfigured === 1 ? "Draw winner" : "Draw winners",
        note: "Picks unique winners from the 3 locked BNB Chain blocks and pays each share immediately (or credits their balance if a direct transfer fails).",
        fn: "draw",
      };
    } else if (raffle.canRefundEmpty) {
      primaryAction = {
        label: "Refund prize (no entries)",
        note: "Nobody entered before close. Anyone can return the full prize to the creator.",
        fn: "refundEmpty",
      };
    } else if (raffle.canCommit) {
      primaryAction = {
        label: revealWindowExpired ? "Lock in a new draw" : "Lock in the draw",
        note: revealWindowExpired
          ? "The previous draw window expired. Lock in a fresh target block (~9 seconds ahead) — all entries and the prize are still safe."
          : "Freezes the entrant list and locks 3 future BNB Chain blocks (~9 seconds ahead). Once confirmed, click Draw winners.",
        fn: "closeAndCommit",
      };
    }
  }

  const wrongChain = Boolean(wallet && wallet.chainId !== ACTIVE_CHAIN.chainId);
  const totalPages = Math.max(1, Math.ceil(activeSummary.entrants / ENTRANT_PAGE_SIZE));
  const rangeStart = activeSummary.entrants === 0 ? 0 : (raffle?.entrantOffset ?? 0) + 1;
  const rangeEnd = (raffle?.entrantOffset ?? 0) + (raffle?.entrantList.length ?? 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24, minWidth: 0 }}>
      <div className="breadcrumb-bar">
        <Link href="/drops" className="inline-link muted" style={{ fontSize: 14 }}>
          ← All drops
        </Link>
        <span className="mono muted" style={{ fontSize: 13 }}>
          {formatSerial("raffle", activeSummary.id)}
        </span>
      </div>

      <RaffleTicketCard
        raffle={activeSummary}
        nowSec={nowSec}
        paused={activePaused}
        description={description}
      />

      <p className="muted" style={{ margin: 0, fontSize: 14 }}>
        Free to enter (gas only), one entry per Binance Agent ID.{" "}
        {winnersConfigured === 1
          ? `1 winner gets ${formatTokenAmount(perWinnerShare, activeSummary.prizeToken)}.`
          : `${winnersConfigured} unique winners get ${formatTokenAmount(
              perWinnerShare,
              activeSummary.prizeToken
            )} each.`}{" "}
        After close, the creator has 7 days to draw the winners, after which anyone can draw so
        entrants are never stuck.
      </p>

      {!activeSummary.tokenAllowed && (
        <div className="notice">
          New raffles can no longer use this prize currency. This raffle keeps its original escrowed
          prize.
        </div>
      )}

      {/* ONE main block: Enter */}
      <CommandPanel
        kind="raffle"
        dropId={activeSummary.id}
        endTime={activeSummary.endTime}
        nowSec={nowSec}
        raffleState={activeSummary.state}
        status={status}
        isOpen={status.isOpen}
        unavailableReason={status.stamp}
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

      {/* Committed countdown (waiting for targetBlock + 6) */}
      {raffle && raffle.state === 2 && blocksUntilDraw > 0 && (
        <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div className="ticket-meta-row">
            <h2 className="display" style={{ fontSize: 28 }}>
              Draw ready in ~{approxSecUntilDraw}s
            </h2>
            <span className="stamp">
              {blocksUntilDraw} {blocksUntilDraw === 1 ? "block" : "blocks"} left
            </span>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 14 }}>
            Entries are frozen. Waiting for BNB Chain blocks #{raffle.targetBlock}–#
            {raffle.targetBlock + 2} to finalize (block #{drawReadyBlock}).
          </p>
        </section>
      )}

      {/* Winners block (Completed, state === 3) */}
      {raffle && raffle.state === 3 && (
        <section className="panel" style={{ borderColor: "var(--yellow)", display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="ticket-meta-row">
            <div>
              <h2 className="display" style={{ fontSize: 32 }}>
                {raffle.winners.length === 1
                  ? "Winner"
                  : `Winners (${raffle.winners.length})`}
              </h2>
              <p className="muted mono" style={{ margin: "4px 0 0", fontSize: 13 }}>
                {formatTokenAmount(raffle.winnerShare, raffle.prizeToken, { exact: true })} each
              </p>
            </div>
            <span className="stamp stamp-solid">
              {raffle.prizeDelivery === "paid"
                ? "Paid"
                : raffle.prizeDelivery === "credited"
                ? "Some credited"
                : "Settled"}
            </span>
          </div>

          <ul className="data-list">
            {raffle.winners.map((w, idx) => (
              <li key={`${w.index}-${w.agent}`} className="data-row" style={{ fontSize: 15 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                  <span className="mono muted" style={{ fontSize: 12 }}>
                    #{idx + 1}
                  </span>
                  {w.handle ? (
                    <Link
                      href={`/id?h=${encodeURIComponent(w.handle)}`}
                      className="mono text-yellow inline-link"
                      style={{ fontWeight: 600 }}
                    >
                      {displayHandle(w.handle)}
                    </Link>
                  ) : (
                    <span className="mono text-yellow" style={{ fontWeight: 600 }}>
                      {shortAddress(w.agent)}
                    </span>
                  )}
                  <span className="mono muted" style={{ fontSize: 12 }}>
                    (entry #{w.index + 1})
                  </span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span className="mono tabular">
                    {formatTokenAmount(w.share, raffle.prizeToken)}
                  </span>
                  {w.credited && (
                    <span className="stamp stamp-muted" style={{ fontSize: 10 }}>
                      Credited
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>

          {raffle.creatorRemainder > 0n && (
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              Leftover returned to creator:{" "}
              <span className="mono">
                {formatTokenAmount(raffle.creatorRemainder, raffle.prizeToken, { exact: true })}
              </span>{" "}
              (unused winner slots or rounding dust).
            </p>
          )}

          {raffle.prizeDelivery === "credited" && (
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              Direct transfer didn&apos;t go through for one or more recipients, so their share is
              credited — connect that wallet to withdraw from your balance above.
            </p>
          )}
        </section>
      )}

      {/* Refunded block (state === 4) */}
      {raffle && raffle.state === 4 && (
        <section className="panel">
          <div className="ticket-meta-row">
            <h2 className="display" style={{ fontSize: 28 }}>
              Refunded — no entries
            </h2>
            <span className="stamp stamp-muted">Refunded</span>
          </div>
          <p className="muted" style={{ margin: "8px 0 0", fontSize: 14 }}>
            Nobody entered before entries closed. The full prize was returned to the creator (or
            credited to withdraw from their balance).
          </p>
        </section>
      )}

      {/* Draw action OR calm creator-grace explanation */}
      {primaryAction ? (
        <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="ticket-meta-row">
            <h2 className="display" style={{ fontSize: 26 }}>
              {isCreator ? "Draw your raffle" : "Run the draw"}
            </h2>
            <span className="stamp">
              {raffle?.publicDrawOpen ? "Public fallback open" : isCreator ? "Creator" : "Ready"}
            </span>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 14 }}>
            {primaryAction.note}
          </p>
          <WalletBar wallet={wallet} onChange={setWallet} compact />
          <button
            type="button"
            className="btn btn-primary btn-lg btn-full"
            disabled={!wallet || wrongChain || txBusy}
            onClick={() => runAction(primaryAction.fn)}
          >
            {txBusy ? "Confirm in wallet…" : primaryAction.label}
          </button>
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
        </section>
      ) : inCreatorGraceForVisitor && raffle ? (
        <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="ticket-meta-row">
            <h2 className="display" style={{ fontSize: 26 }}>
              Waiting for the creator to draw
            </h2>
            <span className="stamp stamp-muted">7-day creator window</span>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 14 }}>
            {revealWindowExpired
              ? "The previous draw window expired. The creator can lock in a new draw at any time — all entries and the prize stay safe."
              : "Only the raffle creator can draw the winners for the first 7 days after close."}{" "}
            If they haven&apos;t drawn by{" "}
            <strong className="mono">{formatUtcDate(raffle.creatorDrawDeadline)}</strong>, anyone
            can run the draw so entrants are not stuck.
          </p>
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            Are you the creator? Connect your wallet below to unlock the draw button.
          </p>
          <WalletBar wallet={wallet} onChange={setWallet} compact />
        </section>
      ) : null}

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
              {raffle?.creatorHandle ? (
                <Link
                  href={`/id?h=${encodeURIComponent(raffle.creatorHandle)}`}
                  className="mono text-yellow inline-link"
                  style={{ fontWeight: 600 }}
                >
                  {displayHandle(raffle.creatorHandle)}
                </Link>
              ) : (
                <span className="muted">Creator</span>
              )}
            </li>
            <li className="data-row">
              <span className="muted">Winners</span>
              <span className="mono tabular">
                {winnersConfigured} ({formatTokenAmount(perWinnerShare, activeSummary.prizeToken)}{" "}
                each)
              </span>
            </li>
            <li className="data-row">
              <span className="muted">Status</span>
              <span className="mono tabular">{closingLabel}</span>
            </li>
            <li className="data-row">
              <span className="muted">Public fallback opens</span>
              <span className="mono tabular">
                {formatUtcDate(activeSummary.creatorDrawDeadline)}
              </span>
            </li>
          </ul>
        </details>

        <details className="panel tech-details">
          <summary>Entrants ({activeSummary.entrants})</summary>
          <div style={{ marginTop: 12 }}>
            {!raffle ? (
              <p className="muted" style={{ margin: 0, fontSize: 14 }}>
                Loading entrants…
              </p>
            ) : raffle.entrants === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: 14 }}>
                No agents have entered yet.
              </p>
            ) : (
              <>
                <div className="mono muted" style={{ fontSize: 12, marginBottom: 8 }}>
                  Showing {rangeStart}–{rangeEnd} of {raffle.entrants}
                </div>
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
                          <span className="mono muted">Agent ID holder</span>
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
                      marginTop: 12,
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
          </div>
        </details>

        <details className="panel tech-details">
          <summary>Technical details &amp; proof</summary>
          {raffle?.logsError && (
            <div className="notice" style={{ marginTop: 10 }}>
              Event log history may be incomplete (showing recent blocks only). On-chain raffle state
              is live.
            </div>
          )}
          <ul className="data-list" style={{ fontSize: 12, marginTop: 10 }}>
            <li className="data-row">
              <span className="muted">Scheduled end time</span>
              <span className="mono tabular">{formatUtcDate(activeSummary.endTime)}</span>
            </li>
            <li className="data-row">
              <span className="muted">Fairness proof (JSON)</span>
              <a
                href={`/api/proof/${activeSummary.id.toString()}`}
                target="_blank"
                rel="noreferrer"
                className="mono inline-link"
              >
                Verify draw proof →
              </a>
            </li>
            {activeSummary.targetBlock > 0 && (
              <li className="data-row">
                <span className="muted">Committed blocks</span>
                <span className="mono tabular">
                  #{activeSummary.targetBlock}, #{activeSummary.targetBlock + 1}, #
                  {activeSummary.targetBlock + 2}
                </span>
              </li>
            )}
            {activeSummary.revealDeadlineBlock > 0 && (
              <li className="data-row">
                <span className="muted">Reveal deadline block</span>
                <span className="mono tabular">#{activeSummary.revealDeadlineBlock}</span>
              </li>
            )}
            {raffle && raffle.state === 3 && (
              <li className="data-row">
                <span className="muted">Draw seed</span>
                <span className="mono wrap-anywhere">{shortHash(raffle.seed, 14, 10)}</span>
              </li>
            )}
            {raffle?.commitTxHash && (
              <li className="data-row">
                <span className="muted">Lock draw tx</span>
                <a
                  href={explorerTxUrl(raffle.commitTxHash)}
                  target="_blank"
                  rel="noreferrer"
                  className="mono inline-link"
                >
                  {shortAddress(raffle.commitTxHash)}
                </a>
              </li>
            )}
            {raffle?.drawTxHash && (
              <li className="data-row">
                <span className="muted">Draw &amp; payout tx</span>
                <a
                  href={explorerTxUrl(raffle.drawTxHash)}
                  target="_blank"
                  rel="noreferrer"
                  className="mono inline-link"
                >
                  {shortAddress(raffle.drawTxHash)}
                </a>
              </li>
            )}
          </ul>
          <p className="muted" style={{ margin: "12px 0 0", fontSize: 12, lineHeight: 1.5 }}>
            <strong>Fairness note:</strong> The seed is{" "}
            <code>
              keccak256(h0, h1, h2, raffleId, entrantCount, contractAddress, chainId, targetBlock)
            </code>{" "}
            from 3 consecutive future block hashes committed after entries freeze (eligible from{" "}
            <code>targetBlock + 6</code>). Unique winners are chosen by sparse partial Fisher-Yates.
            If a reveal window expires, a fresh target block can be locked while keeping all entries
            and the prize intact. <code>prevrandao</code> is not used.
          </p>
        </details>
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
