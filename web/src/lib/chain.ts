import { getAddress, isAddress, padHex, parseAbiItem, type Address, type Hex } from "viem";
import { YELLOW_SLOT_ABI } from "./abi/yellowSlot";
import { AGENT_REGISTRY_ABI } from "./abi/agentRegistry";
import { ACTIVE_CHAIN, ZERO_ADDRESS } from "./config";
import { getLogsChunked, getPublicClient, mapWithConcurrency } from "./client";
import { normalizeHandle, raffleStampLabel, slotStampLabel } from "./format";

export function agentKeyFromAddress(address: Address): Hex {
  return padHex(getAddress(address), { size: 32 });
}

export const EV_RAFFLE_CREATED = parseAbiItem(
  "event RaffleCreated(uint256 indexed id, address indexed creator, address prizeToken, uint256 prizeAmount, uint256 drawBounty, uint64 endTime, uint32 maxEntrants, bytes32 termsHash)"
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
  "event RaffleDrawn(uint256 indexed id, bytes32 seed, uint32 winnerIndex, address indexed winner, address indexed bountyPaidTo)"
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
  drawBounty: bigint;
  endTime: number;
  targetBlock: number;
  revealDeadlineBlock: number;
  maxEntrants: number;
  entrants: number;
  winnerIndex: number;
  state: number;
  termsHash: Hex;
  seed: Hex;
  winner: Address;
  winnerLabelhash: Hex;
  canCommit: boolean;
  canDraw: boolean;
  canVoid: boolean;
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
  r: Pick<RaffleSummary, "state" | "endTime" | "entrants" | "maxEntrants">,
  nowSec: number,
  paused = false
): DropAvailability {
  const stamp = raffleStampLabel(r.state, r.endTime, nowSec, {
    entrants: r.entrants,
    maxEntrants: r.maxEntrants,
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
  if (r.entrants >= r.maxEntrants) {
    return { isOpen: false, reason: "Full", stamp };
  }
  return { isOpen: true, reason: null, stamp };
}

export function getSlotAvailability(
  s: Pick<SlotDropSummary, "closed" | "claimedCount" | "maxSlots" | "endTime" | "tokenAllowed">,
  nowSec: number,
  paused = false
): DropAvailability {
  const stamp = slotStampLabel(s.closed, s.claimedCount, s.maxSlots, s.endTime, nowSec, {
    paused,
    tokenAllowed: s.tokenAllowed,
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

export interface RaffleDetail extends RaffleSummary {
  creatorHandle: string;
  canRefundEmpty: boolean;
  logsError: boolean;
  entrantList: EntrantRecord[];
  /** Lookup map of lowercase agent address -> 1-based entry number across all entrants (when available) */
  entrantIndexByAgent: Record<string, { handle: string; entryNumber: number }>;
  entrantOffset: number;
  entrantLimit: number;
  winnerHandle: string;
  /** Whether a completed raffle's prize was pushed directly, credited for withdrawal, or unknown (if logs failed) */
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
      const [r, count, deadline, canCommit, canDraw, canVoid] = await Promise.all([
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
          functionName: "canCommit",
          args: [id],
        }),
        client.readContract({
          address: addr,
          abi: YELLOW_SLOT_ABI,
          functionName: "canDraw",
          args: [id],
        }),
        client.readContract({
          address: addr,
          abi: YELLOW_SLOT_ABI,
          functionName: "canVoid",
          args: [id],
        }),
      ]);
      return {
        kind: "raffle" as const,
        id,
        creator: r.creator,
        prizeToken: r.prizeToken,
        prizeAmount: r.prizeAmount,
        drawBounty: r.drawBounty,
        endTime: Number(r.endTime),
        targetBlock: Number(r.targetBlock),
        revealDeadlineBlock: Number(deadline),
        maxEntrants: Number(r.maxEntrants),
        entrants: Number(count),
        winnerIndex: Number(r.winnerIndex),
        state: Number(r.state),
        termsHash: r.termsHash,
        seed: r.seed,
        winner: r.winner,
        winnerLabelhash: r.winnerLabelhash,
        canCommit: Boolean(canCommit),
        canDraw: Boolean(canDraw),
        canVoid: Boolean(canVoid),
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

export async function fetchRaffleDetail(
  id: bigint,
  entrantOffset = 0,
  entrantLimit = 50
): Promise<RaffleDetail | null> {
  const client = getPublicClient();
  const addr = ACTIVE_CHAIN.yellowSlotAddress;
  const regAddr = ACTIVE_CHAIN.registryAddress;

  const block = await client.getBlock({ blockTag: "latest" });
  const pinnedBlock = block.number;

  const [r, count, paused, deadline, canCommit, canDraw, canVoid, canRefundEmpty] =
    await Promise.all([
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
        functionName: "canCommit",
        args: [id],
        blockNumber: pinnedBlock,
      }),
      client.readContract({
        address: addr,
        abi: YELLOW_SLOT_ABI,
        functionName: "canDraw",
        args: [id],
        blockNumber: pinnedBlock,
      }),
      client.readContract({
        address: addr,
        abi: YELLOW_SLOT_ABI,
        functionName: "canVoid",
        args: [id],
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

  // Fetch event logs with bounded concurrency across streams
  let logsError = false;
  const toBlock = block.number;
  const [enterLogs, commitLogs] = await Promise.all([
    getLogsChunked({
      client,
      address: addr,
      event: EV_RAFFLE_ENTERED,
      args: { id },
      toBlock,
      concurrency: 2,
    }).catch(() => {
      logsError = true;
      return [];
    }),
    getLogsChunked({
      client,
      address: addr,
      event: EV_DRAW_COMMITTED,
      args: { id },
      toBlock,
      concurrency: 2,
    }).catch(() => {
      logsError = true;
      return [];
    }),
  ]);

  const [drawnLogs, prizeCreditedLogs] = await Promise.all([
    Number(r.state) === 3
      ? getLogsChunked({
          client,
          address: addr,
          event: EV_RAFFLE_DRAWN,
          args: { id },
          toBlock,
          concurrency: 2,
        }).catch(() => {
          logsError = true;
          return [];
        })
      : Promise.resolve([]),
    Number(r.state) === 3
      ? getLogsChunked({
          client,
          address: addr,
          event: EV_PRIZE_CREDITED,
          args: { id },
          toBlock,
          concurrency: 2,
        }).catch(() => {
          logsError = true;
          return [];
        })
      : Promise.resolve([]),
  ]);

  const logByLabel = new Map<string, { txHash: Hex; blockNumber: bigint }>();
  for (const log of enterLogs) {
    const lh = (log.args.labelhash as string | undefined)?.toLowerCase();
    if (lh && log.transactionHash) {
      logByLabel.set(lh, {
        txHash: log.transactionHash,
        blockNumber: log.blockNumber ?? 0n,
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

  let winnerHandle = "";
  if (r.winner !== ZERO_ADDRESS) {
    try {
      winnerHandle = await client.readContract({
        address: regAddr,
        abi: AGENT_REGISTRY_ABI,
        functionName: "handleOf",
        args: [r.winner],
      });
    } catch {
      winnerHandle = "";
    }
  }

  const entrantIndexByAgent: Record<string, { handle: string; entryNumber: number }> = {};
  if (!logsError && enterLogs.length === totalEntrants && totalEntrants > 0) {
    const orderedLogs = [...enterLogs].sort((a, b) => {
      const ab = a.blockNumber ?? 0n;
      const bb = b.blockNumber ?? 0n;
      if (ab !== bb) return ab < bb ? -1 : 1;
      return (a.logIndex ?? 0) - (b.logIndex ?? 0);
    });
    orderedLogs.forEach((log, idx) => {
      const agentAddr = (log.args.agent as string | undefined)?.toLowerCase();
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
    drawBounty: r.drawBounty,
    endTime: Number(r.endTime),
    targetBlock: Number(r.targetBlock),
    revealDeadlineBlock: Number(deadline),
    maxEntrants: Number(r.maxEntrants),
    entrants: totalEntrants,
    winnerIndex: Number(r.winnerIndex),
    state: Number(r.state),
    termsHash: r.termsHash,
    seed: r.seed,
    winner: r.winner,
    winnerLabelhash: r.winnerLabelhash,
    canCommit: Boolean(canCommit),
    canDraw: Boolean(canDraw),
    canVoid: Boolean(canVoid),
    canRefundEmpty: Boolean(canRefundEmpty),
    tokenAllowed,
    logsError,
    entrantList,
    entrantIndexByAgent,
    entrantOffset: safeOffset,
    entrantLimit,
    winnerHandle,
    prizeDelivery:
      Number(r.state) !== 3
        ? "unknown"
        : logsError
        ? "unknown"
        : prizeCreditedLogs.length > 0
        ? "credited"
        : "paid",
    commitTxHash: commitLogs[commitLogs.length - 1]?.transactionHash ?? undefined,
    drawTxHash: drawnLogs[drawnLogs.length - 1]?.transactionHash ?? undefined,
    paused: Boolean(paused),
    blockNumber: block.number,
    blockTimestamp: Number(block.timestamp),
  };
}

export async function fetchSlotDetail(id: bigint): Promise<SlotDetail | null> {
  const client = getPublicClient();
  const addr = ACTIVE_CHAIN.yellowSlotAddress;

  const [block, s, paused] = await Promise.all([
    client.getBlock({ blockTag: "latest" }),
    client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "getSlotDrop",
      args: [id],
    }),
    client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "paused",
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
        })
      );
    } catch {
      tokenAllowed = true;
    }
  }

  let claimsError = false;
  const claimLogs = await getLogsChunked({
    client,
    address: addr,
    event: EV_SLOT_CLAIMED,
    args: { id },
    toBlock: block.number,
    concurrency: 3,
  }).catch(() => {
    claimsError = true;
    return [];
  });

  const claimantHandles = await resolveHandlesByAddress(
    claimLogs.map((l) => l.args.agent as Address).filter(Boolean)
  );

  const claims: SlotClaimRecord[] = claimLogs
    .map((log) => {
      const agent = log.args.agent as Address;
      return {
        slotNumber: Number(log.args.slotNumber ?? 0),
        agent,
        labelhash: log.args.labelhash as Hex,
        handle: claimantHandles.get(agent.toLowerCase()) ?? "",
        payToken: log.args.payToken as Address,
        amount: (log.args.amount as bigint) ?? 0n,
        receiptId: log.args.receiptId as Hex,
        txHash: log.transactionHash as Hex,
        blockNumber: log.blockNumber ?? 0n,
      };
    })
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
  drops: Array<
    | {
        kind: "raffle";
        id: number | string;
        state: string;
        stateCode?: number;
        tokenAllowed?: boolean;
        prizeOrPrice: string;
        drawBounty?: string;
        targetBlock?: number;
        revealDeadlineBlock?: number;
        canCommit?: boolean;
        canDraw?: boolean;
        canVoid?: boolean;
        token: Address;
        endTime: number;
        entrants: number;
        max: number;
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
  Voided: 4,
  Refunded: 5,
};

let apiDropsMemo: { expiresAt: number; data: AllDropsResult } | null = null;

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
        drawBounty: BigInt(d.drawBounty ?? "0"),
        endTime: d.endTime,
        targetBlock: Number(d.targetBlock ?? 0),
        revealDeadlineBlock: Number(d.revealDeadlineBlock ?? 0),
        maxEntrants: d.max,
        entrants: d.entrants,
        winnerIndex: 0,
        state: d.stateCode ?? STATE_NAME_TO_NUM[d.state] ?? 1,
        termsHash: d.termsHash,
        seed: "0x0000000000000000000000000000000000000000000000000000000000000000",
        winner: ZERO_ADDRESS,
        winnerLabelhash: "0x0000000000000000000000000000000000000000000000000000000000000000",
        canCommit: Boolean(d.canCommit),
        canDraw: Boolean(d.canDraw),
        canVoid: Boolean(d.canVoid),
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
 * Fetches drops from the edge-cached Worker API first for fast paint,
 * falling back to direct RPC if unavailable.
 */
export async function fetchAllDropsFast(bypassMemo = false): Promise<AllDropsResult> {
  if (!bypassMemo && apiDropsMemo && apiDropsMemo.expiresAt > Date.now()) {
    return apiDropsMemo.data;
  }
  try {
    const res = await fetch("/api/drops?status=all", { cache: "default" });
    if (res.ok) {
      const payload = (await res.json()) as ApiDropsPayload;
      if (
        payload &&
        payload.chainId === ACTIVE_CHAIN.chainId &&
        typeof payload.contract === "string" &&
        payload.contract.toLowerCase() === ACTIVE_CHAIN.yellowSlotAddress.toLowerCase() &&
        Array.isArray(payload.drops)
      ) {
        const mapped = mapApiDropsPayload(payload);
        apiDropsMemo = { expiresAt: Date.now() + 15_000, data: mapped };
        return mapped;
      }
    }
  } catch {
    // Fallback to direct RPC below
  }
  const direct = await fetchAllDrops();
  if (direct.failedCount === 0) {
    apiDropsMemo = { expiresAt: Date.now() + 15_000, data: direct };
  }
  return direct;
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
