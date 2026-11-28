import { getAddress, isAddress, padHex, parseAbiItem, type Address, type Hex } from "viem";
import { YELLOW_SLOT_ABI } from "./abi/yellowSlot";
import { AGENT_REGISTRY_ABI } from "./abi/agentRegistry";
import {
  ACTIVE_CHAIN,
  CREATOR_DRAW_GRACE_SECONDS,
  isUnsafeAmountWei,
  MAX_ENTRANTS,
  ZERO_ADDRESS,
} from "./config";
import { getLogsChunked, getPublicClient, mapWithConcurrency } from "./client";
import { normalizeHandle, raffleStampLabel, slotStampLabel } from "./format";

export function agentKeyFromAddress(address: Address): Hex {
  return padHex(getAddress(address), { size: 32 });
}

export const EV_RAFFLE_CREATED = parseAbiItem(
  "event RaffleCreated(uint256 indexed id, address indexed creator, address prizeToken, uint256 prizeAmount, uint64 endTime, uint32 winnerCount, bytes32 termsHash)"
);
export const EV_SLOT_DROP_CREATED = parseAbiItem(
  "event SlotDropCreated(uint256 indexed id, address indexed creator, address payToken, uint256 price, uint32 maxSlots, uint64 endTime, bytes32 termsHash)"
);
export const EV_RAFFLE_ENTERED = parseAbiItem(
  "event RaffleEntered(uint256 indexed id, address indexed agent, bytes32 indexed labelhash)"
);
export const EV_RAFFLE_WON = parseAbiItem(
  "event RaffleWon(uint256 indexed id, address indexed agent, bytes32 indexed labelhash, address prizeToken, uint256 prizeAmount, address settler)"
);
export const EV_SLOT_CLAIMED = parseAbiItem(
  "event SlotClaimed(uint256 indexed id, address indexed agent, bytes32 indexed labelhash, uint32 slotNumber, address payToken, uint256 amount, bytes32 receiptId)"
);
export const EV_DRAW_COMMITTED = parseAbiItem(
  "event DrawCommitted(uint256 indexed id, uint64 targetBlock, uint256 entrantCount)"
);
export const EV_RAFFLE_DRAWN = parseAbiItem(
  "event RaffleDrawn(uint256 indexed id, bytes32 seed, uint32 configuredWinnerCount, uint32 actualWinnerCount, uint256 share, uint256 remainder, address indexed drawnBy)"
);
export const EV_PRIZE_CREDITED = parseAbiItem(
  "event PrizeCredited(uint256 indexed id, address indexed winner, address indexed prizeToken, uint256 prizeAmount)"
);

export interface RaffleSummary {
  kind: "raffle";
  id: bigint;
  creator: Address;
  prizeToken: Address;
  prizeAmount: bigint;
  endTime: number;
  targetBlock: number;
  revealDeadlineBlock: number;
  creatorDrawDeadline: number;
  publicDrawOpen: boolean;
  winnerCount: number;
  drawnWinnerCount: number;
  entrants: number;
  state: number;
  termsHash: Hex;
  seed: Hex;
  canCommit: boolean;
  canDraw: boolean;
  tokenAllowed: boolean;
}

export interface SlotDropSummary {
  kind: "slot";
  id: bigint;
  creator: Address;
  payToken: Address;
  price: bigint;
  endTime: number;
  maxSlots: number;
  claimedCount: number;
  closed: boolean;
  termsHash: Hex;
  tokenAllowed: boolean;
}

export type DropSummary = RaffleSummary | SlotDropSummary;

export interface DropAvailability {
  isOpen: boolean;
  reason: string | null;
  stamp: string;
}

export function getRaffleAvailability(
  r: Pick<RaffleSummary, "state" | "endTime" | "entrants">,
  nowSec: number,
  paused = false
): DropAvailability {
  const stamp = raffleStampLabel(r.state, r.endTime, nowSec, {
    entrants: r.entrants,
    paused,
  });

  if (r.state !== 1) {
    return { isOpen: false, reason: stamp, stamp };
  }
  if (paused) {
    return { isOpen: false, reason: "Temporarily paused", stamp };
  }
  if (nowSec >= r.endTime) {
    return { isOpen: false, reason: "Entries closed", stamp };
  }
  if (r.entrants >= MAX_ENTRANTS) {
    return { isOpen: false, reason: "Full", stamp };
  }
  return { isOpen: true, reason: null, stamp };
}

export function getSlotAvailability(
  s: Pick<SlotDropSummary, "closed" | "claimedCount" | "maxSlots" | "endTime" | "tokenAllowed" | "price">,
  nowSec: number,
  paused = false
): DropAvailability {
  const unsupportedPrice = isUnsafeAmountWei(s.price);
  const stamp = slotStampLabel(s.closed, s.claimedCount, s.maxSlots, s.endTime, nowSec, {
    paused,
    tokenAllowed: s.tokenAllowed,
    unsupportedPrice,
  });

  if (s.claimedCount >= s.maxSlots) {
    return { isOpen: false, reason: "Sold out", stamp };
  }
  if (s.closed) {
    return { isOpen: false, reason: "Closed by creator", stamp };
  }
  if (nowSec >= s.endTime) {
    return { isOpen: false, reason: "Claiming closed", stamp };
  }
  if (paused) {
    return { isOpen: false, reason: "Temporarily paused", stamp };
  }
  if (!s.tokenAllowed) {
    return { isOpen: false, reason: "Payment currency unavailable", stamp };
  }
  if (unsupportedPrice) {
    return { isOpen: false, reason: "Price exceeds supported limit", stamp };
  }
  return { isOpen: true, reason: null, stamp };
}

export function isRaffleOpenNow(r: RaffleSummary, nowSec: number, paused = false): boolean {
  return getRaffleAvailability(r, nowSec, paused).isOpen;
}

export function isSlotOpenNow(s: SlotDropSummary, nowSec: number, paused = false): boolean {
  return getSlotAvailability(s, nowSec, paused).isOpen;
}

export interface EntrantRecord {
  index: number;
  agent: Address;
  labelhash: Hex;
  handle: string;
  txHash?: Hex;
  blockNumber?: bigint;
}

export interface SlotClaimRecord {
  slotNumber: number;
  agent: Address;
  labelhash: Hex;
  handle: string;
  payToken: Address;
  amount: bigint;
  receiptId: Hex;
  txHash: Hex;
  blockNumber: bigint;
}

export interface WinnerRecord {
  index: number;
  agent: Address;
  labelhash: Hex;
  handle: string;
  share: bigint;
  credited: boolean;
}

