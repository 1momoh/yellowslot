"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ACTIVE_CHAIN, explorerAddressUrl, explorerTxUrl } from "@/lib/config";
import { YELLOW_SLOT_ABI } from "@/lib/abi/yellowSlot";
import { fetchSlotDetail, getSlotAvailability, type SlotDetail } from "@/lib/chain";
import {
  displayHandle,
  formatSerial,
  formatTokenAmount,
  formatUtcDate,
  parsePositiveBigIntId,
  shortAddress,
  shortHash,
} from "@/lib/format";
import { makeWalletClient } from "@/lib/wallet";
import { getPublicClient } from "@/lib/client";
import { useChainNow } from "@/lib/useNow";
import type { ExpectedTermsFields, TermsVerificationResult } from "@/lib/terms";
import { SlotStub } from "@/components/TicketStub";
import { TermsBadge } from "@/components/TermsBadge";
import { BawPanel } from "@/components/BawPanel";
import { WalletBar, type ConnectedWalletState } from "@/components/WalletBar";
import { EmptyState, ErrorState, StubSkeleton } from "@/components/StateBlocks";

type TxStatus = "idle" | "pending" | "confirmed" | "reverted" | "timeout";

function SlotDetailInner() {
  const searchParams = useSearchParams();
  const idParam = searchParams.get("id");
  const slotId = parsePositiveBigIntId(idParam);
  const slotIdKey = slotId?.toString() ?? "";

  const [slot, setSlot] = useState<SlotDetail | null>(null);
  const [snapshotLocalMs, setSnapshotLocalMs] = useState<number | null>(null);
  const [description, setDescription] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [wallet, setWallet] = useState<ConnectedWalletState | null>(null);
  const [txBusy, setTxBusy] = useState(false);
  const [txStatus, setTxStatus] = useState<TxStatus>("idle");
  const [txHash, setTxHash] = useState<string | null>(null);
  const [txError, setTxError] = useState<string | null>(null);

  const nowSec = useChainNow(slot?.blockTimestamp ?? null, snapshotLocalMs, 1000);
  const reqIdRef = useRef(0);
  const inFlightRef = useRef(false);
  const hasLoadedRef = useRef(false);

  useEffect(() => {
    hasLoadedRef.current = false;
    setDescription("");
    setTxStatus("idle");
    setTxHash(null);
    setTxError(null);
  }, [slotIdKey]);

  const load = useCallback(
    async (silent = false) => {
      const reqId = ++reqIdRef.current;
      if (!slotId) {
        inFlightRef.current = false;
        setLoading(false);
        setSlot(null);
        return;
      }
      inFlightRef.current = true;
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const data = await fetchSlotDetail(slotId);
        if (reqId !== reqIdRef.current) return;
        setSlot(data);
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
    [slotId]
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
    if (!slot) return undefined;
    return {
      kind: "slot",
      chainId: ACTIVE_CHAIN.chainId,
      endTime: slot.endTime,
      maxSlots: slot.maxSlots,
      payToken: slot.payToken,
      price: slot.price,
    };
  }, [slot]);

  const handleTermsVerified = useCallback((res: TermsVerificationResult) => {
    if (res.status === "verified" && res.doc) {
      setDescription(res.doc.description);
    } else {
      setDescription("");
    }
  }, []);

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
          setTxError("Could not close the drop. Refresh to check its current status.");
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

  if (!slotId) {
    return (
      <EmptyState
        message="This link doesn’t point to a spot drop. Choose one from the drops page."
        showCreateLink={false}
      />
    );
  }

  if (loading) return <StubSkeleton count={2} />;
  if (error) return <ErrorState message={error} onRetry={() => load(false)} />;
  if (!slot) {
    return (
      <EmptyState
        message={`Spot drop #${slotId.toString()} wasn't found.`}
        showCreateLink={false}
      />
    );
  }

  const availability = getSlotAvailability(slot, nowSec, slot.paused);
  const isCreator = wallet && wallet.account.toLowerCase() === slot.creator.toLowerCase();
  const wrongChain = wallet && wallet.chainId !== ACTIVE_CHAIN.chainId;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 28, minWidth: 0 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <Link href="/drops" className="inline-link muted" style={{ fontSize: 14 }}>
          Back to drops
        </Link>
        <span className="mono muted" style={{ fontSize: 13 }}>
          {formatSerial("slot", slot.id)}
        </span>
      </div>

      <SlotStub slot={slot} nowSec={nowSec} paused={slot.paused} description={description} />

      <div className="detail-grid">
        {/* Left column */}
        <div style={{ display: "flex", flexDirection: "column", gap: 20, minWidth: 0 }}>
          <TermsBadge
            termsHash={slot.termsHash}
            expected={expectedTerms}
            onVerified={handleTermsVerified}
          />

          <section className="panel">
            <h2 className="display" style={{ fontSize: 28, marginBottom: 12 }}>
              Spot drop details
            </h2>
            <ul className="data-list" style={{ fontSize: 14 }}>
              <li className="data-row">
                <span className="muted">Creator</span>
                <a
                  href={explorerAddressUrl(slot.creator)}
                  target="_blank"
                  rel="noreferrer"
                  className="mono inline-link"
                >
                  {shortAddress(slot.creator)}
                </a>
              </li>
              <li className="data-row">
                <span className="muted">Price per spot</span>
                <span className="mono tabular">
                  {slot.price === 0n
                    ? "Free"
                    : formatTokenAmount(slot.price, slot.payToken, { exact: true })}
                </span>
              </li>
              <li className="data-row">
                <span className="muted">Claimed</span>
                <span className="mono tabular">
                  {slot.claimedCount} / {slot.maxSlots}
                </span>
              </li>
              <li className="data-row">
                <span className="muted">Closes</span>
                <span className="mono tabular">{formatUtcDate(slot.endTime)}</span>
              </li>
            </ul>
            {slot.price > 0n && (
              <p className="muted" style={{ margin: "12px 0 0", fontSize: 13 }}>
                Payments go to the creator&apos;s withdrawable balance. The creator is responsible for delivering anything promised outside YellowSlot.
              </p>
            )}
          </section>

          {!slot.closed && (
            <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <h2 className="display" style={{ fontSize: 26 }}>
                Creator controls
              </h2>
              <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                Only the creator ({shortAddress(slot.creator)}) can close this drop early to stop
                new claims.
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
              <div className="mono muted" style={{ fontSize: 11 }}>
                Closing this drop leaves existing claims in place.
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
              {txError && <div className="notice notice-error">{txError}</div>}
            </section>
          )}

          {/* Claimants list */}
          <section className="panel">
            <h2 className="display" style={{ fontSize: 28, marginBottom: 10 }}>
              Claimed spots ({slot.claimedCount})
            </h2>
            {slot.claimsError ? (
              <div className="notice notice-error">
                Could not load claims right now.{" "}
                <button
                  type="button"
                  className="inline-link"
                  style={{ background: "none", border: "none", color: "var(--yellow)", cursor: "pointer", padding: 0 }}
                  onClick={() => load(false)}
                >
                  Try again
                </button>
              </div>
            ) : slot.claims.length === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: 14 }}>
                No spots claimed yet.
              </p>
            ) : (
              <ul className="data-list">
                {slot.claims.map((c) => (
                  <li key={c.receiptId} className="data-row" style={{ fontSize: 14 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                      <span className="mono muted" style={{ fontSize: 12 }}>
                        #{c.slotNumber}
                      </span>
                      <Link
                        href={`/id?h=${encodeURIComponent(c.handle)}`}
                        className="mono text-yellow inline-link"
                        style={{ fontWeight: 600 }}
                      >
                        {displayHandle(c.handle)}
                      </Link>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
                      <span className="mono muted" style={{ fontSize: 12 }} title={c.receiptId}>
                        Receipt {shortHash(c.receiptId, 10, 6)}
                      </span>
                      <a
                        href={explorerTxUrl(c.txHash)}
                        target="_blank"
                        rel="noreferrer"
                        className="mono muted inline-link"
                        style={{ fontSize: 12 }}
                      >
                        View transaction
                      </a>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        {/* Right column: Claim with your agent */}
        <BawPanel
          kind="slot"
          dropId={slot.id}
          payToken={slot.payToken}
          priceWei={slot.price}
          isOpen={availability.isOpen}
          unavailableReason={availability.reason}
        />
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
