import { createWalletClient, custom, type Address, type WalletClient } from "viem";
import { bsc, bscTestnet } from "viem/chains";
import { ACTIVE_CHAIN } from "./config";

export const BINANCE_WALLET_INSTALL_URL = "https://www.binance.com/en/web3wallet";

export interface Eip1193Provider {
  request: (args: { method: string; params?: unknown[] | Record<string, unknown> }) => Promise<unknown>;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
  isBinance?: boolean;
}

export interface DiscoveredWallet {
  id: string;
  name: string;
  icon?: string;
  provider: Eip1193Provider;
  isBinance: boolean;
  isTestnetFallback?: boolean;
}

interface Eip6963ProviderDetail {
  info: {
    uuid: string;
    name: string;
    icon: string;
    rdns: string;
  };
  provider: Eip1193Provider;
}

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
    binancew3w?: Eip1193Provider & { ethereum?: Eip1193Provider };
    BinanceChain?: Eip1193Provider;
  }
}

function isBinanceEip6963(detail: Eip6963ProviderDetail): boolean {
  const rdns = (detail.info.rdns ?? "").toLowerCase();
  return rdns.includes("binance") || Boolean(detail.provider?.isBinance);
}

function detectWindowBinanceProvider(): Eip1193Provider | null {
  if (typeof window === "undefined") return null;
  if (window.binancew3w?.ethereum && typeof window.binancew3w.ethereum.request === "function") {
    return window.binancew3w.ethereum;
  }
  if (window.binancew3w && typeof window.binancew3w.request === "function") {
    return window.binancew3w;
  }
  if (window.BinanceChain && typeof window.BinanceChain.request === "function") {
    return window.BinanceChain;
  }
  if (window.ethereum?.isBinance && typeof window.ethereum.request === "function") {
    return window.ethereum;
  }
  return null;
}

/**
 * Discovers Binance Wallet specifically (via EIP-6963 rdns containing "binance",
 * window.binancew3w, window.BinanceChain, or provider.isBinance).
 * On testnet only, falls back to any available injected EIP-1193 provider labelled
 * as a test wallet if Binance Wallet is not installed.
 */
export function discoverBinanceWallet(
  onUpdate: (wallet: DiscoveredWallet | null) => void
): () => void {
  if (typeof window === "undefined") return () => {};

  let binanceWallet: DiscoveredWallet | null = null;
  let testnetFallback: DiscoveredWallet | null = null;

  const emit = () => {
    if (binanceWallet) {
      onUpdate(binanceWallet);
      return;
    }

    const winBinance = detectWindowBinanceProvider();
    if (winBinance) {
      binanceWallet = {
        id: "binance-wallet-window",
        name: "Binance Wallet",
        provider: winBinance,
        isBinance: true,
      };
      onUpdate(binanceWallet);
      return;
    }

    if (ACTIVE_CHAIN.isTestnet) {
      if (testnetFallback) {
        onUpdate(testnetFallback);
        return;
      }
      if (window.ethereum && typeof window.ethereum.request === "function") {
        onUpdate({
          id: "testnet-injected",
          name: "Test wallet",
          provider: window.ethereum,
          isBinance: false,
          isTestnetFallback: true,
        });
        return;
      }
    }

    onUpdate(null);
  };

  const handler = (event: Event) => {
    const customEvent = event as CustomEvent<Eip6963ProviderDetail>;
    const detail = customEvent.detail;
    if (!detail?.provider || !detail?.info?.uuid) return;

    if (isBinanceEip6963(detail)) {
      binanceWallet = {
        id: detail.info.uuid,
        name: detail.info.name || "Binance Wallet",
        icon: detail.info.icon,
        provider: detail.provider,
        isBinance: true,
      };
      emit();
    } else if (ACTIVE_CHAIN.isTestnet && !testnetFallback) {
      testnetFallback = {
        id: detail.info.uuid,
        name: detail.info.name || "Test wallet",
        icon: detail.info.icon,
        provider: detail.provider,
        isBinance: false,
        isTestnetFallback: true,
      };
      emit();
    }
  };

  window.addEventListener("eip6963:announceProvider", handler);
  window.dispatchEvent(new Event("eip6963:requestProvider"));

  const timer = window.setTimeout(emit, 120);

  return () => {
    window.clearTimeout(timer);
    window.removeEventListener("eip6963:announceProvider", handler);
  };
}

export async function readProviderState(provider: Eip1193Provider): Promise<{
  account: Address | null;
  chainId: number;
}> {
  const [accountsRaw, chainIdHex] = await Promise.all([
    provider.request({ method: "eth_accounts" }) as Promise<string[]>,
    provider.request({ method: "eth_chainId" }) as Promise<string>,
  ]);
  const account = accountsRaw && accountsRaw.length > 0 ? (accountsRaw[0] as Address) : null;
  const chainId = parseInt(String(chainIdHex), 16);
  if (Number.isNaN(chainId)) {
    throw new Error("Could not read the network from your wallet.");
  }
  return { account, chainId };
}

export async function connectProvider(provider: Eip1193Provider): Promise<{
  account: Address;
  chainId: number;
}> {
  const accounts = (await provider.request({ method: "eth_requestAccounts" })) as string[];
  if (!accounts || accounts.length === 0) {
    throw new Error("No wallet account was shared. Please approve the connection in your wallet.");
  }
  const chainIdHex = (await provider.request({ method: "eth_chainId" })) as string;
  const chainId = parseInt(String(chainIdHex), 16);
  if (Number.isNaN(chainId)) {
    throw new Error("Could not read the network from your wallet.");
  }
  return {
    account: accounts[0] as Address,
    chainId,
  };
}

export async function switchToActiveChain(provider: Eip1193Provider): Promise<{
  account: Address | null;
  chainId: number;
}> {
  try {
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: ACTIVE_CHAIN.chainIdHex }],
    });
  } catch (err: unknown) {
    const code = (err as { code?: number })?.code;
    if (code === 4902) {
      await provider.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: ACTIVE_CHAIN.chainIdHex,
            chainName: ACTIVE_CHAIN.name,
            nativeCurrency: {
              name: ACTIVE_CHAIN.nativeSymbol,
              symbol: ACTIVE_CHAIN.nativeSymbol,
              decimals: ACTIVE_CHAIN.nativeDecimals,
            },
            rpcUrls: [...ACTIVE_CHAIN.rpcUrls],
            blockExplorerUrls: [ACTIVE_CHAIN.explorerUrl],
          },
        ],
      });
      // Adding the chain does not mean the provider switched to it automatically
      const afterAdd = await readProviderState(provider);
      if (afterAdd.chainId !== ACTIVE_CHAIN.chainId) {
        await provider.request({
          method: "wallet_switchEthereumChain",
          params: [{ chainId: ACTIVE_CHAIN.chainIdHex }],
        });
      }
    } else {
      throw err;
    }
  }

  // Always verify actual chain and account after switch
  const verified = await readProviderState(provider);
  if (verified.chainId !== ACTIVE_CHAIN.chainId) {
    const networkLabel = ACTIVE_CHAIN.isTestnet ? "the BNB Test Network" : ACTIVE_CHAIN.name;
    throw new Error(
      `Your wallet is still on another network. Please switch to ${networkLabel} in your wallet.`
    );
  }
  return verified;
}

export function makeWalletClient(provider: Eip1193Provider, account: Address): WalletClient {
  const viemChain = ACTIVE_CHAIN.chainId === 56 ? bsc : bscTestnet;
  return createWalletClient({
    account,
    chain: viemChain,
    transport: custom(provider),
  });
}