export interface RaffleDetail extends RaffleSummary {
  creatorHandle: string;
  canRefundEmpty: boolean;
  logsError: boolean;
  entrantList: EntrantRecord[];
  /** Lookup map of lowercase agent address -> 1-based entry number across all entrants (when available) */
  entrantIndexByAgent: Record<string, { handle: string; entryNumber: number }>;
  entrantOffset: number;
  entrantLimit: number;
  winners: WinnerRecord[];
  winnerShare: bigint;
  creatorRemainder: bigint;
  /** Whether a completed raffle's prizes were pushed directly, some credited for withdrawal, or unknown (if logs failed) */
  prizeDelivery: "paid" | "credited" | "unknown";
  commitTxHash?: Hex;
  drawTxHash?: Hex;
  paused: boolean;
  blockNumber: bigint;
  blockTimestamp: number;
}

export interface SlotDetail extends SlotDropSummary {
  creatorHandle: string;
  claims: SlotClaimRecord[];
  claimsError: boolean;
  paused: boolean;
  blockNumber: bigint;
  blockTimestamp: number;
}

export interface ActivityItem {
  kind: "raffle-enter" | "raffle-win" | "slot-claim";
  dropId: bigint;
  handle: string;
  agent: Address;
  detail: string;
  txHash: Hex;
  blockNumber: bigint;
  logIndex: number;
}

export interface AgentEligibility {
  validAddress: boolean;
  hasAgentId: boolean;
  handle: string;
  agentKey: Hex | null;
  alreadyParticipated: boolean;
}

export interface ProfileData {
  handle: string;
  hasActivity: boolean;
  historyError: boolean;
  entries: Array<{
    raffleId: bigint;
    blockNumber: bigint;
  }>;
  wins: Array<{
    raffleId: bigint;
    prizeToken: Address;
    prizeAmount: bigint;
    blockNumber: bigint;
  }>;
  claims: Array<{
    slotId: bigint;
    slotNumber: number;
    payToken: Address;
    amount: bigint;
    receiptId: Hex;
    blockNumber: bigint;
  }>;
  createdRaffles: Array<{
    raffleId: bigint;
    prizeToken: Address;
    prizeAmount: bigint;
    blockNumber: bigint;
  }>;
  createdSlots: Array<{
    slotId: bigint;
    payToken: Address;
    price: bigint;
    maxSlots: number;
    blockNumber: bigint;
  }>;
}

export interface ActiveAgentSummary {
  handle: string;
  entries: number;
  wins: number;
  claims: number;
  created: number;
}

export interface AllDropsResult {
  raffles: RaffleSummary[];
  slots: SlotDropSummary[];
  paused: boolean;
  blockNumber: bigint;
  blockTimestamp: number;
  failedCount: number;
}

async function readTokenAllowMap(tokens: Address[]): Promise<Map<string, boolean>> {
  const map = new Map<string, boolean>();
  map.set(ZERO_ADDRESS.toLowerCase(), true);

  const uniqueNonNative = Array.from(
    new Set(
      tokens
        .map((t) => t.toLowerCase())
        .filter((t) => t !== ZERO_ADDRESS.toLowerCase())
    )
  ) as Address[];

  if (uniqueNonNative.length === 0) return map;

  const client = getPublicClient();
  const addr = ACTIVE_CHAIN.yellowSlotAddress;
  await mapWithConcurrency(uniqueNonNative, 6, async (token) => {
    try {
      const allowed = await client.readContract({
        address: addr,
        abi: YELLOW_SLOT_ABI,
        functionName: "allowedTokens",
        args: [token],
      });
      map.set(token.toLowerCase(), Boolean(allowed));
    } catch {
      map.set(token.toLowerCase(), true);
    }
  });

  return map;
}

export async function fetchLatestBlockTimestamp(): Promise<{
  blockNumber: bigint;
  blockTimestamp: number;
}> {
  const client = getPublicClient();
  const block = await client.getBlock({ blockTag: "latest" });
  return {
    blockNumber: block.number,
    blockTimestamp: Number(block.timestamp),
  };
}

export async function fetchAllDrops(): Promise<AllDropsResult> {
  const client = getPublicClient();
  const addr = ACTIVE_CHAIN.yellowSlotAddress;

  const [block, paused, nextRaffleId, nextSlotDropId] = await Promise.all([
    client.getBlock({ blockTag: "latest" }),
    client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "paused",
    }),
    client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "nextRaffleId",
    }),
    client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "nextSlotDropId",
    }),
  ]);

  const raffleIds: bigint[] = [];
  for (let id = 1n; id < nextRaffleId; id += 1n) {
    raffleIds.push(id);
  }
  const slotIds: bigint[] = [];
  for (let id = 1n; id < nextSlotDropId; id += 1n) {
    slotIds.push(id);
  }

  let failedCount = 0;

  const raffleResults = await mapWithConcurrency(raffleIds, 6, async (id) => {
    try {
      const [r, count, deadline, drawDeadline, publicOpen, canCommit, canDraw] = await Promise.all([
        client.readContract({
          address: addr,
          abi: YELLOW_SLOT_ABI,
          functionName: "getRaffle",
          args: [id],
        }),
        client.readContract({
          address: addr,
          abi: YELLOW_SLOT_ABI,
          functionName: "entrantCount",
          args: [id],
        }),
        client.readContract({
          address: addr,
          abi: YELLOW_SLOT_ABI,
          functionName: "revealDeadlineBlock",
          args: [id],
        }),
        client.readContract({
          address: addr,
          abi: YELLOW_SLOT_ABI,
          functionName: "creatorDrawDeadline",
          args: [id],
        }),
        client.readContract({
          address: addr,
          abi: YELLOW_SLOT_ABI,
          functionName: "publicDrawOpen",
          args: [id],
        }),
        client.readContract({
          address: addr,
          abi: YELLOW_SLOT_ABI,
          functionName: "canCommit",
          args: [id],
        }),
        client.readContract({
          address: addr,
          abi: YELLOW_SLOT_ABI,
          functionName: "canDraw",
          args: [id],
        }),
      ]);
      return {
        kind: "raffle" as const,
        id,
        creator: r.creator,
        prizeToken: r.prizeToken,
        prizeAmount: r.prizeAmount,
        endTime: Number(r.endTime),
        targetBlock: Number(r.targetBlock),
        revealDeadlineBlock: Number(deadline),
        creatorDrawDeadline: Number(drawDeadline),
        publicDrawOpen: Boolean(publicOpen),
        winnerCount: Number(r.winnerCount),
        drawnWinnerCount: Number(r.drawnWinnerCount),
        entrants: Number(count),
        state: Number(r.state),
        termsHash: r.termsHash,
        seed: r.seed,
        canCommit: Boolean(canCommit),
        canDraw: Boolean(canDraw),
        tokenAllowed: true,
      };
    } catch {
      failedCount += 1;
      return null;
    }
  });

  const slotResults = await mapWithConcurrency(slotIds, 6, async (id) => {
    try {
      const s = await client.readContract({
        address: addr,
        abi: YELLOW_SLOT_ABI,
        functionName: "getSlotDrop",
        args: [id],
      });
      return {
        kind: "slot" as const,
        id,
        creator: s.creator,
        payToken: s.payToken,
        price: s.price,
        endTime: Number(s.endTime),
        maxSlots: Number(s.maxSlots),
        claimedCount: Number(s.claimedCount),
        closed: s.closed,
        termsHash: s.termsHash,
        tokenAllowed: true,
      };
    } catch {
      failedCount += 1;
      return null;
    }
  });

  const raffles = raffleResults.filter((x): x is RaffleSummary => x !== null);
  const slots = slotResults.filter((x): x is SlotDropSummary => x !== null);

  if (failedCount > 0 && raffles.length === 0 && slots.length === 0) {
    throw new Error("Could not load drops right now.");
  }

  const allowMap = await readTokenAllowMap([
    ...raffles.map((r) => r.prizeToken),
    ...slots.map((s) => s.payToken),
  ]);

  for (const r of raffles) {
    r.tokenAllowed = allowMap.get(r.prizeToken.toLowerCase()) ?? true;
  }
  for (const s of slots) {
    s.tokenAllowed = allowMap.get(s.payToken.toLowerCase()) ?? true;
  }

  return {
    raffles: raffles.sort((a, b) => (b.id > a.id ? 1 : b.id < a.id ? -1 : 0)),
    slots: slots.sort((a, b) => (b.id > a.id ? 1 : b.id < a.id ? -1 : 0)),
    paused: Boolean(paused),
    blockNumber: block.number,
    blockTimestamp: Number(block.timestamp),
    failedCount,
  };
}

