import {
  createPublicClient,
  fallback,
  http,
  type Address,
  type AbiEvent,
  type GetLogsReturnType,
  type PublicClient,
} from "viem";
import { bsc, bscTestnet } from "viem/chains";
import { ACTIVE_CHAIN, LOG_CHUNK_SIZE, type ChainConfig } from "./config";

let cachedClient: PublicClient | null = null;

export function makePublicClient(chain: ChainConfig = ACTIVE_CHAIN): PublicClient {
  const viemChain = chain.chainId === 56 ? bsc : bscTestnet;
  const transports = chain.rpcUrls.map((url) =>
    http(url, {
      timeout: 12_000,
      retryCount: 1,
    })
  );
  return createPublicClient({
    chain: viemChain,
    transport: fallback(transports, { rank: false }),
  });
}

export function getPublicClient(): PublicClient {
  if (!cachedClient) {
    cachedClient = makePublicClient(ACTIVE_CHAIN);
  }
  return cachedClient;
}

export async function getLogsChunked<TEvent extends AbiEvent>(params: {
  client: PublicClient;
  address: Address;
  event: TEvent;
  args?: Record<string, unknown>;
  fromBlock?: bigint;
  toBlock?: bigint;
  chunkSize?: bigint;
}): Promise<GetLogsReturnType<TEvent>> {
  const {
    client,
    address,
    event,
    args,
    fromBlock = ACTIVE_CHAIN.deployBlock,
    chunkSize = LOG_CHUNK_SIZE,
  } = params;

  const latest = params.toBlock ?? (await client.getBlockNumber());
  if (latest < fromBlock) {
    return [] as unknown as GetLogsReturnType<TEvent>;
  }

  const ranges: Array<{ from: bigint; to: bigint }> = [];
  let cursor = fromBlock;
  while (cursor <= latest) {
    const end = cursor + chunkSize - 1n > latest ? latest : cursor + chunkSize - 1n;
    ranges.push({ from: cursor, to: end });
    cursor = end + 1n;
  }

  const results: GetLogsReturnType<TEvent>[] = [];
  const concurrency = 4;

  for (let i = 0; i < ranges.length; i += concurrency) {
    const slice = ranges.slice(i, i + concurrency);
    const settled = await Promise.all(
      slice.map((range) =>
        client.getLogs({
          address,
          event,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          args: args as any,
          fromBlock: range.from,
          toBlock: range.to,
        })
      )
    );
    results.push(...settled);
  }

  return results.flat() as GetLogsReturnType<TEvent>;
}
