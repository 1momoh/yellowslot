import { isAddress, keccak256, parseAbiItem, toBytes, type Address, type Hex } from "viem";
import { YELLOW_SLOT_ABI } from "./abi/yellowSlot";
import { AGENT_REGISTRY_ABI } from "./abi/agentRegistry";
import { ACTIVE_CHAIN, ZERO_ADDRESS } from "./config";
import { getLogsChunked, getPublicClient, mapWithConcurrency } from "./client";
import { normalizeHandle, raffleStampLabel, slotStampLabel } from "./format";

export const EV_RAFFLE_ENTERED = parseAbiItem(
  "event RaffleEntered(uint256 indexed id, address indexed agent, bytes32 indexed labelhash, string handle)"
);
export const EV_RAFFLE_WON = parseAbiItem(
  "event RaffleWon(uint256 indexed id, address indexed agent, bytes32 indexed labelhash, string handle, address prizeToken, uint256 prizeAmount, address settler)"
);
export const EV_SLOT_CLAIMED = parseAbiItem(
  "event SlotClaimed(uint256 indexed id, address indexed agent, bytes32 indexed labelhash, string handle, uint32 slotNumber, address payToken, uint256 amount, bytes32 receiptId)"
);
export const EV_DRAW_REQUESTED = parseAbiItem(
  "event DrawRequested(uint256 indexed id, uint256 indexed requestId, address indexed by)"
);
export const EV_RANDOMNESS_FULFILLED = parseAbiItem(
  "event RandomnessFulfilled(uint256 indexed id, uint256 indexed requestId)"
);

export interface RaffleSummary {
  kind: "raffle";
  id: bigint;
  creator: Address;
  prizeToken: Address;
  prizeAmount: bigint;
  drawFeePaid: bigint;
  endTime: number;
  drawRequestedAt: number;
  maxEntrants: number;
  entrants: number;
  state: number;
  subCanceled: boolean;
  termsHash: Hex;
  subId: bigint;
  vrfRequestId: bigint;
  randomWord: bigint;
  winner: Address;
  winnerLabelhash: Hex;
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
  fundingRequired: bigint;
  fundingAvailable: bigint;
  fundingError: boolean;
  /** Result of vrfCoordinator.pendingRequestExists(subId) while state === 2 (Drawing), or null if unavailable / not drawing */
  pendingDrawRequest: boolean | null;
  logsError: boolean;
  entrantList: EntrantRecord[];
  /** Lookup map of lowercase agent address -> 1-based entry number across all entrants (when available) */
  entrantIndexByAgent: Record<string, { handle: string; entryNumber: number }>;
  entrantOffset: number;
  entrantLimit: number;
  winnerHandle: string;
  winTxHash?: Hex;
  drawTxHash?: Hex;
  fulfillTxHash?: Hex;
  paused: boolean;
  blockNumber: bigint;
  blockTimestamp: number;
}

export interface SlotDetail extends SlotDropSummary {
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
  handle: string;
  labelhash: Hex | null;
  alreadyParticipated: boolean;
}