const FALLBACK_RECENT_LOG_BLOCKS = 20_000n;

function recentLogFromBlock(toBlock: bigint): bigint {
  const floor = toBlock > FALLBACK_RECENT_LOG_BLOCKS ? toBlock - FALLBACK_RECENT_LOG_BLOCKS : 0n;
  return floor > ACTIVE_CHAIN.deployBlock ? floor : ACTIVE_CHAIN.deployBlock;
}

interface ApiRaffleDropLogsPayload {
  chainId: number;
  contract: Address;
  kind: "raffle";
  blockNumber?: string;
  indexedTo?: string;
  headBlock?: string;
  complete: boolean;
  entered: Array<{
    agent: Address;
    labelhash: Hex;
    txHash: Hex;
    blockNumber: string;
    logIndex: number;
  }>;
  commitTxHash: Hex | null;
  drawTxHash: Hex | null;
  prizeCredited: boolean;
  creditedWinners?: Address[];
  refundTxHash?: Hex | null;
}

interface ApiSlotDropLogsPayload {
  chainId: number;
  contract: Address;
  kind: "slot";
  blockNumber?: string;
  indexedTo?: string;
  headBlock?: string;
  complete: boolean;
  claims: Array<{
    slotNumber: number;
    agent: Address;
    labelhash: Hex;
    payToken: Address;
    amount: string;
    receiptId: Hex;
    txHash: Hex;
    blockNumber: string;
    logIndex: number;
  }>;
}

