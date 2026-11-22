import { isAddress, keccak256, parseAbiItem, toBytes, type Address, type Hex } from "viem";
import { YELLOW_SLOT_ABI } from "./abi/yellowSlot";
import { AGENT_REGISTRY_ABI } from "./abi/agentRegistry";
import { ACTIVE_CHAIN, ZERO_ADDRESS } from "./config";
import { getLogsChunked, getPublicClient } from "./client";
import { normalizeHandle } from "./format";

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
  id: number;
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
}

export interface SlotDropSummary {
  kind: "slot";
  id: number;
  creator: Address;
  payToken: Address;
  price: bigint;
  endTime: number;
  maxSlots: number;
  claimedCount: number;
  closed: boolean;
  termsHash: Hex;
}

export type DropSummary = RaffleSummary | SlotDropSummary;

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
  entrantList: EntrantRecord[];
  winnerHandle: string;
  winTxHash?: Hex;
  drawTxHash?: Hex;
  fulfillTxHash?: Hex;
  paused: boolean;
}

export interface SlotDetail extends SlotDropSummary {
  claims: SlotClaimRecord[];
  paused: boolean;
}

export interface ActivityItem {
  kind: "raffle-enter" | "raffle-win" | "slot-claim";
  dropId: number;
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
  nativeCredits: bigint;
  entries: Array<{
    raffleId: number;
    txHash: Hex;
    blockNumber: bigint;
  }>;
  wins: Array<{
    raffleId: number;
    prizeToken: Address;
    prizeAmount: bigint;
    txHash: Hex;
    blockNumber: bigint;
  }>;
  claims: Array<{
    slotId: number;
    slotNumber: number;
    payToken: Address;
    amount: bigint;
    receiptId: Hex;
    txHash: Hex;
    blockNumber: bigint;
  }>;
}

export function isRaffleOpenNow(r: RaffleSummary, nowSec: number): boolean {
  return r.state === 1 && nowSec < r.endTime && r.entrants < r.maxEntrants;
}

export function isSlotOpenNow(s: SlotDropSummary, nowSec: number): boolean {
  return !s.closed && nowSec < s.endTime && s.claimedCount < s.maxSlots;
}

export async function fetchAllDrops(): Promise<{
  raffles: RaffleSummary[];
  slots: SlotDropSummary[];
}> {
  const client = getPublicClient();
  const addr = ACTIVE_CHAIN.yellowSlotAddress;

  const [nextRaffleId, nextSlotDropId] = await Promise.all([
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

  const raffleIds = Array.from({ length: Math.max(0, Number(nextRaffleId) - 1) }, (_, i) => i + 1);
  const slotIds = Array.from({ length: Math.max(0, Number(nextSlotDropId) - 1) }, (_, i) => i + 1);

  const [raffles, slots] = await Promise.all([
    Promise.all(
      raffleIds.map(async (id): Promise<RaffleSummary> => {
        const [r, count] = await Promise.all([
          client.readContract({
            address: addr,
            abi: YELLOW_SLOT_ABI,
            functionName: "getRaffle",
            args: [BigInt(id)],
          }),
          client.readContract({
            address: addr,
            abi: YELLOW_SLOT_ABI,
            functionName: "entrantCount",
            args: [BigInt(id)],
          }),
        ]);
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
          entrants: Number(count),
          state: Number(r.state),
          subCanceled: r.subCanceled,
          termsHash: r.termsHash,
          subId: r.subId,
          vrfRequestId: r.vrfRequestId,
          randomWord: r.randomWord,
          winner: r.winner,
          winnerLabelhash: r.winnerLabelhash,
        };
      })
    ),
    Promise.all(
      slotIds.map(async (id): Promise<SlotDropSummary> => {
        const s = await client.readContract({
          address: addr,
          abi: YELLOW_SLOT_ABI,
          functionName: "getSlotDrop",
          args: [BigInt(id)],
        });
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
        };
      })
    ),
  ]);

  return {
    raffles: raffles.sort((a, b) => b.id - a.id),
    slots: slots.sort((a, b) => b.id - a.id),
  };
}

