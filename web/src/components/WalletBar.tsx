"use client";

import { useEffect, useRef, useState } from "react";
import type { Address } from "viem";
import { ACTIVE_CHAIN } from "@/lib/config";
import {
  BINANCE_WALLET_INSTALL_URL,
  connectProvider,
  discoverBinanceWallet,
  switchToActiveChain,
  type DiscoveredWallet,
  type Eip1193Provider,
} from "@/lib/wallet";
import { shortAddress } from "@/lib/format";
import { ErrorNotice } from "./ErrorNotice";

export interface ConnectedWalletState {
  account: Address;
  chainId: number;
  provider: Eip1193Provider;
  walletName: string;
}

export function WalletBar({
  wallet,
  onChange,
  compact = false,
}: {
  wallet: ConnectedWalletState | null;
  onChange: (next: ConnectedWalletState | null) => void;
  compact?: boolean;
}) {
  const [discovered, setDiscovered] = useState<DiscoveredWallet | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const walletRef = useRef(wallet);
  walletRef.current = wallet;

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    return discoverBinanceWallet(setDiscovered);
  }, []);

  const activeProvider = wallet?.provider ?? null;

  useEffect(() => {
    if (!activeProvider?.on) return;
    const handleAccounts = (accs: unknown) => {
      const latest = walletRef.current;
      if (!latest || latest.provider !== activeProvider) return;
      const list = accs as string[];
      if (!list || list.length === 0) {
        onChangeRef.current(null);
      } else {
        onChangeRef.current({ ...latest, account: list[0] as Address });
      }
    };
    const handleChain = (hex: unknown) => {
      const latest = walletRef.current;
      if (!latest || latest.provider !== activeProvider) return;
      const nextId = parseInt(String(hex), 16);
      if (!Number.isNaN(nextId)) {
        onChangeRef.current({ ...latest, chainId: nextId });
      }
    };
    activeProvider.on("accountsChanged", handleAccounts);
    activeProvider.on("chainChanged", handleChain);
    return () => {
      activeProvider.removeListener?.("accountsChanged", handleAccounts);
      activeProvider.removeListener?.("chainChanged", handleChain);
    };
  }, [activeProvider]);

  async function handleConnect(w: DiscoveredWallet) {
    setBusy(true);
    setError(null);
    try {
      const { account, chainId } = await connectProvider(w.provider);
      onChangeRef.current({ account, chainId, provider: w.provider, walletName: w.name });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function handleSwitch() {
    const latest = walletRef.current;
    if (!latest) return;
    setBusy(true);
    setError(null);
    try {
      const verified = await switchToActiveChain(latest.provider);
      const current = walletRef.current;
      if (!current || current.provider !== latest.provider) return;
      if (!verified.account) {
        onChangeRef.current(null);
        setError(new Error("Your wallet disconnected while switching networks. Connect again."));
        return;
      }
      onChangeRef.current({
        ...current,
        account: verified.account,
        chainId: verified.chainId,
      });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const wrongChain = wallet && wallet.chainId !== ACTIVE_CHAIN.chainId;
  const networkLabel = ACTIVE_CHAIN.isTestnet ? "BNB Smart Chain Testnet" : ACTIVE_CHAIN.name;

  return (
    <div
      className={compact ? "panel-inset" : "panel"}
      style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}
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
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>
            {wallet ? `Connected: ${wallet.walletName}` : "Use Binance Wallet"}
          </div>
          {wallet ? (
            <div
              className="mono wrap-anywhere"
              style={{ fontSize: 13, color: "var(--yellow)", marginTop: 2 }}
            >
              {shortAddress(wallet.account)}
              {wrongChain ? " · wrong network" : ""}
            </div>
          ) : discovered ? (
            <div className="muted" style={{ fontSize: 13 }}>
              {discovered.isTestnetFallback
                ? "Test network: any test wallet works."
                : "Connect Binance Wallet to sign directly."}
            </div>
          ) : (
            <div className="muted" style={{ fontSize: 13 }}>
              Binance Wallet not found —{" "}
              <a
                href={BINANCE_WALLET_INSTALL_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-link"
              >
                install it
              </a>
              , or use your Agent ID wallet command above.
            </div>
          )}
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {!wallet && discovered && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={() => handleConnect(discovered)}
            >
              {discovered.isTestnetFallback ? "Connect test wallet" : "Connect Binance Wallet"}
            </button>
          )}

          {wallet && wrongChain && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={handleSwitch}
            >
              Switch to {networkLabel}
            </button>
          )}

          {wallet && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busy}
              onClick={() => onChangeRef.current(null)}
            >
              Disconnect
            </button>
          )}
        </div>
      </div>

      {wrongChain && (
        <div className="notice notice-error">Switch your wallet to {networkLabel}.</div>
      )}

      {error ? <ErrorNotice error={error} /> : null}
    </div>
  );
}