export async function fetchRaffleDetail(
  id: bigint,
  entrantOffset = 0,
  entrantLimit = 50,
  bustCache = false,
  callerAddress?: Address
): Promise<RaffleDetail | null> {
  const client = getPublicClient();
  const addr = ACTIVE_CHAIN.yellowSlotAddress;
  const regAddr = ACTIVE_CHAIN.registryAddress;

  const block = await client.getBlock({ blockTag: "latest" });
  const pinnedBlock = block.number;

  const [
    r,
    count,
    paused,
    deadline,
    drawDeadline,
    publicOpen,
    canCommit,
    canDraw,
    canRefundEmpty,
  ] = await Promise.all([
    client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "getRaffle",
      args: [id],
      blockNumber: pinnedBlock,
    }),
    client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "entrantCount",
      args: [id],
      blockNumber: pinnedBlock,
    }),
    client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "paused",
      blockNumber: pinnedBlock,
    }),
    client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "revealDeadlineBlock",
      args: [id],
      blockNumber: pinnedBlock,
    }),
    client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "creatorDrawDeadline",
      args: [id],
      blockNumber: pinnedBlock,
    }),
    client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "publicDrawOpen",
      args: [id],
      blockNumber: pinnedBlock,
    }),
    client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "canCommit",
      args: [id],
      account: callerAddress,
      blockNumber: pinnedBlock,
    }),
    client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "canDraw",
      args: [id],
      account: callerAddress,
      blockNumber: pinnedBlock,
    }),
    client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "canRefundEmpty",
      args: [id],
      blockNumber: pinnedBlock,
    }),
  ]);

  if (Number(r.state) === 0) return null;

  let tokenAllowed = true;
  if (r.prizeToken.toLowerCase() !== ZERO_ADDRESS.toLowerCase()) {
    try {
      tokenAllowed = Boolean(
        await client.readContract({
          address: addr,
          abi: YELLOW_SLOT_ABI,
          functionName: "allowedTokens",
          args: [r.prizeToken],
          blockNumber: pinnedBlock,
        })
      );
    } catch {
      tokenAllowed = true;
    }
  }

  const totalEntrants = Number(count);
  const safeOffset = Math.max(0, Math.min(entrantOffset, totalEntrants));
  const safeEnd = Math.min(totalEntrants, safeOffset + Math.max(1, entrantLimit));
  const indices = Array.from({ length: Math.max(0, safeEnd - safeOffset) }, (_, i) => safeOffset + i);

  const entrantTuples = await mapWithConcurrency(indices, 6, async (idx) => {
    const [agent, labelhash] = await client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "entrantAt",
      args: [id, BigInt(idx)],
      blockNumber: pinnedBlock,
    });
    return { index: idx, agent, labelhash };
  });

  // H-02: Read drop logs from the Worker's D1-backed /api/drop-logs endpoint instead of
  // scanning from deployBlock in the browser. On failure, fall back to only the most recent
  // ~20,000 blocks and mark logsError = true so the UI knows history may be incomplete.
  let logsError = false;
  let enterItems: Array<{
    agent: Address;
    labelhash: Hex;
    txHash: Hex;
    blockNumber: bigint;
    logIndex: number;
  }> = [];
  let commitTxHash: Hex | undefined;
  let drawTxHash: Hex | undefined;
  let prizeCredited = false;
  const creditedWinnerSet = new Set<string>();

  let usedWorkerLogs = false;
  const stateNum = Number(r.state);
  try {
    const qs = bustCache
      ? `kind=raffle&id=${id.toString()}&_=${Date.now()}`
      : `kind=raffle&id=${id.toString()}`;
    const res = await fetch(`/api/drop-logs?${qs}`, {
      cache: bustCache ? "no-store" : "default",
    });
    if (res.ok) {
      const payload = (await res.json()) as ApiRaffleDropLogsPayload;
      if (
        payload &&
        payload.kind === "raffle" &&
        payload.chainId === ACTIVE_CHAIN.chainId &&
        typeof payload.contract === "string" &&
        payload.contract.toLowerCase() === addr.toLowerCase() &&
        Array.isArray(payload.entered)
      ) {
        usedWorkerLogs = true;
        enterItems = payload.entered.map((e) => ({
          agent: e.agent,
          labelhash: e.labelhash,
          txHash: e.txHash,
          blockNumber: BigInt(e.blockNumber || "0"),
          logIndex: Number(e.logIndex ?? 0),
        }));
        commitTxHash = payload.commitTxHash ?? undefined;
        drawTxHash = payload.drawTxHash ?? undefined;
        prizeCredited = Boolean(payload.prizeCredited);
        if (Array.isArray(payload.creditedWinners)) {
          for (const w of payload.creditedWinners) {
            creditedWinnerSet.add(w.toLowerCase());
          }
        }

        const coverageRaw = payload.indexedTo ?? payload.headBlock ?? payload.blockNumber ?? "0";
        const coverageBlock = BigInt(coverageRaw || "0");
        const hasCoverage = Boolean(payload.complete) && coverageBlock >= pinnedBlock;
        const drawConsistent = stateNum !== 3 || Boolean(drawTxHash);
        const refundConsistent = stateNum !== 4 || Boolean(payload.refundTxHash);
        const entrantsConsistent = totalEntrants === 0 || enterItems.length >= totalEntrants;
        logsError = !(
          hasCoverage &&
          drawConsistent &&
          refundConsistent &&
          entrantsConsistent
        );
      }
    }
  } catch {
    // Fall through to bounded recent-block fallback below
  }

  if (!usedWorkerLogs) {
    logsError = true;
    const toBlock = block.number;
    const fromBlock = recentLogFromBlock(toBlock);
    const [enterLogs, commitLogs, drawnLogs, prizeCreditedLogs] = await Promise.all([
      getLogsChunked({
        client,
        address: addr,
        event: EV_RAFFLE_ENTERED,
        args: { id },
        fromBlock,
        toBlock,
        concurrency: 2,
      }).catch(() => []),
      getLogsChunked({
        client,
        address: addr,
        event: EV_DRAW_COMMITTED,
        args: { id },
        fromBlock,
        toBlock,
        concurrency: 2,
      }).catch(() => []),
      Number(r.state) === 3
        ? getLogsChunked({
            client,
            address: addr,
            event: EV_RAFFLE_DRAWN,
            args: { id },
            fromBlock,
            toBlock,
            concurrency: 2,
          }).catch(() => [])
        : Promise.resolve([]),
      Number(r.state) === 3
        ? getLogsChunked({
            client,
            address: addr,
            event: EV_PRIZE_CREDITED,
            args: { id },
            fromBlock,
            toBlock,
            concurrency: 2,
          }).catch(() => [])
        : Promise.resolve([]),
    ]);

    enterItems = enterLogs.map((log) => ({
      agent: log.args.agent as Address,
      labelhash: log.args.labelhash as Hex,
      txHash: log.transactionHash as Hex,
      blockNumber: log.blockNumber ?? 0n,
      logIndex: log.logIndex ?? 0,
    }));
    commitTxHash = commitLogs[commitLogs.length - 1]?.transactionHash ?? undefined;
    drawTxHash = drawnLogs[drawnLogs.length - 1]?.transactionHash ?? undefined;
    prizeCredited = prizeCreditedLogs.length > 0;
    for (const pl of prizeCreditedLogs) {
      if (pl.args.winner) creditedWinnerSet.add((pl.args.winner as Address).toLowerCase());
    }
  }

  const logByLabel = new Map<string, { txHash: Hex; blockNumber: bigint }>();
  for (const log of enterItems) {
    const lh = log.labelhash?.toLowerCase();
    if (lh && log.txHash) {
      logByLabel.set(lh, {
        txHash: log.txHash,
        blockNumber: log.blockNumber,
      });
    }
  }

  const entrantList: EntrantRecord[] = await mapWithConcurrency(
    entrantTuples,
    6,
    async ({ index, agent, labelhash }) => {
      const fromLog = logByLabel.get(labelhash.toLowerCase());
      let handle = "";
      try {
        handle = await client.readContract({
          address: regAddr,
          abi: AGENT_REGISTRY_ABI,
          functionName: "handleOf",
          args: [agent],
        });
      } catch {
        handle = "";
      }
      return {
        index,
        agent,
        labelhash,
        handle,
        txHash: fromLog?.txHash,
        blockNumber: fromLog?.blockNumber,
      };
    }
  );

  let winners: WinnerRecord[] = [];
  let winnerShare = 0n;
  let creatorRemainder = 0n;
  if (stateNum === 3) {
    try {
      const [winnerAgents, winnerLabelhashes, winnerIndexes, share] = await client.readContract({
        address: addr,
        abi: YELLOW_SLOT_ABI,
        functionName: "getWinners",
        args: [id],
        blockNumber: pinnedBlock,
      });
      winnerShare = share;
      creatorRemainder = r.prizeAmount - share * BigInt(winnerAgents.length);
      const handleMap = await resolveHandlesByAddress([...winnerAgents]);
      winners = winnerAgents.map((agent, i) => ({
        index: Number(winnerIndexes[i] ?? 0),
        agent,
        labelhash: winnerLabelhashes[i] as Hex,
        handle: handleMap.get(agent.toLowerCase()) ?? "",
        share,
        credited: creditedWinnerSet.has(agent.toLowerCase()),
      }));
    } catch {
      winners = [];
    }
  } else if (Number(r.winnerCount) > 0) {
    winnerShare = r.prizeAmount / BigInt(r.winnerCount);
  }

  const entrantIndexByAgent: Record<string, { handle: string; entryNumber: number }> = {};
  if (!logsError && enterItems.length === totalEntrants && totalEntrants > 0) {
    const orderedLogs = [...enterItems].sort((a, b) => {
      if (a.blockNumber !== b.blockNumber) return a.blockNumber < b.blockNumber ? -1 : 1;
      return a.logIndex - b.logIndex;
    });
    orderedLogs.forEach((log, idx) => {
      const agentAddr = log.agent?.toLowerCase();
      if (agentAddr) {
        entrantIndexByAgent[agentAddr] = {
          handle: "",
          entryNumber: idx + 1,
        };
      }
    });
  }
  for (const e of entrantList) {
    entrantIndexByAgent[e.agent.toLowerCase()] = {
      handle: e.handle,
      entryNumber: e.index + 1,
    };
  }

  let creatorHandle = "";
  try {
    creatorHandle = await client.readContract({
      address: regAddr,
      abi: AGENT_REGISTRY_ABI,
      functionName: "handleOf",
      args: [r.creator],
    });
  } catch {
    creatorHandle = "";
  }

  return {
    kind: "raffle",
    id,
    creator: r.creator,
    creatorHandle,
    prizeToken: r.prizeToken,
    prizeAmount: r.prizeAmount,
    endTime: Number(r.endTime),
    targetBlock: Number(r.targetBlock),
    revealDeadlineBlock: Number(deadline),
    creatorDrawDeadline: Number(drawDeadline),
    publicDrawOpen: Boolean(publicOpen),
    winnerCount: Number(r.winnerCount),
    drawnWinnerCount: Number(r.drawnWinnerCount),
    entrants: totalEntrants,
    state: stateNum,
    termsHash: r.termsHash,
    seed: r.seed,
    canCommit: Boolean(canCommit),
    canDraw: Boolean(canDraw),
    canRefundEmpty: Boolean(canRefundEmpty),
    tokenAllowed,
    logsError,
    entrantList,
    entrantIndexByAgent,
    entrantOffset: safeOffset,
    entrantLimit,
    winners,
    winnerShare,
    creatorRemainder,
    prizeDelivery:
      stateNum !== 3
        ? "unknown"
        : !drawTxHash || logsError
        ? "unknown"
        : prizeCredited
        ? "credited"
        : "paid",
    commitTxHash,
    drawTxHash,
    paused: Boolean(paused),
    blockNumber: block.number,
    blockTimestamp: Number(block.timestamp),
  };
}

