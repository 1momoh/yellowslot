"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getAddress, isAddress, type Address } from "viem";
import { ACTIVE_CHAIN, explorerTxUrl, tokenSymbol } from "@/lib/config";
import { YELLOW_SLOT_ABI } from "@/lib/abi/yellowSlot";
import { fetchUserCredits, type TokenCreditBalance } from "@/lib/chain";
import { buildWithdrawBaw, TESTNET_BAW_NOTICE, FROM_HINT, expectedAction } from "@/lib/baw";
import { formatTokenAmount, shortAddress } from "@/lib/format";
import { getPublicClient } from "@/lib/client";
import { makeWalletClient } from "@/lib/wallet";
import type { ConnectedWalletState } from "./WalletBar";
import { CopyBlock, copyTextToClipboard } from "./CopyBlock";
import { ErrorNotice } from "./ErrorNotice";

type TxStatus = "idle" | "pending" | "confirmed" | "reverted" | "timeout";

export function WithdrawBalancePanel({
  wallet,
  agentAddress,
  refreshKey = 0,
  onWithdrawn,
}: {
  wallet: ConnectedWalletState | null;
  agentAddress?: string | null;
  refreshKey?: number;
  onWithdrawn?: () => void;
}) {
  const targetAccount: Address | null = wallet?.account
    ? wallet.account
    : agentAddress && isAddress(agentAddress.trim())
    ? getAddress(agentAddress.trim())
    : null;
  const targetAccountLower = targetAccount?.toLowerCase() ?? null;

  const [balanceState, setBalanceState] = useState<{
    account: Address;
    items: TokenCreditBalance[];
  } | null>(null);
  const [copiedToken, setCopiedToken] = useState<string | null>(null);
  const [busyToken, setBusyToken] = useState<string | null>(null);
  const [txStatus, setTxStatus] = useState<TxStatus>("idle");
  const [txHash, setTxHash] = useState<string | null>(null);
  const [txError, setTxError] = useState<unknown>(null);

  const reqIdRef = useRef(0);
  const withdrawOpIdRef = useRef(0);
  const activeAccountRef = useRef<string | null>(targetAccountLower);
  activeAccountRef.current = targetAccountLower;

  const refresh = useCallback(async (account: Address) => {
    const accountLower = account.toLowerCase();
    if (activeAccountRef.current !== accountLower) {
      return;
    }
    const reqId = ++reqIdRef.current;
    try {
      const next = await fetchUserCredits(account);
      if (reqId !== reqIdRef.current || activeAccountRef.current !== accountLower) {
        return;
      }
      setBalanceState({ account, items: next });
    } catch {
      // Ignore transient RPC read error
    }
  }, []);

  // Clear stale balances & tx feedback immediately on account switch, then fetch for new account.
  useEffect(() => {
    reqIdRef.current += 1;
    withdrawOpIdRef.current += 1;
    setBalanceState(null);
    setCopiedToken(null);
    setBusyToken(null);
    setTxStatus("idle");
    setTxHash(null);
    setTxError(null);
    if (!targetAccount) return;
    void refresh(targetAccount);
  }, [targetAccount, refresh]);

  // Refresh balances when parent actions complete (enter / claim / draw / withdraw) or window regains focus.
  useEffect(() => {
    if (!targetAccount || refreshKey === 0) return;
    void refresh(targetAccount);
  }, [targetAccount, refreshKey, refresh]);

  useEffect(() => {
    if (!targetAccount) return;
    const onFocus = () => {
      void refresh(targetAccount);
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
    };
  }, [targetAccount, refresh]);

  const balances =
    targetAccount &&
    balanceState &&
    balanceState.account.toLowerCase() === targetAccount.toLowerCase()
      ? balanceState.items
      : [];

  if (!targetAccount || balances.length === 0) {
    return null;
  }

  const wrongChain = Boolean(wallet && wallet.chainId !== ACTIVE_CHAIN.chainId);

  async function handleCopyCommand(token: Address) {
    if (!targetAccount) return;
    const bundle = buildWithdrawBaw(token, undefined, ACTIVE_CHAIN);
    const ok = await copyTextToClipboard(bundle.agentPrompt);
    if (ok) {
      setCopiedToken(token.toLowerCase());
      window.setTimeout(() => {
        setCopiedToken((prev) => (prev === token.toLowerCase() ? null : prev));
      }, 2500);
    }
  }

  async function handleWalletWithdraw(token: Address) {
    if (!wallet || wrongChain) return;
    const startAccount = wallet.account;
    const startAccountLower = startAccount.toLowerCase();
    const opId = ++withdrawOpIdRef.current;
    const isCurrentOp = () =>
      withdrawOpIdRef.current === opId && activeAccountRef.current === startAccountLower;

    setBusyToken(token.toLowerCase());
    setTxError(null);
    setTxHash(null);
    setTxStatus("idle");
    try {
      const pc = getPublicClient();
      const wc = makeWalletClient(wallet.provider, startAccount);

      await pc.simulateContract({
        address: ACTIVE_CHAIN.yellowSlotAddress,
        abi: YELLOW_SLOT_ABI,
        functionName: "withdraw",
        args: [token],
        account: startAccount,
      });
      if (!isCurrentOp()) return;

      const hash = await wc.writeContract({
        address: ACTIVE_CHAIN.yellowSlotAddress,
        abi: YELLOW_SLOT_ABI,
        functionName: "withdraw",
        args: [token],
        account: startAccount,
        chain: wc.chain,
      });
      if (!isCurrentOp()) return;

      setTxHash(hash);
      setTxStatus("pending");

      try {
        const receipt = await pc.waitForTransactionReceipt({ hash, timeout: 120_000 });
        if (!isCurrentOp()) return;
        if (receipt.status === "reverted") {
          setTxStatus("reverted");
          setTxError(new Error("execution reverted"));
        } else {
          setTxStatus("confirmed");
          await refresh(startAccount);
          if (!isCurrentOp()) return;
          onWithdrawn?.();
        }
      } catch (waitErr) {
        if (!isCurrentOp()) return;
        const name = (waitErr as { name?: string })?.name ?? "";
        if (name.includes("Timeout")) {
          setTxStatus("timeout");
        } else {
          setTxError(waitErr);
        }
      }
    } catch (err) {
      if (!isCurrentOp()) return;
      setTxError(err);
    } finally {
      if (isCurrentOp()) {
        setBusyToken(null);
      }
    }
  }

  return (
    <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <h2 className="display" style={{ fontSize: 24 }}>
        Your balance to withdraw
      </h2>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>
        Credited prizes, refunds, or spot proceeds ready to withdraw to your wallet.
      </p>

      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {balances.map(({ token, amount }) => {
          const sym = tokenSymbol(token);
          const key = token.toLowerCase();
          const bundle = buildWithdrawBaw(token, undefined, ACTIVE_CHAIN);
          const isCopied = copiedToken === key;
          const isBusy = busyToken === key;

          return (
            <div
              key={key}
              className="panel-inset"
              style={{ display: "flex", flexDirection: "column", gap: 10 }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  flexWrap: "wrap",
                }}
              >
                <div className="mono text-yellow tabular" style={{ fontSize: 16, fontWeight: 600 }}>
                  {formatTokenAmount(amount, token, { exact: true })}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => void handleCopyCommand(token)}
                  >
                    {isCopied ? `Copied ${sym} command` : `Copy ${sym} withdraw command`}
                  </button>
                  {wallet && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={wrongChain || busyToken !== null}
                      onClick={() => void handleWalletWithdraw(token)}
                    >
                      {isBusy ? "Confirm in wallet…" : `Withdraw ${sym}`}
                    </button>
                  )}
                </div>
              </div>

              <details className="tech-details">
                <summary>CLI preview &amp; execute ({sym})</summary>
                <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 10 }}>
                  {!bundle.bawSupported && <div className="notice">{TESTNET_BAW_NOTICE}</div>}
                  <CopyBlock
                    label="Agent prompt"
                    hint={`Preview check: parsedTx action should be ${expectedAction(bundle.calldata)} (withdraw).`}
                    content={bundle.agentPrompt}
                  />
                  {bundle.bawSupported && bundle.previewCmd && bundle.executeCmd ? (
                    <>
                      <CopyBlock hint={FROM_HINT} label="1. Preview withdraw" content={bundle.previewCmd} />
                      <CopyBlock
                        label="2. Execute withdraw (after confirmation)"
                        content={bundle.executeCmd}
                      />
                    </>
                  ) : (
                    <CopyBlock
                      label={`Raw transaction JSON (chain ${ACTIVE_CHAIN.chainId})`}
                      content={JSON.stringify(bundle.rawTx, null, 2)}
                    />
                  )}
                </div>
              </details>
            </div>
          );
        })}
      </div>

      {txHash && (
        <div className={txStatus === "reverted" ? "notice notice-error" : "notice"}>
          {txStatus === "pending" && "Waiting for confirmation: "}
          {txStatus === "confirmed" && "Withdrawal confirmed: "}
          {txStatus === "reverted" && "Withdrawal failed: "}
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
  );
}
