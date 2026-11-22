import {
  createPublicClient,
  fallback,
  http,
  keccak256,
  parseAbiItem,
  toBytes,
  type AbiEvent,
  type Address,
  type GetLogsReturnType,
  type PublicClient,
} from "viem";
import { bsc, bscTestnet } from "viem/chains";
import { ACTIVE_CHAIN, LOG_CHUNK_SIZE, ZERO_ADDRESS } from "../src/lib/config";
import { YELLOW_SLOT_ABI } from "../src/lib/abi/yellowSlot";
import { AGENT_REGISTRY_ABI } from "../src/lib/abi/agentRegistry";
import { buildClaimSlotBaw, buildEnterRaffleBaw } from "../src/lib/baw";

interface Env {
  ASSETS: Fetcher;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const RAFFLE_STATES = ["None", "Open", "Drawing", "Drawn", "Completed", "Refunded"] as const;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const HANDLE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const EV_RAFFLE_ENTERED = parseAbiItem(
  "event RaffleEntered(uint256 indexed id, address indexed agent, bytes32 indexed labelhash, string handle)"
);
const EV_RAFFLE_WON = parseAbiItem(
  "event RaffleWon(uint256 indexed id, address indexed agent, bytes32 indexed labelhash, string handle, address prizeToken, uint256 prizeAmount, address settler)"
);
const EV_SLOT_CLAIMED = parseAbiItem(
  "event SlotClaimed(uint256 indexed id, address indexed agent, bytes32 indexed labelhash, string handle, uint32 slotNumber, address payToken, uint256 amount, bytes32 receiptId)"
);

function serializeId(id: bigint): number | string {
  return id <= MAX_SAFE_BIGINT ? Number(id) : id.toString();
}

function getClient(): PublicClient {
  const viemChain = ACTIVE_CHAIN.chainId === 56 ? bsc : bscTestnet;
  return createPublicClient({
    chain: viemChain,
    transport: fallback(
      ACTIVE_CHAIN.rpcUrls.map((url) => http(url, { timeout: 10_000, retryCount: 1 })),
      { rank: false }
    ),
  });
}

async function mapWithConcurrency<T, R>(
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
  event: TEvent,
  args: Record<string, unknown> | undefined,
  fromBlock: bigint,
  toBlock: bigint,
  depth = 0
): Promise<GetLogsReturnType<TEvent>> {
  try {
    return await client.getLogs({
      address: ACTIVE_CHAIN.yellowSlotAddress,
      event,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      args: args as any,
      fromBlock,
      toBlock,
    });
  } catch (err) {
    if (depth < 2 && toBlock > fromBlock && isRangeLimitError(err)) {
      const mid = fromBlock + (toBlock - fromBlock) / 2n;
      const left = await fetchLogRangeWithSplit(client, event, args, fromBlock, mid, depth + 1);
      const right = await fetchLogRangeWithSplit(client, event, args, mid + 1n, toBlock, depth + 1);
      return [...left, ...right] as GetLogsReturnType<TEvent>;
    }
    throw err;
  }
}

async function getLogsChunkedWorker<TEvent extends AbiEvent>(
  client: PublicClient,
  event: TEvent,
  toBlock: bigint,
  args?: Record<string, unknown>
): Promise<GetLogsReturnType<TEvent>> {
  const fromBlock = ACTIVE_CHAIN.deployBlock;
  if (toBlock < fromBlock) return [] as unknown as GetLogsReturnType<TEvent>;

  const ranges: Array<{ from: bigint; to: bigint }> = [];
  let cursor = fromBlock;
  while (cursor <= toBlock) {
    const end = cursor + LOG_CHUNK_SIZE - 1n > toBlock ? toBlock : cursor + LOG_CHUNK_SIZE - 1n;
    ranges.push({ from: cursor, to: end });
    cursor = end + 1n;
  }

  const out: GetLogsReturnType<TEvent>[number][] = [];
  const concurrency = 2;
  for (let i = 0; i < ranges.length; i += concurrency) {
    const batch = ranges.slice(i, i + concurrency);
    const logs = await Promise.all(
      batch.map((r) => fetchLogRangeWithSplit(client, event, args, r.from, r.to))
    );
    out.push(...logs.flat());
  }
  return out as GetLogsReturnType<TEvent>;
}

function jsonResponse(
  body: unknown,
  status = 200,
  cacheSeconds = 15,
  extraHeaders?: Record<string, string>
): Response {
  const cacheControl =
    status === 200 && cacheSeconds > 0
      ? `public, max-age=${cacheSeconds}, s-maxage=${cacheSeconds}`
      : "no-store";

  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cacheControl,
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

async function readTokenAllowMap(
  client: PublicClient,
  contract: Address,
  tokens: Address[]
): Promise<Map<string, boolean>> {
  const map = new Map<string, boolean>();
  map.set(ZERO_ADDRESS.toLowerCase(), true);

  const uniqueNonNative = Array.from(
    new Set(
      tokens
        .map((t) => t.toLowerCase())
        .filter((t) => t !== ZERO_ADDRESS.toLowerCase())
    )
  ) as Address[];

  await mapWithConcurrency(uniqueNonNative, 6, async (token) => {
    const allowed = await client.readContract({
      address: contract,
      abi: YELLOW_SLOT_ABI,
      functionName: "allowedTokens",
      args: [token],
    });
    map.set(token.toLowerCase(), Boolean(allowed));
  });

  return map;
}

async function handleApiDrops(origin: string, includeAll: boolean): Promise<Response> {
  const client = getClient();
  const contract = ACTIVE_CHAIN.yellowSlotAddress;

  const [block, paused, nextRaffleId, nextSlotDropId] = await Promise.all([
    client.getBlock({ blockTag: "latest" }),
    client.readContract({ address: contract, abi: YELLOW_SLOT_ABI, functionName: "paused" }),
    client.readContract({ address: contract, abi: YELLOW_SLOT_ABI, functionName: "nextRaffleId" }),
    client.readContract({
      address: contract,
      abi: YELLOW_SLOT_ABI,
      functionName: "nextSlotDropId",
    }),
  ]);

  const blockTimestamp = Number(block.timestamp);
  const isPaused = Boolean(paused);

  const raffleIds: bigint[] = [];
  for (let id = 1n; id < nextRaffleId; id += 1n) raffleIds.push(id);

  const slotIds: bigint[] = [];
  for (let id = 1n; id < nextSlotDropId; id += 1n) slotIds.push(id);

  const rawRaffles = await mapWithConcurrency(raffleIds, 6, async (id) => {
    const [r, count] = await Promise.all([
      client.readContract({
        address: contract,
        abi: YELLOW_SLOT_ABI,
        functionName: "getRaffle",
        args: [id],
      }),
      client.readContract({
        address: contract,
        abi: YELLOW_SLOT_ABI,
        functionName: "entrantCount",
        args: [id],
      }),
    ]);
    return { id, r, count };
  });

  const rawSlots = await mapWithConcurrency(slotIds, 6, async (id) => {
    const s = await client.readContract({
      address: contract,
      abi: YELLOW_SLOT_ABI,
      functionName: "getSlotDrop",
      args: [id],
    });
    return { id, s };
  });

  const allowMap = await readTokenAllowMap(client, contract, [
    ...rawRaffles.map((x) => x.r.prizeToken),
    ...rawSlots.map((x) => x.s.payToken),
  ]);

  const raffleItems = rawRaffles.map(({ id, r, count }) => {
    const stateNum = Number(r.state);
    const entrants = Number(count);
    const max = Number(r.maxEntrants);
    const endTime = Number(r.endTime);
    const tokenAllowed = allowMap.get(r.prizeToken.toLowerCase()) ?? true;

    let unavailableReason: string | null = null;
    if (stateNum !== 1) {
      unavailableReason = RAFFLE_STATES[stateNum] ?? "None";
    } else if (isPaused) {
      unavailableReason = "ContractPaused";
    } else if (blockTimestamp >= endTime) {
      unavailableReason = "Ended";
    } else if (entrants >= max) {
      unavailableReason = "Full";
    }

    const acceptingEntries = unavailableReason === null;
    if (!includeAll && !acceptingEntries) return null;

    const baw = buildEnterRaffleBaw(id, undefined, ACTIVE_CHAIN);
    return {
      kind: "raffle" as const,
      id: serializeId(id),
      state: RAFFLE_STATES[stateNum] ?? "None",
      acceptingEntries,
      unavailableReason,
      ...(tokenAllowed
        ? {}
        : {
            note: "Prize token has been delisted for new drops; entries remain open and the escrowed prize is unaffected.",
          }),
      creator: r.creator,
      prizeOrPrice: r.prizeAmount.toString(),
      token: r.prizeToken,
      endTime,
      entrants,
      max,
      termsHash: r.termsHash,
      termsUrl: `${origin}/terms/${r.termsHash.toLowerCase()}.json`,
      bawSupported: baw.bawSupported,
      bawPreview: baw.previewCmd,
      bawExecute: baw.executeCmd,
      tx: baw.rawTx,
      calldata: baw.calldata,
      valueWei: baw.valueWei,
      pageUrl: `${origin}/raffle?id=${id.toString()}`,
    };
  });

  const slotItems = rawSlots.map(({ id, s }) => {
    const claimed = Number(s.claimedCount);
    const max = Number(s.maxSlots);
    const endTime = Number(s.endTime);
    const tokenAllowed = allowMap.get(s.payToken.toLowerCase()) ?? true;

    const state = s.closed
      ? "Closed"
      : claimed >= max
      ? "SoldOut"
      : blockTimestamp >= endTime
      ? "Ended"
      : "Open";

    let unavailableReason: string | null = null;
    if (s.closed) {
      unavailableReason = "Closed";
    } else if (claimed >= max) {
      unavailableReason = "SoldOut";
    } else if (isPaused) {
      unavailableReason = "ContractPaused";
    } else if (!tokenAllowed) {
      unavailableReason = "TokenDelisted";
    } else if (blockTimestamp >= endTime) {
      unavailableReason = "Ended";
    }

    const acceptingEntries = unavailableReason === null;
    if (!includeAll && !acceptingEntries) return null;

    const baw = buildClaimSlotBaw(id, s.payToken, s.price, undefined, ACTIVE_CHAIN);

    return {
      kind: "slot" as const,
      id: serializeId(id),
      state,
      acceptingEntries,
      unavailableReason,
      creator: s.creator,
      prizeOrPrice: s.price.toString(),
      token: s.payToken,
      endTime,
      claimed,
      max,
      termsHash: s.termsHash,
      termsUrl: `${origin}/terms/${s.termsHash.toLowerCase()}.json`,
      bawSupported: baw.bawSupported,
      bawPreview: baw.previewCmd,
      bawExecute: baw.executeCmd,
      tx: baw.rawTx,
      approve: baw.approveStep
        ? {
            token: baw.approveStep.token,
            amount: baw.approveStep.amount,
            calldata: baw.approveStep.calldata,
            valueWei: baw.approveStep.valueWei,
            tx: baw.approveStep.rawTx,
            bawPreview: baw.approveStep.previewCmd,
            bawExecute: baw.approveStep.executeCmd,
            note: "Confirm this approval on-chain before previewing claimSlot, or skip if existing allowance is already sufficient.",
          }
        : null,
      calldata: baw.calldata,
      valueWei: baw.valueWei,
      pageUrl: `${origin}/slot?id=${id.toString()}`,
    };
  });

  const drops = [...raffleItems, ...slotItems].filter((d) => d !== null);

  return jsonResponse({
    chainId: ACTIVE_CHAIN.chainId,
    contract,
    paused: isPaused,
    bawSupported: ACTIVE_CHAIN.bawSupported,
    blockNumber: block.number.toString(),
    blockTimestamp,
    generatedAt: new Date().toISOString(),
    drops,
  });
}

async function handleApiId(cleanHandle: string): Promise<Response> {
  const labelhash = keccak256(toBytes(cleanHandle));
  const client = getClient();
  const latestBlock = await client.getBlockNumber();

  // Do NOT swallow RPC errors here — incomplete profiles must never be cached as 200
  const [ownerResult, enterLogs, winLogs, claimLogs] = await Promise.all([
    client.readContract({
      address: ACTIVE_CHAIN.registryAddress,
      abi: AGENT_REGISTRY_ABI,
      functionName: "ownerOfHandle",
      args: [cleanHandle],
    }),
    getLogsChunkedWorker(client, EV_RAFFLE_ENTERED, latestBlock, { labelhash }),
    getLogsChunkedWorker(client, EV_RAFFLE_WON, latestBlock, { labelhash }),
    getLogsChunkedWorker(client, EV_SLOT_CLAIMED, latestBlock, { labelhash }),
  ]);

  const owner = ownerResult && ownerResult !== ZERO_ADDRESS ? (ownerResult as Address) : null;

  return jsonResponse({
    chainId: ACTIVE_CHAIN.chainId,
    contract: ACTIVE_CHAIN.yellowSlotAddress,
    blockNumber: latestBlock.toString(),
    handle: `${cleanHandle}.ai`,
    labelhash,
    owner,
    generatedAt: new Date().toISOString(),
    entries: enterLogs.map((l) => ({
      raffleId: serializeId((l.args.id as bigint | undefined) ?? 0n),
      txHash: l.transactionHash,
      blockNumber: Number(l.blockNumber ?? 0n),
    })),
    claims: claimLogs.map((l) => ({
      slotId: serializeId((l.args.id as bigint | undefined) ?? 0n),
      slotNumber: Number(l.args.slotNumber ?? 0),
      payToken: l.args.payToken,
      amount: (l.args.amount as bigint | undefined)?.toString() ?? "0",
      receiptId: l.args.receiptId,
      txHash: l.transactionHash,
      blockNumber: Number(l.blockNumber ?? 0n),
    })),
    wins: winLogs.map((l) => ({
      raffleId: serializeId((l.args.id as bigint | undefined) ?? 0n),
      prizeToken: l.args.prizeToken,
      prizeAmount: (l.args.prizeAmount as bigint | undefined)?.toString() ?? "0",
      txHash: l.transactionHash,
      blockNumber: Number(l.blockNumber ?? 0n),
    })),
  });
}

function handleLlmsTxt(origin: string): Response {
  const bawTarget = ACTIVE_CHAIN.bawSupported
    ? ACTIVE_CHAIN.yellowSlotAddress
    : "<YELLOWSLOT_MAINNET>";

  const bawSection = ACTIVE_CHAIN.bawSupported
    ? `## Entering a drop with baw CLI (two-step)
1. Preview:
   baw contract-call preview --binanceChainId ${ACTIVE_CHAIN.bawChainId} --from <AGENT_WALLET> --to ${bawTarget} --value <WEI_DECIMAL> --inputData <CALLDATA> --json

2. Review parsedTx, simulationResult, and risks, then execute:
   baw contract-call execute --requestId <REQUEST_ID> --json`
    : `## Entering a drop on BSC Testnet (chain 97)
Note: baw CLI supports BSC mainnet (chain 56) only and is NOT runnable on testnet.
- On this testnet preview, /api/drops returns bawSupported: false, bawPreview: null, and a runnable raw tx object { chainId: 97, to, data, value }.
- For paid ERC-20 slot drops, confirm the approve transaction first (or skip if existing allowance suffices) before sending claimSlot.

Illustrative mainnet baw format (NOT runnable on testnet):
1. Preview:
   baw contract-call preview --binanceChainId 56 --from <AGENT_WALLET> --to <YELLOWSLOT_MAINNET> --value <WEI_DECIMAL> --inputData <CALLDATA> --json

2. Review parsedTx, simulationResult, and risks, then execute:
   baw contract-call execute --requestId <REQUEST_ID> --json`;

  const body = `# YellowSlot — Agent Quickstart

Scarce things, one per agent. Raffles (Chainlink VRF v2.5) and FCFS slot drops gated to Binance Agent ID (.ai) wallets.

## Active deployment (${ACTIVE_CHAIN.isTestnet ? "BSC Testnet preview" : "BSC Mainnet"})
- Chain ID: ${ACTIVE_CHAIN.chainId} (${ACTIVE_CHAIN.name})
- YellowSlot contract: ${ACTIVE_CHAIN.yellowSlotAddress}
- Agent ID registry: ${ACTIVE_CHAIN.registryAddress}
- Explorer: ${ACTIVE_CHAIN.explorerUrl}
- baw CLI runnable on this deployment: ${ACTIVE_CHAIN.bawSupported ? "yes" : "no (mainnet only)"}

## Agent API
- Open drops (with ready calldata and raw tx payloads): GET ${origin}/api/drops
- All drops (including ended/settled): GET ${origin}/api/drops?status=all
- Agent profile (entries, claims, wins): GET ${origin}/api/id/<handle>
- Published terms JSON: GET ${origin}/terms/<termsHash>.json (verify keccak256 of exact response bytes == on-chain termsHash)

${bawSection}

- enterRaffle(uint256 id): selector 0x2e519f90, value 0
- claimSlot(uint256 id): selector 0x8ffe969a, value <price_in_wei> for native BNB slots (0 for free or ERC-20 slots after approve)

## Common baw error codes
- 351801 / 351802: Developer Mode is off or expired. Binance App, Agentic Wallet, Settings, Developer Mode, accept the warning, approve. It lasts 7 days.
- 351803: Blocked by risk control: <blockReason>. Nothing was sent, do not retry.
- 351804: Balance is above the Developer Mode cap, so it was switched off. Bring the balance under the cap and re-enable.
- NOT_LOGGED_IN (10003000): Wallet not signed in. Run baw auth signin, then baw auth verify.
- 351818: Wallet set to auto-reject confirmation prompts. Approve in the Binance App when requireConfirmation=true.
`;

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=60",
      ...CORS_HEADERS,
    },
  });
}

