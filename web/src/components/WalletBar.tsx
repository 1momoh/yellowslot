"use client";

import { useEffect, useState } from "react";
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

  useEffect(() => {
    return discoverWallets(setDiscovered);
  }, []);

  useEffect(() => {
    if (!wallet?.provider?.on) return;
    const handleAccounts = (accs: unknown) => {
      const list = accs as string[];
      if (!list || list.length === 0) {
        onChange(null);
      } else {
        onChange({ ...wallet, account: list[0] as Address });
      }
    };
    const handleChain = (hex: unknown) => {
      const nextId = parseInt(String(hex), 16);
      if (!Number.isNaN(nextId)) {
        onChange({ ...wallet, chainId: nextId });
      }
    };
    wallet.provider.on("accountsChanged", handleAccounts);
    wallet.provider.on("chainChanged", handleChain);
    return () => {
      wallet.provider.removeListener?.("accountsChanged", handleAccounts);
      wallet.provider.removeListener?.("chainChanged", handleChain);
    };
  }, [wallet, onChange]);

  async function handleConnect(w: DiscoveredWallet) {
    setBusy(true);
    setError(null);
    try {
      const { account, chainId } = await connectProvider(w.provider);
      onChange({ account, chainId, provider: w.provider, walletName: w.name });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSwitch() {
    if (!wallet) return;
    setBusy(true);
    setError(null);
    try {
      await switchToActiveChain(wallet.provider);
      onChange({ ...wallet, chainId: ACTIVE_CHAIN.chainId });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const wrongChain = wallet && wallet.chainId !== ACTIVE_CHAIN.chainId;

  return (
    <div
      className={compact ? "panel-inset" : "panel"}
      style={{ display: "flex", flexDirection: "column", gap: 12 }}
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
        <div>
          <div style={{ fontWeight: 600, fontSize: 14 }}>
            {wallet ? `Connected: ${wallet.walletName}` : "Browser wallet"}
          </div>
          {wallet ? (
            <div className="mono" style={{ fontSize: 13, color: "var(--yellow)", marginTop: 2 }}>
              {shortAddress(wallet.account)} (chain {wallet.chainId})
            </div>
          ) : (
            <div className="muted" style={{ fontSize: 13 }}>
              {discovered.length > 0
                ? "Connect an injected browser wallet (EIP-6963 / EIP-1193)."
                : "No browser wallet detected. Install MetaMask, Rabby, or Binance Web3 extension."}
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
              Switch to {ACTIVE_CHAIN.name} ({ACTIVE_CHAIN.chainId})
            </button>
          )}

          {wallet && (
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy}
              onClick={() => onChange(null)}
            >
              Disconnect
            </button>
          )}
        </div>
      </div>

      {wrongChain && (
        <div className="notice notice-error">
          Your wallet is on chain {wallet.chainId}. Switch to {ACTIVE_CHAIN.name} (chain{" "}
          {ACTIVE_CHAIN.chainId}) to send transactions.
        </div>
      )}

      {error && (
        <div className="text-error" style={{ fontSize: 13 }}>
          {error}
        </div>
      )}
    </div>
  );
}
