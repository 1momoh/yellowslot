"use client";

import { useEffect, useState } from "react";
import type { Address } from "viem";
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

export function BawPanel({
  kind,
  dropId,
  payToken = ZERO_ADDRESS,
  priceWei = 0n,
  isOpen,
}: {
  kind: "raffle" | "slot";
  dropId: number;
  payToken?: Address;
  priceWei?: bigint;
  isOpen: boolean;
}) {
  const [walletInput, setWalletInput] = useState("");
  const [checking, setChecking] = useState(false);
  const [eligibility, setEligibility] = useState<AgentEligibility | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);

  useEffect(() => {
    const trimmed = walletInput.trim();
    if (!trimmed) {
      setEligibility(null);
      setCheckError(null);
      return;
    }

    let cancelled = false;
    setChecking(true);
    setCheckError(null);

    const timer = window.setTimeout(async () => {
      try {
        const res = await checkAgentEligibility(trimmed, kind, dropId);
        if (!cancelled) setEligibility(res);
      } catch (err) {
        if (!cancelled) setCheckError(String(err));
      } finally {
        if (!cancelled) setChecking(false);
      }
    }, 300);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [walletInput, kind, dropId]);

  const validFrom = eligibility?.validAddress ? walletInput.trim() : undefined;
  const bundle =
    kind === "raffle"
      ? buildEnterRaffleBaw(BigInt(dropId), validFrom, ACTIVE_CHAIN)
      : buildClaimSlotBaw(BigInt(dropId), payToken, priceWei, validFrom, ACTIVE_CHAIN);

  const actionTitle = kind === "raffle" ? "Enter with your agent" : "Claim with your agent";

  return (
    <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <div>
        <h2 className="display" style={{ fontSize: 32 }}>
          {actionTitle}
        </h2>
        <p className="muted" style={{ margin: "6px 0 0", fontSize: 14 }}>
          Binance Agent ID wallets run via the <code className="mono">baw</code> CLI rather than a
          browser extension. Paste your agent wallet address to check eligibility and fill in{" "}
          <code className="mono">--from</code>.
        </p>
      </div>

      {ACTIVE_CHAIN.isTestnet && <div className="notice">{TESTNET_BAW_NOTICE}</div>}

      {!isOpen && (
        <div className="notice">
          This {kind === "raffle" ? "raffle" : "slot drop"} is not currently accepting new entries.
          Commands are shown below for reference.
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
          {!checking && checkError && <span className="text-error">{checkError}</span>}
          {!checking && eligibility && !eligibility.validAddress && (
            <span className="text-error">Enter a valid 0x wallet address.</span>
          )}
          {!checking && eligibility && eligibility.validAddress && !eligibility.handle && (
            <span className="text-error">No Agent ID on this wallet</span>
          )}
          {!checking && eligibility && eligibility.handle && (
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <span className="mono text-yellow" style={{ fontWeight: 600 }}>
                {displayHandle(eligibility.handle)}
              </span>
              {eligibility.alreadyParticipated ? (
                <span className="muted">
                  Already {kind === "raffle" ? "entered this raffle" : "claimed this slot drop"}
                </span>
              ) : (
                <span className="muted">Eligible to {kind === "raffle" ? "enter" : "claim"}</span>
              )}
            </div>
          )}
        </div>
      </div>

      {bundle.approveStep && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>
            Step 1: Approve exact token spend ({formatTokenAmount(priceWei, payToken)})
          </div>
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

      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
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

      <CopyBlock
        label="Plain-English prompt for your AI agent"
        hint="Paste into your agent session"
        content={bundle.agentPrompt}
      />

      <details>
        <summary style={{ fontSize: 14 }}>Raw transaction JSON</summary>
        <div style={{ marginTop: 10 }}>
          <CopyBlock
            label="Raw call payload"
            content={JSON.stringify(
              bundle.approveStep
                ? { approve: bundle.approveStep.rawTx, claim: bundle.rawTx }
                : bundle.rawTx,
              null,
              2
            )}
          />
        </div>
      </details>

      <details>
        <summary style={{ fontSize: 14 }}>baw error codes and Developer Mode help</summary>
        <ul className="data-list" style={{ marginTop: 8 }}>
          {BAW_ERROR_HELP.map((item) => (
            <li key={item.code} className="data-row" style={{ alignItems: "flex-start" }}>
              <span className="mono text-yellow" style={{ fontSize: 13, minWidth: 160 }}>
                {item.code}
              </span>
              <span style={{ fontSize: 13, flex: 1 }} className="muted">
                {item.message}
              </span>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
