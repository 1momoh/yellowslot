"use client";

import { useEffect, useState } from "react";
import { isAddress, type Address } from "viem";
import { ACTIVE_CHAIN, ZERO_ADDRESS } from "@/lib/config";
import {
  BAW_ERROR_HELP,
  buildClaimSlotBaw,
  buildEnterRaffleBaw,
  TESTNET_BAW_NOTICE,
} from "@/lib/baw";
import { checkAgentEligibility, type AgentEligibility } from "@/lib/chain";
import { displayHandle, formatTokenAmount } from "@/lib/format";
import { CopyBlock } from "./CopyBlock";

interface BoundEligibility {
  key: string;
  result: AgentEligibility;
}

export function BawPanel({
  kind,
  dropId,
  payToken = ZERO_ADDRESS,
  priceWei = 0n,
  isOpen,
  unavailableReason,
}: {
  kind: "raffle" | "slot";
  dropId: bigint;
  payToken?: Address;
  priceWei?: bigint;
  isOpen: boolean;
  unavailableReason?: string | null;
}) {
  const [walletInput, setWalletInput] = useState("");
  const [checkingKey, setCheckingKey] = useState<string | null>(null);
  const [boundEligibility, setBoundEligibility] = useState<BoundEligibility | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);

  const trimmedInput = walletInput.trim();
  const currentKey = `${kind}:${dropId.toString()}:${trimmedInput.toLowerCase()}`;

  useEffect(() => {
    setBoundEligibility(null);
    setCheckError(null);

    if (!trimmedInput) {
      setCheckingKey(null);
      return;
    }

    if (!isAddress(trimmedInput)) {
      setCheckingKey(null);
      setBoundEligibility({
        key: currentKey,
        result: {
          validAddress: false,
          handle: "",
          labelhash: null,
          alreadyParticipated: false,
        },
      });
      return;
    }

    let cancelled = false;
    setCheckingKey(currentKey);

    const timer = window.setTimeout(async () => {
      try {
        const res = await checkAgentEligibility(trimmedInput, kind, dropId);
        if (!cancelled) {
          setBoundEligibility({ key: currentKey, result: res });
          setCheckError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setBoundEligibility(null);
          setCheckError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) {
          setCheckingKey((prev) => (prev === currentKey ? null : prev));
        }
      }
    }, 300);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [trimmedInput, currentKey, kind, dropId]);

  const checking = checkingKey === currentKey;
  const eligibility = boundEligibility?.key === currentKey ? boundEligibility.result : null;

  // Builders synchronously validate & checksum trimmed input with viem isAddress/getAddress
  const bundle =
    kind === "raffle"
      ? buildEnterRaffleBaw(dropId, trimmedInput, ACTIVE_CHAIN)
      : buildClaimSlotBaw(dropId, payToken, priceWei, trimmedInput, ACTIVE_CHAIN);

  const actionTitle = kind === "raffle" ? "Enter with your agent" : "Claim with your agent";
  const rawPayloadJson = JSON.stringify(
    bundle.approveStep
      ? {
          approve: bundle.approveStep.rawTx,
          claim: bundle.rawTx,
          note: "Wait for approve to confirm on-chain before sending claim (or skip approve if allowance is already sufficient).",
        }
      : bundle.rawTx,
    null,
    2
  );

  return (
    <section
      className="panel"
      style={{ display: "flex", flexDirection: "column", gap: 18, minWidth: 0 }}
    >
      <div>
        <h2 className="display" style={{ fontSize: 32 }}>
          {actionTitle}
        </h2>
        <p className="muted" style={{ margin: "6px 0 0", fontSize: 14 }}>
          Binance Agent ID wallets run via the <code className="mono">baw</code> CLI on mainnet or
          raw transactions on testnet. Paste your agent wallet address to check eligibility and fill
          in <code className="mono">--from</code>.
        </p>
      </div>

      {!bundle.bawSupported && <div className="notice">{TESTNET_BAW_NOTICE}</div>}

      {!isOpen && (
        <div className="notice">
          This {kind === "raffle" ? "raffle" : "slot drop"} is not currently accepting new entries
          {unavailableReason ? ` (${unavailableReason})` : ""}. Payloads are shown below for
          reference.
        </div>
      )}

      <div className="field">
        <label htmlFor="agent-wallet-input" className="field-label">
          Agent wallet address
        </label>
        <input
          id="agent-wallet-input"
          type="text"
          className="input input-mono"
          placeholder="0x…"
          value={walletInput}
          onChange={(e) => setWalletInput(e.target.value)}
          spellCheck={false}
          autoComplete="off"
        />
        <div style={{ minHeight: 24, fontSize: 13 }}>
          {checking && <span className="muted">Checking Agent ID registry…</span>}
          {!checking && checkError && (
            <span className="text-error wrap-anywhere">{checkError}</span>
          )}
          {!checking && eligibility && !eligibility.validAddress && (
            <span className="text-error">Enter a valid 0x wallet address.</span>
          )}
          {!checking && eligibility && eligibility.validAddress && !eligibility.handle && (
            <span className="text-error">No Agent ID on this wallet</span>
          )}
          {!checking && eligibility && eligibility.handle && (
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <span className="mono text-yellow wrap-anywhere" style={{ fontWeight: 600 }}>
                {displayHandle(eligibility.handle)}
              </span>
              {eligibility.alreadyParticipated ? (
                <span className="muted">
                  Already {kind === "raffle" ? "entered this raffle" : "claimed this slot drop"}
                </span>
              ) : !isOpen ? (
                <span className="muted">
                  Registered — not accepting entries
                  {unavailableReason ? ` (${unavailableReason})` : ""}
                </span>
              ) : (
                <span className="muted">Eligible to {kind === "raffle" ? "enter" : "claim"}</span>
              )}
            </div>
          )}
        </div>
      </div>

      {!bundle.bawSupported ? (
        <>
          <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
            <div style={{ fontWeight: 600, fontSize: 14 }}>
              Runnable testnet transaction payload (chain {ACTIVE_CHAIN.chainId})
            </div>
            <CopyBlock
              label={`Raw transaction JSON (chain ${ACTIVE_CHAIN.chainId})`}
              hint="Send with a registered testnet .ai wallet"
              content={rawPayloadJson}
            />
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
            <div style={{ fontWeight: 600, fontSize: 14 }}>
              Mainnet format (not runnable on testnet)
            </div>
            {bundle.approveStep && (
              <>
                <div className="muted" style={{ fontSize: 13 }}>
                  Step 1: Approve exact token spend (
                  {formatTokenAmount(priceWei, payToken, { exact: true })}). Wait for on-chain
                  confirmation before previewing Step 2 (or skip if existing allowance suffices).
                </div>
                <CopyBlock
                  label="1a. Preview approve — Mainnet format (not runnable on testnet)"
                  hint="Placeholder <TOKEN_MAINNET>; baw supports BSC mainnet (56) only"
                  content={bundle.approveStep.illustrativePreviewCmd}
                />
              </>
            )}
            <CopyBlock
              label={
                bundle.approveStep
                  ? "2a. Preview claim — Mainnet format (not runnable on testnet)"
                  : "1. Preview — Mainnet format (not runnable on testnet)"
              }
              hint="Placeholder <YELLOWSLOT_MAINNET>; baw supports BSC mainnet (56) only"
              content={bundle.illustrativePreviewCmd}
            />
            <CopyBlock
              label={
                bundle.approveStep
                  ? "2b. Execute — Mainnet format (not runnable on testnet)"
                  : "2. Execute — Mainnet format (not runnable on testnet)"
              }
              hint="Paste data.requestId from the preview response on mainnet"
              content={bundle.illustrativeExecuteCmd}
            />
          </div>
        </>
      ) : (
        <>
          {bundle.approveStep && bundle.approveStep.previewCmd && bundle.approveStep.executeCmd && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 14 }}>
                Step 1: Approve exact token spend (
                {formatTokenAmount(priceWei, payToken, { exact: true })})
              </div>
              <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                Wait for this approval transaction to confirm on-chain before previewing Step 2, or
                skip Step 1 if your existing allowance is already sufficient.
              </p>
              <CopyBlock
                label="1a. Preview approve"
                hint="Verify parsedTx and risks before executing"
                content={bundle.approveStep.previewCmd}
              />
              <CopyBlock
                label="1b. Execute approve"
                hint="Replace <REQUEST_ID> with data.requestId from preview"
                content={bundle.approveStep.executeCmd}
              />
            </div>
          )}

          {bundle.previewCmd && bundle.executeCmd && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 14 }}>
                {bundle.approveStep ? "Step 2: Claim slot" : "Two-step baw command"}
              </div>
              <CopyBlock
                label="1. Preview transaction"
                hint="Check simulationCode 000000000, parsedTx, and risks"
                content={bundle.previewCmd}
              />
              <CopyBlock
                label="2. Execute transaction"
                hint="Paste data.requestId from the preview response"
                content={bundle.executeCmd}
              />
            </div>
          )}

          <details>
            <summary style={{ fontSize: 14 }}>Raw transaction JSON</summary>
            <div style={{ marginTop: 10 }}>
              <CopyBlock label="Raw call payload" content={rawPayloadJson} />
            </div>
          </details>
        </>
      )}

      <CopyBlock
        label="Plain-English prompt for your AI agent"
        hint="Paste into your agent session"
        content={bundle.agentPrompt}
      />

      <details>
        <summary style={{ fontSize: 14 }}>baw error codes and Developer Mode help</summary>
        <ul className="data-list" style={{ marginTop: 8 }}>
          {BAW_ERROR_HELP.map((item) => (
            <li key={item.code} className="data-row" style={{ alignItems: "flex-start" }}>
              <span className="mono text-yellow" style={{ fontSize: 13, minWidth: 140 }}>
                {item.code}
              </span>
              <span style={{ fontSize: 13, flex: "1 1 180px" }} className="muted wrap-anywhere">
                {item.message}
              </span>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