export interface ProfileData {
  handle: string;
  labelhash: Hex;
  owner: Address | null;
  ownerError: boolean;
  nativeCredits: bigint;
  creditsError: boolean;
  historyError: boolean;
  entries: Array<{
    raffleId: bigint;
    txHash: Hex;
    blockNumber: bigint;
  }>;
  wins: Array<{
    raffleId: bigint;
    prizeToken: Address;
    prizeAmount: bigint;
    txHash: Hex;
    blockNumber: bigint;
  }>;
  claims: Array<{
    slotId: bigint;
    slotNumber: number;
    payToken: Address;
    amount: bigint;
    receiptId: Hex;
    txHash: Hex;
    blockNumber: bigint;
  }>;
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
      const [r, count] = await Promise.all([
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
      ]);
      return {
        kind: "raffle" as const,
        id,
        creator: r.creator,
        prizeToken: r.prizeToken,
        prizeAmount: r.prizeAmount,
        drawFeePaid: r.drawFeePaid,
        endTime: Number(r.endTime),
        drawRequestedAt: Number(r.drawRequestedAt),
        maxEntrants: Number(r.maxEntrants),
        entrants: Number(count),
        state: Number(r.state),
        subCanceled: r.subCanceled,
        termsHash: r.termsHash,
        subId: r.subId,
        vrfRequestId: r.vrfRequestId,
        randomWord: r.randomWord,
        winner: r.winner,
        winnerLabelhash: r.winnerLabelhash,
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

const VRF_COORDINATOR_PENDING_ABI = [
  {
    type: "function",
    name: "pendingRequestExists",
    inputs: [{ name: "subId", type: "uint256" }],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
  },
] as const;

export async function fetchRaffleDetail(
  id: bigint,
  entrantOffset = 0,
  entrantLimit = 50
): Promise<RaffleDetail | null> {
  const client = getPublicClient();
  const addr = ACTIVE_CHAIN.yellowSlotAddress;
  const regAddr = ACTIVE_CHAIN.registryAddress;

  const [block, r, count, paused] = await Promise.all([
    client.getBlock({ blockTag: "latest" }),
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
      functionName: "paused",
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
        })
      );
    } catch {
      tokenAllowed = true;
    }
  }

  let fundingRequired = 0n;
  let fundingAvailable = 0n;
  let fundingError = false;
  if (!r.subCanceled) {
    try {
      const [req, avail] = await client.readContract({
        address: addr,
        abi: YELLOW_SLOT_ABI,
        functionName: "drawFundingStatus",
        args: [id],
      });
      fundingRequired = req;
      fundingAvailable = avail;
    } catch {
      fundingError = true;
    }
  }

  let pendingDrawRequest: boolean | null = null;
  if (Number(r.state) === 2 && !r.subCanceled) {
    try {
      const coordinatorAddr = await client.readContract({
        address: addr,
        abi: YELLOW_SLOT_ABI,
        functionName: "vrfCoordinator",
      });
      const pending = await client.readContract({
        address: coordinatorAddr,
        abi: VRF_COORDINATOR_PENDING_ABI,
        functionName: "pendingRequestExists",
        args: [r.subId],
      });
      pendingDrawRequest = Boolean(pending);
    } catch {
      pendingDrawRequest = null;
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
    });
    return { index: idx, agent, labelhash };
  });

  // Fetch event logs with bounded concurrency across streams (2 concurrent streams x 2 chunks <= 4)
  let logsError = false;
  const toBlock = block.number;
  const [enterLogs, winLogs] = await Promise.all([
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
      event: EV_RAFFLE_WON,
      args: { id },
      toBlock,
      concurrency: 2,
    }).catch(() => {
      logsError = true;
      return [];
    }),
  ]);

  const [drawLogs, fulfillLogs] = await Promise.all([
    getLogsChunked({
      client,
      address: addr,
      event: EV_DRAW_REQUESTED,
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
      event: EV_RANDOMNESS_FULFILLED,
      args: { id },
      toBlock,
      concurrency: 2,
    }).catch(() => {
      logsError = true;
      return [];
    }),
  ]);

  const handleByLabel = new Map<string, { handle: string; txHash: Hex; blockNumber: bigint }>();
  for (const log of enterLogs) {
    const lh = (log.args.labelhash as string | undefined)?.toLowerCase();
    const h = log.args.handle as string | undefined;
    if (lh && h && log.transactionHash) {
      handleByLabel.set(lh, {
        handle: h,
        txHash: log.transactionHash,
        blockNumber: log.blockNumber ?? 0n,
      });
    }
  }

  const entrantList: EntrantRecord[] = await mapWithConcurrency(
    entrantTuples,
    6,
    async ({ index, agent, labelhash }) => {
      const fromLog = handleByLabel.get(labelhash.toLowerCase());
      let handle = fromLog?.handle ?? "";
      if (!handle) {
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
  let winTxHash: Hex | undefined;
  if (winLogs.length > 0) {
    winnerHandle = (winLogs[winLogs.length - 1].args.handle as string) ?? "";
    winTxHash = winLogs[winLogs.length - 1].transactionHash ?? undefined;
  }
  if (!winnerHandle && r.winner !== ZERO_ADDRESS) {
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
          handle: (log.args.handle as string | undefined) ?? "",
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

  return {
    kind: "raffle",
    id,
    creator: r.creator,
    prizeToken: r.prizeToken,
    prizeAmount: r.prizeAmount,
    drawFeePaid: r.drawFeePaid,
    endTime: Number(r.endTime),
    drawRequestedAt: Number(r.drawRequestedAt),
    maxEntrants: Number(r.maxEntrants),
    entrants: totalEntrants,
    state: Number(r.state),
    subCanceled: r.subCanceled,
    termsHash: r.termsHash,
    subId: r.subId,
    vrfRequestId: r.vrfRequestId,
    randomWord: r.randomWord,
    winner: r.winner,
    winnerLabelhash: r.winnerLabelhash,
    tokenAllowed,
    fundingRequired,
    fundingAvailable,
    fundingError,
    pendingDrawRequest,
    logsError,
    entrantList,
    entrantIndexByAgent,
    entrantOffset: safeOffset,
    entrantLimit,
    winnerHandle,
    winTxHash,
    drawTxHash: drawLogs[drawLogs.length - 1]?.transactionHash ?? undefined,
    fulfillTxHash: fulfillLogs[fulfillLogs.length - 1]?.transactionHash ?? undefined,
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

  const claims: SlotClaimRecord[] = claimLogs
    .map((log) => ({
      slotNumber: Number(log.args.slotNumber ?? 0),
      agent: log.args.agent as Address,
      labelhash: log.args.labelhash as Hex,
      handle: (log.args.handle as string) ?? "",
      payToken: log.args.payToken as Address,
      amount: (log.args.amount as bigint) ?? 0n,
      receiptId: log.args.receiptId as Hex,
      txHash: log.transactionHash as Hex,
      blockNumber: log.blockNumber ?? 0n,
    }))
    .sort((a, b) => a.slotNumber - b.slotNumber);

  return {
    kind: "slot",
    id,
    creator: s.creator,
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
      handle: (log.args.handle as string) ?? "",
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
      handle: (log.args.handle as string) ?? "",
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
      handle: (log.args.handle as string) ?? "",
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
    return { validAddress: false, handle: "", labelhash: null, alreadyParticipated: false };
  }
  const client = getPublicClient();
  const handle = await client.readContract({
    address: ACTIVE_CHAIN.registryAddress,
    abi: AGENT_REGISTRY_ABI,
    functionName: "handleOf",
    args: [trimmed as Address],
  });

  if (!handle) {
    return { validAddress: true, handle: "", labelhash: null, alreadyParticipated: false };
  }

  const labelhash = keccak256(toBytes(handle));
  const alreadyParticipated = await client.readContract({
    address: ACTIVE_CHAIN.yellowSlotAddress,
    abi: YELLOW_SLOT_ABI,
    functionName: kind === "raffle" ? "hasEnteredRaffle" : "hasClaimedSlot",
    args: [dropId, labelhash],
  });

  return {
    validAddress: true,
    handle,
    labelhash,
    alreadyParticipated,
  };
}

export async function fetchCurrentDrawDeposit(): Promise<bigint> {
  const client = getPublicClient();
  return client.readContract({
    address: ACTIVE_CHAIN.yellowSlotAddress,
    abi: YELLOW_SLOT_ABI,
    functionName: "currentDrawDeposit",
  });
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

export async function fetchProfile(rawHandle: string): Promise<ProfileData> {
  const handle = normalizeHandle(rawHandle);
  const labelhash = keccak256(toBytes(handle));
  const client = getPublicClient();
  const addr = ACTIVE_CHAIN.yellowSlotAddress;
  const latest = await client.getBlockNumber();

  let ownerError = false;
  let historyError = false;

  const [ownerResult, enterLogs, winLogs, claimLogs] = await Promise.all([
    client
      .readContract({
        address: ACTIVE_CHAIN.registryAddress,
        abi: AGENT_REGISTRY_ABI,
        functionName: "ownerOfHandle",
        args: [handle],
      })
      .catch(() => {
        ownerError = true;
        return ZERO_ADDRESS;
      }),
    getLogsChunked({
      client,
      address: addr,
      event: EV_RAFFLE_ENTERED,
      args: { labelhash },
      toBlock: latest,
      concurrency: 2,
    }).catch(() => {
      historyError = true;
      return [];
    }),
    getLogsChunked({
      client,
      address: addr,
      event: EV_RAFFLE_WON,
      args: { labelhash },
      toBlock: latest,
      concurrency: 2,
    }).catch(() => {
      historyError = true;
      return [];
    }),
    getLogsChunked({
      client,
      address: addr,
      event: EV_SLOT_CLAIMED,
      args: { labelhash },
      toBlock: latest,
      concurrency: 2,
    }).catch(() => {
      historyError = true;
      return [];
    }),
  ]);

  const owner =
    !ownerError && ownerResult && ownerResult !== ZERO_ADDRESS ? (ownerResult as Address) : null;

  let creditsError = false;
  let nativeCredits = 0n;
  if (owner) {
    try {
      nativeCredits = await fetchNativeCredits(owner);
    } catch {
      creditsError = true;
    }
  }

  return {
    handle,
    labelhash,
    owner,
    ownerError,
    nativeCredits,
    creditsError,
    historyError,
    entries: enterLogs
      .map((l) => ({
        raffleId: (l.args.id as bigint | undefined) ?? 0n,
        txHash: l.transactionHash as Hex,
        blockNumber: l.blockNumber ?? 0n,
      }))
      .sort((a, b) => (a.blockNumber > b.blockNumber ? -1 : a.blockNumber < b.blockNumber ? 1 : 0)),
    wins: winLogs
      .map((l) => ({
        raffleId: (l.args.id as bigint | undefined) ?? 0n,
        prizeToken: l.args.prizeToken as Address,
        prizeAmount: (l.args.prizeAmount as bigint) ?? 0n,
        txHash: l.transactionHash as Hex,
        blockNumber: l.blockNumber ?? 0n,
      }))
      .sort((a, b) => (a.blockNumber > b.blockNumber ? -1 : a.blockNumber < b.blockNumber ? 1 : 0)),
    claims: claimLogs
      .map((l) => ({
        slotId: (l.args.id as bigint | undefined) ?? 0n,
        slotNumber: Number(l.args.slotNumber ?? 0),
        payToken: l.args.payToken as Address,
        amount: (l.args.amount as bigint) ?? 0n,
        receiptId: l.args.receiptId as Hex,
        txHash: l.transactionHash as Hex,
        blockNumber: l.blockNumber ?? 0n,
      }))
      .sort((a, b) => (a.blockNumber > b.blockNumber ? -1 : a.blockNumber < b.blockNumber ? 1 : 0)),
  };
}
