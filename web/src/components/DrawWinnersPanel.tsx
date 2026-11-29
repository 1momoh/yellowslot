"use client";

import type { Dispatch, SetStateAction } from "react";
import { ACTIVE_CHAIN, explorerTxUrl } from "@/lib/config";
import {
  TESTNET_BAW_NOTICE,
  buildCloseAndCommitBaw,
  buildDrawBaw,
  buildDrawRaffleAgentPrompt,
  buildRefundEmptyBaw,
  FROM_HINT,
  expectedAction,
} from "@/lib/baw";
import { formatUtcDate, shortAddress } from "@/lib/format";
import { CopyBlock } from "@/components/CopyBlock";
import { ErrorNotice } from "@/components/ErrorNotice";
import { WalletBar, type ConnectedWalletState } from "@/components/WalletBar";

export type DrawActionFn = "closeAndCommit" | "draw" | "refundEmpty";

export interface DrawActionSpec {
  label: string;
  note: string;
  fn: DrawActionFn;
}

export function DrawWinnersPanel({
  raffleId,
  show,
  isCreator,
  publicDrawOpen,
  creatorDrawDeadline,
  revealWindowExpired,
  primaryAction,
  wallet,
  onWalletChange,
  wrongChain,
  txBusy,
  txHash,
  txStatus,
  txError,
  onRun,
}: {
  raffleId: bigint;
  show: boolean;
  isCreator: boolean;
  publicDrawOpen: boolean;
  creatorDrawDeadline: number;
  revealWindowExpired: boolean;
  primaryAction: DrawActionSpec | null;
  wallet: ConnectedWalletState | null;
  onWalletChange: Dispatch<SetStateAction<ConnectedWalletState | null>>;
  wrongChain: boolean;
  txBusy: boolean;
  txHash: string | null;
  txStatus: "idle" | "pending" | "confirmed" | "reverted" | "timeout";
  txError: unknown;
  onRun: (fn: DrawActionFn) => void;
}) {
  if (!show) return null;

  const commit = buildCloseAndCommitBaw(raffleId, undefined, ACTIVE_CHAIN);
  const draw = buildDrawBaw(raffleId, undefined, ACTIVE_CHAIN);
  const prompt = buildDrawRaffleAgentPrompt(raffleId, ACTIVE_CHAIN);
  const commitPreview = commit.previewCmd ?? commit.illustrativePreviewCmd;
  const drawPreview = draw.previewCmd ?? draw.illustrativePreviewCmd;
  const executeCmd = commit.executeCmd ?? commit.illustrativeExecuteCmd;
  const isRefund = primaryAction?.fn === "refundEmpty";
  const refund = isRefund ? buildRefundEmptyBaw(raffleId, undefined, ACTIVE_CHAIN) : null;

  const windowLabel = formatUtcDate(creatorDrawDeadline);
  const graceNote = publicDrawOpen
    ? "The 7-day creator window has ended, so anyone can lock in the draw and pick the winners."
    : isCreator
    ? `You have until ${windowLabel} to lock in the draw and pick the winners. After that, anyone can, so entrants are not stuck.`
    : `Only the raffle creator can lock in the draw and pick the winners until ${windowLabel}. After that, anyone can, so entrants are not stuck.`;

  const title = isCreator || publicDrawOpen ? "Draw winners" : "Waiting for the creator to draw";

  return (
    <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="ticket-meta-row">
        <h2 className="display" style={{ fontSize: 26 }}>
          {title}
        </h2>
        <span className={publicDrawOpen ? "stamp" : "stamp stamp-muted"}>
          {publicDrawOpen ? "Public fallback open" : "7-day creator window"}
        </span>
      </div>

      <p className="muted" style={{ margin: 0, fontSize: 14 }}>
        {revealWindowExpired
          ? "The previous draw window expired. Lock in a fresh target block — all entries and the prize stay safe. Then draw the winners."
          : "First lock in the draw (this freezes the entrant list and picks 3 future BNB Chain blocks). After those blocks exist, draw the winners. Each winner gets an equal share."}{" "}
        {graceNote}
      </p>

      {primaryAction && <p className="muted" style={{ margin: 0, fontSize: 14 }}>{primaryAction.note}</p>}

      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <p style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>Use Binance Wallet in the browser</p>
        {!isCreator && !publicDrawOpen && (
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            Are you the creator? Connect the wallet that created this raffle to unlock the button.
          </p>
        )}
        <WalletBar wallet={wallet} onChange={onWalletChange} compact />
        <button
          type="button"
          className="btn btn-primary btn-lg btn-full"
          disabled={!primaryAction || !wallet || wrongChain || txBusy}
          onClick={() => primaryAction && onRun(primaryAction.fn)}
        >
          {txBusy
            ? "Confirm in wallet…"
            : primaryAction
            ? primaryAction.label
            : wallet && !publicDrawOpen && !isCreator
            ? "Only the creator can draw during the 7-day window"
            : "Connect Binance Wallet to draw"}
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
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <p style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>Or ask your AI agent</p>
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>
          Copy this prompt and give it to your agent. It will run <span className="mono">closeAndCommit</span>{" "}
          then <span className="mono">draw</span>, using preview → your confirmation → execute. The
          agent&apos;s own wallet is the sender — you don&apos;t need to paste an address.
        </p>
        {!ACTIVE_CHAIN.bawSupported && (
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            {TESTNET_BAW_NOTICE}
          </p>
        )}
        {refund ? (
          <>
            <CopyBlock
              label="Refund prompt for your AI agent"
              hint={`Preview check: parsedTx action should be ${expectedAction(refund.calldata)} (refundEmpty).`}
              content={refund.agentPrompt}
            />
            <CopyBlock
              label="1. Refund prize — preview refundEmpty"
              hint={`Show the preview to the user. Wait for an explicit yes before step 2. ${FROM_HINT}`}
              content={refund.previewCmd ?? refund.illustrativePreviewCmd}
            />
            <CopyBlock
              label="2. After confirmation — execute"
              content={refund.executeCmd ?? refund.illustrativeExecuteCmd}
            />
          </>
        ) : (
          <>
        <CopyBlock
          label="Prompt for your AI agent"
          hint={`Preview check: parsedTx action should be ${expectedAction(commit.calldata)} (closeAndCommit), then ${expectedAction(draw.calldata)} (draw).`}
          content={prompt}
        />
        <details className="tech-details">
          <summary>baw commands (preview, then execute)</summary>
          <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}>
            <CopyBlock
              label="1. Lock in the draw — preview closeAndCommit"
              hint={`Show the preview to the user. Wait for an explicit yes before step 2. ${FROM_HINT}`}
              content={commitPreview}
            />
            <CopyBlock label="2. After confirmation — execute" content={executeCmd} />
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              Wait until <span className="mono">block.number</span> is at least{" "}
              <span className="mono">targetBlock + 6</span> (a few seconds after the 3 blocks are
              locked).
            </p>
            <CopyBlock
              label="3. Draw winners — preview draw"
              hint={`Show the preview to the user. Wait for an explicit yes before step 4. ${FROM_HINT}`}
              content={drawPreview}
            />
            <CopyBlock label="4. After confirmation — execute" content={executeCmd} />
          </div>
        </details>
          </>
        )}
      </div>
    </section>
  );
}
