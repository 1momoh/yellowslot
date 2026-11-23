import {
  createPublicClient,
  type Address,
  type AbiEvent,
  type GetLogsReturnType,
  type PublicClient,
} from "viem";
import { bsc, bscTestnet } from "viem/chains";
import { ACTIVE_CHAIN, LOG_CHUNK_SIZE, type ChainConfig } from "./config";
import { rotatingTransport } from "./rpc";

let cachedClient: PublicClient | null = null;

export function makePublicClient(chain: ChainConfig = ACTIVE_CHAIN): PublicClient {
  const viemChain = chain.chainId === 56 ? bsc : bscTestnet;
  return createPublicClient({
    chain: viemChain,
    transport: rotatingTransport(chain.rpcUrls, { timeoutMs: 8_000 }),
  });
}

/** Client whose requests go only to endpoints known to serve eth_getLogs. */
export function makeLogsClient(chain: ChainConfig = ACTIVE_CHAIN): PublicClient {
  const viemChain = chain.chainId === 56 ? bsc : bscTestnet;
  return createPublicClient({
    chain: viemChain,
    transport: rotatingTransport(chain.logRpcUrls, { timeoutMs: 10_000 }),
  });
}

let cachedLogsClient: PublicClient | null = null;
export function getLogsClient(): PublicClient {
  if (!cachedLogsClient) cachedLogsClient = makeLogsClient(ACTIVE_CHAIN);
  return cachedLogsClient;
}

export function getPublicClient(): PublicClient {
  if (!cachedClient) {
    cachedClient = makePublicClient(ACTIVE_CHAIN);
  }
  return cachedClient;
}

/**
 * Runs async work over items with a strict concurrency cap (default 6).
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const cap = Math.max(1, Math.min(limit, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function run() {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: cap }, () => run()));
  return results;
}

function isRangeLimitError(err: unknown): boolean {
  const msg = String(err).toLowerCase();
  return (
    msg.includes("limit exceeded") ||
    msg.includes("range") ||
    msg.includes("too many") ||
    msg.includes("block")
  );
}

async function fetchLogRangeWithSplit<TEvent extends AbiEvent>(
  client: PublicClient,
  address: Address,
  event: TEvent,
  args: Record<string, unknown> | undefined,
  fromBlock: bigint,
  toBlock: bigint,
  depth = 0
): Promise<GetLogsReturnType<TEvent>> {
  try {
    // eth_getLogs always goes to the logs endpoint list (read endpoints may refuse log queries).
    void client;
    return await getLogsClient().getLogs({
      address,
      event,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      args: args as any,
      fromBlock,
      toBlock,
    });
  } catch (err) {
    if (depth < 2 && toBlock > fromBlock && isRangeLimitError(err)) {
      const mid = fromBlock + (toBlock - fromBlock) / 2n;
      const left = await fetchLogRangeWithSplit(client, address, event, args, fromBlock, mid, depth + 1);
      const right = await fetchLogRangeWithSplit(client, address, event, args, mid + 1n, toBlock, depth + 1);
      return [...left, ...right] as GetLogsReturnType<TEvent>;
    }
    throw err;
  }
}

export async function getLogsChunked<TEvent extends AbiEvent>(params: {
  client: PublicClient;
  address: Address;
  event: TEvent;
  args?: Record<string, unknown>;
  fromBlock?: bigint;
  toBlock?: bigint;
  chunkSize?: bigint;
  concurrency?: number;
  reverse?: boolean;
  maxItems?: number;
}): Promise<GetLogsReturnType<TEvent>> {
  const {
    client,
    address,
    event,
    args,
    fromBlock = ACTIVE_CHAIN.deployBlock,
    chunkSize = LOG_CHUNK_SIZE,
    concurrency = 3,
    reverse = false,
    maxItems,
  } = params;

  const latest = params.toBlock ?? (await client.getBlockNumber());
  if (latest < fromBlock) {
    return [] as unknown as GetLogsReturnType<TEvent>;
  }

  const ranges: Array<{ from: bigint; to: bigint }> = [];
  if (reverse) {
    let cursor = latest;
    while (cursor >= fromBlock) {
      const start = cursor - chunkSize + 1n < fromBlock ? fromBlock : cursor - chunkSize + 1n;
      ranges.push({ from: start, to: cursor });
      if (start === 0n) break;
      cursor = start - 1n;
    }
  } else {
    let cursor = fromBlock;
    while (cursor <= latest) {
      const end = cursor + chunkSize - 1n > latest ? latest : cursor + chunkSize - 1n;
      ranges.push({ from: cursor, to: end });
      cursor = end + 1n;
    }
  }

  const collected: GetLogsReturnType<TEvent>[number][] = [];
  const cap = Math.max(1, Math.min(concurrency, 4));

  for (let i = 0; i < ranges.length; i += cap) {
    const slice = ranges.slice(i, i + cap);
    const settled = await Promise.all(
      slice.map((range) =>
        fetchLogRangeWithSplit(client, address, event, args, range.from, range.to)
      )
    );
    for (const chunk of settled) {
      collected.push(...chunk);
    }
    if (maxItems !== undefined && collected.length >= maxItems) {
      break;
    }
  }

  return collected as GetLogsReturnType<TEvent>;
}