export async function fetchSlotDetail(id: bigint, bustCache = false): Promise<SlotDetail | null> {
  const client = getPublicClient();
  const addr = ACTIVE_CHAIN.yellowSlotAddress;

  const block = await client.getBlock({ blockTag: "latest" });
  const pinnedBlock = block.number;

  const [s, paused] = await Promise.all([
    client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "getSlotDrop",
      args: [id],
      blockNumber: pinnedBlock,
    }),
    client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "paused",
      blockNumber: pinnedBlock,
    }),
  ]);

  if (s.creator === ZERO_ADDRESS) return null;

  let tokenAllowed = true;
  if (s.payToken.toLowerCase() !== ZERO_ADDRESS.toLowerCase()) {
    try {
      tokenAllowed = Boolean(
        await client.readContract({
          address: addr,
          abi: YELLOW_SLOT_ABI,
          functionName: "allowedTokens",
          args: [s.payToken],
          blockNumber: pinnedBlock,
        })
      );
    } catch {
      tokenAllowed = true;
    }
  }

  let claimsError = false;
  let rawClaims: Array<{
    slotNumber: number;
    agent: Address;
    labelhash: Hex;
    payToken: Address;
    amount: bigint;
    receiptId: Hex;
    txHash: Hex;
    blockNumber: bigint;
  }> = [];

  let usedWorkerLogs = false;
  try {
    const qs = bustCache
      ? `kind=slot&id=${id.toString()}&_=${Date.now()}`
      : `kind=slot&id=${id.toString()}`;
    const res = await fetch(`/api/drop-logs?${qs}`, {
      cache: bustCache ? "no-store" : "default",
    });
    if (res.ok) {
      const payload = (await res.json()) as ApiSlotDropLogsPayload;
      if (
        payload &&
        payload.kind === "slot" &&
        payload.chainId === ACTIVE_CHAIN.chainId &&
        typeof payload.contract === "string" &&
        payload.contract.toLowerCase() === addr.toLowerCase() &&
        Array.isArray(payload.claims)
      ) {
        usedWorkerLogs = true;
        rawClaims = payload.claims.map((c) => ({
          slotNumber: Number(c.slotNumber ?? 0),
          agent: c.agent,
          labelhash: c.labelhash,
          payToken: c.payToken,
          amount: BigInt(c.amount || "0"),
          receiptId: c.receiptId,
          txHash: c.txHash,
          blockNumber: BigInt(c.blockNumber || "0"),
        }));
        const coverageRaw = payload.indexedTo ?? payload.headBlock ?? payload.blockNumber ?? "0";
        const coverageBlock = BigInt(coverageRaw || "0");
        const hasCoverage = Boolean(payload.complete) && coverageBlock >= pinnedBlock;
        const claimsCountMatches = rawClaims.length === Number(s.claimedCount);
        claimsError = !(hasCoverage && claimsCountMatches);
      }
    }
  } catch {
    // Fall through to bounded recent-block fallback below
  }

  if (!usedWorkerLogs) {
    claimsError = true;
    const fromBlock = recentLogFromBlock(block.number);
    const claimLogs = await getLogsChunked({
      client,
      address: addr,
      event: EV_SLOT_CLAIMED,
      args: { id },
      fromBlock,
      toBlock: block.number,
      concurrency: 2,
    }).catch(() => []);
    rawClaims = claimLogs.map((log) => ({
      slotNumber: Number(log.args.slotNumber ?? 0),
      agent: log.args.agent as Address,
      labelhash: log.args.labelhash as Hex,
      payToken: log.args.payToken as Address,
      amount: (log.args.amount as bigint) ?? 0n,
      receiptId: log.args.receiptId as Hex,
      txHash: log.transactionHash as Hex,
      blockNumber: log.blockNumber ?? 0n,
    }));
  }

  const claimantHandles = await resolveHandlesByAddress(
    rawClaims.map((l) => l.agent).filter(Boolean)
  );

  const claims: SlotClaimRecord[] = rawClaims
    .map((c) => ({
      ...c,
      handle: claimantHandles.get(c.agent.toLowerCase()) ?? "",
    }))
    .sort((a, b) => a.slotNumber - b.slotNumber);

  let creatorHandle = "";
  try {
    creatorHandle = await client.readContract({
      address: ACTIVE_CHAIN.registryAddress,
      abi: AGENT_REGISTRY_ABI,
      functionName: "handleOf",
      args: [s.creator],
    });
  } catch {
    creatorHandle = "";
  }

  return {
    kind: "slot",
    id,
    creator: s.creator,
    creatorHandle,
    payToken: s.payToken,
    price: s.price,
    endTime: Number(s.endTime),
    maxSlots: Number(s.maxSlots),
    claimedCount: Number(s.claimedCount),
    closed: s.closed,
    termsHash: s.termsHash,
    tokenAllowed,
    claims,
    claimsError,
    paused: Boolean(paused),
    blockNumber: block.number,
    blockTimestamp: Number(block.timestamp),
  };
}