export async function fetchRaffleDetail(id: number): Promise<RaffleDetail | null> {
  const client = getPublicClient();
  const addr = ACTIVE_CHAIN.yellowSlotAddress;
  const regAddr = ACTIVE_CHAIN.registryAddress;
  const bigId = BigInt(id);

  const [r, count, paused] = await Promise.all([
    client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "getRaffle",
      args: [bigId],
    }),
    client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "entrantCount",
      args: [bigId],
    }),
    client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "paused",
    }),
  ]);

  if (Number(r.state) === 0) return null;

  let fundingRequired = 0n;
  let fundingAvailable = 0n;
  try {
    const [req, avail] = await client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "drawFundingStatus",
      args: [bigId],
    });
    fundingRequired = req;
    fundingAvailable = avail;
  } catch {
    // Sub may already be canceled or unreachable
  }

  const totalEntrants = Number(count);
  const entrantTuplesPromise = Promise.all(
    Array.from({ length: Math.min(totalEntrants, 200) }, (_, idx) =>
      client.readContract({
        address: addr,
        abi: YELLOW_SLOT_ABI,
        functionName: "entrantAt",
        args: [bigId, BigInt(idx)],
      })
    )
  );

  const [entrantTuples, enterLogs, winLogs, drawLogs, fulfillLogs] = await Promise.all([
    entrantTuplesPromise,
    getLogsChunked({
      client,
      address: addr,
      event: EV_RAFFLE_ENTERED,
      args: { id: bigId },
    }).catch(() => []),
    getLogsChunked({
      client,
      address: addr,
      event: EV_RAFFLE_WON,
      args: { id: bigId },
    }).catch(() => []),
    getLogsChunked({
      client,
      address: addr,
      event: EV_DRAW_REQUESTED,
      args: { id: bigId },
    }).catch(() => []),
    getLogsChunked({
      client,
      address: addr,
      event: EV_RANDOMNESS_FULFILLED,
      args: { id: bigId },
    }).catch(() => []),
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

  const entrantList: EntrantRecord[] = await Promise.all(
    entrantTuples.map(async ([agent, labelhash], index) => {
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
    })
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
    fundingRequired,
    fundingAvailable,
    entrantList,
    winnerHandle,
    winTxHash,
    drawTxHash: drawLogs[drawLogs.length - 1]?.transactionHash ?? undefined,
    fulfillTxHash: fulfillLogs[fulfillLogs.length - 1]?.transactionHash ?? undefined,
    paused,
  };
}

export async function fetchSlotDetail(id: number): Promise<SlotDetail | null> {
  const client = getPublicClient();
  const addr = ACTIVE_CHAIN.yellowSlotAddress;
  const bigId = BigInt(id);

  const [s, paused, claimLogs] = await Promise.all([
    client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "getSlotDrop",
      args: [bigId],
    }),
    client.readContract({
      address: addr,
      abi: YELLOW_SLOT_ABI,
      functionName: "paused",
    }),
    getLogsChunked({
      client,
      address: addr,
      event: EV_SLOT_CLAIMED,
      args: { id: bigId },
    }).catch(() => []),
  ]);

  if (s.creator === ZERO_ADDRESS) return null;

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
    claims,
    paused,
  };
}

