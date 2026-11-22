"use client";

import { useEffect, useRef, useState } from "react";
import type { Address } from "viem";
import { ACTIVE_CHAIN } from "@/lib/config";
import {
  connectProvider,
  discoverWallets,
  switchToActiveChain,
  type DiscoveredWallet,
  type Eip1193Provider,
} from "@/lib/wallet";
import { shortAddress } from "@/lib/format";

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
  const [discovered, setDiscovered] = useState<DiscoveredWallet[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const walletRef = useRef(wallet);
  walletRef.current = wallet;

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    return discoverWallets(setDiscovered);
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
      setError(err instanceof Error ? err.message : String(err));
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
        setError("Your wallet disconnected while switching networks. Please connect again.");
        return;
      }
      onChangeRef.current({
        ...current,
        account: verified.account,
        chainId: verified.chainId,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const wrongChain = wallet && wallet.chainId !== ACTIVE_CHAIN.chainId;
  const networkLabel = ACTIVE_CHAIN.isTestnet ? "BNB Test Network" : ACTIVE_CHAIN.name;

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
            {wallet ? `Connected: ${wallet.walletName}` : "Your wallet"}
          </div>
          {wallet ? (
            <div className="mono wrap-anywhere" style={{ fontSize: 13, color: "var(--yellow)", marginTop: 2 }}>
              {shortAddress(wallet.account)}
              {wrongChain ? " (wrong network)" : ""}
            </div>
          ) : (
            <div className="muted" style={{ fontSize: 13 }}>
              {discovered.length > 0
                ? "Connect your browser wallet to continue."
                : "No wallet found in this browser. Open this page in a browser with a wallet installed and enabled."}
            </div>
          )}
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {!wallet &&
            discovered.map((w) => (
              <button
                key={w.id}
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => handleConnect(w)}
              >
                Connect {w.name}
              </button>
            ))}

          {wallet && wrongChain && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={handleSwitch}
            >
              Switch to {networkLabel}
            </button>
          )}

          {wallet && (
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy}
              onClick={() => onChangeRef.current(null)}
            >
              Disconnect
            </button>
          )}
        </div>
      </div>

      {wrongChain && (
        <div className="notice notice-error">
          Your wallet is on the wrong network. Switch to {networkLabel} to continue.
        </div>
      )}

      {error && (
        <div className="text-error wrap-anywhere" style={{ fontSize: 13 }}>
          {error}
        </div>
      )}
    </div>
  );
}