export async function fetchRecentActivity(limit = 12): Promise<{
  items: ActivityItem[];
  partial: boolean;
}> {
  const client = getPublicClient();
  const addr = ACTIVE_CHAIN.yellowSlotAddress;
  const latest = await client.getBlockNumber();

  let failures = 0;
  const [enterLogs, winLogs, claimLogs] = await Promise.all([
    getLogsChunked({
      client,
      address: addr,
      event: EV_RAFFLE_ENTERED,
      toBlock: latest,
      reverse: true,
      maxItems: limit,
      concurrency: 2,
    }).catch(() => {
      failures += 1;
      return [];
    }),
    getLogsChunked({
      client,
      address: addr,
      event: EV_RAFFLE_WON,
      toBlock: latest,
      reverse: true,
      maxItems: limit,
      concurrency: 2,
    }).catch(() => {
      failures += 1;
      return [];
    }),
    getLogsChunked({
      client,
      address: addr,
      event: EV_SLOT_CLAIMED,
      toBlock: latest,
      reverse: true,
      maxItems: limit,
      concurrency: 2,
    }).catch(() => {
      failures += 1;
      return [];
    }),
  ]);

  if (failures === 3) {
    throw new Error("Could not load recent activity right now.");
  }

  const items: ActivityItem[] = [];

  for (const log of enterLogs) {
    const dropId = (log.args.id as bigint | undefined) ?? 0n;
    items.push({
      kind: "raffle-enter",
      dropId,
      handle: "",
      agent: log.args.agent as Address,
      detail: `Entered raffle #${dropId.toString()}`,
      txHash: log.transactionHash as Hex,
      blockNumber: log.blockNumber ?? 0n,
      logIndex: log.logIndex ?? 0,
    });
  }

  for (const log of winLogs) {
    const dropId = (log.args.id as bigint | undefined) ?? 0n;
    items.push({
      kind: "raffle-win",
      dropId,
      handle: "",
      agent: log.args.agent as Address,
      detail: `Won raffle #${dropId.toString()}`,
      txHash: log.transactionHash as Hex,
      blockNumber: log.blockNumber ?? 0n,
      logIndex: log.logIndex ?? 0,
    });
  }

  for (const log of claimLogs) {
    const dropId = (log.args.id as bigint | undefined) ?? 0n;
    items.push({
      kind: "slot-claim",
      dropId,
      handle: "",
      agent: log.args.agent as Address,
      detail: `Claimed spot #${Number(log.args.slotNumber ?? 0)} on drop #${dropId.toString()}`,
      txHash: log.transactionHash as Hex,
      blockNumber: log.blockNumber ?? 0n,
      logIndex: log.logIndex ?? 0,
    });
  }

  items.sort((a, b) => {
    if (a.blockNumber !== b.blockNumber) return a.blockNumber > b.blockNumber ? -1 : 1;
    return b.logIndex - a.logIndex;
  });

  return {
    items: items.slice(0, limit),
    partial: failures > 0,
  };
}

export async function checkAgentEligibility(
  walletInput: string,
  kind: "raffle" | "slot",
  dropId: bigint
): Promise<AgentEligibility> {
  const trimmed = walletInput.trim();
  if (!isAddress(trimmed)) {
    return {
      validAddress: false,
      hasAgentId: false,
      handle: "",
      agentKey: null,
      alreadyParticipated: false,
    };
  }
  const account = getAddress(trimmed);
  const client = getPublicClient();

  // Official Agent ID membership check: balanceOf(account) > 0
  const balance = await client.readContract({
    address: ACTIVE_CHAIN.registryAddress,
    abi: AGENT_REGISTRY_ABI,
    functionName: "balanceOf",
    args: [account],
  });

  if (balance === 0n) {
    return {
      validAddress: true,
      hasAgentId: false,
      handle: "",
      agentKey: null,
      alreadyParticipated: false,
    };
  }

  // Handle is optional and display-only
  let handle = "";
  try {
    handle = await client.readContract({
      address: ACTIVE_CHAIN.registryAddress,
      abi: AGENT_REGISTRY_ABI,
      functionName: "handleOf",
      args: [account],
    });
  } catch {
    handle = "";
  }

  const agentKey = agentKeyFromAddress(account);
  const alreadyParticipated = await client.readContract({
    address: ACTIVE_CHAIN.yellowSlotAddress,
    abi: YELLOW_SLOT_ABI,
    functionName: kind === "raffle" ? "hasEnteredRaffle" : "hasClaimedSlot",
    args: [dropId, agentKey],
  });

  return {
    validAddress: true,
    hasAgentId: true,
    handle,
    agentKey,
    alreadyParticipated,
  };
}

export async function checkCreatorAgentId(
  walletInput: string
): Promise<{ validAddress: boolean; hasAgentId: boolean }> {
  const trimmed = walletInput.trim();
  if (!isAddress(trimmed)) {
    return { validAddress: false, hasAgentId: false };
  }
  const account = getAddress(trimmed);
  const client = getPublicClient();
  const balance = await client.readContract({
    address: ACTIVE_CHAIN.registryAddress,
    abi: AGENT_REGISTRY_ABI,
    functionName: "balanceOf",
    args: [account],
  });
  return { validAddress: true, hasAgentId: balance > 0n };
}

export async function fetchNativeCredits(account: Address): Promise<bigint> {
  const client = getPublicClient();
  return client.readContract({
    address: ACTIVE_CHAIN.yellowSlotAddress,
    abi: YELLOW_SLOT_ABI,
    functionName: "credits",
    args: [account, ZERO_ADDRESS],
  });
}

export interface TokenCreditBalance {
  token: Address;
  amount: bigint;
}

export async function fetchUserCredits(account: Address): Promise<TokenCreditBalance[]> {
  const client = getPublicClient();
  const tokens: Address[] = [ZERO_ADDRESS];
  if (ACTIVE_CHAIN.usdtAddress) {
    tokens.push(ACTIVE_CHAIN.usdtAddress);
  }
  const amounts = await Promise.all(
    tokens.map((token) =>
      client.readContract({
        address: ACTIVE_CHAIN.yellowSlotAddress,
        abi: YELLOW_SLOT_ABI,
        functionName: "credits",
        args: [account, token],
      })
    )
  );
  return tokens
    .map((token, i) => ({ token, amount: amounts[i] ?? 0n }))
    .filter((entry) => entry.amount > 0n);
}

async function resolveHandlesByAddress(
  addresses: Address[]
): Promise<Map<string, string>> {
  const client = getPublicClient();
  const unique = Array.from(new Set(addresses.map((a) => a.toLowerCase()))) as Address[];
  const map = new Map<string, string>();
  await mapWithConcurrency(unique, 6, async (addr) => {
    try {
      const h = await client.readContract({
        address: ACTIVE_CHAIN.registryAddress,
        abi: AGENT_REGISTRY_ABI,
        functionName: "handleOf",
        args: [addr],
      });
      const norm = normalizeHandle(h);
      if (norm) map.set(addr.toLowerCase(), norm);
    } catch {
      // display-only, ignore errors
    }
  });
  return map;
}

