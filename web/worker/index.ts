import {
  createPublicClient,
  encodeAbiParameters,
  isAddress,
  keccak256,
  parseAbiItem,
  parseAbiParameters,
  parseEventLogs,
  toEventSelector,
  type AbiEvent,
  type Address,
  type GetLogsReturnType,
  type Hex,
  type PublicClient,
} from "viem";
import { bsc, bscTestnet } from "viem/chains";
import {
  ACTIVE_CHAIN,
  isUnsafeAmountWei,
  LOG_CHUNK_SIZE,
  MAX_DRAW_BOUNTY_WEI,
  MAX_DURATION_SECONDS,
  MAX_ENTRANTS,
  MAX_SLOTS,
  MIN_DRAW_BOUNTY_WEI,
  ZERO_ADDRESS,
} from "../src/lib/config";
import { YELLOW_SLOT_ABI } from "../src/lib/abi/yellowSlot";
import { AGENT_REGISTRY_ABI } from "../src/lib/abi/agentRegistry";
import { buildClaimSlotBaw, buildEnterRaffleBaw } from "../src/lib/baw";
import { canonicalizeJson, hashTermsString } from "../src/lib/terms";
import { rotatingTransport, rpcCall, type FetchBudget } from "../src/lib/rpc";

interface RateLimitBinding {
  limit: (options: { key: string }) => Promise<{ success: boolean }>;
}