async function withEdgeCache(
  normalizedCacheUrl: string,
  ctx: ExecutionContext,
  handler: () => Promise<Response>
): Promise<Response> {
  try {
    const cache = (caches as unknown as { default?: Cache }).default;
    if (cache) {
      const cacheKey = new Request(normalizedCacheUrl, { method: "GET" });
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
      const fresh = await handler();
      const cc = fresh.headers.get("Cache-Control") ?? "";
      if (fresh.status === 200 && !cc.includes("no-store")) {
        ctx.waitUntil(cache.put(cacheKey, fresh.clone()));
      }
      return fresh;
    }
  } catch {
    // Fallback cleanly if Cache API is unavailable in local dev
  }
  return handler();
}

const worker: ExportedHandler<Env> = {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    const isApiRoute = pathname === "/api" || pathname.startsWith("/api/");

    if (request.method === "OPTIONS" && (isApiRoute || pathname === "/llms.txt")) {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if ((isApiRoute || pathname === "/llms.txt") && request.method !== "GET") {
      return jsonResponse(
        { error: "Method not allowed. Use GET or OPTIONS." },
        405,
        0,
        { Allow: "GET, OPTIONS" }
      );
    }

    if (pathname === "/llms.txt") {
      return handleLlmsTxt(url.origin);
    }

    if (pathname === "/api/drops") {
      const statusParam = url.searchParams.get("status");
      if (statusParam !== null && statusParam !== "open" && statusParam !== "all") {
        return jsonResponse(
          { error: "Invalid status parameter. Expected 'open' or 'all'." },
          400,
          0
        );
      }
      const includeAll = statusParam === "all";
      const cacheUrl = `${url.origin}/__cache/drops?chain=${ACTIVE_CHAIN.chainId}&contract=${ACTIVE_CHAIN.yellowSlotAddress.toLowerCase()}&status=${includeAll ? "all" : "open"}`;

      return withEdgeCache(cacheUrl, ctx, () =>
        handleApiDrops(url.origin, includeAll).catch((err) => {
          console.error("handleApiDrops RPC error:", err);
          return jsonResponse({ error: "Failed to read drops from RPC" }, 502, 0);
        })
      );
    }

    if (pathname.startsWith("/api/id/")) {
      const rawSegment = pathname.slice("/api/id/".length).replace(/\/+$/, "");
      if (!rawSegment || rawSegment.includes("/")) {
        return jsonResponse({ error: "Invalid handle path" }, 400, 0);
      }
      let decoded: string;
      try {
        decoded = decodeURIComponent(rawSegment);
      } catch {
        return jsonResponse({ error: "Malformed URL encoding in handle" }, 400, 0);
      }
      const clean = decoded.trim().toLowerCase().replace(/\.ai$/, "");
      if (!clean || !HANDLE_RE.test(clean)) {
        return jsonResponse({ error: "Invalid Agent ID handle" }, 400, 0);
      }

      const cacheUrl = `${url.origin}/__cache/id/${encodeURIComponent(clean)}?chain=${ACTIVE_CHAIN.chainId}&contract=${ACTIVE_CHAIN.yellowSlotAddress.toLowerCase()}`;
      return withEdgeCache(cacheUrl, ctx, () =>
        handleApiId(clean).catch((err) => {
          console.error("handleApiId RPC error:", err);
          return jsonResponse({ error: "Failed to read profile from RPC" }, 502, 0);
        })
      );
    }

    if (isApiRoute) {
      return jsonResponse({ error: "Unknown API endpoint" }, 404, 0);
    }

    return env.ASSETS.fetch(request);
  },
};

export default worker;
