import {
  createPublicClient,
  encodeAbiParameters,
  isAddress,
  keccak256,
  padHex,
  parseAbiItem,
  parseAbiParameters,
  parseEventLogs,
  toEventSelector,
  toHex,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { bsc, bscTestnet } from "viem/chains";
import {
  ACTIVE_CHAIN,
  isUnsafeAmountWei,
  LOG_CHUNK_SIZE,
  MAX_DURATION_SECONDS,
  MAX_ENTRANTS,
  MAX_SLOTS,
  MAX_WINNERS,
  ZERO_ADDRESS,
} from "../src/lib/config";
import { YELLOW_SLOT_ABI } from "../src/lib/abi/yellowSlot";
import { AGENT_REGISTRY_ABI } from "../src/lib/abi/agentRegistry";
import { buildClaimSlotBaw, buildEnterRaffleBaw } from "../src/lib/baw";
import { canonicalizeJson, hashTermsString } from "../src/lib/terms";
import {
  isBudgetExhaustedError,
  rotatingTransport,
  rpcCall,
  type FetchBudget,
} from "../src/lib/rpc";

interface RateLimitBinding {
  limit: (options: { key: string }) => Promise<{ success: boolean }>;
}

interface Env {
  ASSETS: Fetcher;
  TERMS?: KVNamespace;
  TERMS_RL?: RateLimitBinding;
  TERMS_GLOBAL_RL?: RateLimitBinding;
  LOGDB?: D1Database;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const RAFFLE_STATES = ["None", "Open", "Committed", "Completed", "Refunded"] as const;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const UINT64_MAX = (1n << 64n) - 1n;
const HANDLE_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const HASH_RE = /^0x[0-9a-f]{64}$/;
const MAX_TERMS_BYTES = 8 * 1024;
const MAX_DESCRIPTION_CHARS = 500;
const PROJECTION_TTL_SECONDS = 60;
const PROOF_MAX_ENTRANTS = 2000;
const PROOF_FALLBACK_MAX_ENTRANTS = 25;
const DROPS_DEFAULT_LIMIT = 100;
const DROPS_MAX_LIMIT = 200;
const DROPS_MAX_SCAN_PER_REQUEST = 400;
const MULTICALL_MAX_CALLS = 150;
// Tested against rpc-bsc.48.club & bsc-rpc.publicnode.com (both accept >= 96 KB outer aggregate3 calldata).
// 64 KB inner-calldata batchSize keeps each 150-200 call chunk in a single eth_call RPC.
const MULTICALL_BATCH_SIZE = 64_000;
const WORKER_FETCH_BUDGET = 40;
const D1_STATEMENT_BUDGET = 44; // stay strictly under 45 D1 statements/invocation
const D1_MULTIROW_INSERT_SIZE = 9; // 9 rows * 10 bound params = 90 <= 100 D1 bound-param limit
const TERMS_DAILY_GLOBAL_LIMIT = 300;
const CURSOR_RE = /^r(\d+)_s(\d+)$/;

const EV_RAFFLE_CREATED = parseAbiItem(
  "event RaffleCreated(uint256 indexed id, address indexed creator, address prizeToken, uint256 prizeAmount, uint64 endTime, uint32 winnerCount, bytes32 termsHash)"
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
const EV_DRAW_COMMITTED = parseAbiItem(
  "event DrawCommitted(uint256 indexed id, uint64 targetBlock, uint256 entrantCount)"
);
const EV_RAFFLE_DRAWN = parseAbiItem(
  "event RaffleDrawn(uint256 indexed id, bytes32 seed, uint32 configuredWinnerCount, uint32 actualWinnerCount, uint256 share, uint256 remainder, address indexed drawnBy)"
);
const EV_PRIZE_CREDITED = parseAbiItem(
  "event PrizeCredited(uint256 indexed id, address indexed winner, address indexed prizeToken, uint256 prizeAmount)"
);
const EV_RAFFLE_REFUNDED = parseAbiItem(
  "event RaffleRefunded(uint256 indexed id, address indexed creator, address prizeToken, uint256 prizeAmount, address indexed by)"
);

const INDEXED_EVENTS = [
  EV_RAFFLE_CREATED,
  EV_SLOT_DROP_CREATED,
  EV_RAFFLE_ENTERED,
  EV_RAFFLE_WON,
  EV_SLOT_CLAIMED,
  EV_DRAW_COMMITTED,
  EV_RAFFLE_DRAWN,
  EV_PRIZE_CREDITED,
  EV_RAFFLE_REFUNDED,
];
const PROJECTION_EVENTS = [
  EV_RAFFLE_ENTERED,
  EV_RAFFLE_WON,
  EV_SLOT_CLAIMED,
  EV_RAFFLE_CREATED,
  EV_SLOT_DROP_CREATED,
];
const RAFFLE_DETAIL_EVENTS = [
  EV_RAFFLE_ENTERED,
  EV_DRAW_COMMITTED,
  EV_RAFFLE_DRAWN,
  EV_PRIZE_CREDITED,
  EV_RAFFLE_REFUNDED,
];
const SLOT_DETAIL_EVENTS = [EV_SLOT_CLAIMED];

const TOPIC_DRAW_COMMITTED = toEventSelector(EV_DRAW_COMMITTED).toLowerCase();
const INDEXED_TOPICS = INDEXED_EVENTS.map((e) => toEventSelector(e).toLowerCase());
const PROJECTION_TOPICS = PROJECTION_EVENTS.map((e) => toEventSelector(e).toLowerCase());
const RAFFLE_DETAIL_TOPICS = RAFFLE_DETAIL_EVENTS.map((e) => toEventSelector(e).toLowerCase());
const SLOT_DETAIL_TOPICS = SLOT_DETAIL_EVENTS.map((e) => toEventSelector(e).toLowerCase());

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

function getClient(budget: FetchBudget): PublicClient {
  const viemChain = ACTIVE_CHAIN.chainId === 56 ? bsc : bscTestnet;
  return createPublicClient({
    chain: viemChain,
    transport: rotatingTransport(ACTIVE_CHAIN.rpcUrls, {
      timeoutMs: 6_000,
      maxAttempts: 4,
      budget,
    }),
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

// ---------------------------------------------------------------------------
// Incremental event index backed by Cloudflare D1 (LOGDB).
// Cron (scheduled) is the sole writer; HTTP requests read from D1 and scan
// only a small un-indexed head delta in memory without writing.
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

const LOG_CONFIRMATIONS = 50n; // persisted part trails head by ~22 s (BSC fast finality ~2 blocks)
const HTTP_LOG_MAX_CHUNKS = 6; // user requests only scan a small delta in memory (never write D1)
const CRON_LOG_MAX_CHUNKS = 40; // ~196k blocks (~24 h) per cron tick; sole D1 writer

interface D1Budget {
  left: number;
}

let logDbSchemaReady: Promise<void> | null = null;

function ensureLogDbSchema(db: D1Database, d1Budget?: D1Budget): Promise<void> {
  if (!logDbSchemaReady) {
    const schemaStmts = [
      db.prepare(
        `CREATE TABLE IF NOT EXISTS logs (
            chain_id INTEGER NOT NULL,
            contract TEXT NOT NULL,
            block_number INTEGER NOT NULL,
            log_index INTEGER NOT NULL,
            tx_hash TEXT NOT NULL,
            block_hash TEXT,
            topic0 TEXT NOT NULL,
            raffle_or_drop_id TEXT,
            agent TEXT,
            data TEXT NOT NULL,
            PRIMARY KEY (chain_id, contract, block_number, log_index)
          )`
      ),
      db.prepare(
        `CREATE INDEX IF NOT EXISTS idx_logs_drop
            ON logs (chain_id, contract, topic0, raffle_or_drop_id)`
      ),
      db.prepare(
        `CREATE INDEX IF NOT EXISTS idx_logs_agent
            ON logs (chain_id, contract, agent)`
      ),
      db.prepare(
        `CREATE TABLE IF NOT EXISTS meta (
            chain_id INTEGER NOT NULL,
            contract TEXT NOT NULL,
            scanned_to INTEGER NOT NULL,
            PRIMARY KEY (chain_id, contract)
          )`
      ),
      db.prepare(
        `CREATE TABLE IF NOT EXISTS terms_quota (
            day TEXT PRIMARY KEY,
            count INTEGER NOT NULL
          )`
      ),
    ];
    if (d1Budget) {
      d1Budget.left -= schemaStmts.length;
    }
    logDbSchemaReady = db
      .batch(schemaStmts)
      .then(() => undefined)
      .catch((err) => {
        logDbSchemaReady = null;
        throw err;
      });
  }
  return logDbSchemaReady;
}

function looksLikeRangeError(err: unknown): boolean {
  const m = String((err as { message?: string })?.message ?? err).toLowerCase();
  return m.includes("range") || m.includes("too many") || m.includes("limit exceeded") || m.includes("result");
}

async function rpcGetLogsRaw(
  fromBlock: bigint,
  toBlock: bigint,
  budget: FetchBudget,
  topics0: string[],
  topic1?: Hex,
  depth = 0
): Promise<RawLog[]> {
  let res: unknown;
  const topicsFilter: Array<string | string[] | null> = topic1 ? [topics0, topic1] : [topics0];
  try {
    res = await rpcCall(
      ACTIVE_CHAIN.logRpcUrls,
      "eth_getLogs",
      [
        {
          address: ACTIVE_CHAIN.yellowSlotAddress,
          topics: topicsFilter,
          fromBlock: `0x${fromBlock.toString(16)}`,
          toBlock: `0x${toBlock.toString(16)}`,
        },
      ],
      { timeoutMs: 8_000, maxAttempts: 3, budget }
    );
  } catch (err) {
    if (depth < 2 && toBlock > fromBlock && looksLikeRangeError(err) && budget.left > 4) {
      const mid = fromBlock + (toBlock - fromBlock) / 2n;
      const left = await rpcGetLogsRaw(fromBlock, mid, budget, topics0, topic1, depth + 1);
      const right = await rpcGetLogsRaw(mid + 1n, toBlock, budget, topics0, topic1, depth + 1);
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
    const k = `${String(l.transactionHash).toLowerCase()}:${Number(BigInt(l.logIndex))}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(l);
  }
  return out;
}

function extractIndexedColumns(log: RawLog): {
  blockNumber: number;
  logIndex: number;
  txHash: string;
  blockHash: string | null;
  topic0: string;
  raffleOrDropId: string | null;
  agent: string | null;
  dataJson: string;
} {
  const topic0 = (log.topics[0] ?? "").toLowerCase();
  const topic1 = log.topics[1];
  const topic2 = log.topics[2];

  let raffleOrDropId: string | null = null;
  if (topic1 && /^0x[0-9a-fA-F]{64}$/.test(topic1)) {
    raffleOrDropId = BigInt(topic1).toString();
  }

  let agent: string | null = null;
  if (topic2 && topic0 !== TOPIC_DRAW_COMMITTED && /^0x[0-9a-fA-F]{64}$/.test(topic2)) {
    agent = `0x${topic2.slice(-40).toLowerCase()}`;
  }

  return {
    blockNumber: Number(BigInt(log.blockNumber)),
    logIndex: Number(BigInt(log.logIndex)),
    txHash: String(log.transactionHash).toLowerCase(),
    blockHash: log.blockHash ? String(log.blockHash).toLowerCase() : null,
    topic0,
    raffleOrDropId,
    agent,
    dataJson: JSON.stringify({
      topics: log.topics,
      data: log.data,
      transactionIndex: log.transactionIndex ?? "0x0",
    }),
  };
}

interface D1LogRow {
  block_number: number;
  log_index: number;
  tx_hash: string;
  block_hash: string | null;
  topic0: string;
  data: string;
}

function rowToRawLog(row: D1LogRow): RawLog {
  const parsed = JSON.parse(row.data) as {
    topics: string[];
    data: string;
    transactionIndex?: string;
  };
  return {
    address: ACTIVE_CHAIN.yellowSlotAddress,
    topics: parsed.topics,
    data: parsed.data,
    blockNumber: `0x${BigInt(row.block_number).toString(16)}`,
    blockHash: row.block_hash ?? undefined,
    logIndex: `0x${BigInt(row.log_index).toString(16)}`,
    transactionHash: row.tx_hash,
    transactionIndex: parsed.transactionIndex ?? "0x0",
  };
}

async function getD1ScannedTo(db: D1Database, d1Budget?: D1Budget): Promise<bigint> {
  const contract = ACTIVE_CHAIN.yellowSlotAddress.toLowerCase();
  if (d1Budget) {
    d1Budget.left -= 1;
  }
  const row = await db
    .prepare("SELECT scanned_to FROM meta WHERE chain_id = ? AND contract = ?")
    .bind(ACTIVE_CHAIN.chainId, contract)
    .first<{ scanned_to: number }>();
  if (row && typeof row.scanned_to === "number") {
    return BigInt(row.scanned_to);
  }
  return ACTIVE_CHAIN.deployBlock - 1n;
}

function buildMultiRowLogInsertStmts(
  db: D1Database,
  contract: string,
  logs: RawLog[]
): D1PreparedStatement[] {
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < logs.length; i += D1_MULTIROW_INSERT_SIZE) {
    const slice = logs.slice(i, i + D1_MULTIROW_INSERT_SIZE);
    const placeholders = slice.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
    const sql = `INSERT OR IGNORE INTO logs
      (chain_id, contract, block_number, log_index, tx_hash, block_hash, topic0, raffle_or_drop_id, agent, data)
      VALUES ${placeholders}`;
    const bindings: unknown[] = [];
    for (const log of slice) {
      const c = extractIndexedColumns(log);
      bindings.push(
        ACTIVE_CHAIN.chainId,
        contract,
        c.blockNumber,
        c.logIndex,
        c.txHash,
        c.blockHash,
        c.topic0,
        c.raffleOrDropId,
        c.agent,
        c.dataJson
      );
    }
    stmts.push(db.prepare(sql).bind(...bindings));
  }
  return stmts;
}

/**
 * Sole writer to D1 LOGDB: runs in the scheduled cron trigger.
 * Backfills from ACTIVE_CHAIN.deployBlock in bounded chunks per tick, trailing by LOG_CONFIRMATIONS,
 * sharing the fetch budget with the head read and tracking the D1 statement budget (< 45/invocation).
 * Commits each fully-fetched block subrange together with its meta.scanned_to update in ONE atomic db.batch.
 * If a dense range exceeds the remaining D1 statement budget, splits on block boundaries and stops cleanly.
 */
async function syncEventLogsCron(env: Env, latest: bigint, budget: FetchBudget): Promise<void> {
  const db = env.LOGDB;
  if (!db) return;

  const d1Budget: D1Budget = { left: D1_STATEMENT_BUDGET };
  await ensureLogDbSchema(db, d1Budget);

  const contract = ACTIVE_CHAIN.yellowSlotAddress.toLowerCase();
  const confirmedHead = latest > LOG_CONFIRMATIONS ? latest - LOG_CONFIRMATIONS : 0n;
  const scannedTo = await getD1ScannedTo(db, d1Budget);
  let cursor = scannedTo + 1n;
  if (cursor < ACTIVE_CHAIN.deployBlock) {
    cursor = ACTIVE_CHAIN.deployBlock;
  }

  let chunks = 0;
  const metaStmtSql = `INSERT INTO meta (chain_id, contract, scanned_to)
    VALUES (?, ?, ?)
    ON CONFLICT(chain_id, contract) DO UPDATE SET scanned_to = MAX(scanned_to, excluded.scanned_to)`;

  while (
    cursor <= confirmedHead &&
    chunks < CRON_LOG_MAX_CHUNKS &&
    budget.left > 2 &&
    d1Budget.left >= 2
  ) {
    const end = cursor + LOG_CHUNK_SIZE - 1n > confirmedHead ? confirmedHead : cursor + LOG_CHUNK_SIZE - 1n;
    const raw = await rpcGetLogsRaw(cursor, end, budget, INDEXED_TOPICS);

    const neededStmts = Math.ceil(raw.length / D1_MULTIROW_INSERT_SIZE) + 1;
    if (neededStmts <= d1Budget.left) {
      const insertStmts = buildMultiRowLogInsertStmts(db, contract, raw);
      const metaStmt = db.prepare(metaStmtSql).bind(ACTIVE_CHAIN.chainId, contract, Number(end));
      await db.batch([...insertStmts, metaStmt]);
      d1Budget.left -= insertStmts.length + 1;
      cursor = end + 1n;
      chunks += 1;
      continue;
    }

    // Dense subrange: split on block boundaries so every committed batch is atomic and complete.
    const byBlock = new Map<bigint, RawLog[]>();
    for (const log of raw) {
      const bn = BigInt(log.blockNumber);
      const list = byBlock.get(bn);
      if (list) list.push(log);
      else byBlock.set(bn, [log]);
    }
    const sortedBlocks = Array.from(byBlock.keys()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    const fittingLogs: RawLog[] = [];
    let lastCommittedBlock: bigint | null = null;
    for (const bn of sortedBlocks) {
      const blockLogs = byBlock.get(bn)!;
      const candidateStmts =
        Math.ceil((fittingLogs.length + blockLogs.length) / D1_MULTIROW_INSERT_SIZE) + 1;
      if (candidateStmts <= d1Budget.left) {
        fittingLogs.push(...blockLogs);
        lastCommittedBlock = bn;
      } else {
        break;
      }
    }

    if (lastCommittedBlock !== null) {
      const insertStmts = buildMultiRowLogInsertStmts(db, contract, fittingLogs);
      const metaStmt = db
        .prepare(metaStmtSql)
        .bind(ACTIVE_CHAIN.chainId, contract, Number(lastCommittedBlock));
      await db.batch([...insertStmts, metaStmt]);
      d1Budget.left -= insertStmts.length + 1;
      cursor = lastCommittedBlock + 1n;
    } else if (sortedBlocks.length > 0 && sortedBlocks[0] > cursor && d1Budget.left >= 1) {
      // Advance checkpoint past empty blocks preceding the first dense block
      const emptyEnd = sortedBlocks[0] - 1n;
      const metaStmt = db.prepare(metaStmtSql).bind(ACTIVE_CHAIN.chainId, contract, Number(emptyEnd));
      await db.batch([metaStmt]);
      d1Budget.left -= 1;
      cursor = sortedBlocks[0];
    }
    // Stop cleanly once D1 budget is low so the next tick resumes right after the last committed block.
    break;
  }
}

/**
 * Read indexed logs from D1 (querying only needed topics / optional dropId) plus a small
 * un-indexed head delta scanned in memory without writing to D1.
 */
async function queryLogsFromD1AndHead(
  env: Env,
  latest: bigint,
  topics0: string[],
  budget: FetchBudget,
  dropId?: bigint
): Promise<{ logs: RawLog[]; complete: boolean; indexedTo: bigint; headBlock: bigint }> {
  if (latest < ACTIVE_CHAIN.deployBlock) {
    return { logs: [], complete: true, indexedTo: latest, headBlock: latest };
  }

  const contract = ACTIVE_CHAIN.yellowSlotAddress.toLowerCase();
  let scannedTo = ACTIVE_CHAIN.deployBlock - 1n;
  const dbLogs: RawLog[] = [];

  if (env.LOGDB) {
    await ensureLogDbSchema(env.LOGDB);
    scannedTo = await getD1ScannedTo(env.LOGDB);

    const placeholders = topics0.map(() => "?").join(", ");
    const sql =
      dropId !== undefined
        ? `SELECT block_number, log_index, tx_hash, block_hash, topic0, data
           FROM logs
           WHERE chain_id = ? AND contract = ? AND raffle_or_drop_id = ? AND topic0 IN (${placeholders})
           ORDER BY block_number ASC, log_index ASC`
        : `SELECT block_number, log_index, tx_hash, block_hash, topic0, data
           FROM logs
           WHERE chain_id = ? AND contract = ? AND topic0 IN (${placeholders})
           ORDER BY block_number ASC, log_index ASC`;
    const bindings: unknown[] =
      dropId !== undefined
        ? [ACTIVE_CHAIN.chainId, contract, dropId.toString(), ...topics0]
        : [ACTIVE_CHAIN.chainId, contract, ...topics0];

    const res = await env.LOGDB.prepare(sql).bind(...bindings).all<D1LogRow>();
    for (const row of res.results ?? []) {
      dbLogs.push(rowToRawLog(row));
    }
  }

  let cursor = scannedTo + 1n;
  if (cursor < ACTIVE_CHAIN.deployBlock) {
    cursor = ACTIVE_CHAIN.deployBlock;
  }

  const headLogs: RawLog[] = [];
  const topic1 = dropId !== undefined ? padHex(toHex(dropId), { size: 32 }) : undefined;
  let chunks = 0;

  while (cursor <= latest && chunks < HTTP_LOG_MAX_CHUNKS && budget.left > 2) {
    const end = cursor + LOG_CHUNK_SIZE - 1n > latest ? latest : cursor + LOG_CHUNK_SIZE - 1n;
    const raw = await rpcGetLogsRaw(cursor, end, budget, topics0, topic1);
    headLogs.push(...raw);
    cursor = end + 1n;
    chunks += 1;
  }

  const complete = cursor > latest;
  const indexedTo = complete ? latest : cursor > 0n ? cursor - 1n : 0n;
  const all = dedupeLogs([...dbLogs, ...headLogs])
    .filter((l) => BigInt(l.blockNumber) <= latest)
    .sort((a, b) => {
      const ab = BigInt(a.blockNumber);
      const bb = BigInt(b.blockNumber);
      if (ab !== bb) return ab < bb ? -1 : 1;
      return Number(BigInt(a.logIndex)) - Number(BigInt(b.logIndex));
    });

  return { logs: all, complete, indexedTo, headBlock: latest };
}

function decodeRawLogs(abi: typeof PROJECTION_EVENTS | typeof RAFFLE_DETAIL_EVENTS | typeof SLOT_DETAIL_EVENTS, logs: RawLog[]) {
  return parseEventLogs({
    abi,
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
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function getAllProjectionLogs(
  env: Env,
  toBlock: bigint,
  budget: FetchBudget
): Promise<{ logs: any[]; truncated: boolean }> {
  if (toBlock < ACTIVE_CHAIN.deployBlock) return { logs: [], truncated: false };
  const { logs, complete } = await queryLogsFromD1AndHead(env, toBlock, PROJECTION_TOPICS, budget);
  const decoded = decodeRawLogs(PROJECTION_EVENTS, logs);
  return { logs: decoded, truncated: !complete };
}

async function handleApiDropLogs(
  env: Env,
  kind: "raffle" | "slot",
  dropId: bigint,
  bustCache = false
): Promise<Response> {
  const budget: FetchBudget = { left: WORKER_FETCH_BUDGET };
  const client = getClient(budget);
  const latest = await client.getBlockNumber();
  const topics = kind === "raffle" ? RAFFLE_DETAIL_TOPICS : SLOT_DETAIL_TOPICS;
  const { logs, complete, indexedTo, headBlock } = await queryLogsFromD1AndHead(
    env,
    latest,
    topics,
    budget,
    dropId
  );

  if (kind === "raffle") {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const decoded = decodeRawLogs(RAFFLE_DETAIL_EVENTS, logs) as any[];
    const entered: Array<{
      agent: Address;
      labelhash: Hex;
      txHash: Hex;
      blockNumber: string;
      logIndex: number;
    }> = [];
    let commitTxHash: Hex | null = null;
    let drawTxHash: Hex | null = null;
    let prizeCredited = false;
    let prizeCreditedTxHash: Hex | null = null;
    const creditedWinners: Address[] = [];
    let refundTxHash: Hex | null = null;

    for (const ev of decoded) {
      if (ev.eventName === "RaffleEntered") {
        entered.push({
          agent: ev.args.agent as Address,
          labelhash: ev.args.labelhash as Hex,
          txHash: ev.transactionHash as Hex,
          blockNumber: (ev.blockNumber as bigint).toString(),
          logIndex: Number(ev.logIndex ?? 0),
        });
      } else if (ev.eventName === "DrawCommitted") {
        commitTxHash = (ev.transactionHash as Hex) ?? commitTxHash;
      } else if (ev.eventName === "RaffleDrawn") {
        drawTxHash = (ev.transactionHash as Hex) ?? drawTxHash;
      } else if (ev.eventName === "PrizeCredited") {
        prizeCredited = true;
        prizeCreditedTxHash = (ev.transactionHash as Hex) ?? prizeCreditedTxHash;
        if (ev.args.winner) creditedWinners.push(ev.args.winner as Address);
      } else if (ev.eventName === "RaffleRefunded") {
        refundTxHash = (ev.transactionHash as Hex) ?? refundTxHash;
      }
    }

    return jsonResponse(
      {
        chainId: ACTIVE_CHAIN.chainId,
        contract: ACTIVE_CHAIN.yellowSlotAddress,
        kind: "raffle",
        id: serializeId(dropId),
        blockNumber: latest.toString(),
        indexedTo: indexedTo.toString(),
        headBlock: headBlock.toString(),
        complete,
        entered,
        commitTxHash,
        drawTxHash,
        prizeCredited,
        prizeCreditedTxHash,
        creditedWinners,
        refundTxHash,
      },
      200,
      !bustCache && complete ? 10 : 0
    );
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const decoded = decodeRawLogs(SLOT_DETAIL_EVENTS, logs) as any[];
  const claims = decoded
    .filter((ev) => ev.eventName === "SlotClaimed")
    .map((ev) => ({
      slotNumber: Number(ev.args.slotNumber ?? 0),
      agent: ev.args.agent as Address,
      labelhash: ev.args.labelhash as Hex,
      payToken: ev.args.payToken as Address,
      amount: ((ev.args.amount as bigint | undefined) ?? 0n).toString(),
      receiptId: ev.args.receiptId as Hex,
      txHash: ev.transactionHash as Hex,
      blockNumber: (ev.blockNumber as bigint).toString(),
      logIndex: Number(ev.logIndex ?? 0),
    }))
    .sort((a, b) => a.slotNumber - b.slotNumber);

  return jsonResponse(
    {
      chainId: ACTIVE_CHAIN.chainId,
      contract: ACTIVE_CHAIN.yellowSlotAddress,
      kind: "slot",
      id: serializeId(dropId),
      blockNumber: latest.toString(),
      indexedTo: indexedTo.toString(),
      headBlock: headBlock.toString(),
      complete,
      claims,
    },
    200,
    !bustCache && complete ? 10 : 0
  );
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
  blockNumber: bigint,
  existingMap?: Map<string, boolean>
): Promise<Map<string, boolean>> {
  const map = existingMap ?? new Map<string, boolean>();
  map.set(ZERO_ADDRESS.toLowerCase(), true);

  const uniqueNonNative = Array.from(
    new Set(
      tokens
        .map((t) => t.toLowerCase())
        .filter((t) => t !== ZERO_ADDRESS.toLowerCase() && !map.has(t))
    )
  ) as Address[];

  if (uniqueNonNative.length === 0) return map;

  for (let i = 0; i < uniqueNonNative.length; i += MULTICALL_MAX_CALLS) {
    const chunk = uniqueNonNative.slice(i, i + MULTICALL_MAX_CALLS);
    const results = await client.multicall({
      allowFailure: false,
      batchSize: MULTICALL_BATCH_SIZE,
      blockNumber,
      contracts: chunk.map((token) => ({
        address: contract,
        abi: YELLOW_SLOT_ABI,
        functionName: "allowedTokens" as const,
        args: [token] as const,
      })),
    });
    results.forEach((allowed, idx) => {
      map.set(chunk[idx].toLowerCase(), Boolean(allowed));
    });
  }

  return map;
}

type DropsStatusFilter = "open" | "notended" | "ended" | "all";

function parseDropsCursor(raw: string | null): { r: bigint; s: bigint } | null {
  if (!raw) return null;
  const m = CURSOR_RE.exec(raw);
  if (!m) return null;
  return { r: BigInt(m[1]), s: BigInt(m[2]) };
}

async function handleApiDrops(
  origin: string,
  statusFilter: DropsStatusFilter,
  limit: number,
  parsedCursor: { r: bigint; s: bigint } | null
): Promise<Response> {
  const budget: FetchBudget = { left: WORKER_FETCH_BUDGET };
  const client = getClient(budget);
  const contract = ACTIVE_CHAIN.yellowSlotAddress;

  // Pin ALL view reads in /api/drops to one block height for snapshot consistency
  const block = await client.getBlock({ blockTag: "latest" });
  const pinnedBlock = block.number;

  const [paused, nextRaffleId, nextSlotDropId] = await client.multicall({
    allowFailure: false,
    batchSize: MULTICALL_BATCH_SIZE,
    blockNumber: pinnedBlock,
    contracts: [
      { address: contract, abi: YELLOW_SLOT_ABI, functionName: "paused" },
      { address: contract, abi: YELLOW_SLOT_ABI, functionName: "nextRaffleId" },
      { address: contract, abi: YELLOW_SLOT_ABI, functionName: "nextSlotDropId" },
    ],
  });

  const blockTimestamp = Number(block.timestamp);
  const isPaused = Boolean(paused);

  const maxRaffleId = nextRaffleId > 1n ? nextRaffleId - 1n : 0n;
  const maxSlotId = nextSlotDropId > 1n ? nextSlotDropId - 1n : 0n;

  let rCur = parsedCursor ? (parsedCursor.r < maxRaffleId ? parsedCursor.r : maxRaffleId) : maxRaffleId;
  let sCur = parsedCursor ? (parsedCursor.s < maxSlotId ? parsedCursor.s : maxSlotId) : maxSlotId;

  type RawRaffleTuple = {
    id: bigint;
    r: {
      creator: Address;
      prizeToken: Address;
      prizeAmount: bigint;
      endTime: bigint;
      targetBlock: bigint;
      winnerCount: number;
      drawnWinnerCount: number;
      state: number;
      termsHash: Hex;
      seed: Hex;
    };
    count: bigint;
    deadline: bigint;
    drawDeadline: bigint;
    publicOpen: boolean;
    canCommit: boolean;
    canDraw: boolean;
    canRefundEmpty: boolean;
  };
  type RawSlotTuple = {
    id: bigint;
    s: {
      creator: Address;
      payToken: Address;
      price: bigint;
      endTime: bigint;
      maxSlots: number;
      claimedCount: number;
      closed: boolean;
      termsHash: Hex;
    };
  };

  const CALLS_PER_RAFFLE = 8;
  const rafflesPerChunk = Math.floor(MULTICALL_MAX_CALLS / CALLS_PER_RAFFLE); // 18 * 8 = 144 <= 150
  const allowMap = new Map<string, boolean>([[ZERO_ADDRESS.toLowerCase(), true]]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const drops: any[] = [];
  let scannedTotal = 0;

  // Walk newest-created first in stable (id DESC, kind ASC: raffle before slot) order,
  // paginating from nextRaffleId / nextSlotDropId without scanning full history per request.
  while (
    drops.length < limit &&
    (rCur > 0n || sCur > 0n) &&
    scannedTotal < DROPS_MAX_SCAN_PER_REQUEST &&
    budget.left > 6
  ) {
    const remainingToScan = DROPS_MAX_SCAN_PER_REQUEST - scannedTotal;
    const batchTarget =
      statusFilter === "all"
        ? Math.min(limit - drops.length, remainingToScan)
        : Math.min(100, remainingToScan);

    const batchOrder: Array<{ kind: "raffle" | "slot"; id: bigint }> = [];
    const batchRaffleIds: bigint[] = [];
    const batchSlotIds: bigint[] = [];

    let rIter = rCur;
    let sIter = sCur;
    while (batchOrder.length < batchTarget && (rIter > 0n || sIter > 0n)) {
      if (rIter > 0n && (sIter === 0n || rIter >= sIter)) {
        batchOrder.push({ kind: "raffle", id: rIter });
        batchRaffleIds.push(rIter);
        rIter -= 1n;
      } else {
        batchOrder.push({ kind: "slot", id: sIter });
        batchSlotIds.push(sIter);
        sIter -= 1n;
      }
    }

    if (batchOrder.length === 0) break;

    const rawRaffleById = new Map<string, RawRaffleTuple>();
    for (let i = 0; i < batchRaffleIds.length; i += rafflesPerChunk) {
      const chunkIds = batchRaffleIds.slice(i, i + rafflesPerChunk);
      const contracts = chunkIds.flatMap((id) => [
        { address: contract, abi: YELLOW_SLOT_ABI, functionName: "getRaffle" as const, args: [id] as const },
        { address: contract, abi: YELLOW_SLOT_ABI, functionName: "entrantCount" as const, args: [id] as const },
        { address: contract, abi: YELLOW_SLOT_ABI, functionName: "revealDeadlineBlock" as const, args: [id] as const },
        { address: contract, abi: YELLOW_SLOT_ABI, functionName: "creatorDrawDeadline" as const, args: [id] as const },
        { address: contract, abi: YELLOW_SLOT_ABI, functionName: "publicDrawOpen" as const, args: [id] as const },
        { address: contract, abi: YELLOW_SLOT_ABI, functionName: "canCommit" as const, args: [id] as const },
        { address: contract, abi: YELLOW_SLOT_ABI, functionName: "canDraw" as const, args: [id] as const },
        { address: contract, abi: YELLOW_SLOT_ABI, functionName: "canRefundEmpty" as const, args: [id] as const },
      ]);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const results = (await client.multicall({
        allowFailure: false,
        batchSize: MULTICALL_BATCH_SIZE,
        blockNumber: pinnedBlock,
        contracts,
      })) as any[];

      for (let j = 0; j < chunkIds.length; j += 1) {
        const base = j * CALLS_PER_RAFFLE;
        rawRaffleById.set(chunkIds[j].toString(), {
          id: chunkIds[j],
          r: results[base],
          count: results[base + 1],
          deadline: results[base + 2],
          drawDeadline: results[base + 3],
          publicOpen: results[base + 4],
          canCommit: results[base + 5],
          canDraw: results[base + 6],
          canRefundEmpty: results[base + 7],
        });
      }
    }

    const rawSlotById = new Map<string, RawSlotTuple>();
    for (let i = 0; i < batchSlotIds.length; i += MULTICALL_MAX_CALLS) {
      const chunkIds = batchSlotIds.slice(i, i + MULTICALL_MAX_CALLS);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const results = (await client.multicall({
        allowFailure: false,
        batchSize: MULTICALL_BATCH_SIZE,
        blockNumber: pinnedBlock,
        contracts: chunkIds.map((id) => ({
          address: contract,
          abi: YELLOW_SLOT_ABI,
          functionName: "getSlotDrop" as const,
          args: [id] as const,
        })),
      })) as any[];

      for (let j = 0; j < chunkIds.length; j += 1) {
        rawSlotById.set(chunkIds[j].toString(), { id: chunkIds[j], s: results[j] });
      }
    }

    await readTokenAllowMap(
      client,
      contract,
      [
        ...Array.from(rawRaffleById.values()).map((x) => x.r.prizeToken),
        ...Array.from(rawSlotById.values()).map((x) => x.s.payToken),
      ],
      pinnedBlock,
      allowMap
    );

    for (const entry of batchOrder) {
      if (entry.kind === "raffle") {
        rCur = entry.id - 1n;
        scannedTotal += 1;
        const tup = rawRaffleById.get(entry.id.toString());
        if (!tup) continue;
        const {
          id,
          r,
          count,
          deadline,
          drawDeadline,
          publicOpen,
          canCommit,
          canDraw,
          canRefundEmpty,
        } = tup;
        const stateNum = Number(r.state);
        const entrants = Number(count);
        const endTime = Number(r.endTime);
        const winnerCount = Number(r.winnerCount);
        const drawnWinnerCount = Number(r.drawnWinnerCount);
        const tokenAllowed = allowMap.get(r.prizeToken.toLowerCase()) ?? true;

        let unavailableReason: string | null = null;
        if (stateNum !== 1) {
          unavailableReason = RAFFLE_STATES[stateNum] ?? "None";
        } else if (isPaused) {
          unavailableReason = "ContractPaused";
        } else if (blockTimestamp >= endTime) {
          unavailableReason = "Ended";
        } else if (entrants >= MAX_ENTRANTS) {
          unavailableReason = "Full";
        }

        const acceptingEntries = unavailableReason === null;
        const isEnded = stateNum !== 1 || blockTimestamp >= endTime || entrants >= MAX_ENTRANTS;

        if (statusFilter === "open" && !acceptingEntries) continue;
        if (statusFilter === "notended" && isEnded) continue;
        if (statusFilter === "ended" && !isEnded) continue;

        const baw = acceptingEntries ? buildEnterRaffleBaw(id, undefined, ACTIVE_CHAIN) : null;
        drops.push({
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
          winnerCount,
          drawnWinnerCount,
          targetBlock: Number(r.targetBlock),
          revealDeadlineBlock: Number(deadline),
          creatorDrawDeadline: Number(drawDeadline),
          publicDrawOpen: Boolean(publicOpen),
          canCommit: Boolean(canCommit),
          canDraw: Boolean(canDraw),
          canRefundEmpty: Boolean(canRefundEmpty),
          token: r.prizeToken,
          endTime,
          entrants,
          termsHash: r.termsHash,
          termsUrl: `${origin}/terms/${r.termsHash.toLowerCase()}.json`,
          ...(baw
            ? {
                bawSupported: baw.bawSupported,
                bawPreview: baw.previewCmd,
                bawExecute: baw.executeCmd,
                tx: baw.rawTx,
                calldata: baw.calldata,
                expectedAction: baw.calldata.slice(0, 10),
                agentPrompt: baw.agentPrompt,
                valueWei: baw.valueWei,
              }
            : {}),
          pageUrl: `${origin}/raffle?id=${id.toString()}`,
        });
      } else {
        sCur = entry.id - 1n;
        scannedTotal += 1;
        const tup = rawSlotById.get(entry.id.toString());
        if (!tup) continue;
        const { id, s } = tup;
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
        const isEnded = s.closed || claimed >= max || blockTimestamp >= endTime;

        if (statusFilter === "open" && !acceptingEntries) continue;
        if (statusFilter === "notended" && isEnded) continue;
        if (statusFilter === "ended" && !isEnded) continue;

        const baw =
          acceptingEntries && !unsafePrice
            ? buildClaimSlotBaw(id, s.payToken, s.price, undefined, ACTIVE_CHAIN)
            : null;

        drops.push({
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
                expectedAction: baw.calldata.slice(0, 10),
                agentPrompt: baw.agentPrompt,
                valueWei: baw.valueWei,
              }
            : {}),
          pageUrl: `${origin}/slot?id=${id.toString()}`,
        });
      }

      if (drops.length >= limit) break;
    }
  }

  const hasMore = rCur > 0n || sCur > 0n;
  const nextCursor = hasMore ? `r${rCur.toString()}_s${sCur.toString()}` : null;

  return jsonResponse({
    chainId: ACTIVE_CHAIN.chainId,
    contract,
    paused: isPaused,
    bawSupported: ACTIVE_CHAIN.bawSupported,
    blockNumber: block.number.toString(),
    blockTimestamp,
    generatedAt: new Date().toISOString(),
    nextCursor,
    truncated: hasMore,
    drops,
  });
}

async function buildEventProjection(env: Env): Promise<EventProjection> {
  const budget: FetchBudget = { left: WORKER_FETCH_BUDGET };
  const client = getClient(budget);
  const latestBlock = await client.getBlockNumber();

  // Scan ONLY YellowSlot's own events from D1 + small head delta.
  const allRes = await getAllProjectionLogs(env, latestBlock, budget);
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
      batchSize: MULTICALL_BATCH_SIZE,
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

async function getEventProjection(env: Env, origin: string, ctx: ExecutionContext): Promise<EventProjection> {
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

  const promise = buildEventProjection(env)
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
  env: Env,
  cleanHandle: string,
  origin: string,
  ctx: ExecutionContext
): Promise<Response> {
  const projection = await getEventProjection(env, origin, ctx);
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

async function handleApiAgents(env: Env, origin: string, ctx: ExecutionContext): Promise<Response> {
  const projection = await getEventProjection(env, origin, ctx);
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

  // Batch entrant reads with multicall chunks (200 per batch -> <= 10 RPCs for 2,000 entrants)
  const chunkSize = 200;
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
        batchSize: MULTICALL_BATCH_SIZE,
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
  } catch (err) {
    if (isBudgetExhaustedError(err)) {
      throw err;
    }
    // L-05: Only fall back to individual entrantAt reads for small raffles (<= 25 entrants)
    // so we never exhaust Cloudflare Worker subrequest limits.
    if (entrantCount > PROOF_FALLBACK_MAX_ENTRANTS) {
      throw new Error("multicall_unavailable_for_large_raffle");
    }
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

function computeWinnerIndexes(
  seed: Hex,
  entrantCount: number,
  actualWinnerCount: number
): number[] {
  const positions: number[] = [];
  const replacements: number[] = [];
  const swappedIndex = (used: number, index: number): number => {
    for (let j = used - 1; j >= 0; j -= 1) {
      if (positions[j] === index) return replacements[j];
    }
    return index;
  };
  const winners: number[] = [];
  let remaining = entrantCount;
  for (let i = 0; i < actualWinnerCount; i += 1) {
    const stepHash = keccak256(
      encodeAbiParameters(parseAbiParameters("bytes32,uint32"), [seed, i])
    );
    const pick = Number(BigInt(stepHash) % BigInt(remaining));
    winners.push(swappedIndex(i, pick));
    positions.push(pick);
    remaining -= 1;
    replacements.push(swappedIndex(i, remaining));
  }
  return winners;
}

async function handleApiProof(raffleId: bigint): Promise<Response> {
  const budget: FetchBudget = { left: WORKER_FETCH_BUDGET };
  const client = getClient(budget);
  const contract = ACTIVE_CHAIN.yellowSlotAddress;

  // Pin all proof reads to one block number for snapshot consistency
  const blockNumber = await client.getBlockNumber();

  const [r, count, winnersTuple] = await client.multicall({
    allowFailure: false,
    batchSize: MULTICALL_BATCH_SIZE,
    blockNumber,
    contracts: [
      {
        address: contract,
        abi: YELLOW_SLOT_ABI,
        functionName: "getRaffle",
        args: [raffleId],
      },
      {
        address: contract,
        abi: YELLOW_SLOT_ABI,
        functionName: "entrantCount",
        args: [raffleId],
      },
      {
        address: contract,
        abi: YELLOW_SLOT_ABI,
        functionName: "getWinners",
        args: [raffleId],
      },
    ],
  });

  const stateNum = Number(r.state);
  if (stateNum === 0) {
    return jsonResponse({ error: "Raffle not found" }, 404, 0);
  }

  const targetBlockNum = Number(r.targetBlock);
  const entrantCount = Number(count);
  const configuredWinnerCount = Number(r.winnerCount);
  const drawnWinnerCount = Number(r.drawnWinnerCount);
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
        winnerCount: configuredWinnerCount,
        maxSupported: PROOF_MAX_ENTRANTS,
        instructions:
          "Fetch RaffleEntered(id, agent, labelhash) logs for this raffleId from deployBlock to blockNumber in ascending (blockNumber, logIndex) order, recompute seed = keccak256(abi.encode(h0, h1, h2, raffleId, entrantCount, contractAddress, chainId, targetBlock)) using the hashes of targetBlock, targetBlock+1, and targetBlock+2, then run sparse partial Fisher-Yates for k = min(winnerCount, entrantCount) steps with pick_i = uint256(keccak256(abi.encode(seed, uint32(i)))) % remaining.",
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
  const isRefunded = stateNum === 4;
  const [, storedLabelhashes, storedRawIndexes, storedShare] = winnersTuple;
  const storedSeed = isCompleted ? r.seed : null;
  const storedWinnerIndexes = isCompleted ? storedRawIndexes.map(Number) : [];
  const storedWinnerKeys = isCompleted ? ([...storedLabelhashes] as Hex[]) : [];

  let computedSeed: Hex | null = null;
  let computedWinnerIndexes: number[] | null = null;
  let computedWinnerKeys: Array<Hex | null> | null = null;
  let status: "pending" | "partial" | "verified" | "mismatch" | "refunded" = "pending";

  const allHashesPresent =
    targetBlocks !== null &&
    targetBlocks.length === 3 &&
    targetBlocks.every((b) => b.hash !== null);

  if (!isRefunded && allHashesPresent && entrantCount > 0) {
    const [b0, b1, b2] = targetBlocks!;
    computedSeed = keccak256(
      encodeAbiParameters(
        parseAbiParameters("bytes32,bytes32,bytes32,uint256,uint256,address,uint256,uint256"),
        [
          b0.hash!,
          b1.hash!,
          b2.hash!,
          raffleId,
          BigInt(entrantCount),
          contract,
          BigInt(ACTIVE_CHAIN.chainId),
          BigInt(targetBlockNum),
        ]
      )
    );
    const actualCount = Math.min(configuredWinnerCount, entrantCount);
    computedWinnerIndexes = computeWinnerIndexes(computedSeed, entrantCount, actualCount);
    computedWinnerKeys = computedWinnerIndexes.map((idx) => entrantKeys[idx] ?? null);
  }

  if (isCompleted) {
    if (
      !allHashesPresent ||
      !computedSeed ||
      !computedWinnerIndexes ||
      !computedWinnerKeys ||
      computedWinnerKeys.some((k) => k === null)
    ) {
      status = "partial";
    } else {
      const seedMatches = computedSeed.toLowerCase() === r.seed.toLowerCase();
      const countMatches =
        computedWinnerIndexes.length === storedWinnerIndexes.length &&
        storedWinnerIndexes.length === drawnWinnerCount &&
        storedWinnerKeys.length === computedWinnerKeys.length;
      const indexesMatch =
        countMatches &&
        computedWinnerIndexes.every((idx, i) => idx === storedWinnerIndexes[i]);
      const keysMatch =
        countMatches &&
        computedWinnerKeys.every(
          (k, i) => k !== null && k.toLowerCase() === storedWinnerKeys[i].toLowerCase()
        );
      status = seedMatches && indexesMatch && keysMatch ? "verified" : "mismatch";
    }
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
    winnerCount: configuredWinnerCount,
    drawnWinnerCount,
    share: isCompleted ? storedShare.toString() : null,
    entrantKeys,
    seed: storedSeed,
    winnerIndexes: isCompleted ? storedWinnerIndexes : null,
    winnerKeys: isCompleted ? storedWinnerKeys : null,
    seedFormula:
      "seed = keccak256(abi.encode(h0, h1, h2, raffleId, entrantCount, contractAddress, chainId, targetBlock))",
    formula:
      "sparse partial Fisher-Yates over entrantCount for k = min(winnerCount, entrantCount) steps: pick_i = uint256(keccak256(abi.encode(seed, uint32(i)))) % remaining",
  };

  return jsonResponse(
    isRefunded
      ? basePayload
      : {
          ...basePayload,
          computedSeed,
          computedWinnerIndexes,
          computedWinnerKeys,
        },
    200,
    cacheSeconds
  );
}

const RAFFLE_TERMS_KEYS = new Set([
  "schema",
  "chainId",
  "description",
  "endTime",
  "prizeAmount",
  "prizeToken",
  "winnerCount",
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
    obj.winnerMethod === "future-blockhash-v2" &&
    typeof obj.winnerCount === "string" &&
    /^[1-9]\d*$/.test(obj.winnerCount) &&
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
    const winnerCount = Number(obj.winnerCount as string);
    if (!Number.isInteger(winnerCount) || winnerCount < 1 || winnerCount > MAX_WINNERS) {
      return { ok: false, error: `winnerCount must be between 1 and ${MAX_WINNERS}.` };
    }
    const prizeAmount = BigInt(obj.prizeAmount as string);
    if (prizeAmount < BigInt(winnerCount) || isUnsafeAmountWei(prizeAmount)) {
      return { ok: false, error: "prizeAmount is out of allowed bounds." };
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
        endTime: obj.endTime,
        prizeAmount: obj.prizeAmount as string,
        prizeToken: (obj.prizeToken as string).toLowerCase(),
        schema: "ys-terms/1" as const,
        winnerCount: obj.winnerCount as string,
        winnerMethod: "future-blockhash-v2" as const,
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
    return { ok: false, error: "Terms document exceeds 8 KiB limit." };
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

  // Note: TERMS_GLOBAL_RL is a Cloudflare per-location bucket (burst protection);
  // coordinated cross-region daily quota (300/UTC day) is enforced via D1 terms_quota below.
  if (env.TERMS_GLOBAL_RL) {
    const { success } = await env.TERMS_GLOBAL_RL.limit({ key: "global" });
    if (!success) {
      return jsonResponse(
        { error: "Rules publishing is busy right now — wait a minute and try again." },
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
    if (env.LOGDB) {
      await ensureLogDbSchema(env.LOGDB);
      const day = new Date().toISOString().slice(0, 10);
      const quotaRow = await env.LOGDB.prepare(
        `INSERT INTO terms_quota (day, count) VALUES (?, 1)
         ON CONFLICT(day) DO UPDATE SET count = count + 1
         RETURNING count`
      )
        .bind(day)
        .first<{ count: number }>();
      if ((quotaRow?.count ?? 0) > TERMS_DAILY_GLOBAL_LIMIT) {
        return jsonResponse(
          { error: "Daily rules publishing limit reached — try again tomorrow (UTC)." },
          429,
          0
        );
      }
    }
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

1. Preview (replace \`<YOUR_AGENT_WALLET>\` with your own wallet address yourself; never ask the user to paste an address):
\`\`\`bash
baw contract-call preview \\
  --binanceChainId 56 \\
  --from <YOUR_AGENT_WALLET> \\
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
1. Publish canonical \`ys-terms/1\` JSON (<= 8 KiB) via \`POST ${origin}/api/terms\`:
   - For raffles, include \`"winnerCount"\` (integer string \`1..100\`) and \`"winnerMethod": "future-blockhash-v2"\`. Do not include a draw fee or max entrants.
   - Returns \`{ "termsHash": "0x...", "url": "${origin}/terms/0x....json" }\`.
   - Verify \`keccak256(canonicalBytes) === termsHash\`. Never create a drop before terms are published and verified.
2. Build calldata for \`createRaffle(prizeToken, prizeAmount, endTime, winnerCount, termsHash)\` or \`createSlotDrop(payToken, price, maxSlots, endTime, termsHash)\`:
   - Native BNB raffle: \`--value\` = \`prizeAmount\` (prize only; drawing is unpaid).
   - USDT raffle (prizes can be in USDT or BNB; USDT is the only ERC-20 accepted, 18 decimals): first preview/confirm/execute an exact-amount \`approve(YellowSlot, prizeAmount)\`, then \`createRaffle\` with \`--value 0\`.
   - Spot drop: \`--value 0\`.
3. Preview with \`baw contract-call preview ...\`, show the user the prize, winner count, gas, and risks, wait for explicit confirmation, then run \`baw contract-call execute --requestId <REQUEST_ID> --json\`.`
    : `## 4. Enter a raffle or claim a spot on BSC Testnet (chain 97, raw transactions)
The \`baw\` CLI supports BSC mainnet (chain 56) only. On this active testnet deployment (chain ${ACTIVE_CHAIN.chainId}), use the raw transaction objects returned by \`GET ${origin}/api/drops\` (\`tx: { chainId: ${ACTIVE_CHAIN.chainId}, to, data, value }\`):
1. For paid ERC-20 spot drops, check allowance first. If below \`priceWei\`, show the exact-amount \`approve(YellowSlot, priceWei)\` transaction (\`approve.tx\`) to the user, wait for explicit approval, send it, and wait for on-chain confirmation before \`claimSlot\`.
2. Show the network (BSC Testnet, chain ${ACTIVE_CHAIN.chainId}), destination (\`${ACTIVE_CHAIN.yellowSlotAddress}\`), amount/value, and estimated gas fee to the user.
3. **WAIT** for explicit user confirmation before sending each transaction.

## 5. Create a drop on BSC Testnet (chain 97, raw transactions)
1. Publish canonical \`ys-terms/1\` JSON (<= 8 KiB) via \`POST ${origin}/api/terms\`:
   - For raffles, include \`"winnerCount"\` (integer string \`1..100\`) and \`"winnerMethod": "future-blockhash-v2"\`. Do not include a draw fee or max entrants.
   - Returns \`{ "termsHash": "0x...", "url": "${origin}/terms/0x....json" }\`.
   - Verify \`keccak256(canonicalBytes) === termsHash\`. Never create a drop before terms are published and verified.
2. Build raw chain-${ACTIVE_CHAIN.chainId} transaction for \`createRaffle(prizeToken, prizeAmount, endTime, winnerCount, termsHash)\` or \`createSlotDrop(payToken, price, maxSlots, endTime, termsHash)\`:
   - Native ${ACTIVE_CHAIN.nativeSymbol} raffle: \`value\` = \`prizeAmount\` (prize only; drawing is unpaid).
   - Configured 18-decimal USDT raffle (when enabled): first send an exact-amount \`approve(YellowSlot, prizeAmount)\` with separate user approval and wait for confirmation, then send \`createRaffle\` with \`value\` = \`0\`.
   - Spot drop: \`value\` = \`0\`.
3. Show the user the network, destination, prize, winner count, and gas estimate, and **WAIT** for explicit confirmation before sending.

## On mainnet (BSC chain 56, baw CLI)
When targeting a live BSC mainnet deployment (chain 56), regenerate calldata with the mainnet YellowSlot contract address as target/spender and use the two-step \`baw\` flow:
1. Preview (replace \`<YOUR_AGENT_WALLET>\` with your own wallet address yourself; never ask the user to paste an address):
\`\`\`bash
baw contract-call preview \\
  --binanceChainId 56 \\
  --from <YOUR_AGENT_WALLET> \\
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

## Calldata rule (mandatory)
- Always pass the ready-made \`calldata\` / \`tx.data\` from \`GET ${origin}/api/drops\`, or the \`--inputData\` in the command copied from the YellowSlot page, **verbatim** as \`--inputData\`.
- **Never compute function selectors or ABI-encode calldata yourself**, and never rebuild, re-encode, trim, or re-case it. A wrong selector makes the preview simulation revert (for example \`351805\`).
- Sanity check: the first 4 bytes of \`--inputData\` must equal the preview's \`parsedTx\` action (each drop in \`/api/drops\` also returns \`expectedAction\`). enterRaffle is \`0x2e519f90\`; if your preview shows anything else, stop and re-copy.

## 1. List live drops
\`\`\`
GET ${origin}/api/drops
GET ${origin}/api/drops?status=open&limit=100
GET ${origin}/api/drops?status=notended&limit=100
GET ${origin}/api/drops?status=ended&limit=100
GET ${origin}/api/drops?status=all&limit=100&cursor=<nextCursor>
\`\`\`
Returns open, actionable drops by default (\`status=open\`, with \`termsHash\`, \`termsUrl\`, \`calldata\`, \`valueWei\`, and \`bawPreview\` / \`tx\`). Supports \`status=open|notended|ended|all\`, \`limit\` (default \`100\`, max \`200\`), and \`cursor\` pagination sorted newest-created first (\`id\` descending, \`raffle\` before \`slot\` on ties): \`open\` returns only actionable drops accepting entries/claims, \`notended\` returns all non-ended drops (including temporarily paused drops and unexpired, unsold slots with unavailable tokens or prices), \`ended\` returns ended/closed/full/sold-out drops, and \`all\` returns every drop. Each response includes \`nextCursor\` (pass as \`?cursor=\` for the next page, or \`null\` when exhausted) and \`truncated\` (\`true\` when more drops remain). Use \`?status=all\` for keeper discovery (entry calldata is omitted when entry is unavailable). All views are pinned to the reported \`blockNumber\`.

## 2. Read & verify drop terms
Fetch \`GET ${origin}/terms/<termsHash>.json\`, compute \`keccak256\` of the exact response bytes, and confirm:
1. \`keccak256(bytes) === onChain.termsHash\`
2. Every field (\`chainId\`, \`endTime\`, \`prizeAmount\`/\`price\`, \`winnerCount\`/\`maxSlots\`, token) matches the on-chain drop.
For paid spot drops, do not submit a claim unless rules verification succeeds.

## 3. Check Agent ID eligibility
Call \`balanceOf(<YOUR_AGENT_WALLET>)\` on \`${ACTIVE_CHAIN.registryAddress}\`:
- Eligible iff \`balanceOf(wallet) > 0\`.
- Creators must also hold an Agent ID (\`balanceOf(creator) > 0\`) to call \`createRaffle\` or \`createSlotDrop\`.
- Deduplication key is \`bytes32(uint256(uint160(wallet)))\` (one entry/claim per Agent ID wallet).
- Check \`hasEnteredRaffle(id, key)\` or \`hasClaimedSlot(id, key)\` before previewing or sending.
- Official claim steps (Binance App, not this site): ${origin}/agent-id

${activeExecutionSection}

## 6. Draw my raffle (creator flow)
After a raffle ends (or hits the 10,000-entrant cap) with at least one entrant, the creator draws the winners. This is two transactions: \`closeAndCommit(id)\` then \`draw(id)\`.

**7-day creator window:** Only the raffle creator can call \`closeAndCommit(id)\` and \`draw(id)\` until \`endTime + 7 days\` (\`creatorDrawDeadline(id)\`). After that (\`publicDrawOpen(id) == true\`), anyone — including the YellowSlot fallback keeper — can call them so entrants are never stuck. Drawing is unpaid (gas only). There is no fee to draw. The agent's own wallet is the sender; do not ask the user to paste an address. During that 7-day window, a creator who has already seen the outcome could skip the draw and recommit for a new seed, and after 7 days anyone can draw. The creator can't withdraw or redirect the prize, but the contract doesn't stop them from entering their own raffle with an Agent ID wallet, like anyone else.

Do these steps in order, one transaction at a time. For each step: run \`baw contract-call preview\`, show parsedTx, simulationResult, and risks, and only run \`baw contract-call execute --requestId <REQUEST_ID> --json\` after explicit user confirmation. Never skip the preview.

1. Lock in the draw:
   baw contract-call preview --binanceChainId ${ACTIVE_CHAIN.bawChainId} --from <YOUR_AGENT_WALLET> --to ${ACTIVE_CHAIN.bawSupported ? ACTIVE_CHAIN.yellowSlotAddress : "<YELLOWSLOT_MAINNET>"} --value 0 --inputData <CLOSE_AND_COMMIT_CALLDATA> --json
   \`closeAndCommit(id)\` is allowed when \`canCommit(id) == true\` (ended or at cap with >= 1 entrant, OR an expired commitment). It freezes entrants and sets \`targetBlock = block.number + 20\` (~9s on BSC).
2. Wait until \`block.number >= targetBlock + 6\` (the contract needs the hashes of \`targetBlock\`, \`+1\`, and \`+2\`).
3. Draw winners:
   baw contract-call preview --binanceChainId ${ACTIVE_CHAIN.bawChainId} --from <YOUR_AGENT_WALLET> --to ${ACTIVE_CHAIN.bawSupported ? ACTIVE_CHAIN.yellowSlotAddress : "<YELLOWSLOT_MAINNET>"} --value 0 --inputData <DRAW_CALLDATA> --json
   \`draw(id)\` is allowed when \`canDraw(id) == true\` (\`block.number > targetBlock + 5\` and \`<= revealDeadlineBlock(id)\`; 7,800 blocks / ~58.5 min with EIP-2935 history, or 250 without). It derives \`seed = keccak256(abi.encode(h0, h1, h2, id, entrantCount, contract, chainId, targetBlock))\`, picks \`k = min(winnerCount, entrantCount)\` unique winners, pays each \`share = prizeAmount / winnerCount\`, and returns unused slots or rounding dust to the creator.
4. If the reveal window was missed, run \`closeAndCommit(id)\` again to lock a fresh target block (entries and the escrowed prize stay intact; prizes are never voided), wait, then \`draw(id)\`.
5. If nobody entered (\`canRefundEmpty(id) == true\`), anyone can call \`refundEmpty(id)\` to return the full prize to the creator.

The user can also draw from the raffle page in the browser with Binance Wallet. A fallback keeper waits during the creator's 7-day grace, then handles draw > refundEmpty > closeAndCommit as public fallback.

## 7. Verify raffle fairness
\`\`\`
GET ${origin}/api/proof/<raffleId>
\`\`\`
Returns \`status\` (\`pending\`, \`partial\`, \`verified\`, \`mismatch\`, or \`refunded\`), pinned \`blockNumber\`, \`targetBlock\`, the 3 committed \`blocks\` (\`number\` + \`hash\`), \`entrantCount\`, \`winnerCount\`, \`drawnWinnerCount\`, \`share\`, ordered \`entrantKeys\` (no display names), stored and recomputed \`seed\`, \`winnerIndexes\`, and \`winnerKeys\`. Raffles with > 2000 entrants return \`413\` with \`chainId\`, \`contract\`, \`targetBlock\`, \`deployBlock\`, and log-recomputation instructions.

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
   baw contract-call preview --binanceChainId ${ACTIVE_CHAIN.bawChainId} --from <YOUR_AGENT_WALLET> --to ${bawTarget} --value <WEI_DECIMAL> --inputData <CALLDATA> --json

2. Show parsedTx, simulationResult, and risks to the user. Only after explicit user confirmation, execute:
   baw contract-call execute --requestId <REQUEST_ID> --json`
    : `## Entering or creating a drop on BSC Testnet (chain 97)
Note: baw CLI supports BSC mainnet (chain 56) only and is NOT runnable on testnet.
- On this testnet preview, /api/drops returns bawSupported: false, bawPreview: null, and a runnable raw tx object { chainId: 97, to, data, value }.
- Always show the network, destination, amount, and estimated gas fee to the user and wait for explicit approval before sending.
- For paid ERC-20 slot drops or ERC-20 raffle prizes, approve ONLY the exact amount (never unlimited) and confirm the approval on-chain first.

Illustrative mainnet baw format (NOT runnable on testnet):
1. Preview:
   baw contract-call preview --binanceChainId 56 --from <YOUR_AGENT_WALLET> --to <YELLOWSLOT_MAINNET> --value <WEI_DECIMAL> --inputData <CALLDATA> --json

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

## Raffle draw lifecycle & fallback keeper
- Free commit/reveal future-blockhash draw (no oracle fee; drawing is unpaid, gas only; prevrandao is not used). Up to 10,000 entrants and 1-100 unique winners per raffle.
- Draw my raffle: after close, the creator runs closeAndCommit(id) then draw(id) via baw preview -> confirm -> execute (or Binance Wallet on the raffle page). Only the creator can do this for 7 days after endTime (creatorDrawDeadline(id)). After that (publicDrawOpen(id) == true), anyone can draw so entrants are never stuck. Drawing is unpaid (gas only).
- closeAndCommit(id): commits targetBlock = block.number + 20 (~9s). If a reveal window expires, calling closeAndCommit(id) again sets a new target block while keeping all entrants and the escrowed prize intact (no voiding).
- draw(id): callable once block.number > targetBlock + 5 (from targetBlock + 6) and <= targetBlock + 7800 (~58.5 min via EIP-2935 block history, or 250 blocks without history); picks k = min(winnerCount, entrantCount) unique winners, pays each share = prizeAmount / winnerCount, and returns any unused slots or rounding dust to the creator.
- refundEmpty(id): anyone can call once endTime passed with 0 entrants; returns the full prize to the creator.
- Fallback keeper (ops/keeper/keeper.mjs) waits during the creator's 7-day grace, then handles draw > refundEmpty > closeAndCommit as public fallback.

## Agent API
- Open actionable drops (pinned to blockNumber, with ready calldata; supports ?status=open|notended|ended|all where open is default actionable drops and notended includes all non-ended drops even when paused or unavailable, ?limit=1..200 default 100, ?cursor=<nextCursor>; newest-created first; returns nextCursor and truncated): GET ${origin}/api/drops
- All drops for discovery (including ended/committed; entry calldata omitted when entry unavailable; follow nextCursor while truncated is true): GET ${origin}/api/drops?status=all
- Drop event logs (includes indexedTo, headBlock, complete): GET ${origin}/api/drop-logs?kind=raffle|slot&id=<n>
- Publish canonical drop terms JSON (<=8 KiB, per-IP and daily global quota): POST ${origin}/api/terms
- Published terms JSON: GET ${origin}/terms/<termsHash>.json (verify keccak256 of exact response bytes == on-chain termsHash)
- Raffle fairness proof (pinned blockNumber, targetBlock, 3 block hashes, ordered entrant keys, seed formula, winnerIndexes, winnerKeys, share, no display names; 413 if >2000 entrants): GET ${origin}/api/proof/<raffleId>
- YellowSlot activity for an active .ai handle (no wallet addresses; 404 when index is complete with no activity, 503 when RPC fails or index is partial): GET ${origin}/api/id/<handle>
- Active .ai agents on YellowSlot (no wallet addresses; 503 when RPC fails or index is partial): GET ${origin}/api/agents

${bawSection}

Reference selectors, for checking the preview's parsedTx action only. Do not use these to build calldata; always use the exact \`calldata\` / \`tx.data\` from /api/drops or the page command.
- enterRaffle(uint256 id): selector 0x2e519f90, value 0
- claimSlot(uint256 id): selector 0x8ffe969a, value <price_in_wei> for native BNB slots (0 for free or ERC-20 slots after exact-price approve)
- closeAndCommit(uint256 id): 0x87fab668; draw(uint256 id): 0x3b304147; refundEmpty(uint256 id): 0x22ab230f; withdraw(address token): 0x51cff8d9
- createRaffle(address,uint256,uint64,uint32,bytes32): 0xaf463482; createSlotDrop(address,uint256,uint32,uint64,bytes32): 0xe57e875e; ERC-20 approve(address,uint256): 0x095ea7b3

## Common baw error codes
- 351801 / 351802: Developer Mode is off or expired. Binance App, Agentic Wallet, Settings, Developer Mode, accept the warning, approve. It lasts 7 days.
- 351803: Blocked by risk control: <blockReason>. Nothing was sent, do not retry.
- 351805: Preview simulation reverted. If you built the calldata yourself, that is the likely cause: re-run preview with the exact \`calldata\` from /api/drops or the page command.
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
      if (
        statusParam !== null &&
        statusParam !== "open" &&
        statusParam !== "notended" &&
        statusParam !== "ended" &&
        statusParam !== "all"
      ) {
        return jsonResponse(
          { error: "Invalid status parameter. Expected 'open', 'notended', 'ended', or 'all'." },
          400,
          0
        );
      }
      const statusFilter: DropsStatusFilter = (statusParam as DropsStatusFilter | null) ?? "open";

      const limitParam = url.searchParams.get("limit");
      let limit = DROPS_DEFAULT_LIMIT;
      if (limitParam !== null) {
        if (!/^[1-9]\d*$/.test(limitParam)) {
          return jsonResponse(
            { error: `Invalid limit parameter. Expected an integer between 1 and ${DROPS_MAX_LIMIT}.` },
            400,
            0
          );
        }
        limit = Math.min(DROPS_MAX_LIMIT, Number(limitParam));
      }

      const cursorParam = url.searchParams.get("cursor");
      let parsedCursor: { r: bigint; s: bigint } | null = null;
      if (cursorParam !== null && cursorParam !== "") {
        parsedCursor = parseDropsCursor(cursorParam);
        if (!parsedCursor) {
          return jsonResponse(
            { error: "Invalid cursor parameter. Expected format 'r<id>_s<id>'." },
            400,
            0
          );
        }
      }

      const normalizedCursor = parsedCursor
        ? `r${parsedCursor.r.toString()}_s${parsedCursor.s.toString()}`
        : "";
      const cacheUrl = `${url.origin}/__cache/drops?chain=${ACTIVE_CHAIN.chainId}&contract=${ACTIVE_CHAIN.yellowSlotAddress.toLowerCase()}&status=${statusFilter}&limit=${limit}&cursor=${normalizedCursor}`;

      return withEdgeCache(cacheUrl, ctx, () =>
        handleApiDrops(url.origin, statusFilter, limit, parsedCursor).catch((err) => {
          console.error("handleApiDrops RPC error:", err);
          return jsonResponse(
            {
              error: isBudgetExhaustedError(err)
                ? "RPC request budget exceeded — try again shortly."
                : "Couldn't load drops right now — try again.",
            },
            503,
            0
          );
        })
      );
    }

    if (pathname === "/api/drop-logs") {
      const kindParam = url.searchParams.get("kind");
      const idParam = url.searchParams.get("id");
      if (kindParam !== "raffle" && kindParam !== "slot") {
        return jsonResponse({ error: "Invalid kind parameter. Expected 'raffle' or 'slot'." }, 400, 0);
      }
      if (!idParam || !/^[1-9]\d*$/.test(idParam)) {
        return jsonResponse({ error: "Invalid id parameter. Expected a positive integer." }, 400, 0);
      }
      const dropId = BigInt(idParam);
      const bustCache =
        url.searchParams.has("_") || url.searchParams.has("t") || url.searchParams.has("fresh");
      const runHandler = () =>
        handleApiDropLogs(env, kindParam, dropId, bustCache).catch((err) => {
          console.error("handleApiDropLogs error:", err);
          return jsonResponse(
            {
              error: isBudgetExhaustedError(err)
                ? "RPC request budget exceeded — try again shortly."
                : "Couldn't load drop logs right now — try again.",
            },
            503,
            0
          );
        });
      if (bustCache) {
        return runHandler();
      }
      const cacheUrl = `${url.origin}/__cache/drop-logs?chain=${ACTIVE_CHAIN.chainId}&contract=${ACTIVE_CHAIN.yellowSlotAddress.toLowerCase()}&kind=${kindParam}&id=${idParam}`;
      return withEdgeCache(cacheUrl, ctx, runHandler);
    }

    if (pathname === "/api/agents") {
      return handleApiAgents(env, url.origin, ctx).catch((err) => {
        console.error("handleApiAgents RPC error:", err);
        return jsonResponse(
          {
            error: isBudgetExhaustedError(err)
              ? "RPC request budget exceeded — try again shortly."
              : "Couldn't load right now — try again.",
          },
          503,
          0
        );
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

      return handleApiId(env, clean, url.origin, ctx).catch((err) => {
        console.error("handleApiId RPC error:", err);
        return jsonResponse(
          {
            error: isBudgetExhaustedError(err)
              ? "RPC request budget exceeded — try again shortly."
              : "Couldn't load right now — try again.",
          },
          503,
          0
        );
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
          const isMulticallErr =
            err instanceof Error && err.message === "multicall_unavailable_for_large_raffle";
          return jsonResponse(
            {
              error: isBudgetExhaustedError(err)
                ? "RPC request budget exceeded — try again shortly."
                : isMulticallErr
                ? "RPC multicall is temporarily unavailable for this raffle size — try again shortly."
                : "Couldn't load draw proof right now — try again.",
            },
            503,
            0
          );
        })
      );
    }

    if (isApiRoute) {
      return jsonResponse({ error: "Unknown API endpoint" }, 404, 0);
    }

    return env.ASSETS.fetch(request);
  },

  // Cron: keep the D1 event index close to head so user requests only scan a few new blocks.
  async scheduled(_controller, env, ctx): Promise<void> {
    ctx.waitUntil(
      (async () => {
        try {
          const budget: FetchBudget = { left: WORKER_FETCH_BUDGET };
          const latest = await getClient(budget).getBlockNumber();
          await syncEventLogsCron(env, latest, budget);
        } catch (err) {
          console.error("scheduled log sync failed:", err instanceof Error ? err.name : "error");
        }
      })()
    );
  },
};

export default worker;