export async function fetchRecentActivity(limit = 12): Promise<ActivityItem[]> {
  const client = getPublicClient();
  const addr = ACTIVE_CHAIN.yellowSlotAddress;

  const [enterLogs, winLogs, claimLogs] = await Promise.all([
    getLogsChunked({ client, address: addr, event: EV_RAFFLE_ENTERED }).catch(() => []),
    getLogsChunked({ client, address: addr, event: EV_RAFFLE_WON }).catch(() => []),
    getLogsChunked({ client, address: addr, event: EV_SLOT_CLAIMED }).catch(() => []),
  ]);

  const items: ActivityItem[] = [];

  for (const log of enterLogs) {
    items.push({
      kind: "raffle-enter",
      dropId: Number(log.args.id ?? 0),
      handle: (log.args.handle as string) ?? "",
      agent: log.args.agent as Address,
      detail: `Entered raffle #${Number(log.args.id ?? 0)}`,
      txHash: log.transactionHash as Hex,
      blockNumber: log.blockNumber ?? 0n,
      logIndex: log.logIndex ?? 0,
    });
  }

  for (const log of winLogs) {
    items.push({
      kind: "raffle-win",
      dropId: Number(log.args.id ?? 0),
      handle: (log.args.handle as string) ?? "",
      agent: log.args.agent as Address,
      detail: `Won raffle #${Number(log.args.id ?? 0)}`,
      txHash: log.transactionHash as Hex,
      blockNumber: log.blockNumber ?? 0n,
      logIndex: log.logIndex ?? 0,
    });
  }

  for (const log of claimLogs) {
    items.push({
      kind: "slot-claim",
      dropId: Number(log.args.id ?? 0),
      handle: (log.args.handle as string) ?? "",
      agent: log.args.agent as Address,
      detail: `Claimed slot #${Number(log.args.slotNumber ?? 0)} on drop #${Number(log.args.id ?? 0)}`,
      txHash: log.transactionHash as Hex,
      blockNumber: log.blockNumber ?? 0n,
      logIndex: log.logIndex ?? 0,
    });
  }

  items.sort((a, b) => {
    if (a.blockNumber !== b.blockNumber) return a.blockNumber > b.blockNumber ? -1 : 1;
    return b.logIndex - a.logIndex;
  });

  return items.slice(0, limit);
}

export async function checkAgentEligibility(
  walletInput: string,
  kind: "raffle" | "slot",
  dropId: number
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
    args: [BigInt(dropId), labelhash],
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

  const [ownerResult, enterLogs, winLogs, claimLogs] = await Promise.all([
    client
      .readContract({
        address: ACTIVE_CHAIN.registryAddress,
        abi: AGENT_REGISTRY_ABI,
        functionName: "ownerOfHandle",
        args: [handle],
      })
      .catch(() => ZERO_ADDRESS),
    getLogsChunked({
      client,
      address: addr,
      event: EV_RAFFLE_ENTERED,
      args: { labelhash },
    }).catch(() => []),
    getLogsChunked({
      client,
      address: addr,
      event: EV_RAFFLE_WON,
      args: { labelhash },
    }).catch(() => []),
    getLogsChunked({
      client,
      address: addr,
      event: EV_SLOT_CLAIMED,
      args: { labelhash },
    }).catch(() => []),
  ]);

  const owner = ownerResult && ownerResult !== ZERO_ADDRESS ? (ownerResult as Address) : null;
  const nativeCredits = owner ? await fetchNativeCredits(owner).catch(() => 0n) : 0n;

  return {
    handle,
    labelhash,
    owner,
    nativeCredits,
    entries: enterLogs
      .map((l) => ({
        raffleId: Number(l.args.id ?? 0),
        txHash: l.transactionHash as Hex,
        blockNumber: l.blockNumber ?? 0n,
      }))
      .sort((a, b) => (a.blockNumber > b.blockNumber ? -1 : 1)),
    wins: winLogs
      .map((l) => ({
        raffleId: Number(l.args.id ?? 0),
        prizeToken: l.args.prizeToken as Address,
        prizeAmount: (l.args.prizeAmount as bigint) ?? 0n,
        txHash: l.transactionHash as Hex,
        blockNumber: l.blockNumber ?? 0n,
      }))
      .sort((a, b) => (a.blockNumber > b.blockNumber ? -1 : 1)),
    claims: claimLogs
      .map((l) => ({
        slotId: Number(l.args.id ?? 0),
        slotNumber: Number(l.args.slotNumber ?? 0),
        payToken: l.args.payToken as Address,
        amount: (l.args.amount as bigint) ?? 0n,
        receiptId: l.args.receiptId as Hex,
        txHash: l.transactionHash as Hex,
        blockNumber: l.blockNumber ?? 0n,
      }))
      .sort((a, b) => (a.blockNumber > b.blockNumber ? -1 : 1)),
  };
}