// Fast cached /api/drops fetcher for instant initial render on landing, drops, and detail pages.
interface ApiDropsPayload {
  chainId: number;
  contract: Address;
  paused: boolean;
  blockNumber: string;
  blockTimestamp: number;
  nextCursor?: string | null;
  truncated?: boolean;
  drops: Array<
    | {
        kind: "raffle";
        id: number | string;
        state: string;
        stateCode?: number;
        tokenAllowed?: boolean;
        prizeOrPrice: string;
        targetBlock?: number;
        revealDeadlineBlock?: number;
        creatorDrawDeadline?: number;
        publicDrawOpen?: boolean;
        winnerCount?: number;
        drawnWinnerCount?: number;
        canCommit?: boolean;
        canDraw?: boolean;
        token: Address;
        endTime: number;
        entrants: number;
        termsHash: Hex;
      }
    | {
        kind: "slot";
        id: number | string;
        state: string;
        closed?: boolean;
        tokenAllowed?: boolean;
        prizeOrPrice: string;
        token: Address;
        endTime: number;
        claimed: number;
        max: number;
        termsHash: Hex;
      }
  >;
}

const STATE_NAME_TO_NUM: Record<string, number> = {
  None: 0,
  Open: 1,
  Committed: 2,
  Completed: 3,
  Refunded: 4,
};

export type DropsStatusFilter = "open" | "notended" | "ended" | "all";

export interface DropsFastResult extends AllDropsResult {
  truncated: boolean;
  nextCursor: string | null;
}

const apiDropsMemoByStatus = new Map<string, { expiresAt: number; data: DropsFastResult }>();

function filterDropsByStatus(direct: AllDropsResult, status: DropsStatusFilter): AllDropsResult {
  if (status === "all") return direct;
  const nowSec = direct.blockTimestamp;
  const paused = direct.paused;

  const raffles = direct.raffles.filter((r) => {
    const isEnded = r.state !== 1 || nowSec >= r.endTime || r.entrants >= MAX_ENTRANTS;
    if (status === "ended") return isEnded;
    if (status === "notended") return !isEnded;
    return !isEnded && !paused;
  });

  const slots = direct.slots.filter((s) => {
    const isEnded = s.closed || s.claimedCount >= s.maxSlots || nowSec >= s.endTime;
    if (status === "ended") return isEnded;
    if (status === "notended") return !isEnded;
    return !isEnded && !paused && s.tokenAllowed && !isUnsafeAmountWei(s.price);
  });

  return {
    ...direct,
    raffles,
    slots,
  };
}

function mapApiDropsPayload(payload: ApiDropsPayload): AllDropsResult {
  const raffles: RaffleSummary[] = [];
  const slots: SlotDropSummary[] = [];

  for (const d of payload.drops) {
    if (d.kind === "raffle") {
      raffles.push({
        kind: "raffle",
        id: BigInt(d.id),
        creator: ZERO_ADDRESS,
        prizeToken: d.token,
        prizeAmount: BigInt(d.prizeOrPrice),
        endTime: d.endTime,
        targetBlock: Number(d.targetBlock ?? 0),
        revealDeadlineBlock: Number(d.revealDeadlineBlock ?? 0),
        creatorDrawDeadline: Number(
          d.creatorDrawDeadline ?? (d.endTime ? d.endTime + CREATOR_DRAW_GRACE_SECONDS : 0)
        ),
        publicDrawOpen: Boolean(d.publicDrawOpen),
        winnerCount: Number(d.winnerCount ?? 1),
        drawnWinnerCount: Number(d.drawnWinnerCount ?? 0),
        entrants: d.entrants,
        state: d.stateCode ?? STATE_NAME_TO_NUM[d.state] ?? 1,
        termsHash: d.termsHash,
        seed: "0x0000000000000000000000000000000000000000000000000000000000000000",
        canCommit: Boolean(d.canCommit),
        canDraw: Boolean(d.canDraw),
        tokenAllowed: d.tokenAllowed ?? true,
      });
    } else {
      slots.push({
        kind: "slot",
        id: BigInt(d.id),
        creator: ZERO_ADDRESS,
        payToken: d.token,
        price: BigInt(d.prizeOrPrice),
        endTime: d.endTime,
        maxSlots: d.max,
        claimedCount: d.claimed,
        closed: d.closed ?? d.state === "Closed",
        termsHash: d.termsHash,
        tokenAllowed: d.tokenAllowed ?? true,
      });
    }
  }

  return {
    raffles: raffles.sort((a, b) => (b.id > a.id ? 1 : b.id < a.id ? -1 : 0)),
    slots: slots.sort((a, b) => (b.id > a.id ? 1 : b.id < a.id ? -1 : 0)),
    paused: Boolean(payload.paused),
    blockNumber: BigInt(payload.blockNumber || "0"),
    blockTimestamp: payload.blockTimestamp,
    failedCount: 0,
  };
}

/**
 * Fetches drops for a specific status filter ("open" | "notended" | "ended" | "all") from /api/drops,
 * following nextCursor up to maxPages (default 5) and returning nextCursor so callers can paginate further.
 */
