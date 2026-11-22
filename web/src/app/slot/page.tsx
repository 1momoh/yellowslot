"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ACTIVE_CHAIN, explorerAddressUrl, explorerTxUrl } from "@/lib/config";
import { YELLOW_SLOT_ABI } from "@/lib/abi/yellowSlot";
import { fetchSlotDetail, isSlotOpenNow, type SlotDetail } from "@/lib/chain";
import {
  displayHandle,
  formatSerial,
  formatTokenAmount,
  formatUtcDate,
  shortAddress,
  shortHash,
} from "@/lib/format";
import { makeWalletClient } from "@/lib/wallet";
import { getPublicClient } from "@/lib/client";
import { useNow } from "@/lib/useNow";
import { SlotStub } from "@/components/TicketStub";
import { TermsBadge } from "@/components/TermsBadge";
import { BawPanel } from "@/components/BawPanel";
import { WalletBar, type ConnectedWalletState } from "@/components/WalletBar";
import { EmptyState, ErrorState, StubSkeleton } from "@/components/StateBlocks";

function SlotDetailInner() {
  const searchParams = useSearchParams();
  const idParam = searchParams.get("id");
  const slotId = idParam ? Number(idParam) : NaN;

  const nowSec = useNow(1000);
  const [slot, setSlot] = useState<SlotDetail | null>(null);
  const [description, setDescription] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [wallet, setWallet] = useState<ConnectedWalletState | null>(null);
  const [txBusy, setTxBusy] = useState(false);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [txError, setTxError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!Number.isInteger(slotId) || slotId <= 0) {
      setLoading(false);
      setSlot(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await fetchSlotDetail(slotId);
      setSlot(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [slotId]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleCloseDrop() {
    if (!wallet || !slot) return;
    setTxBusy(true);
    setTxError(null);
    setTxHash(null);
    try {
      const wc = makeWalletClient(wallet.provider, wallet.account);
      const hash = await wc.writeContract({
        address: ACTIVE_CHAIN.yellowSlotAddress,
        abi: YELLOW_SLOT_ABI,
        functionName: "closeSlotDrop",
        args: [BigInt(slot.id)],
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

  if (!Number.isInteger(slotId) || slotId <= 0) {
    return (
      <EmptyState message="Missing or invalid slot drop ID. Choose one from the drops rack." showCreateLink={false} />
    );
  }

  if (loading) return <StubSkeleton count={2} />;
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!slot) {
    return (
      <EmptyState message={`Slot drop #${slotId} does not exist on this contract.`} showCreateLink={false} />
    );
  }

  const openNow = isSlotOpenNow(slot, nowSec);
  const isCreator = wallet && wallet.account.toLowerCase() === slot.creator.toLowerCase();
  const wrongChain = wallet && wallet.chainId !== ACTIVE_CHAIN.chainId;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <Link href="/drops" className="inline-link muted" style={{ fontSize: 14 }}>
          Back to drops
        </Link>
        <span className="mono muted" style={{ fontSize: 13 }}>
          {formatSerial("slot", slot.id)}
        </span>
      </div>

      <SlotStub slot={slot} nowSec={nowSec} description={description} />

      <div className="detail-grid">
        {/* Left column */}
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          <TermsBadge
            termsHash={slot.termsHash}
            onVerified={(res) => {
              if (res.status === "verified" && res.doc) setDescription(res.doc.description);
            }}
          />

          <section className="panel">
            <h2 className="display" style={{ fontSize: 28, marginBottom: 12 }}>
              Slot drop details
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
                <span className="muted">Price per slot</span>
                <span className="mono tabular">
                  {slot.price === 0n ? "Free" : formatTokenAmount(slot.price, slot.payToken)}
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
                Paid slot proceeds are credited directly to the creator and are not escrowed to
                off-chain delivery.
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
                further claims.
              </p>
              <WalletBar wallet={wallet} onChange={setWallet} compact />
              <div>
                <button
                  type="button"
                  className="btn"
                  disabled={!isCreator || !!wrongChain || txBusy}
                  onClick={handleCloseDrop}
                >
                  Close slot drop
                </button>
              </div>
              {txHash && (
                <div className="notice">
                  Close transaction sent:{" "}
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
              Claimed slots ({slot.claims.length})
            </h2>
            {slot.claims.length === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: 14 }}>
                No slots claimed yet.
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
                        Tx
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
          isOpen={openNow && !slot.paused}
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
