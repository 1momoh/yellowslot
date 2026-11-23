import type { Address } from "viem";

export const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";

export interface ChainConfig {
  enabled: boolean;
  isTestnet: boolean;
  chainId: number;
  chainIdHex: `0x${string}`;
  name: string;
  nativeSymbol: string;
  nativeDecimals: number;
  /** Read calls (eth_call, eth_blockNumber, ...). Rotated with failover. */
  rpcUrls: readonly [string, ...string[]];
  /** Endpoints verified to serve eth_getLogs over LOG_CHUNK_SIZE-block ranges. Rotated with failover. */
  logRpcUrls: readonly [string, ...string[]];
  explorerUrl: string;
  yellowSlotAddress: Address;
  registryAddress: Address;
  deployBlock: bigint;
  usdtAddress: Address | null;
  usdtDecimals: number;
  /** baw CLI only supports BSC mainnet (56) today */
  bawChainId: number;
  /** True only when this deployment is a live mainnet deployment runnable via baw */
  bawSupported: boolean;
}

export const CHAINS: Record<"testnet" | "mainnet", ChainConfig> = {
  testnet: {
    enabled: true,
    isTestnet: true,
    chainId: 97,
    chainIdHex: "0x61",
    name: "BSC Testnet",
    nativeSymbol: "tBNB",
    nativeDecimals: 18,
    rpcUrls: [
      "https://data-seed-prebsc-1-s1.bnbchain.org:8545",
      "https://bsc-testnet-rpc.publicnode.com",
    ],
    logRpcUrls: [
      "https://data-seed-prebsc-1-s1.bnbchain.org:8545",
      "https://bsc-testnet-rpc.publicnode.com",
    ],
    explorerUrl: "https://testnet.bscscan.com",
    yellowSlotAddress: "0xCE04878aB534702b78937F04cCC17AF0B709Ffd0",
    registryAddress: "0x9fB7794978a72f0F4E21041b11dB07b793d0e217",
    deployBlock: 144404318n,
    usdtAddress: null,
    usdtDecimals: 18,
    bawChainId: 56,
    bawSupported: false,
  },
  mainnet: {
    enabled: true,
    isTestnet: false,
    chainId: 56,
    chainIdHex: "0x38",
    name: "BNB Smart Chain",
    nativeSymbol: "BNB",
    nativeDecimals: 18,
    // Free, keyless public endpoints, tested 23 Nov 2026 (eth_blockNumber + eth_getLogs).
    rpcUrls: [
      "https://rpc-bsc.48.club",
      "https://0.48.club",
      "https://bsc-rpc.publicnode.com",
      "https://bsc.publicnode.com",
      "https://bsc-dataseed.bnbchain.org",
      "https://bsc-dataseed1.bnbchain.org",
      "https://bsc-dataseed2.bnbchain.org",
      "https://bsc-dataseed3.bnbchain.org",
      "https://bsc-dataseed4.bnbchain.org",
      "https://bsc-dataseed1.defibit.io",
      "https://bsc-dataseed2.defibit.io",
      "https://bsc-dataseed1.ninicoin.io",
      "https://bsc-dataseed2.ninicoin.io",
      "https://bsc.meowrpc.com",
      "https://1rpc.io/bnb",
    ],
    // Only these served eth_getLogs over 4,900-block ranges (48.club caps at 5,000; publicnode at 50,000).
    // bsc-dataseed*/defibit/ninicoin: "limit exceeded"; drpc: 100 blocks; 1rpc: 50 blocks; meowrpc: unsupported.
    logRpcUrls: [
      "https://rpc-bsc.48.club",
      "https://0.48.club",
      "https://bsc-rpc.publicnode.com",
      "https://bsc.publicnode.com",
      "https://bsc-mainnet.public.blastapi.io",
    ],
    explorerUrl: "https://bscscan.com",
    // Deployed 23 Nov 2026, tx 0x5cb62d51a7b3fcee4418a6ca9801645edc109fd1211051ca64076612583c604a
    yellowSlotAddress: "0xD0196DaA5c4Bc2FcA8c3aCF3F72d0B509567f6af",
    registryAddress: "0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F",
    deployBlock: 135312612n,
    usdtAddress: "0x55d398326f99059fF775485246999027B3197955",
    usdtDecimals: 18,
    bawChainId: 56,
    bawSupported: true,
  },
};

// Production site = mainnet. For the testnet review copy, switch to CHAINS.testnet and
// run `npx wrangler deploy --name yellowslot-testnet`.
export const ACTIVE_CHAIN: ChainConfig = CHAINS.mainnet;

export const LOG_CHUNK_SIZE = 4900n;
export const MAX_DURATION_SECONDS = 30 * 24 * 60 * 60;
export const MAX_ENTRANTS = 10_000;
export const MAX_SLOTS = 10_000;
export const MIN_DRAW_BOUNTY_BNB = "0.0005";
export const MIN_DRAW_BOUNTY_WEI = 500_000_000_000_000n; // 0.0005 BNB
export const DEFAULT_DRAW_BOUNTY_BNB = "0.0005";
export const DEFAULT_DRAW_BOUNTY_WEI = 500_000_000_000_000n; // 0.0005 BNB
export const MAX_DRAW_BOUNTY_WEI = 50_000_000_000_000_000n; // 0.05 BNB
export const DRAW_FINALITY_OFFSET_BLOCKS = 6; // draw allowed from targetBlock + 6 (block.number > targetBlock + 5)
export const BSC_BLOCK_TIME_SECONDS = 0.45;
export const EIP2935_HISTORY_ADDRESS: Address = "0x0000F90827F1C53a10cb7A02335B175320002935";
export const MAX_UINT256 = (1n << 256n) - 1n;
/** Hard cap for token/native amounts (1e30 wei = 1e12 18-decimal tokens); blocks uint256.max unlimited approvals. */
export const MAX_SAFE_AMOUNT_WEI = 10n ** 30n;

export function isUnsafeAmountWei(amount: bigint): boolean {
  return amount < 0n || amount > MAX_SAFE_AMOUNT_WEI || amount === MAX_UINT256;
}

export function explorerAddressUrl(address: string, chain: ChainConfig = ACTIVE_CHAIN): string {
  return `${chain.explorerUrl}/address/${address}`;
}

export function explorerTxUrl(txHash: string, chain: ChainConfig = ACTIVE_CHAIN): string {
  return `${chain.explorerUrl}/tx/${txHash}`;
}

export function tokenSymbol(token: string, chain: ChainConfig = ACTIVE_CHAIN): string {
  if (token.toLowerCase() === ZERO_ADDRESS) {
    return chain.nativeSymbol;
  }
  if (chain.usdtAddress && token.toLowerCase() === chain.usdtAddress.toLowerCase()) {
    return "USDT";
  }
  return `${token.slice(0, 6)}…${token.slice(-4)}`;
}