interface Env {
  ASSETS: Fetcher;
  TERMS?: KVNamespace;
  TERMS_RL?: RateLimitBinding;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const RAFFLE_STATES = ["None", "Open", "Committed", "Completed", "Voided", "Refunded"] as const;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const UINT64_MAX = (1n << 64n) - 1n;
const HANDLE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const HASH_RE = /^0x[0-9a-f]{64}$/;
const MAX_TERMS_BYTES = 4 * 1024;
const MAX_DESCRIPTION_CHARS = 500;
const PROJECTION_TTL_SECONDS = 60;
const PROJECTION_MAX_ENTRANTS_PER_SCAN = 2000;
const PROOF_MAX_ENTRANTS = 2000;

const EV_RAFFLE_CREATED = parseAbiItem(
  "event RaffleCreated(uint256 indexed id, address indexed creator, address prizeToken, uint256 prizeAmount, uint256 drawBounty, uint64 endTime, uint32 maxEntrants, bytes32 termsHash)"
);
const EV_SLOT_DROP_CREATED = parseAbiItem(
  "event SlotDropCreated(uint256 indexed id, address indexed creator, address payToken, uint256 price, uint32 maxSlots, uint64 endTime, bytes32 termsHash)"
);
const EV_RAFFLE_ENTERED = parseAbiItem(
  "event RaffleEntered(uint256 indexed id, address indexed agent, bytes32 indexed labelhash)"
);
const EV_RAFFLE_WON = parseAbiItem(
  "event RaffleWon(uint256 indexed id, address indexed agent, bytes32 indexed labelhash, address prizeToken, uint256 prizeAmount, address settler)"
);
const EV_SLOT_CLAIMED = parseAbiItem(
  "event SlotClaimed(uint256 indexed id, address indexed agent, bytes32 indexed labelhash, uint32 slotNumber, address payToken, uint256 amount, bytes32 receiptId)"
);

interface ProfileBucket {
  entries: Array<{ raffleId: number | string; blockNumber: number }>;
  wins: Array<{
    raffleId: number | string;
    prizeToken: Address;
    prizeAmount: string;
    blockNumber: number;
  }>;
  claims: Array<{
    slotId: number | string;
    slotNumber: number;
    payToken: Address;
    amount: string;
    receiptId: Hex;
    blockNumber: number;
  }>;
  createdRaffles: Array<{
    raffleId: number | string;
    prizeToken: Address;
    prizeAmount: string;
    blockNumber: number;
  }>;
  createdSlots: Array<{
    slotId: number | string;
    payToken: Address;
    price: string;
    maxSlots: number;
    blockNumber: number;
  }>;
}

interface AgentSummaryItem {
  handle: string;
  entries: number;
  wins: number;
  claims: number;
  created: number;
}

interface EventProjection {
  chainId: number;
  contract: Address;
  blockNumber: string;
  generatedAt: string;
  expiresAt: number;
  incomplete: boolean;
  agents: AgentSummaryItem[];
  byHandle: Record<string, ProfileBucket>;
}

// In-isolate memoization for the bounded projection (keyed by chain+contract)
let cachedProjection: { key: string; expiresAt: number; data: EventProjection } | null = null;
let inflightProjection: { key: string; promise: Promise<EventProjection> } | null = null;

function serializeId(id: bigint): number | string {
  return id <= MAX_SAFE_BIGINT ? Number(id) : id.toString();
}

function getClient(): PublicClient {
  const viemChain = ACTIVE_CHAIN.chainId === 56 ? bsc : bscTestnet;
  return createPublicClient({
    chain: viemChain,
    transport: rotatingTransport(ACTIVE_CHAIN.rpcUrls, { timeoutMs: 6_000 }),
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

function isContractRevertError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; message?: string; shortMessage?: string; cause?: unknown };
  const name = e.name ?? "";
  const msg = `${e.shortMessage ?? ""} ${e.message ?? ""}`.toLowerCase();
  if (
    name === "ContractFunctionRevertedError" ||
    name === "ContractFunctionZeroDataError" ||
    msg.includes("execution reverted") ||
    msg.includes("returned no data")
  ) {
    return true;
  }
  if (e.cause && e.cause !== err) {
    return isContractRevertError(e.cause);
  }
  return false;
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

// ---------------------------------------------------------------------------
// Incremental event index (raw logs) persisted in KV so each request only scans new blocks.
// BSC makes ~192k blocks/day; rescanning from the deploy block every time would exceed Worker
// subrequest limits within days. A cron trigger keeps the index warm.
// ---------------------------------------------------------------------------
interface RawLog {
  address: string;
  topics: string[];
  data: string;
  blockNumber: string;
  blockHash?: string;
  logIndex: string;
  transactionHash: string;
  transactionIndex?: string;
}
interface LogStore {
  v: 1;
  chainId: number;
  contract: string;
  scannedTo: string; // last confirmed block fully scanned
  savedAt: number;
  logs: RawLog[];
}
const LOG_CONFIRMATIONS = 50n; // persisted part trails head by ~22 s (BSC fast finality ~2 blocks); covers lagging providers
const HTTP_LOG_MAX_CHUNKS = 6; // user requests only scan a small delta in memory (never write KV)
const CRON_LOG_MAX_CHUNKS = 40; // ~196k blocks (~24 h) per cron tick; sole KV writer
let workerEnv: Env | null = null;
let memLogStore: LogStore | null = null;

function logStoreKey(): string {
  return `logs:v1:${ACTIVE_CHAIN.chainId}:${ACTIVE_CHAIN.yellowSlotAddress.toLowerCase()}`;
}

function freshLogStore(): LogStore {
  return {
    v: 1,
    chainId: ACTIVE_CHAIN.chainId,
    contract: ACTIVE_CHAIN.yellowSlotAddress.toLowerCase(),
    scannedTo: (ACTIVE_CHAIN.deployBlock - 1n).toString(),
    savedAt: 0,
    logs: [],
  };
}

function validStore(x: unknown): x is LogStore {
  const st = x as LogStore;
  return (
    !!st &&
    st.v === 1 &&
    st.chainId === ACTIVE_CHAIN.chainId &&
    st.contract === ACTIVE_CHAIN.yellowSlotAddress.toLowerCase() &&
    typeof st.scannedTo === "string" &&
    Array.isArray(st.logs)
  );
}

/** Returns the most advanced snapshot (memory or KV) and the KV checkpoint height. */
async function loadLogStore(): Promise<{ store: LogStore; kvScannedTo: bigint }> {
  let best: LogStore | null = memLogStore && validStore(memLogStore) ? memLogStore : null;
  let kvScannedTo = -1n;
  const kv = workerEnv?.TERMS;
  if (kv) {
    try {
      const fromKv = await kv.get(logStoreKey(), "json");
      if (validStore(fromKv)) {
        kvScannedTo = BigInt(fromKv.scannedTo);
        if (!best || kvScannedTo > BigInt(best.scannedTo)) best = fromKv;
      }
    } catch {
      // KV read failure: fall back to memory / fresh scan
    }
  }
  const store = best ? { ...best, logs: [...best.logs] } : freshLogStore();
  return { store, kvScannedTo };
}

const PROJECTION_TOPICS = (): string[] =>
  [EV_RAFFLE_ENTERED, EV_RAFFLE_WON, EV_SLOT_CLAIMED, EV_RAFFLE_CREATED, EV_SLOT_DROP_CREATED].map((e) =>
    toEventSelector(e)
  );

function looksLikeRangeError(err: unknown): boolean {
  const m = String((err as { message?: string })?.message ?? err).toLowerCase();
  return m.includes("range") || m.includes("too many") || m.includes("limit exceeded") || m.includes("result");
}

async function rpcGetLogsRaw(fromBlock: bigint, toBlock: bigint, budget: FetchBudget, depth = 0): Promise<RawLog[]> {
  let res: unknown;
  try {
    res = await rpcCall(
      ACTIVE_CHAIN.logRpcUrls,
      "eth_getLogs",
      [
        {
          address: ACTIVE_CHAIN.yellowSlotAddress,
          topics: [PROJECTION_TOPICS()],
          fromBlock: `0x${fromBlock.toString(16)}`,
          toBlock: `0x${toBlock.toString(16)}`,
        },
      ],
      { timeoutMs: 8_000, maxAttempts: 3, budget }
    );
  } catch (err) {
    if (depth < 2 && toBlock > fromBlock && looksLikeRangeError(err) && budget.left > 4) {
      const mid = fromBlock + (toBlock - fromBlock) / 2n;
      const left = await rpcGetLogsRaw(fromBlock, mid, budget, depth + 1);
      const right = await rpcGetLogsRaw(mid + 1n, toBlock, budget, depth + 1);
      return [...left, ...right];
    }
    throw err;
  }
  if (!Array.isArray(res)) throw new Error("eth_getLogs returned a non-array");
  return (res as RawLog[]).map((l) => ({
    address: l.address,
    topics: l.topics,
    data: l.data,
    blockNumber: l.blockNumber,
    blockHash: l.blockHash,
    logIndex: l.logIndex,
    transactionHash: l.transactionHash,
    transactionIndex: l.transactionIndex,
  }));
}

function dedupeLogs(logs: RawLog[]): RawLog[] {
  const seen = new Set<string>();
  const out: RawLog[] = [];
  for (const l of logs) {
    const k = `${String(l.transactionHash).toLowerCase()}:${String(l.logIndex)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(l);
  }
  return out;
}

/**
 * Advance the event index toward head. HTTP requests scan a small delta in memory only;
 * the cron tick is the single KV writer (one write per tick, only when the checkpoint advanced).
 */
async function syncEventLogs(
  latest: bigint,
  mode: "http" | "cron"
): Promise<{ logs: RawLog[]; complete: boolean }> {
  const { store, kvScannedTo } = await loadLogStore();
  const budget: FetchBudget = { left: mode === "cron" ? 40 : 24 };
  const maxChunks = mode === "cron" ? CRON_LOG_MAX_CHUNKS : HTTP_LOG_MAX_CHUNKS;
  const confirmedHead = latest > LOG_CONFIRMATIONS ? latest - LOG_CONFIRMATIONS : 0n;
  let cursor = BigInt(store.scannedTo) + 1n;
  let chunks = 0;
  try {
    while (cursor <= confirmedHead && chunks < maxChunks && budget.left > (mode === "cron" ? 2 : 6)) {
      const end = cursor + LOG_CHUNK_SIZE - 1n > confirmedHead ? confirmedHead : cursor + LOG_CHUNK_SIZE - 1n;
      const raw = await rpcGetLogsRaw(cursor, end, budget);
      store.logs = dedupeLogs([...store.logs, ...raw]);
      store.scannedTo = end.toString();
      cursor = end + 1n;
      chunks++;
    }
  } catch (err) {
    if (mode === "http" && chunks === 0 && cursor <= confirmedHead) throw err;
    // otherwise keep the progress made so far
  }
  // Monotonic in-memory snapshot (never regress to an older checkpoint).
  if (!memLogStore || BigInt(store.scannedTo) > BigInt(memLogStore.scannedTo)) memLogStore = store;
  if (mode === "cron" && workerEnv?.TERMS && BigInt(store.scannedTo) > kvScannedTo) {
    store.savedAt = Date.now();
    try {
      await workerEnv.TERMS.put(logStoreKey(), JSON.stringify(store));
    } catch {
      // retried on the next tick (checkpoint still ahead of KV)
    }
  }
  const complete = cursor > confirmedHead;
  let tail: RawLog[] = [];
  if (mode === "http" && complete && latest >= cursor) {
    tail = await rpcGetLogsRaw(cursor, latest, { left: 6 }); // unconfirmed tail, never persisted
  }
  const all = dedupeLogs([...store.logs, ...tail]).filter((l) => BigInt(l.blockNumber) <= latest);
  return { logs: all, complete };
}

const PROJECTION_EVENTS = [EV_RAFFLE_ENTERED, EV_RAFFLE_WON, EV_SLOT_CLAIMED, EV_RAFFLE_CREATED, EV_SLOT_DROP_CREATED];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function getAllProjectionLogs(_client: PublicClient, toBlock: bigint): Promise<{ logs: any[]; truncated: boolean }> {
  if (toBlock < ACTIVE_CHAIN.deployBlock) return { logs: [], truncated: false };
  const { logs, complete } = await syncEventLogs(toBlock, "http");
  const decoded = parseEventLogs({
    abi: PROJECTION_EVENTS,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    logs: logs.map((l) => ({
      ...l,
      blockNumber: BigInt(l.blockNumber),
      logIndex: Number(BigInt(l.logIndex)),
      transactionIndex: l.transactionIndex ? Number(BigInt(l.transactionIndex)) : 0,
      removed: false,
    })) as any,
    strict: true,
  });
  return { logs: decoded, truncated: !complete };
}

async function getLogsChunkedWorker<TEvent extends AbiEvent>(
  client: PublicClient,
  event: TEvent,
  toBlock: bigint,
  args?: Record<string, unknown>
): Promise<{ logs: GetLogsReturnType<TEvent>; truncated: boolean }> {
  const fromBlock = ACTIVE_CHAIN.deployBlock;
  if (toBlock < fromBlock) {
    return { logs: [] as unknown as GetLogsReturnType<TEvent>, truncated: false };
  }

  const ranges: Array<{ from: bigint; to: bigint }> = [];
  let cursor = fromBlock;
  while (cursor <= toBlock) {
    const end = cursor + LOG_CHUNK_SIZE - 1n > toBlock ? toBlock : cursor + LOG_CHUNK_SIZE - 1n;
    ranges.push({ from: cursor, to: end });
    cursor = end + 1n;
  }

  const out: GetLogsReturnType<TEvent>[number][] = [];
  let truncated = false;
  const concurrency = 2;
  for (let i = 0; i < ranges.length; i += concurrency) {
    const batch = ranges.slice(i, i + concurrency);
    const logs = await Promise.all(
      batch.map((r) => fetchLogRangeWithSplit(client, event, args, r.from, r.to))
    );
    out.push(...logs.flat());
    if (out.length >= PROJECTION_MAX_ENTRANTS_PER_SCAN) {
      truncated = true;
      break;
    }
  }
  return { logs: out as GetLogsReturnType<TEvent>, truncated };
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

function normalizeWorkerHandle(raw: string | undefined): string {
  const trimmed = (raw ?? "").trim().toLowerCase();
  return trimmed.endsWith(".ai") ? trimmed.slice(0, -3) : trimmed;
}

async function readTokenAllowMap(
  client: PublicClient,
  contract: Address,
  tokens: Address[],
  blockNumber?: bigint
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
      ...(blockNumber !== undefined ? { blockNumber } : {}),
    });
    map.set(token.toLowerCase(), Boolean(allowed));
  });

  return map;
}

async function handleApiDrops(origin: string, includeAll: boolean): Promise<Response> {
  const client = getClient();
  const contract = ACTIVE_CHAIN.yellowSlotAddress;

  // BD-07: pin ALL view reads in /api/drops to one block height for snapshot consistency
  const block = await client.getBlock({ blockTag: "latest" });
  const pinnedBlock = block.number;

  const [paused, nextRaffleId, nextSlotDropId] = await Promise.all([
    client.readContract({ address: contract, abi: YELLOW_SLOT_ABI, functionName: "paused", blockNumber: pinnedBlock }),
    client.readContract({ address: contract, abi: YELLOW_SLOT_ABI, functionName: "nextRaffleId", blockNumber: pinnedBlock }),
    client.readContract({
      address: contract,
      abi: YELLOW_SLOT_ABI,
      functionName: "nextSlotDropId",
      blockNumber: pinnedBlock,
    }),
  ]);

  const blockTimestamp = Number(block.timestamp);
  const isPaused = Boolean(paused);

  const raffleIds: bigint[] = [];
  for (let id = 1n; id < nextRaffleId; id += 1n) raffleIds.push(id);

  const slotIds: bigint[] = [];
  for (let id = 1n; id < nextSlotDropId; id += 1n) slotIds.push(id);

  const rawRaffles = await mapWithConcurrency(raffleIds, 6, async (id) => {
    const [r, count, deadline, canCommit, canDraw, canVoid, canRefundEmpty] = await Promise.all([
      client.readContract({
        address: contract,
        abi: YELLOW_SLOT_ABI,
        functionName: "getRaffle",
        args: [id],
        blockNumber: pinnedBlock,
      }),
      client.readContract({
        address: contract,
        abi: YELLOW_SLOT_ABI,
        functionName: "entrantCount",
        args: [id],
        blockNumber: pinnedBlock,
      }),
      client.readContract({
        address: contract,
        abi: YELLOW_SLOT_ABI,
        functionName: "revealDeadlineBlock",
        args: [id],
        blockNumber: pinnedBlock,
      }),
      client.readContract({
        address: contract,
        abi: YELLOW_SLOT_ABI,
        functionName: "canCommit",
        args: [id],
        blockNumber: pinnedBlock,
      }),
      client.readContract({
        address: contract,
        abi: YELLOW_SLOT_ABI,
        functionName: "canDraw",
        args: [id],
        blockNumber: pinnedBlock,
      }),
      client.readContract({
        address: contract,
        abi: YELLOW_SLOT_ABI,
        functionName: "canVoid",
        args: [id],
        blockNumber: pinnedBlock,
      }),
      client.readContract({
        address: contract,
        abi: YELLOW_SLOT_ABI,
        functionName: "canRefundEmpty",
        args: [id],
        blockNumber: pinnedBlock,
      }),
    ]);
    return { id, r, count, deadline, canCommit, canDraw, canVoid, canRefundEmpty };
  });

  const rawSlots = await mapWithConcurrency(slotIds, 6, async (id) => {
    const s = await client.readContract({
      address: contract,
      abi: YELLOW_SLOT_ABI,
      functionName: "getSlotDrop",
      args: [id],
      blockNumber: pinnedBlock,
    });
    return { id, s };
  });

  const allowMap = await readTokenAllowMap(
    client,
    contract,
    [
      ...rawRaffles.map((x) => x.r.prizeToken),
      ...rawSlots.map((x) => x.s.payToken),
    ],
    pinnedBlock
  );

  const raffleItems = rawRaffles.map(
    ({ id, r, count, deadline, canCommit, canDraw, canVoid, canRefundEmpty }) => {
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

      // BD-07: omit entry calldata when entry is unavailable
      const baw = acceptingEntries ? buildEnterRaffleBaw(id, undefined, ACTIVE_CHAIN) : null;
      return {
        kind: "raffle" as const,
        id: serializeId(id),
        state: RAFFLE_STATES[stateNum] ?? "None",
        stateCode: stateNum,
        acceptingEntries,
        unavailableReason,
        tokenAllowed,
        ...(tokenAllowed
          ? {}
          : {
              note: "Prize token has been delisted for new drops; entries remain open and the escrowed prize is unaffected.",
            }),
        prizeOrPrice: r.prizeAmount.toString(),
        drawBounty: r.drawBounty.toString(),
        targetBlock: Number(r.targetBlock),
        revealDeadlineBlock: Number(deadline),
        canCommit: Boolean(canCommit),
        canDraw: Boolean(canDraw),
        canVoid: Boolean(canVoid),
        canRefundEmpty: Boolean(canRefundEmpty),
        token: r.prizeToken,
        endTime,
        entrants,
        max,
        termsHash: r.termsHash,
        termsUrl: `${origin}/terms/${r.termsHash.toLowerCase()}.json`,
        ...(baw
          ? {
              bawSupported: baw.bawSupported,
              bawPreview: baw.previewCmd,
              bawExecute: baw.executeCmd,
              tx: baw.rawTx,
              calldata: baw.calldata,
              valueWei: baw.valueWei,
            }
          : {}),
        pageUrl: `${origin}/raffle?id=${id.toString()}`,
      };
    }
  );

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

    const unsafePrice = isUnsafeAmountWei(s.price);

    let unavailableReason: string | null = null;
    if (s.closed) {
      unavailableReason = "Closed";
    } else if (claimed >= max) {
      unavailableReason = "SoldOut";
    } else if (isPaused) {
      unavailableReason = "ContractPaused";
    } else if (!tokenAllowed) {
      unavailableReason = "TokenDelisted";
    } else if (unsafePrice) {
      unavailableReason = "UnsupportedPrice";
    } else if (blockTimestamp >= endTime) {
      unavailableReason = "Ended";
    }

    const acceptingEntries = unavailableReason === null;
    if (!includeAll && !acceptingEntries) return null;

    // BD-07: omit entry calldata when claiming is unavailable
    const baw =
      acceptingEntries && !unsafePrice
        ? buildClaimSlotBaw(id, s.payToken, s.price, undefined, ACTIVE_CHAIN)
        : null;

    return {
      kind: "slot" as const,
      id: serializeId(id),
      state,
      closed: s.closed,
      acceptingEntries,
      unavailableReason,
      tokenAllowed,
      prizeOrPrice: s.price.toString(),
      token: s.payToken,
      endTime,
      claimed,
      max,
      termsHash: s.termsHash,
      termsUrl: `${origin}/terms/${s.termsHash.toLowerCase()}.json`,
      ...(baw
        ? {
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
          }
        : {}),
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

async function buildEventProjection(): Promise<EventProjection> {
  const client = getClient();
  const latestBlock = await client.getBlockNumber();

  // Scan ONLY YellowSlot's own events. Any RPC failure throws so we never cache partial data or return a false 404.
  // One eth_getLogs per block chunk for all five events (keeps Worker subrequests and RPC rate use low).
  const allRes = await getAllProjectionLogs(client, latestBlock);
  const pick = (name: string) => ({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    logs: allRes.logs.filter((l: any) => l.eventName === name) as any[],
    truncated: allRes.truncated,
  });
  const enterRes = pick(EV_RAFFLE_ENTERED.name);
  const winRes = pick(EV_RAFFLE_WON.name);
  const claimRes = pick(EV_SLOT_CLAIMED.name);
  const createdRaffleRes = pick(EV_RAFFLE_CREATED.name);
  const createdSlotRes = pick(EV_SLOT_DROP_CREATED.name);

  const incomplete =
    enterRes.truncated ||
    winRes.truncated ||
    claimRes.truncated ||
    createdRaffleRes.truncated ||
    createdSlotRes.truncated;

  const enterLogs = enterRes.logs;
  const winLogs = winRes.logs;
  const claimLogs = claimRes.logs;
  const createdRaffleLogs = createdRaffleRes.logs;
  const createdSlotLogs = createdSlotRes.logs;

  const uniqueAddresses = new Set<string>();
  for (const l of enterLogs) {
    if (l.args.agent) uniqueAddresses.add((l.args.agent as Address).toLowerCase());
  }
  for (const l of winLogs) {
    if (l.args.agent) uniqueAddresses.add((l.args.agent as Address).toLowerCase());
  }
  for (const l of claimLogs) {
    if (l.args.agent) uniqueAddresses.add((l.args.agent as Address).toLowerCase());
  }
  for (const l of createdRaffleLogs) {
    if (l.args.creator) uniqueAddresses.add((l.args.creator as Address).toLowerCase());
  }
  for (const l of createdSlotLogs) {
    if (l.args.creator) uniqueAddresses.add((l.args.creator as Address).toLowerCase());
  }

  // Off-chain display-only address->handle resolution.
  // Contract reverts / empty responses mean no display handle; RPC/network errors abort the projection.
  const handleByAddr = new Map<string, string>();
  // One multicall per 200 addresses instead of one eth_call per address (Worker subrequest budget).
  const addrList = Array.from(uniqueAddresses) as Address[];
  for (let i = 0; i < addrList.length; i += 200) {
    const batch = addrList.slice(i, i + 200);
    const results = await client.multicall({
      contracts: batch.map((account) => ({
        address: ACTIVE_CHAIN.registryAddress,
        abi: AGENT_REGISTRY_ABI,
        functionName: "handleOf" as const,
        args: [account] as const,
      })),
      allowFailure: true,
    });
    if (batch.length > 0 && results.every((r) => r.status !== "success")) {
      // Whole batch failed: likely an RPC failure, not missing handles. Abort so nothing partial is cached.
      throw new Error("handle multicall failed");
    }
    results.forEach((r, j) => {
      // A failed sub-call (revert / missing handleOf) just means no display handle.
      if (r.status !== "success") return;
      const norm = normalizeWorkerHandle(r.result as string);
      if (norm) handleByAddr.set(batch[j].toLowerCase(), norm);
    });
  }

  const byHandle: Record<string, ProfileBucket> = {};
  const touch = (handle: string): ProfileBucket => {
    let bucket = byHandle[handle];
    if (!bucket) {
      bucket = { entries: [], wins: [], claims: [], createdRaffles: [], createdSlots: [] };
      byHandle[handle] = bucket;
    }
    return bucket;
  };

  for (const l of enterLogs) {
    const addr = (l.args.agent as Address | undefined)?.toLowerCase();
    const h = addr ? handleByAddr.get(addr) : undefined;
    if (!h) continue;
    touch(h).entries.push({
      raffleId: serializeId((l.args.id as bigint | undefined) ?? 0n),
      blockNumber: Number(l.blockNumber ?? 0n),
    });
  }

  for (const l of winLogs) {
    const addr = (l.args.agent as Address | undefined)?.toLowerCase();
    const h = addr ? handleByAddr.get(addr) : undefined;
    if (!h) continue;
    touch(h).wins.push({
      raffleId: serializeId((l.args.id as bigint | undefined) ?? 0n),
      prizeToken: l.args.prizeToken as Address,
      prizeAmount: (l.args.prizeAmount as bigint | undefined)?.toString() ?? "0",
      blockNumber: Number(l.blockNumber ?? 0n),
    });
  }

  for (const l of claimLogs) {
    const addr = (l.args.agent as Address | undefined)?.toLowerCase();
    const h = addr ? handleByAddr.get(addr) : undefined;
    if (!h) continue;
    touch(h).claims.push({
      slotId: serializeId((l.args.id as bigint | undefined) ?? 0n),
      slotNumber: Number(l.args.slotNumber ?? 0),
      payToken: l.args.payToken as Address,
      amount: (l.args.amount as bigint | undefined)?.toString() ?? "0",
      receiptId: l.args.receiptId as Hex,
      blockNumber: Number(l.blockNumber ?? 0n),
    });
  }

  for (const l of createdRaffleLogs) {
    const addr = (l.args.creator as Address | undefined)?.toLowerCase();
    const h = addr ? handleByAddr.get(addr) : undefined;
    if (!h) continue;
    touch(h).createdRaffles.push({
      raffleId: serializeId((l.args.id as bigint | undefined) ?? 0n),
      prizeToken: l.args.prizeToken as Address,
      prizeAmount: (l.args.prizeAmount as bigint | undefined)?.toString() ?? "0",
      blockNumber: Number(l.blockNumber ?? 0n),
    });
  }

  for (const l of createdSlotLogs) {
    const addr = (l.args.creator as Address | undefined)?.toLowerCase();
    const h = addr ? handleByAddr.get(addr) : undefined;
    if (!h) continue;
    touch(h).createdSlots.push({
      slotId: serializeId((l.args.id as bigint | undefined) ?? 0n),
      payToken: l.args.payToken as Address,
      price: (l.args.price as bigint | undefined)?.toString() ?? "0",
      maxSlots: Number(l.args.maxSlots ?? 0),
      blockNumber: Number(l.blockNumber ?? 0n),
    });
  }

  const agents: AgentSummaryItem[] = Object.entries(byHandle)
    .map(([handle, b]) => ({
      handle,
      entries: b.entries.length,
      wins: b.wins.length,
      claims: b.claims.length,
      created: b.createdRaffles.length + b.createdSlots.length,
    }))
    .sort(
      (a, b) =>
        b.entries + b.wins + b.claims + b.created - (a.entries + a.wins + a.claims + a.created) ||
        a.handle.localeCompare(b.handle)
    );

  const generatedAt = new Date().toISOString();
  const expiresAt = Date.now() + PROJECTION_TTL_SECONDS * 1000;

  return {
    chainId: ACTIVE_CHAIN.chainId,
    contract: ACTIVE_CHAIN.yellowSlotAddress,
    blockNumber: latestBlock.toString(),
    generatedAt,
    expiresAt,
    incomplete,
    agents,
    byHandle,
  };
}

async function getEventProjection(origin: string, ctx: ExecutionContext): Promise<EventProjection> {
  const key = `${ACTIVE_CHAIN.chainId}:${ACTIVE_CHAIN.yellowSlotAddress.toLowerCase()}`;
  const now = Date.now();
  if (
    cachedProjection &&
    cachedProjection.key === key &&
    !cachedProjection.data.incomplete &&
    cachedProjection.expiresAt > now
  ) {
    return cachedProjection.data;
  }

  const cacheUrl = `${origin}/__cache/projection?chain=${ACTIVE_CHAIN.chainId}&contract=${ACTIVE_CHAIN.yellowSlotAddress.toLowerCase()}`;
  try {
    const cache = (caches as unknown as { default?: Cache }).default;
    if (cache) {
      const hit = await cache.match(new Request(cacheUrl, { method: "GET" }));
      if (hit) {
        const parsed = (await hit.json()) as EventProjection;
        if (
          parsed &&
          parsed.chainId === ACTIVE_CHAIN.chainId &&
          typeof parsed.contract === "string" &&
          parsed.contract.toLowerCase() === ACTIVE_CHAIN.yellowSlotAddress.toLowerCase() &&
          !parsed.incomplete &&
          typeof parsed.expiresAt === "number" &&
          parsed.expiresAt > now
        ) {
          // Share the exact same expiry across edge and isolate caches
          cachedProjection = { key, expiresAt: parsed.expiresAt, data: parsed };
          return parsed;
        }
      }
    }
  } catch {
    // ignore edge cache read errors
  }

  if (inflightProjection && inflightProjection.key === key) {
    return inflightProjection.promise;
  }

  const promise = buildEventProjection()
    .then((data) => {
      // Never cache incomplete/truncated projections
      if (!data.incomplete) {
        cachedProjection = {
          key,
          expiresAt: data.expiresAt,
          data,
        };
        try {
          const cache = (caches as unknown as { default?: Cache }).default;
          if (cache) {
            const ttl = Math.max(1, Math.floor((data.expiresAt - Date.now()) / 1000));
            const resp = new Response(JSON.stringify(data), {
              status: 200,
              headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": `public, max-age=${ttl}, s-maxage=${ttl}`,
              },
            });
            ctx.waitUntil(cache.put(new Request(cacheUrl, { method: "GET" }), resp));
          }
        } catch {
          // ignore edge cache write errors
        }
      }
      return data;
    })
    .finally(() => {
      if (inflightProjection?.key === key) {
        inflightProjection = null;
      }
    });

  inflightProjection = { key, promise };
  return promise;
}

async function handleApiId(
  cleanHandle: string,
  origin: string,
  ctx: ExecutionContext
): Promise<Response> {
  const projection = await getEventProjection(origin, ctx);
  if (projection.incomplete) {
    return jsonResponse(
      {
        error: "Activity index is partial (event scan cap reached). Try again or query logs directly.",
        partial: true,
        blockNumber: projection.blockNumber,
      },
      503,
      0
    );
  }
  const bucket = projection.byHandle[cleanHandle];
  if (!bucket) {
    return jsonResponse({ error: "No YellowSlot activity for this name" }, 404, 0);
  }
  const remainingTtl = Math.max(1, Math.floor((projection.expiresAt - Date.now()) / 1000));
  return jsonResponse(
    {
      chainId: projection.chainId,
      contract: projection.contract,
      blockNumber: projection.blockNumber,
      handle: `${cleanHandle}.ai`,
      generatedAt: projection.generatedAt,
      ...bucket,
    },
    200,
    remainingTtl
  );
}

async function handleApiAgents(origin: string, ctx: ExecutionContext): Promise<Response> {
  const projection = await getEventProjection(origin, ctx);
  if (projection.incomplete) {
    return jsonResponse(
      {
        error: "Activity index is partial (event scan cap reached). Try again or query logs directly.",
        partial: true,
        blockNumber: projection.blockNumber,
      },
      503,
      0
    );
  }
  const remainingTtl = Math.max(1, Math.floor((projection.expiresAt - Date.now()) / 1000));
  return jsonResponse(
    {
      chainId: projection.chainId,
      contract: projection.contract,
      blockNumber: projection.blockNumber,
      generatedAt: projection.generatedAt,
      agents: projection.agents,
    },
    200,
    remainingTtl
  );
}

async function readEntrantKeysPinned(
  client: PublicClient,
  contract: Address,
  raffleId: bigint,
  entrantCount: number,
  blockNumber: bigint
): Promise<Hex[]> {
  if (entrantCount === 0) return [];

  // Batch entrant reads with multicall chunks (100 per batch, max 4 concurrent batches)
  const chunkSize = 100;
  const chunks: number[][] = [];
  for (let start = 0; start < entrantCount; start += chunkSize) {
    const end = Math.min(entrantCount, start + chunkSize);
    chunks.push(Array.from({ length: end - start }, (_, i) => start + i));
  }

  try {
    const batchResults = await mapWithConcurrency(chunks, 4, async (indices) => {
      const results = await client.multicall({
        blockNumber,
        allowFailure: false,
        contracts: indices.map((idx) => ({
          address: contract,
          abi: YELLOW_SLOT_ABI,
          functionName: "entrantAt" as const,
          args: [raffleId, BigInt(idx)] as const,
        })),
      });
      return results.map((tuple) => tuple[1] as Hex);
    });
    return batchResults.flat();
  } catch {
    // Fallback to bounded concurrent pinned reads if multicall is unavailable on the RPC
    const indices = Array.from({ length: entrantCount }, (_, i) => i);
    return mapWithConcurrency(indices, 8, async (idx) => {
      const [, labelhash] = await client.readContract({
        address: contract,
        abi: YELLOW_SLOT_ABI,
        functionName: "entrantAt",
        args: [raffleId, BigInt(idx)],
        blockNumber,
      });
      return labelhash;
    });
  }
}

async function handleApiProof(raffleId: bigint): Promise<Response> {
  const client = getClient();
  const contract = ACTIVE_CHAIN.yellowSlotAddress;

  // Pin all proof reads to one block number for snapshot consistency
  const blockNumber = await client.getBlockNumber();

  const [r, count] = await Promise.all([
    client.readContract({
      address: contract,
      abi: YELLOW_SLOT_ABI,
      functionName: "getRaffle",
      args: [raffleId],
      blockNumber,
    }),
    client.readContract({
      address: contract,
      abi: YELLOW_SLOT_ABI,
      functionName: "entrantCount",
      args: [raffleId],
      blockNumber,
    }),
  ]);

  const stateNum = Number(r.state);
  if (stateNum === 0) {
    return jsonResponse({ error: "Raffle not found" }, 404, 0);
  }

  const targetBlockNum = Number(r.targetBlock);
  const entrantCount = Number(count);
  if (entrantCount > PROOF_MAX_ENTRANTS) {
    return jsonResponse(
      {
        error: "Raffle is too large for this endpoint; recompute from on-chain logs.",
        chainId: ACTIVE_CHAIN.chainId,
        contract,
        deployBlock: ACTIVE_CHAIN.deployBlock.toString(),
        raffleId: serializeId(raffleId),
        targetBlock: targetBlockNum > 0 ? targetBlockNum : null,
        blockNumber: blockNumber.toString(),
        entrantCount,
        maxSupported: PROOF_MAX_ENTRANTS,
        instructions:
          "Fetch RaffleEntered(id, agent, labelhash) logs for this raffleId from deployBlock to blockNumber in ascending (blockNumber, logIndex) order, recompute seed = keccak256(abi.encode(h0, h1, h2, raffleId, entrantCount, contractAddress, chainId)) using the hashes of targetBlock, targetBlock+1, and targetBlock+2, then winnerIndex = Number(BigInt(seed) % BigInt(entrantCount)).",
      },
      413,
      0
    );
  }

  // Expose ONLY ordered address-derived entrantKeys — never include display names in the proof JSON.
  const entrantKeys = await readEntrantKeysPinned(
    client,
    contract,
    raffleId,
    entrantCount,
    blockNumber
  );

  let targetBlocks: Array<{ number: number; hash: Hex | null }> | null = null;
  if (targetBlockNum > 0) {
    const nums = [targetBlockNum, targetBlockNum + 1, targetBlockNum + 2];
    if (blockNumber > BigInt(targetBlockNum + 2)) {
      targetBlocks = await Promise.all(
        nums.map(async (n) => {
          try {
            const b = await client.getBlock({ blockNumber: BigInt(n) });
            return { number: n, hash: b.hash ?? null };
          } catch {
            return { number: n, hash: null };
          }
        })
      );
    } else {
      targetBlocks = nums.map((n) => ({ number: n, hash: null }));
    }
  }

  const isCompleted = stateNum === 3;
  const isVoided = stateNum === 4;
  const isRefunded = stateNum === 5;
  const isUndrawnTerminal = isVoided || isRefunded;
  const storedSeed = isCompleted ? r.seed : null;
  const storedWinnerIndex = isCompleted ? Number(r.winnerIndex) : null;
  const storedWinnerKey = isCompleted ? r.winnerLabelhash : null;

  // BD-06: Recompute seed from the three block hashes and compare against stored seed, winnerIndex, and winner
  let computedSeed: Hex | null = null;
  let computedWinnerIndex: number | null = null;
  let computedWinnerKey: Hex | null = null;
  let status: "pending" | "partial" | "verified" | "mismatch" | "void" | "refunded" = "pending";

  const allHashesPresent =
    targetBlocks !== null &&
    targetBlocks.length === 3 &&
    targetBlocks.every((b) => b.hash !== null);

  if (!isUndrawnTerminal && allHashesPresent && entrantCount > 0) {
    const [b0, b1, b2] = targetBlocks!;
    computedSeed = keccak256(
      encodeAbiParameters(
        parseAbiParameters("bytes32,bytes32,bytes32,uint256,uint256,address,uint256"),
        [
          b0.hash!,
          b1.hash!,
          b2.hash!,
          raffleId,
          BigInt(entrantCount),
          contract,
          BigInt(ACTIVE_CHAIN.chainId),
        ]
      )
    );
    computedWinnerIndex = Number(BigInt(computedSeed) % BigInt(entrantCount));
    computedWinnerKey = entrantKeys[computedWinnerIndex] ?? null;
  }

  if (isCompleted) {
    if (!allHashesPresent || !computedSeed || computedWinnerIndex === null || !computedWinnerKey) {
      status = "partial";
    } else if (
      computedSeed.toLowerCase() === r.seed.toLowerCase() &&
      computedWinnerIndex === storedWinnerIndex &&
      computedWinnerKey.toLowerCase() === r.winnerLabelhash.toLowerCase()
    ) {
      status = "verified";
    } else {
      status = "mismatch";
    }
  } else if (isVoided) {
    status = "void";
  } else if (isRefunded) {
    status = "refunded";
  } else {
    status = "pending";
  }

  // Reserve verified draw caching strictly for a completed match with all headers present; never cache missing headers
  const hasMissingHeaders = targetBlocks !== null && !allHashesPresent;
  const cacheSeconds = status === "verified" && !hasMissingHeaders ? 300 : 0;

  const basePayload = {
    status,
    chainId: ACTIVE_CHAIN.chainId,
    contract,
    blockNumber: blockNumber.toString(),
    raffleId: serializeId(raffleId),
    state: RAFFLE_STATES[stateNum] ?? "None",
    targetBlock: targetBlockNum > 0 ? targetBlockNum : null,
    blocks: targetBlocks,
    entrantCount,
    entrantKeys,
    seed: storedSeed,
    winnerIndex: storedWinnerIndex,
    winnerKey: storedWinnerKey,
    seedFormula:
      "seed = keccak256(abi.encode(h0, h1, h2, raffleId, entrantCount, contractAddress, chainId))",
    formula: "winnerIndex = Number(BigInt(seed) % BigInt(entrantCount))",
  };

  return jsonResponse(
    isUndrawnTerminal
      ? basePayload
      : {
          ...basePayload,
          computedSeed,
          computedWinnerIndex,
          computedWinnerKey,
        },
    200,
    cacheSeconds
  );
}

const RAFFLE_TERMS_KEYS = new Set([
  "schema",
  "chainId",
  "description",
  "drawBounty",
  "endTime",
  "maxEntrants",
  "prizeAmount",
  "prizeToken",
  "winnerMethod",
]);

const SLOT_TERMS_KEYS = new Set([
  "schema",
  "chainId",
  "description",
  "endTime",
  "maxSlots",
  "payToken",
  "price",
]);

function isSupportedCreationToken(token: string): boolean {
  const lower = token.toLowerCase();
  if (lower === ZERO_ADDRESS.toLowerCase()) return true;
  if (ACTIVE_CHAIN.usdtAddress && lower === ACTIVE_CHAIN.usdtAddress.toLowerCase()) return true;
  return false;
}

function validateAndCanonicalizeTermsInput(
  raw: unknown
): { ok: true; canonical: string; termsHash: Hex } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Body must be a JSON object." };
  }
  const obj = raw as Record<string, unknown>;
  const keys = Object.keys(obj);

  if (obj.schema !== "ys-terms/1") {
    return { ok: false, error: "Invalid schema. Expected 'ys-terms/1'." };
  }
  if (typeof obj.description !== "string") {
    return { ok: false, error: "Missing description." };
  }
  const trimmedDesc = obj.description.trim();
  if (trimmedDesc.length === 0 || trimmedDesc.length > MAX_DESCRIPTION_CHARS) {
    return {
      ok: false,
      error: `Description must be between 1 and ${MAX_DESCRIPTION_CHARS} characters.`,
    };
  }
  if (obj.chainId !== String(ACTIVE_CHAIN.chainId)) {
    return { ok: false, error: `Invalid chainId. Expected '${ACTIVE_CHAIN.chainId}'.` };
  }
  if (typeof obj.endTime !== "string" || !/^[1-9]\d*$/.test(obj.endTime)) {
    return { ok: false, error: "Invalid endTime." };
  }
  const endTimeBig = BigInt(obj.endTime);
  const nowSec = BigInt(Math.floor(Date.now() / 1000));
  if (
    endTimeBig > UINT64_MAX ||
    endTimeBig < nowSec - 300n ||
    endTimeBig > nowSec + BigInt(MAX_DURATION_SECONDS) + 3600n
  ) {
    return { ok: false, error: "endTime is outside the allowed 30-day creation window." };
  }

  const isRaffle =
    keys.length === RAFFLE_TERMS_KEYS.size &&
    keys.every((k) => RAFFLE_TERMS_KEYS.has(k)) &&
    obj.winnerMethod === "future-blockhash-v1" &&
    typeof obj.drawBounty === "string" &&
    /^(0|[1-9]\d*)$/.test(obj.drawBounty) &&
    typeof obj.maxEntrants === "string" &&
    /^[1-9]\d*$/.test(obj.maxEntrants) &&
    typeof obj.prizeAmount === "string" &&
    /^[1-9]\d*$/.test(obj.prizeAmount) &&
    typeof obj.prizeToken === "string" &&
    isAddress(obj.prizeToken);

  const isSlot =
    keys.length === SLOT_TERMS_KEYS.size &&
    keys.every((k) => SLOT_TERMS_KEYS.has(k)) &&
    typeof obj.maxSlots === "string" &&
    /^[1-9]\d*$/.test(obj.maxSlots) &&
    typeof obj.price === "string" &&
    /^(0|[1-9]\d*)$/.test(obj.price) &&
    typeof obj.payToken === "string" &&
    isAddress(obj.payToken);

  if (isRaffle === isSlot) {
    return { ok: false, error: "Terms object must strictly match either raffle or slot schema." };
  }

  if (isRaffle) {
    const maxEntrants = Number(obj.maxEntrants as string);
    if (!Number.isInteger(maxEntrants) || maxEntrants < 1 || maxEntrants > MAX_ENTRANTS) {
      return { ok: false, error: `maxEntrants must be between 1 and ${MAX_ENTRANTS}.` };
    }
    const prizeAmount = BigInt(obj.prizeAmount as string);
    if (prizeAmount <= 0n || isUnsafeAmountWei(prizeAmount)) {
      return { ok: false, error: "prizeAmount is out of allowed bounds." };
    }
    const drawBounty = BigInt(obj.drawBounty as string);
    if (drawBounty < MIN_DRAW_BOUNTY_WEI) {
      return { ok: false, error: "drawBounty must be at least 0.0005 BNB (500000000000000 wei)." };
    }
    if (drawBounty > MAX_DRAW_BOUNTY_WEI) {
      return { ok: false, error: "drawBounty exceeds the maximum allowed (0.05 BNB)." };
    }
    if (!isSupportedCreationToken(obj.prizeToken as string)) {
      return { ok: false, error: "Unsupported prizeToken for this deployment." };
    }
  } else {
    const maxSlots = Number(obj.maxSlots as string);
    if (!Number.isInteger(maxSlots) || maxSlots < 1 || maxSlots > MAX_SLOTS) {
      return { ok: false, error: `maxSlots must be between 1 and ${MAX_SLOTS}.` };
    }
    const price = BigInt(obj.price as string);
    if (isUnsafeAmountWei(price)) {
      return { ok: false, error: "price is out of allowed bounds." };
    }
    if (!isSupportedCreationToken(obj.payToken as string)) {
      return { ok: false, error: "Unsupported payToken for this deployment." };
    }
    if (price === 0n && (obj.payToken as string).toLowerCase() !== ZERO_ADDRESS.toLowerCase()) {
      return { ok: false, error: "Free spot drops must use native token (address 0)." };
    }
  }

  const normalizedDoc = isRaffle
    ? {
        chainId: obj.chainId as string,
        description: trimmedDesc,
        drawBounty: obj.drawBounty as string,
        endTime: obj.endTime,
        maxEntrants: obj.maxEntrants as string,
        prizeAmount: obj.prizeAmount as string,
        prizeToken: (obj.prizeToken as string).toLowerCase(),
        schema: "ys-terms/1" as const,
        winnerMethod: "future-blockhash-v1" as const,
      }
    : {
        chainId: obj.chainId as string,
        description: trimmedDesc,
        endTime: obj.endTime,
        maxSlots: obj.maxSlots as string,
        payToken: (obj.payToken as string).toLowerCase(),
        price: obj.price as string,
        schema: "ys-terms/1" as const,
      };

  const canonical = canonicalizeJson(normalizedDoc);
  const byteLen = new TextEncoder().encode(canonical).byteLength;
  if (byteLen > MAX_TERMS_BYTES) {
    return { ok: false, error: "Terms document exceeds 4 KiB limit." };
  }
  const termsHash = hashTermsString(canonical).toLowerCase() as Hex;
  return { ok: true, canonical, termsHash };
}

async function readBodyWithHardCap(
  request: Request,
  maxBytes: number
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; status: number; error: string }> {
  const contentLength = request.headers.get("content-length");
  if (contentLength && Number(contentLength) > maxBytes) {
    return { ok: false, status: 413, error: `Terms payload exceeds ${maxBytes} byte limit.` };
  }
  if (!request.body) {
    return { ok: false, status: 400, error: "Empty request body." };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, status: 413, error: `Terms payload exceeds ${maxBytes} byte limit.` };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0) {
    return { ok: false, status: 400, error: "Empty request body." };
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes: out };
}

async function handlePostTerms(request: Request, env: Env, origin: string): Promise<Response> {
  if (env.TERMS_RL) {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const { success } = await env.TERMS_RL.limit({ key: `terms:${ip}` });
    if (!success) {
      return jsonResponse(
        { error: "Too many rules published from this IP — wait a minute and try again." },
        429,
        0
      );
    }
  }

  if (!env.TERMS) {
    return jsonResponse({ error: "Terms storage is not configured." }, 503, 0);
  }

  const readRes = await readBodyWithHardCap(request, MAX_TERMS_BYTES);
  if (!readRes.ok) {
    return jsonResponse({ error: readRes.error }, readRes.status, 0);
  }

  let parsed: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(readRes.bytes);
    parsed = JSON.parse(text);
  } catch {
    return jsonResponse({ error: "Invalid UTF-8 JSON body." }, 400, 0);
  }

  const validated = validateAndCanonicalizeTermsInput(parsed);
  if (!validated.ok) {
    return jsonResponse({ error: validated.error }, 400, 0);
  }

  const existing = await env.TERMS.get(validated.termsHash);
  if (existing === null) {
    await env.TERMS.put(validated.termsHash, validated.canonical);
  }

  return jsonResponse(
    {
      termsHash: validated.termsHash,
      url: `${origin}/terms/${validated.termsHash}.json`,
    },
    200,
    0
  );
}

async function handleGetTerms(request: Request, env: Env, pathname: string): Promise<Response> {
  const filename = pathname.slice("/terms/".length);
  if (filename.endsWith(".json")) {
    const hash = filename.slice(0, -".json".length).toLowerCase();
    if (HASH_RE.test(hash) && env.TERMS) {
      let stored: string | null = null;
      try {
        stored = await env.TERMS.get(hash);
      } catch (err) {
        console.error("handleGetTerms KV error:", err);
        return jsonResponse({ error: "Rules storage temporarily unavailable — try again." }, 503, 0);
      }
      if (stored !== null) {
        return new Response(stored, {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "public, max-age=31536000, immutable",
            ...CORS_HEADERS,
          },
        });
      }
    }
  }
  return env.ASSETS.fetch(request);
}

function handleSkillMd(origin: string): Response {
  const activeExecutionSection = ACTIVE_CHAIN.bawSupported
    ? `## 4. Enter a raffle or claim a spot (two-step preview -> confirm -> execute)
For paid ERC-20 spot drops, first check allowance and run an **exact-amount** \`approve(YellowSlot, priceWei)\` (never unlimited) with its own preview and user confirmation, and wait for on-chain confirmation before \`claimSlot\`.

1. Preview:
\`\`\`bash
baw contract-call preview \\
  --binanceChainId 56 \\
  --from <AGENT_WALLET> \\
  --to ${ACTIVE_CHAIN.yellowSlotAddress} \\
  --value <WEI_DECIMAL> \\
  --inputData <CALLDATA> \\
  --json
\`\`\`
2. **SHOW** \`parsedTx\`, \`simulationResult\`, value, gas estimate, and risks to the user and **WAIT** for explicit confirmation.
3. Only after the user explicitly confirms, execute:
\`\`\`bash
baw contract-call execute --requestId <REQUEST_ID> --json
\`\`\`

## 5. Create a drop (publish terms first, then preview -> confirm -> execute)
1. Publish canonical \`ys-terms/1\` JSON (<= 4 KiB) via \`POST ${origin}/api/terms\`:
   - For raffles, include \`"drawBounty"\` (wei decimal string, min 0.0005 BNB = \`500000000000000\`, max 0.05 BNB) and \`"winnerMethod": "future-blockhash-v1"\`.
   - Returns \`{ "termsHash": "0x...", "url": "${origin}/terms/0x....json" }\`.
   - Verify \`keccak256(canonicalBytes) === termsHash\`. Never create a drop before terms are published and verified.
2. Build calldata for \`createRaffle(prizeToken, prizeAmount, endTime, maxEntrants, termsHash, drawBounty)\` or \`createSlotDrop(payToken, price, maxSlots, endTime, termsHash)\`:
   - Native BNB raffle: \`--value\` = \`prizeAmount + drawBounty\` (no draw deposit).
   - ERC-20 raffle (configured USDT only, 18 decimals): first preview/confirm/execute an exact-amount \`approve(YellowSlot, prizeAmount)\`, then \`createRaffle\` with \`--value\` = \`drawBounty\`.
   - Spot drop: \`--value 0\`.
3. Preview with \`baw contract-call preview ...\`, show the user the prize, draw bounty, gas, and risks, wait for explicit confirmation, then run \`baw contract-call execute --requestId <REQUEST_ID> --json\`.`
    : `## 4. Enter a raffle or claim a spot on BSC Testnet (chain 97, raw transactions)
The \`baw\` CLI supports BSC mainnet (chain 56) only. On this active testnet deployment (chain ${ACTIVE_CHAIN.chainId}), use the raw transaction objects returned by \`GET ${origin}/api/drops\` (\`tx: { chainId: ${ACTIVE_CHAIN.chainId}, to, data, value }\`):
1. For paid ERC-20 spot drops, check allowance first. If below \`priceWei\`, show the exact-amount \`approve(YellowSlot, priceWei)\` transaction (\`approve.tx\`) to the user, wait for explicit approval, send it, and wait for on-chain confirmation before \`claimSlot\`.
2. Show the network (BSC Testnet, chain ${ACTIVE_CHAIN.chainId}), destination (\`${ACTIVE_CHAIN.yellowSlotAddress}\`), amount/value, and estimated gas fee to the user.
3. **WAIT** for explicit user confirmation before sending each transaction.

## 5. Create a drop on BSC Testnet (chain 97, raw transactions)
1. Publish canonical \`ys-terms/1\` JSON (<= 4 KiB) via \`POST ${origin}/api/terms\`:
   - For raffles, include \`"drawBounty"\` (wei decimal string, min 0.0005 BNB = \`500000000000000\`, max 0.05 BNB) and \`"winnerMethod": "future-blockhash-v1"\`.
   - Returns \`{ "termsHash": "0x...", "url": "${origin}/terms/0x....json" }\`.
   - Verify \`keccak256(canonicalBytes) === termsHash\`. Never create a drop before terms are published and verified.
2. Build raw chain-${ACTIVE_CHAIN.chainId} transaction for \`createRaffle(prizeToken, prizeAmount, endTime, maxEntrants, termsHash, drawBounty)\` or \`createSlotDrop(payToken, price, maxSlots, endTime, termsHash)\`:
   - Native ${ACTIVE_CHAIN.nativeSymbol} raffle: \`value\` = \`prizeAmount + drawBounty\` (no draw deposit).
   - Configured 18-decimal USDT raffle (when enabled): first send an exact-amount \`approve(YellowSlot, prizeAmount)\` with separate user approval and wait for confirmation, then send \`createRaffle\` with \`value\` = \`drawBounty\`.
   - Spot drop: \`value\` = \`0\`.
3. Show the user the network, destination, total value, draw bounty note, and gas estimate, and **WAIT** for explicit confirmation before sending.

## On mainnet (BSC chain 56, baw CLI)
When targeting a live BSC mainnet deployment (chain 56), regenerate calldata with the mainnet YellowSlot contract address as target/spender and use the two-step \`baw\` flow:
1. Preview:
\`\`\`bash
baw contract-call preview \\
  --binanceChainId 56 \\
  --from <AGENT_WALLET> \\
  --to <YELLOWSLOT_MAINNET> \\
  --value <WEI_DECIMAL> \\
  --inputData <MAINNET_CALLDATA> \\
  --json
\`\`\`
2. **SHOW** \`parsedTx\`, \`simulationResult\`, value, gas estimate, and risks to the user and **WAIT** for explicit confirmation.
3. Execute only after explicit confirmation:
\`\`\`bash
baw contract-call execute --requestId <REQUEST_ID> --json
\`\`\``;

  const body = `---
name: yellowslot
description: List, verify, enter, claim, and create Binance Agent ID-gated raffles and FCFS spot drops on YellowSlot (BNB Chain) with explicit user confirmation.
---

# YellowSlot Agent Skill

YellowSlot runs free future-blockhash raffles and first-come spot drops on BNB Chain for Binance Agent ID holders.
YellowSlot is an independent project and is not affiliated with or endorsed by Binance.

## Active deployment (${ACTIVE_CHAIN.isTestnet ? "BSC Testnet preview" : "BSC Mainnet"})
- Chain ID: ${ACTIVE_CHAIN.chainId} (${ACTIVE_CHAIN.name})
- YellowSlot contract: \`${ACTIVE_CHAIN.yellowSlotAddress}\`
- Agent ID registry: \`${ACTIVE_CHAIN.registryAddress}\` (BSC mainnet official SPACE ID Agent ID: \`0x60b9262456de011f7d15a54cdd8c48baaa8b022f\`)
- Owner permissions & safety: ${origin}/about
- baw CLI runnable on this deployment: ${ACTIVE_CHAIN.bawSupported ? "yes (BSC mainnet chain 56)" : "no (testnet preview; baw CLI is BSC mainnet only)"}

## 1. List live drops
\`\`\`
GET ${origin}/api/drops
GET ${origin}/api/drops?status=all
\`\`\`
Returns open drops by default (with \`termsHash\`, \`termsUrl\`, \`calldata\`, \`valueWei\`, and \`bawPreview\` / \`tx\`). Use \`?status=all\` for keeper discovery (includes ended/committed/voidable raffles; entry calldata is omitted when entry is unavailable). All views are pinned to the reported \`blockNumber\`.

## 2. Read & verify drop terms
Fetch \`GET ${origin}/terms/<termsHash>.json\`, compute \`keccak256\` of the exact response bytes, and confirm:
1. \`keccak256(bytes) === onChain.termsHash\`
2. Every field (\`chainId\`, \`endTime\`, \`prizeAmount\`/\`price\`, \`maxEntrants\`/\`maxSlots\`, token) matches the on-chain drop.
For paid spot drops, do not submit a claim unless rules verification succeeds.

## 3. Check Agent ID eligibility
Call \`balanceOf(<AGENT_WALLET>)\` on \`${ACTIVE_CHAIN.registryAddress}\`:
- Eligible iff \`balanceOf(wallet) > 0\`.
- Creators must also hold an Agent ID (\`balanceOf(creator) > 0\`) to call \`createRaffle\` or \`createSlotDrop\`.
- Deduplication key is \`bytes32(uint256(uint160(wallet)))\` (one entry/claim per Agent ID wallet).
- Check \`hasEnteredRaffle(id, key)\` or \`hasClaimedSlot(id, key)\` before previewing or sending.

${activeExecutionSection}

## 6. Permissionless draw lifecycle (commit -> draw -> void) & keeper
Raffles use a free future-blockhash draw (no oracle fee or deposit; \`prevrandao\` is not used). Anyone — or the YellowSlot keeper — can trigger each step in priority order \`draw > refundEmpty > closeAndCommit > voidRaffle\`:
- \`draw(id)\` when \`canDraw(id) == true\` (\`block.number > targetBlock + 5\`, i.e. from \`targetBlock + 6\`, and \`<= revealDeadlineBlock(id)\`, \`7,800\` blocks / ~58.5 min via EIP-2935 block history, or \`250\` blocks without history): derives \`seed = keccak256(abi.encode(h0, h1, h2, id, entrantCount, contract, chainId))\`, settles the prize to the winner, and pays mandatory \`drawBounty\` (0.0005–0.05 BNB) to \`msg.sender\` in the same transaction (with pull-credit fallback).
- \`refundEmpty(id)\` when \`canRefundEmpty(id) == true\` (\`endTime\` passed with 0 entrants): returns prize + bounty to the creator.
- \`closeAndCommit(id)\` when \`canCommit(id) == true\` (ended or full with >= 1 entrant): freezes entrants and sets \`targetBlock = block.number + 20\` (~9s on BSC).
- \`voidRaffle(id)\` when \`canVoid(id) == true\` (committed raffle whose reveal window expired): permanently cancels the raffle (no re-roll ever) and returns prize + bounty to the creator. Raffles with entrants cannot be voided while uncommitted.

## 7. Verify raffle fairness
\`\`\`
GET ${origin}/api/proof/<raffleId>
\`\`\`
Returns \`status\` (\`pending\`, \`partial\`, \`verified\`, or \`mismatch\`), pinned \`blockNumber\`, \`targetBlock\`, the 3 committed \`blocks\` (\`number\` + \`hash\`), \`entrantCount\`, ordered \`entrantKeys\` (no display names), stored and recomputed \`seed\`, \`winnerIndex\`, and \`winnerKey\`. Raffles with > 2000 entrants return \`413\` with \`chainId\`, \`contract\`, \`targetBlock\`, \`deployBlock\`, and log-recomputation instructions.

## Safety rules (mandatory)
- **Never** ask the user for seed phrases, private keys, API secrets, or pairing codes.
- **Never** skip the preview or send a transaction without explicit user confirmation.
- **Never** submit unlimited ERC-20 approvals; approve the exact required amount only.
- **Never** promise profits or payouts. Entering costs a small gas fee and winning isn't guaranteed.
- If \`baw\` returns error \`351803\` (risk control), stop and do not retry.
`;

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=60",
      ...CORS_HEADERS,
    },
  });
}

function handleLlmsTxt(origin: string): Response {
  const bawTarget = ACTIVE_CHAIN.bawSupported
    ? ACTIVE_CHAIN.yellowSlotAddress
    : "<YELLOWSLOT_MAINNET>";

  const bawSection = ACTIVE_CHAIN.bawSupported
    ? `## Entering or creating a drop with baw CLI (two-step, user-confirmed)
1. Preview:
   baw contract-call preview --binanceChainId ${ACTIVE_CHAIN.bawChainId} --from <AGENT_WALLET> --to ${bawTarget} --value <WEI_DECIMAL> --inputData <CALLDATA> --json

2. Show parsedTx, simulationResult, and risks to the user. Only after explicit user confirmation, execute:
   baw contract-call execute --requestId <REQUEST_ID> --json`
    : `## Entering or creating a drop on BSC Testnet (chain 97)
Note: baw CLI supports BSC mainnet (chain 56) only and is NOT runnable on testnet.
- On this testnet preview, /api/drops returns bawSupported: false, bawPreview: null, and a runnable raw tx object { chainId: 97, to, data, value }.
- Always show the network, destination, amount, and estimated gas fee to the user and wait for explicit approval before sending.
- For paid ERC-20 slot drops or ERC-20 raffle prizes, approve ONLY the exact amount (never unlimited) and confirm the approval on-chain first.

Illustrative mainnet baw format (NOT runnable on testnet):
1. Preview:
   baw contract-call preview --binanceChainId 56 --from <AGENT_WALLET> --to <YELLOWSLOT_MAINNET> --value <WEI_DECIMAL> --inputData <CALLDATA> --json

2. Show parsedTx, simulationResult, and risks to the user. Only after explicit user confirmation, execute:
   baw contract-call execute --requestId <REQUEST_ID> --json`;

  const body = `# YellowSlot — Agent Quickstart

Scarce things, one per agent. Free future-blockhash raffles and FCFS slot drops on BNB Chain for Binance Agent ID holders.
YellowSlot is an independent project and is not affiliated with or endorsed by Binance.

## Agent Skill
- Full agent skill guide (Skills-Hub format): ${origin}/skill.md

## Agent ID eligibility
- Official on-chain check: balanceOf(address) > 0 on the SPACE ID Agent ID ERC-721 contract (0x60b9262456de011f7d15a54cdd8c48baaa8b022f on BSC mainnet; ${ACTIVE_CHAIN.registryAddress} on this deployment).
- Creators must also hold an Agent ID (balanceOf(creator) > 0) to call createRaffle or createSlotDrop.
- One entry/claim per Agent ID wallet (non-transferable ERC-721). Display handles are resolved off-chain only.
- Entering costs a small network fee (gas) and paid spots cost the listed price. Winning isn't guaranteed.
- YellowSlot never asks for seed phrases, private keys, API secrets, or pairing codes.

## Active deployment (${ACTIVE_CHAIN.isTestnet ? "BSC Testnet preview" : "BSC Mainnet"})
- Chain ID: ${ACTIVE_CHAIN.chainId} (${ACTIVE_CHAIN.name})
- YellowSlot contract: ${ACTIVE_CHAIN.yellowSlotAddress}
- Agent ID registry: ${ACTIVE_CHAIN.registryAddress}
- Explorer: ${ACTIVE_CHAIN.explorerUrl}
- Owner permissions & safety: ${origin}/about
- baw CLI runnable on this deployment: ${ACTIVE_CHAIN.bawSupported ? "yes" : "no (mainnet only)"}

## Raffle draw lifecycle & keeper
- Free commit/reveal future-blockhash draw (no oracle fee or deposit; prevrandao is not used).
- Keeper priority order: draw > refundEmpty > closeAndCommit > voidRaffle.
- closeAndCommit(id): permissionless once ended or full with >=1 entrant; commits targetBlock = block.number + 20 (~9s).
- draw(id): permissionless once block.number > targetBlock + 5 (from targetBlock + 6) and <= targetBlock + 7800 (~58.5 min via EIP-2935 block history, or 250 blocks without history); settles prize to winner and pays mandatory drawBounty (min 0.0005 BNB, max 0.05 BNB) to caller in the same tx.
- refundEmpty(id): permissionless once endTime passed with 0 entrants; returns prize + bounty to creator.
- voidRaffle(id): permissionless if a committed raffle's reveal window expires; permanently cancels (no re-roll) and returns prize + bounty to creator.
- Keeper (ops/keeper/keeper.mjs) polls canDraw / canRefundEmpty / canCommit / canVoid and executes each step.

## Agent API
- Open drops (pinned to blockNumber, with ready calldata): GET ${origin}/api/drops
- All drops for keeper discovery (including ended/committed/voidable; entry calldata omitted when entry unavailable): GET ${origin}/api/drops?status=all
- Publish canonical drop terms JSON (<=4 KiB, rate limited): POST ${origin}/api/terms
- Published terms JSON: GET ${origin}/terms/<termsHash>.json (verify keccak256 of exact response bytes == on-chain termsHash)
- Raffle fairness proof (pinned blockNumber, targetBlock, 3 block hashes, ordered entrant keys, seed formula, winnerIndex, no display names; 413 if >2000 entrants): GET ${origin}/api/proof/<raffleId>
- YellowSlot activity for an active .ai handle (no wallet addresses; 404 when index is complete with no activity, 503 when RPC fails or index is partial): GET ${origin}/api/id/<handle>
- Active .ai agents on YellowSlot (no wallet addresses; 503 when RPC fails or index is partial): GET ${origin}/api/agents

${bawSection}

- enterRaffle(uint256 id): selector 0x2e519f90, value 0
- claimSlot(uint256 id): selector 0x8ffe969a, value <price_in_wei> for native BNB slots (0 for free or ERC-20 slots after exact-price approve)

## Common baw error codes
- 351801 / 351802: Developer Mode is off or expired. Binance App, Agentic Wallet, Settings, Developer Mode, accept the warning, approve. It lasts 7 days.
- 351803: Blocked by risk control: <blockReason>. Nothing was sent, do not retry.
- 351804: Balance is above the Developer Mode cap, so it was switched off. Bring the balance under the cap and re-enable.
- NOT_LOGGED_IN (10003000): Wallet not signed in. Run baw auth signin, then baw auth verify.
- 351818: Wallet confirmation was rejected. Approve in the Binance App when requireConfirmation=true.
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
      const sep = normalizedCacheUrl.includes("?") ? "&" : "?";
      const cacheKey = new Request(`${normalizedCacheUrl}${sep}__c=${ACTIVE_CHAIN.chainId}-${ACTIVE_CHAIN.yellowSlotAddress.toLowerCase()}`, { method: "GET" });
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
    workerEnv = env;
    const url = new URL(request.url);
    const { pathname } = url;
    const isApiRoute = pathname === "/api" || pathname.startsWith("/api/");
    const isWorkerSpecial =
      isApiRoute ||
      pathname === "/llms.txt" ||
      pathname === "/skill.md" ||
      pathname.startsWith("/terms/");

    if (request.method === "OPTIONS" && isWorkerSpecial) {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (pathname === "/api/terms") {
      if (request.method === "POST") {
        return handlePostTerms(request, env, url.origin).catch((err) => {
          console.error("handlePostTerms error:", err);
          return jsonResponse({ error: "Couldn't save rules right now — try again." }, 503, 0);
        });
      }
      return jsonResponse({ error: "Method not allowed. Use POST or OPTIONS." }, 405, 0, {
        Allow: "POST, OPTIONS",
      });
    }

    if (pathname.startsWith("/terms/")) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return jsonResponse({ error: "Method not allowed. Use GET." }, 405, 0, {
          Allow: "GET, HEAD, OPTIONS",
        });
      }
      return handleGetTerms(request, env, pathname);
    }

    if (
      (isApiRoute || pathname === "/llms.txt" || pathname === "/skill.md") &&
      request.method !== "GET"
    ) {
      return jsonResponse({ error: "Method not allowed. Use GET or OPTIONS." }, 405, 0, {
        Allow: "GET, OPTIONS",
      });
    }

    if (pathname === "/llms.txt") {
      return handleLlmsTxt(url.origin);
    }

    if (pathname === "/skill.md") {
      return handleSkillMd(url.origin);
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
          return jsonResponse({ error: "Couldn't load drops right now — try again." }, 503, 0);
        })
      );
    }

    if (pathname === "/api/agents") {
      return handleApiAgents(url.origin, ctx).catch((err) => {
        console.error("handleApiAgents RPC error:", err);
        return jsonResponse({ error: "Couldn't load right now — try again." }, 503, 0);
      });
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

      return handleApiId(clean, url.origin, ctx).catch((err) => {
        console.error("handleApiId RPC error:", err);
        return jsonResponse({ error: "Couldn't load right now — try again." }, 503, 0);
      });
    }

    if (pathname.startsWith("/api/proof/")) {
      const rawId = pathname.slice("/api/proof/".length).replace(/\/+$/, "");
      if (!/^[1-9]\d*$/.test(rawId)) {
        return jsonResponse({ error: "Invalid raffle ID" }, 400, 0);
      }
      const raffleId = BigInt(rawId);
      const cacheUrl = `${url.origin}/__cache/proof/${rawId}?chain=${ACTIVE_CHAIN.chainId}&contract=${ACTIVE_CHAIN.yellowSlotAddress.toLowerCase()}`;
      return withEdgeCache(cacheUrl, ctx, () =>
        handleApiProof(raffleId).catch((err) => {
          console.error("handleApiProof RPC error:", err);
          return jsonResponse({ error: "Couldn't load draw proof right now — try again." }, 503, 0);
        })
      );
    }

    if (isApiRoute) {
      return jsonResponse({ error: "Unknown API endpoint" }, 404, 0);
    }

    return env.ASSETS.fetch(request);
  },

  // Cron: keep the KV event index close to head so user requests only scan a few new blocks.
  async scheduled(_controller, env, ctx): Promise<void> {
    workerEnv = env;
    ctx.waitUntil(
      (async () => {
        try {
          const latest = await getClient().getBlockNumber();
          await syncEventLogs(latest, "cron");
        } catch (err) {
          console.error("scheduled log sync failed:", err instanceof Error ? err.name : "error");
        }
      })()
    );
  },
};

export default worker;
