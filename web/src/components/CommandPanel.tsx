"use client";

import { useEffect, useRef, useState } from "react";
import { isAddress, type Address } from "viem";
import { ACTIVE_CHAIN, explorerTxUrl, isUnsafeAmountWei, ZERO_ADDRESS } from "@/lib/config";
import { YELLOW_SLOT_ABI } from "@/lib/abi/yellowSlot";
import { ERC20_ABI } from "@/lib/abi/erc20";
import {
  BAW_ERROR_HELP,
  buildClaimSlotBaw,
  buildEnterRaffleBaw,
  TESTNET_BAW_NOTICE,
} from "@/lib/baw";
import { checkAgentEligibility, type AgentEligibility } from "@/lib/chain";
import type { DropDisplayStatus } from "@/lib/dropStatus";
import { displayHandle, formatTokenAmount, formatUtcDate, shortAddress } from "@/lib/format";
import { getPublicClient } from "@/lib/client";
import { makeWalletClient } from "@/lib/wallet";
import { CopyBlock, copyTextToClipboard } from "./CopyBlock";
import { WalletBar, type ConnectedWalletState } from "./WalletBar";
import { ErrorNotice } from "./ErrorNotice";

interface BoundEligibility {
  key: string;
  result: AgentEligibility;
}

interface ExistingEntryMatch {
  handle?: string;
  entryNumber?: number;
}

interface ScopedWalletTx {
  scopeKey: string;
  hash: string;
  status: "pending" | "confirmed" | "reverted" | "timeout";
  step: "approve" | "submit";
}

function copiedStorageKey(kind: "raffle" | "slot", dropId: bigint): string {
  return [
    "yellowslot:copied:v2",
    ACTIVE_CHAIN.chainId,
    ACTIVE_CHAIN.yellowSlotAddress.toLowerCase(),
    ACTIVE_CHAIN.deployBlock.toString(),
    kind,
    dropId.toString(),
  ].join(":");
}

function txScopeKey(kind: "raffle" | "slot", dropId: bigint, account: string): string {
  return [
    ACTIVE_CHAIN.chainId,
    ACTIVE_CHAIN.yellowSlotAddress.toLowerCase(),
    kind,
    dropId.toString(),
    account.toLowerCase(),
  ].join(":");
}

function isTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: string }).name ?? "";
  const msg = (err as { message?: string }).message ?? "";
  return name.includes("Timeout") || msg.toLowerCase().includes("timed out");
}