export async function fetchDropsFast(
  status: DropsStatusFilter = "all",
  opts: { bypassMemo?: boolean; maxPages?: number; limit?: number; cursor?: string | null } = {}
): Promise<DropsFastResult> {
  const bypassMemo = Boolean(opts.bypassMemo);
  const maxPages = Math.max(1, Math.min(10, opts.maxPages ?? 5));
  const limit = Math.max(1, Math.min(200, opts.limit ?? 100));
  const startCursor = opts.cursor ?? null;
  const memoKey = `${status}:${limit}:${maxPages}:${startCursor ?? ""}`;

  const memo = apiDropsMemoByStatus.get(memoKey);
  if (!bypassMemo && memo && memo.expiresAt > Date.now()) {
    return memo.data;
  }

  try {
    const raffleById = new Map<string, RaffleSummary>();
    const slotById = new Map<string, SlotDropSummary>();
    let paused = false;
    let blockNumber = 0n;
    let blockTimestamp = 0;
    let cursor: string | null = startCursor;
    let nextCursor: string | null = null;
    let truncated = false;
    let loadedAny = false;

    for (let page = 0; page < maxPages; page += 1) {
      const qs = new URLSearchParams({ status, limit: String(limit) });
      if (cursor) qs.set("cursor", cursor);
      const res = await fetch(`/api/drops?${qs.toString()}`, { cache: "default" });
      if (!res.ok) {
        if (!loadedAny) throw new Error(`HTTP ${res.status}`);
        truncated = Boolean(cursor);
        nextCursor = cursor;
        break;
      }
      const payload = (await res.json()) as ApiDropsPayload;
      if (
        !payload ||
        payload.chainId !== ACTIVE_CHAIN.chainId ||
        typeof payload.contract !== "string" ||
        payload.contract.toLowerCase() !== ACTIVE_CHAIN.yellowSlotAddress.toLowerCase() ||
        !Array.isArray(payload.drops)
      ) {
        if (!loadedAny) throw new Error("Invalid /api/drops payload");
        truncated = Boolean(cursor);
        nextCursor = cursor;
        break;
      }

      const mapped = mapApiDropsPayload(payload);
      if (!loadedAny) {
        paused = mapped.paused;
        blockNumber = mapped.blockNumber;
        blockTimestamp = mapped.blockTimestamp;
        loadedAny = true;
      }
      for (const r of mapped.raffles) {
        if (!raffleById.has(r.id.toString())) raffleById.set(r.id.toString(), r);
      }
      for (const s of mapped.slots) {
        if (!slotById.has(s.id.toString())) slotById.set(s.id.toString(), s);
      }

      const pageNextCursor =
        typeof payload.nextCursor === "string" && payload.nextCursor ? payload.nextCursor : null;
      truncated = Boolean(payload.truncated && pageNextCursor);
      nextCursor = truncated ? pageNextCursor : null;
      if (!truncated || !pageNextCursor) break;
      cursor = pageNextCursor;
    }

    if (loadedAny) {
      const data: DropsFastResult = {
        raffles: Array.from(raffleById.values()).sort((a, b) => (b.id > a.id ? 1 : b.id < a.id ? -1 : 0)),
        slots: Array.from(slotById.values()).sort((a, b) => (b.id > a.id ? 1 : b.id < a.id ? -1 : 0)),
        paused,
        blockNumber,
        blockTimestamp,
        failedCount: 0,
        truncated,
        nextCursor,
      };
      apiDropsMemoByStatus.set(memoKey, { expiresAt: Date.now() + 15_000, data });
      return data;
    }
  } catch {
    // Fallback to direct RPC below
  }

  const direct = filterDropsByStatus(await fetchAllDrops(), status);
  const data: DropsFastResult = { ...direct, truncated: false, nextCursor: null };
  if (direct.failedCount === 0) {
    apiDropsMemoByStatus.set(memoKey, { expiresAt: Date.now() + 15_000, data });
  }
  return data;
}

/**
 * Fetches drops from the edge-cached Worker API first for fast paint,
 * falling back to direct RPC if unavailable.
 */
export async function fetchAllDropsFast(bypassMemo = false): Promise<AllDropsResult> {
  return fetchDropsFast("all", { bypassMemo, maxPages: 5 });
}

export async function fetchCachedRafflePreview(
  id: bigint
): Promise<{ raffle: RaffleSummary; paused: boolean; blockTimestamp: number } | null> {
  try {
    const all = await fetchAllDropsFast();
    const found = all.raffles.find((r) => r.id === id);
    if (!found) return null;
    return { raffle: found, paused: all.paused, blockTimestamp: all.blockTimestamp };
  } catch {
    return null;
  }
}

export async function fetchCachedSlotPreview(
  id: bigint
): Promise<{ slot: SlotDropSummary; paused: boolean; blockTimestamp: number } | null> {
  try {
    const all = await fetchAllDropsFast();
    const found = all.slots.find((s) => s.id === id);
    if (!found) return null;
    return { slot: found, paused: all.paused, blockTimestamp: all.blockTimestamp };
  } catch {
    return null;
  }
}

export async function fetchProfile(rawHandle: string): Promise<ProfileData> {
  const handle = normalizeHandle(rawHandle);
  const res = await fetch(`/api/id/${encodeURIComponent(handle)}`, { cache: "default" });
  if (res.status === 404) {
    return {
      handle,
      hasActivity: false,
      historyError: false,
      entries: [],
      wins: [],
      claims: [],
      createdRaffles: [],
      createdSlots: [],
    };
  }
  if (!res.ok) {
    throw new Error("Couldn't load right now — try again.");
  }
  const data = (await res.json()) as {
    entries?: Array<{ raffleId: number | string; blockNumber: number }>;
    wins?: Array<{
      raffleId: number | string;
      prizeToken: Address;
      prizeAmount: string;
      blockNumber: number;
    }>;
    claims?: Array<{
      slotId: number | string;
      slotNumber: number;
      payToken: Address;
      amount: string;
      receiptId: Hex;
      blockNumber: number;
    }>;
    createdRaffles?: Array<{
      raffleId: number | string;
      prizeToken: Address;
      prizeAmount: string;
      blockNumber: number;
    }>;
    createdSlots?: Array<{
      slotId: number | string;
      payToken: Address;
      price: string;
      maxSlots: number;
      blockNumber: number;
    }>;
  };

  const entries = (data.entries ?? []).map((e) => ({
    raffleId: BigInt(e.raffleId),
    blockNumber: BigInt(e.blockNumber),
  }));
  const wins = (data.wins ?? []).map((w) => ({
    raffleId: BigInt(w.raffleId),
    prizeToken: w.prizeToken,
    prizeAmount: BigInt(w.prizeAmount),
    blockNumber: BigInt(w.blockNumber),
  }));
  const claims = (data.claims ?? []).map((c) => ({
    slotId: BigInt(c.slotId),
    slotNumber: c.slotNumber,
    payToken: c.payToken,
    amount: BigInt(c.amount),
    receiptId: c.receiptId,
    blockNumber: BigInt(c.blockNumber),
  }));
  const createdRaffles = (data.createdRaffles ?? []).map((cr) => ({
    raffleId: BigInt(cr.raffleId),
    prizeToken: cr.prizeToken,
    prizeAmount: BigInt(cr.prizeAmount),
    blockNumber: BigInt(cr.blockNumber),
  }));
  const createdSlots = (data.createdSlots ?? []).map((cs) => ({
    slotId: BigInt(cs.slotId),
    payToken: cs.payToken,
    price: BigInt(cs.price),
    maxSlots: cs.maxSlots,
    blockNumber: BigInt(cs.blockNumber),
  }));

  return {
    handle,
    hasActivity:
      entries.length > 0 ||
      wins.length > 0 ||
      claims.length > 0 ||
      createdRaffles.length > 0 ||
      createdSlots.length > 0,
    historyError: false,
    entries,
    wins,
    claims,
    createdRaffles,
    createdSlots,
  };
}

export async function fetchActiveAgents(): Promise<{
  agents: ActiveAgentSummary[];
  partial: boolean;
}> {
  const res = await fetch("/api/agents", { cache: "default" });
  if (!res.ok) {
    throw new Error("Couldn't load right now — try again.");
  }
  const data = (await res.json()) as { agents?: ActiveAgentSummary[] };
  return { agents: data.agents ?? [], partial: false };
}