export function CommandPanel({
  kind,
  dropId,
  endTime,
  nowSec,
  payToken = ZERO_ADDRESS,
  priceWei = 0n,
  raffleState,
  status,
  isOpen,
  unavailableReason,
  termsStatus,
  refreshKey = 0,
  wallet,
  onWalletChange,
  findEntryNumber,
  onSuccessRefresh,
}: {
  kind: "raffle" | "slot";
  dropId: bigint;
  endTime: number;
  nowSec?: number;
  payToken?: Address;
  priceWei?: bigint;
  raffleState?: number;
  status?: DropDisplayStatus;
  isOpen: boolean;
  unavailableReason?: string | null;
  termsStatus?: "checking" | "verified" | "fields-differ" | "mismatch" | "missing" | "error";
  refreshKey?: number;
  wallet?: ConnectedWalletState | null;
  onWalletChange?: (next: ConnectedWalletState | null) => void;
  findEntryNumber?: (address: string) => ExistingEntryMatch | null;
  onSuccessRefresh?: () => Promise<void> | void;
}) {
  const [walletInput, setWalletInput] = useState("");
  const [recheckNonce, setRecheckNonce] = useState(0);

  // Checked / lookup address eligibility state
  const [checkingKey, setCheckingKey] = useState<string | null>(null);
  const [boundEligibility, setBoundEligibility] = useState<BoundEligibility | null>(null);
  const [checkError, setCheckError] = useState<unknown>(null);

  // Connected browser-wallet signer eligibility state (kept strictly distinct from lookup)
  const [signerBoundEligibility, setSignerBoundEligibility] = useState<BoundEligibility | null>(
    null
  );

  // Copied state persisted in localStorage (scoped to chain+contract+deployBlock+kind+dropId, stores only "copied")
  const [copiedPersisted, setCopiedPersisted] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<"idle" | "copied" | "failed">("idle");
  const [showCommandWhileCopied, setShowCommandWhileCopied] = useState(false);
  const copyAgainBtnRef = useRef<HTMLButtonElement | null>(null);
  const focusCopyAgainRef = useRef(false);

  // Direct Binance Wallet entry/claim state (scoped to chain+contract+drop+signingAccount)
  const [walletTxBusy, setWalletTxBusy] = useState(false);
  const [walletTxStep, setWalletTxStep] = useState<"idle" | "approving" | "submitting">("idle");
  const [scopedWalletTx, setScopedWalletTx] = useState<ScopedWalletTx | null>(null);
  const [walletTxError, setWalletTxError] = useState<{ scopeKey: string; error: unknown } | null>(
    null
  );

  const storageKey = copiedStorageKey(kind, dropId);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(storageKey);
      setCopiedPersisted(saved === "copied");
    } catch {
      setCopiedPersisted(false);
    }
    setShowCommandWhileCopied(false);
    setCopyFeedback("idle");
    setScopedWalletTx(null);
    setWalletTxError(null);
  }, [storageKey]);

  // Focus the replacement control when the primary copy button transitions to the copied view
  useEffect(() => {
    if (copiedPersisted && !showCommandWhileCopied && focusCopyAgainRef.current) {
      focusCopyAgainRef.current = false;
      copyAgainBtnRef.current?.focus();
    }
  }, [copiedPersisted, showCommandWhileCopied]);

  // Checked address: typed lookup input if provided, otherwise connected Binance Wallet
  const checkedAddress = walletInput.trim() || wallet?.account || "";
  const checkedKey = `${ACTIVE_CHAIN.chainId}:${ACTIVE_CHAIN.yellowSlotAddress.toLowerCase()}:${kind}:${dropId.toString()}:${checkedAddress.toLowerCase()}`;

  // Signer address: always the connected Binance Wallet (distinct from typed lookup)
  const signerAddress = wallet?.account || "";
  const signerKey = `${ACTIVE_CHAIN.chainId}:${ACTIVE_CHAIN.yellowSlotAddress.toLowerCase()}:${kind}:${dropId.toString()}:${signerAddress.toLowerCase()}`;
  const signerMatchesChecked =
    Boolean(signerAddress) && signerAddress.toLowerCase() === checkedAddress.toLowerCase();

  // Check eligibility for checkedAddress (refreshes when drop reloads via refreshKey)
  useEffect(() => {
    setCheckError(null);

    if (!checkedAddress) {
      setBoundEligibility(null);
      setCheckingKey(null);
      return;
    }

    if (!isAddress(checkedAddress)) {
      setCheckingKey(null);
      setBoundEligibility({
        key: checkedKey,
        result: {
          validAddress: false,
          hasAgentId: false,
          handle: "",
          agentKey: null,
          alreadyParticipated: false,
        },
      });
      return;
    }

    let cancelled = false;
    // Only show "Checking..." spinner if we don't already have a result for this exact key
    setCheckingKey((prev) =>
      boundEligibility?.key === checkedKey ? prev : checkedKey
    );

    const timer = window.setTimeout(async () => {
      try {
        const res = await checkAgentEligibility(checkedAddress, kind, dropId);
        if (!cancelled) {
          setBoundEligibility({ key: checkedKey, result: res });
          setCheckError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setCheckError(err);
        }
      } finally {
        if (!cancelled) {
          setCheckingKey((prev) => (prev === checkedKey ? null : prev));
        }
      }
    }, boundEligibility?.key === checkedKey ? 80 : 240);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkedAddress, checkedKey, kind, dropId, refreshKey, recheckNonce]);

  // Check eligibility separately for connected signer when it differs from checkedAddress
  useEffect(() => {
    if (!signerAddress || !isAddress(signerAddress) || signerMatchesChecked) {
      setSignerBoundEligibility(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await checkAgentEligibility(signerAddress, kind, dropId);
        if (!cancelled) {
          setSignerBoundEligibility({ key: signerKey, result: res });
        }
      } catch {
        // non-blocking for signer pre-check
      }
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [signerAddress, signerKey, signerMatchesChecked, kind, dropId, refreshKey, recheckNonce]);

  const checking = checkingKey === checkedKey;
  const eligibility = boundEligibility?.key === checkedKey ? boundEligibility.result : null;

  // On-chain match for the checked address
  const checkedEntryMatch =
    checkedAddress && isAddress(checkedAddress)
      ? findEntryNumber?.(checkedAddress) ?? null
      : null;
  // Strictly on-chain confirmation for THE checked/connected address
  const confirmedOnChain = Boolean(eligibility?.alreadyParticipated || checkedEntryMatch);
  const confirmedHandle = eligibility?.handle || checkedEntryMatch?.handle || "";
  const confirmedNumber = checkedEntryMatch?.entryNumber;

  // Separate on-chain confirmation for the connected Binance Wallet signer
  const signerEligibility = signerMatchesChecked
    ? eligibility
    : signerBoundEligibility?.key === signerKey
    ? signerBoundEligibility.result
    : null;
  const signerEntryMatch =
    signerAddress && isAddress(signerAddress) ? findEntryNumber?.(signerAddress) ?? null : null;
  const signerConfirmedOnChain = Boolean(
    signerEligibility?.alreadyParticipated || signerEntryMatch
  );

  // Scoped tx state for the current checked address / signer
  const activeSignerScope = signerAddress ? txScopeKey(kind, dropId, signerAddress) : "";
  const activeCheckedScope = checkedAddress ? txScopeKey(kind, dropId, checkedAddress) : "";
  const signerTx =
    scopedWalletTx && activeSignerScope && scopedWalletTx.scopeKey === activeSignerScope
      ? scopedWalletTx
      : null;
  const checkedTx =
    scopedWalletTx && activeCheckedScope && scopedWalletTx.scopeKey === activeCheckedScope
      ? scopedWalletTx
      : null;
  const activeWalletTxError =
    walletTxError && activeSignerScope && walletTxError.scopeKey === activeSignerScope
      ? walletTxError.error
      : null;

  const isPaidSlot = kind === "slot" && priceWei > 0n;
  const unsupportedPrice = kind === "slot" && isUnsafeAmountWei(priceWei);
  const paidRulesBlocked = isPaidSlot && termsStatus !== "verified";
  const actionBlocked = unsupportedPrice || paidRulesBlocked;

  const bundle = unsupportedPrice
    ? null
    : kind === "raffle"
    ? buildEnterRaffleBaw(dropId, checkedAddress, ACTIVE_CHAIN)
    : buildClaimSlotBaw(dropId, payToken, priceWei, checkedAddress, ACTIVE_CHAIN);

  const rawPayloadJson = bundle
    ? JSON.stringify(
        bundle.approveStep
          ? {
              approve: bundle.approveStep.rawTx,
              claim: bundle.rawTx,
              note: "Wait for approve to confirm on-chain before sending claim (or skip approve if allowance is already sufficient).",
            }
          : bundle.rawTx,
        null,
        2
      )
    : "";

  async function handleCopyPrimary(fromPrimaryButton: boolean) {
    if (!bundle || actionBlocked) return;
    const ok = await copyTextToClipboard(bundle.agentPrompt);
    setCopyFeedback(ok ? "copied" : "failed");
    if (ok) {
      if (fromPrimaryButton) {
        focusCopyAgainRef.current = true;
      }
      setCopiedPersisted(true);
      setShowCommandWhileCopied(false);
      try {
        window.localStorage.setItem(storageKey, "copied");
      } catch {
        // ignore storage errors
      }
    }
    window.setTimeout(() => setCopyFeedback("idle"), 2800);
  }

  async function handleDirectWalletEntry() {
    if (!wallet || !isOpen || actionBlocked) return;
    if (kind === "slot" && isUnsafeAmountWei(priceWei)) return;
    const signingAccount = wallet.account;
    const scope = txScopeKey(kind, dropId, signingAccount);

    setWalletTxBusy(true);
    setWalletTxStep("submitting");
    setWalletTxError(null);
    setScopedWalletTx(null);

    try {
      const pc = getPublicClient();
      const wc = makeWalletClient(wallet.provider, signingAccount);
      const isNative = payToken.toLowerCase() === ZERO_ADDRESS.toLowerCase();

      if (kind === "raffle") {
        await pc.simulateContract({
          address: ACTIVE_CHAIN.yellowSlotAddress,
          abi: YELLOW_SLOT_ABI,
          functionName: "enterRaffle",
          args: [dropId],
          account: signingAccount,
        });
        const hash = await wc.writeContract({
          address: ACTIVE_CHAIN.yellowSlotAddress,
          abi: YELLOW_SLOT_ABI,
          functionName: "enterRaffle",
          args: [dropId],
          account: signingAccount,
          chain: wc.chain,
        });
        setScopedWalletTx({ scopeKey: scope, hash, status: "pending", step: "submit" });

        try {
          const receipt = await pc.waitForTransactionReceipt({ hash, timeout: 120_000 });
          if (receipt.status === "reverted") {
            setScopedWalletTx({ scopeKey: scope, hash, status: "reverted", step: "submit" });
            setWalletTxError({ scopeKey: scope, error: new Error("execution reverted") });
          } else {
            setScopedWalletTx({ scopeKey: scope, hash, status: "confirmed", step: "submit" });
            await onSuccessRefresh?.();
            setRecheckNonce((n) => n + 1);
          }
        } catch (waitErr) {
          if (isTimeoutError(waitErr)) {
            setScopedWalletTx({ scopeKey: scope, hash, status: "timeout", step: "submit" });
          } else {
            setWalletTxError({ scopeKey: scope, error: waitErr });
          }
        }
      } else {
        // Paid ERC-20 spot: check allowance, approve exact price if needed, wait for confirmation, then claimSlot with value 0
        if (!isNative && priceWei > 0n) {
          const allowance = await pc.readContract({
            address: payToken,
            abi: ERC20_ABI,
            functionName: "allowance",
            args: [signingAccount, ACTIVE_CHAIN.yellowSlotAddress],
          });

          if (allowance < priceWei) {
            setWalletTxStep("approving");
            await pc.simulateContract({
              address: payToken,
              abi: ERC20_ABI,
              functionName: "approve",
              args: [ACTIVE_CHAIN.yellowSlotAddress, priceWei],
              account: signingAccount,
            });
            const approveHash = await wc.writeContract({
              address: payToken,
              abi: ERC20_ABI,
              functionName: "approve",
              args: [ACTIVE_CHAIN.yellowSlotAddress, priceWei],
              account: signingAccount,
              chain: wc.chain,
            });
            setScopedWalletTx({
              scopeKey: scope,
              hash: approveHash,
              status: "pending",
              step: "approve",
            });

            try {
              const approveReceipt = await pc.waitForTransactionReceipt({
                hash: approveHash,
                timeout: 120_000,
              });
              if (approveReceipt.status === "reverted") {
                setScopedWalletTx({
                  scopeKey: scope,
                  hash: approveHash,
                  status: "reverted",
                  step: "approve",
                });
                setWalletTxError({ scopeKey: scope, error: new Error("execution reverted") });
                return;
              }
              setScopedWalletTx({
                scopeKey: scope,
                hash: approveHash,
                status: "confirmed",
                step: "approve",
              });
            } catch (waitErr) {
              if (isTimeoutError(waitErr)) {
                setScopedWalletTx({
                  scopeKey: scope,
                  hash: approveHash,
                  status: "timeout",
                  step: "approve",
                });
              } else {
                setWalletTxError({ scopeKey: scope, error: waitErr });
              }
              return;
            }
          }
        }

        setWalletTxStep("submitting");
        await pc.simulateContract({
          address: ACTIVE_CHAIN.yellowSlotAddress,
          abi: YELLOW_SLOT_ABI,
          functionName: "claimSlot",
          args: [dropId],
          value: isNative ? priceWei : 0n,
          account: signingAccount,
        });
        const hash = await wc.writeContract({
          address: ACTIVE_CHAIN.yellowSlotAddress,
          abi: YELLOW_SLOT_ABI,
          functionName: "claimSlot",
          args: [dropId],
          value: isNative ? priceWei : 0n,
          account: signingAccount,
          chain: wc.chain,
        });
        setScopedWalletTx({ scopeKey: scope, hash, status: "pending", step: "submit" });

        try {
          const receipt = await pc.waitForTransactionReceipt({ hash, timeout: 120_000 });
          if (receipt.status === "reverted") {
            setScopedWalletTx({ scopeKey: scope, hash, status: "reverted", step: "submit" });
            setWalletTxError({ scopeKey: scope, error: new Error("execution reverted") });
          } else {
            setScopedWalletTx({ scopeKey: scope, hash, status: "confirmed", step: "submit" });
            await onSuccessRefresh?.();
            setRecheckNonce((n) => n + 1);
          }
        } catch (waitErr) {
          if (isTimeoutError(waitErr)) {
            setScopedWalletTx({ scopeKey: scope, hash, status: "timeout", step: "submit" });
          } else {
            setWalletTxError({ scopeKey: scope, error: waitErr });
          }
        }
      }
    } catch (err) {
      setWalletTxError({ scopeKey: scope, error: err });
    } finally {
      setWalletTxBusy(false);
      setWalletTxStep("idle");
    }
  }

  const wrongChain = wallet && wallet.chainId !== ACTIVE_CHAIN.chainId;
  const isNativeSlot = payToken.toLowerCase() === ZERO_ADDRESS.toLowerCase();
  const isPaidTokenSlot = kind === "slot" && !isNativeSlot && priceWei > 0n;

  function raffleConfirmedNextStep(): string {
    if (raffleState === 3) {
      return "Your entry is recorded. The winner has been picked and settled — see the Winner section.";
    }
    if (raffleState === 4) {
      return "Your entry is recorded. This raffle was cancelled after the draw window passed and the prize was returned to the creator.";
    }
    if (raffleState === 5) {
      return "Your entry is recorded. This raffle was refunded to the creator.";
    }
    if (raffleState === 2) {
      return "Your entry is recorded. Entries are locked and waiting for the future-block draw.";
    }
    if (!isOpen) {
      if (status?.isPaused) {
        return "Your entry is recorded. YellowSlot is temporarily paused.";
      }
      const beforeDeadline = nowSec !== undefined ? nowSec < endTime : status?.stamp === "Full";
      if (beforeDeadline) {
        return "Your entry is recorded. This raffle is full — anyone can lock entries to start the draw now.";
      }
      return "Your entry is recorded. Entries are closed — check Next step to lock entries for the draw.";
    }
    return `Your entry is recorded. Entries close ${formatUtcDate(
      endTime
    )}. After entries close, the winner is picked from future blocks on BNB Chain.`;
  }

  const closedStamp =
    status?.stamp || unavailableReason || (kind === "raffle" ? "Entries closed" : "Closed");
  const closedHeading =
    status?.panelHeading || (kind === "raffle" ? "Entries are closed" : "Claiming is closed");
  const closedMessage =
    status?.panelMessage ||
    (unavailableReason
      ? `This ${kind === "raffle" ? "raffle" : "spot drop"} is currently unavailable (${unavailableReason}).`
      : `This ${kind === "raffle" ? "raffle" : "spot drop"} is no longer accepting new participants.`);

  const walletTxStatusNotice = signerTx ? (
    <div className={signerTx.status === "reverted" ? "notice notice-error" : "notice"}>
      {signerTx.step === "approve" ? "Token approval — " : ""}
      {signerTx.status === "pending" && "Waiting for confirmation: "}
      {signerTx.status === "confirmed" && "Transaction confirmed: "}
      {signerTx.status === "reverted" && "Transaction failed: "}
      {signerTx.status === "timeout" && "Still waiting for confirmation: "}
      <a
        href={explorerTxUrl(signerTx.hash)}
        target="_blank"
        rel="noreferrer"
        className="mono inline-link"
      >
        {shortAddress(signerTx.hash)}
      </a>
    </div>
  ) : null;

  return (
    <section
      className="panel command-panel"
      aria-label={kind === "raffle" ? "Enter raffle" : "Claim spot"}
    >
      {/* STATE 1: CONFIRMED ON-CHAIN — YOU'RE IN (strictly for the checked/connected address) */}
      {confirmedOnChain && (
        <div className="youre-in-banner">
          <div className="ticket-meta-row">
            <span className="stamp stamp-solid">YOU&apos;RE IN</span>
            {confirmedHandle && (
              <span className="mono text-yellow wrap-anywhere" style={{ fontWeight: 600 }}>
                {displayHandle(confirmedHandle)}
              </span>
            )}
          </div>
          <h2 className="display youre-in-heading">
            {confirmedNumber
              ? kind === "raffle"
                ? `You're in — entry #${confirmedNumber}`
                : `You're in — spot #${confirmedNumber}`
              : kind === "raffle"
              ? "Entry confirmed"
              : "Spot claimed"}
          </h2>
          <p className="muted" style={{ margin: 0, fontSize: 14 }}>
            {kind === "raffle"
              ? raffleConfirmedNextStep()
              : "Your spot is recorded on-chain. Your receipt is listed in the claimed spots section."}
          </p>
          {checkedTx?.hash && checkedTx.step === "submit" && (
            <div className="mono muted" style={{ fontSize: 12 }}>
              Transaction:{" "}
              <a
                href={explorerTxUrl(checkedTx.hash)}
                target="_blank"
                rel="noreferrer"
                className="inline-link"
              >
                {shortAddress(checkedTx.hash)}
              </a>
            </div>
          )}
        </div>
      )}

      {/* HEADER: adapts to open vs closed/paused without unmounting the panel or wallet input */}
      {!isOpen ? (
        <div className="closed-panel-state">
          <div className="ticket-meta-row">
            <span className="stamp stamp-muted">{closedStamp}</span>
          </div>
          <h2 className="display" style={{ fontSize: 34, marginTop: 8 }}>
            {closedHeading}
          </h2>
          <p className="muted" style={{ margin: "6px 0 0", fontSize: 14 }}>
            {closedMessage}
          </p>
        </div>
      ) : (
        !confirmedOnChain && (
          <div>
            <h2 className="display" style={{ fontSize: 36, margin: 0 }}>
              {kind === "raffle" ? "Enter" : "Claim"}
            </h2>
            <p className="muted" style={{ margin: "6px 0 0", fontSize: 13 }}>
              {kind === "raffle"
                ? "One entry per Binance Agent ID wallet. Entering costs a small gas fee; winning isn't guaranteed."
                : priceWei > 0n
                ? "One spot per Binance Agent ID wallet. Claiming costs the listed price plus a small gas fee."
                : "One spot per Binance Agent ID wallet. Claiming is free apart from a small gas fee."}
            </p>
          </div>
        )
      )}

      {/* Single persistent wallet lookup field so closing/reopening never clears input or focus */}
      <div className="field">
        <label htmlFor="agent-wallet-input" className="field-label">
          {isOpen ? (
            <>
              Agent wallet <span className="muted">(optional)</span>
            </>
          ) : (
            "Check if an agent got in"
          )}
        </label>
        <input
          id="agent-wallet-input"
          type="text"
          className="input input-mono"
          placeholder={isOpen ? "0x…" : "Paste 0x wallet address"}
          value={walletInput}
          onChange={(e) => setWalletInput(e.target.value)}
          spellCheck={false}
          autoComplete="off"
        />
        <EligibilityReadout
          checking={checking}
          checkError={checkError}
          eligibility={eligibility}
          kind={kind}
          isOpen={isOpen}
        />
      </div>

      {/* STATE 2: CLOSED / PAUSED / NOT ENTERABLE (never show agent entry command; preserve submitted tx status) */}
      {!isOpen ? (
        <div className="closed-panel-state" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {walletTxStatusNotice}
          {activeWalletTxError ? <ErrorNotice error={activeWalletTxError} /> : null}
          <details className="tech-details">
            <summary>Technical details</summary>
            <p className="muted" style={{ margin: "8px 0 0", fontSize: 13 }}>
              Entry commands are hidden while a drop is closed or paused so agents do not send
              reverting transactions.
            </p>
          </details>
        </div>
      ) : (
        /* STATE 3: OPEN DROP — PROMINENT ONE-TAP COMMAND OR COPIED STATE */
        <>
          {unsupportedPrice && (
            <div className="notice notice-error" role="alert">
              This drop&apos;s price is unsupported for payment (exceeds safe approval limits).
            </div>
          )}

          {isPaidSlot && !unsupportedPrice && (
            <div
              className={
                termsStatus === "verified"
                  ? "muted mono"
                  : termsStatus === "checking" || !termsStatus
                  ? "muted"
                  : "text-error"
              }
              style={{ fontSize: 13 }}
              role="status"
            >
              {termsStatus === "verified"
                ? "Rules verified against on-chain drop settings."
                : termsStatus === "checking" || !termsStatus
                ? "Checking locked rules before enabling paid claim…"
                : "Rules could not be verified — paid claims are disabled until rules match."}
            </div>
          )}

          {/* COPIED CONFIRMATION FLIP STATE vs PRIMARY COMMAND BOX */}
          {!confirmedOnChain && !unsupportedPrice && bundle && copiedPersisted && !showCommandWhileCopied ? (
            <div className="copied-confirm-box">
              <div className="ticket-meta-row">
                <span className="stamp stamp-solid copied-stamp" role="status" aria-live="polite">
                  STEP 2 · READY
                </span>
              </div>
              <h3 className="display" style={{ fontSize: 32, marginTop: 8 }}>
                Command copied — give it to your agent
              </h3>
              <ol className="next-steps-list">
                <li>Paste the command into your AI agent&apos;s chat and approve the transaction.</li>
                <li>
                  {kind === "raffle"
                    ? `Entries close ${formatUtcDate(endTime)}. After entries close, someone can start the draw.`
                    : `Spots are first come, first served until ${formatUtcDate(endTime)} or sold out.`}
                </li>
                <li>Return to this page to see your entry confirmed in the list.</li>
              </ol>
              {copyFeedback === "failed" && (
                <div className="notice notice-error" role="alert">
                  Could not copy automatically. Click &ldquo;Show command&rdquo; to select and copy
                  manually.
                </div>
              )}
              <div className="copied-actions">
                <button
                  ref={copyAgainBtnRef}
                  type="button"
                  className="btn btn-primary"
                  disabled={actionBlocked}
                  onClick={() => handleCopyPrimary(false)}
                >
                  {copyFeedback === "copied"
                    ? "Copied again"
                    : copyFeedback === "failed"
                    ? "Try copy again"
                    : "Copy again"}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setShowCommandWhileCopied(true)}
                >
                  Show command
                </button>
              </div>
            </div>
          ) : (
            !confirmedOnChain &&
            !unsupportedPrice &&
            bundle && (
              <div className="primary-command-box">
                <div className="primary-command-head">
                  <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>
                    AGENT COMMAND
                  </span>
                  {!bundle.bawSupported && (
                    <span className="mono muted" style={{ fontSize: 11 }}>
                      TEST NETWORK
                    </span>
                  )}
                </div>
                {!paidRulesBlocked && (
                  <pre
                    className="primary-command-pre mono"
                    tabIndex={0}
                    role="region"
                    aria-label="Agent command"
                  >
                    <code>{bundle.agentPrompt}</code>
                  </pre>
                )}
                <button
                  type="button"
                  className="btn btn-primary btn-full btn-lg"
                  disabled={actionBlocked}
                  onClick={() => handleCopyPrimary(true)}
                >
                  {paidRulesBlocked
                    ? termsStatus === "checking" || !termsStatus
                      ? "Checking rules…"
                      : "Rules verification required"
                    : copyFeedback === "copied"
                    ? "Copied — give it to your agent"
                    : copyFeedback === "failed"
                    ? "Copy failed — select text above"
                    : "Copy command"}
                </button>
              </div>
            )
          )}

          {/* Binance Wallet direct entry/claim — secondary path, collapsed */}
          {onWalletChange && !unsupportedPrice && (
            <details className="tech-details wallet-entry-details">
              <summary>Use Binance Wallet</summary>
              <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}>
                <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                  If your Binance Wallet holds an Agent ID, you can{" "}
                  {kind === "raffle" ? "enter directly" : "claim a spot directly"}.
                  {isPaidTokenSlot
                    ? " Paid token spots ask for two confirmations: exact-amount approval, then claiming."
                    : ""}
                </p>
                <WalletBar wallet={wallet ?? null} onChange={onWalletChange} compact />
                {wallet && signerConfirmedOnChain && (
                  <div className="notice">
                    Connected wallet ({shortAddress(wallet.account)}) has already{" "}
                    {kind === "raffle" ? "entered this raffle" : "claimed a spot"}.
                  </div>
                )}
                <button
                  type="button"
                  className="btn btn-full"
                  disabled={
                    !wallet || !!wrongChain || walletTxBusy || signerConfirmedOnChain || actionBlocked
                  }
                  onClick={handleDirectWalletEntry}
                >
                  {walletTxBusy
                    ? walletTxStep === "approving"
                      ? "Approving token in wallet…"
                      : "Confirm in wallet…"
                    : signerConfirmedOnChain
                    ? kind === "raffle"
                      ? "Already entered"
                      : "Already claimed"
                    : paidRulesBlocked
                    ? "Rules verification required"
                    : kind === "raffle"
                    ? "Enter with Binance Wallet"
                    : priceWei > 0n
                    ? `Claim spot (${formatTokenAmount(priceWei, payToken)})`
                    : "Claim free spot"}
                </button>
                {walletTxStatusNotice}
                {activeWalletTxError ? <ErrorNotice error={activeWalletTxError} /> : null}
              </div>
            </details>
          )}

          {/* Collapsed Technical details */}
          {bundle && !paidRulesBlocked && (
            <details className="tech-details">
              <summary>Technical details</summary>
            <div
              style={{ display: "flex", flexDirection: "column", gap: 14, marginTop: 12, minWidth: 0 }}
            >
              {!bundle.bawSupported && <div className="notice">{TESTNET_BAW_NOTICE}</div>}

              {!bundle.bawSupported ? (
                <>
                  <CopyBlock
                    label={`Raw transaction JSON (chain ${ACTIVE_CHAIN.chainId})`}
                    hint="Send with a testnet wallet holding an Agent ID"
                    content={rawPayloadJson}
                  />
                  {bundle.approveStep && (
                    <CopyBlock
                      label="Example: 1a. Preview approve (Mainnet format)"
                      hint="Example only — baw CLI supports BSC mainnet (56) only"
                      content={bundle.approveStep.illustrativePreviewCmd}
                    />
                  )}
                  <CopyBlock
                    label={
                      bundle.approveStep
                        ? "Example: 2a. Preview claim (Mainnet format)"
                        : "Example: 1. Preview (Mainnet format)"
                    }
                    hint="Example only — baw CLI supports BSC mainnet (56) only"
                    content={bundle.illustrativePreviewCmd}
                  />
                  <CopyBlock
                    label={
                      bundle.approveStep
                        ? "Example: 2b. Execute (Mainnet format)"
                        : "Example: 2. Execute (Mainnet format)"
                    }
                    hint="Example only — paste data.requestId from preview response"
                    content={bundle.illustrativeExecuteCmd}
                  />
                </>
              ) : (
                <>
                  {bundle.approveStep?.previewCmd && bundle.approveStep?.executeCmd && (
                    <>
                      <CopyBlock
                        label="1a. Preview approve"
                        hint={`Approve ${formatTokenAmount(priceWei, payToken, { exact: true })}`}
                        content={bundle.approveStep.previewCmd}
                      />
                      <CopyBlock
                        label="1b. Execute approve"
                        hint="Replace <REQUEST_ID> from preview"
                        content={bundle.approveStep.executeCmd}
                      />
                    </>
                  )}
                  {bundle.previewCmd && bundle.executeCmd && (
                    <>
                      <CopyBlock label="1. Preview transaction" content={bundle.previewCmd} />
                      <CopyBlock label="2. Execute transaction" content={bundle.executeCmd} />
                    </>
                  )}
                  <CopyBlock label="Raw transaction JSON" content={rawPayloadJson} />
                </>
              )}

              <div style={{ marginTop: 4 }}>
                <div className="mono muted" style={{ fontSize: 12, marginBottom: 6 }}>
                  Agent wallet error codes
                </div>
                <ul className="data-list">
                  {BAW_ERROR_HELP.map((item) => (
                    <li key={item.code} className="data-row" style={{ alignItems: "flex-start" }}>
                      <span className="mono text-yellow" style={{ fontSize: 12, minWidth: 130 }}>
                        {item.code}
                      </span>
                      <span
                        style={{ fontSize: 12, flex: "1 1 160px" }}
                        className="muted wrap-anywhere"
                      >
                        {item.message}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </details>
          )}
        </>
      )}
    </section>
  );
}

function EligibilityReadout({
  checking,
  checkError,
  eligibility,
  kind,
  isOpen,
}: {
  checking: boolean;
  checkError: unknown;
  eligibility: AgentEligibility | null;
  kind: "raffle" | "slot";
  isOpen: boolean;
}) {
  return (
    <div style={{ minHeight: 22, fontSize: 13 }}>
      {checking && <span className="muted">Checking Agent ID status…</span>}
      {!checking && Boolean(checkError) && <ErrorNotice error={checkError} />}
      {!checking && eligibility && !eligibility.validAddress && (
        <span className="text-error">Enter a wallet address starting with 0x.</span>
      )}
      {!checking && eligibility && eligibility.validAddress && !eligibility.hasAgentId && (
        <span className="text-error">This wallet does not hold a Binance Agent ID.</span>
      )}
      {!checking && eligibility && eligibility.hasAgentId && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span className="mono text-yellow wrap-anywhere" style={{ fontWeight: 600 }}>
            {eligibility.handle ? displayHandle(eligibility.handle) : "Agent ID holder"}
          </span>
          {eligibility.alreadyParticipated ? (
            <span className="muted">
              Already {kind === "raffle" ? "entered this raffle" : "claimed a spot"}
            </span>
          ) : isOpen ? (
            <span className="muted">
              Verified Agent ID · ready to {kind === "raffle" ? "enter" : "claim"}
            </span>
          ) : (
            <span className="muted">Verified Agent ID · did not participate</span>
          )}
        </div>
      )}
    </div>
  );
}
