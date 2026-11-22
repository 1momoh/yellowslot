import {
  createPublicClient,
  fallback,
  http,
  keccak256,
  parseAbiItem,
  toBytes,
  type AbiEvent,
  type Address,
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

const EV_RAFFLE_ENTERED = parseAbiItem(
  "event RaffleEntered(uint256 indexed id, address indexed agent, bytes32 indexed labelhash, string handle)"
);
const EV_RAFFLE_WON = parseAbiItem(
  "event RaffleWon(uint256 indexed id, address indexed agent, bytes32 indexed labelhash, string handle, address prizeToken, uint256 prizeAmount, address settler)"
);
const EV_SLOT_CLAIMED = parseAbiItem(
  "event SlotClaimed(uint256 indexed id, address indexed agent, bytes32 indexed labelhash, string handle, uint32 slotNumber, address payToken, uint256 amount, bytes32 receiptId)"
);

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

async function getLogsChunkedWorker<TEvent extends AbiEvent>(
  client: PublicClient,
  event: TEvent,
  args?: Record<string, unknown>
) {
  const latest = await client.getBlockNumber();
  const fromBlock = ACTIVE_CHAIN.deployBlock;
  if (latest < fromBlock) return [];

  const ranges: Array<{ from: bigint; to: bigint }> = [];
  let cursor = fromBlock;
  while (cursor <= latest) {
    const end = cursor + LOG_CHUNK_SIZE - 1n > latest ? latest : cursor + LOG_CHUNK_SIZE - 1n;
    ranges.push({ from: cursor, to: end });
    cursor = end + 1n;
  }

  const out = [];
  const concurrency = 4;
  for (let i = 0; i < ranges.length; i += concurrency) {
    const batch = ranges.slice(i, i + concurrency);
    const logs = await Promise.all(
      batch.map((r) =>
        client.getLogs({
          address: ACTIVE_CHAIN.yellowSlotAddress,
          event,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          args: args as any,
          fromBlock: r.from,
          toBlock: r.to,
        })
      )
    );
    out.push(...logs.flat());
  }
  return out;
}

function jsonResponse(body: unknown, status = 200, cacheSeconds = 15): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=${cacheSeconds}, s-maxage=${cacheSeconds}`,
      ...CORS_HEADERS,
    },
  });
}

async function handleApiDrops(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const origin = url.origin;
  const includeAll = url.searchParams.get("status") === "all";
  const nowSec = Math.floor(Date.now() / 1000);

  const client = getClient();
  const contract = ACTIVE_CHAIN.yellowSlotAddress;

  const [nextRaffleId, nextSlotDropId] = await Promise.all([
    client.readContract({ address: contract, abi: YELLOW_SLOT_ABI, functionName: "nextRaffleId" }),
    client.readContract({ address: contract, abi: YELLOW_SLOT_ABI, functionName: "nextSlotDropId" }),
  ]);

  const raffleIds = Array.from({ length: Math.max(0, Number(nextRaffleId) - 1) }, (_, i) => i + 1);
  const slotIds = Array.from({ length: Math.max(0, Number(nextSlotDropId) - 1) }, (_, i) => i + 1);

  const [raffleItems, slotItems] = await Promise.all([
    Promise.all(
      raffleIds.map(async (id) => {
        const [r, count] = await Promise.all([
          client.readContract({
            address: contract,
            abi: YELLOW_SLOT_ABI,
            functionName: "getRaffle",
            args: [BigInt(id)],
          }),
          client.readContract({
            address: contract,
            abi: YELLOW_SLOT_ABI,
            functionName: "entrantCount",
            args: [BigInt(id)],
          }),
        ]);
        const stateNum = Number(r.state);
        const entrants = Number(count);
        const max = Number(r.maxEntrants);
        const endTime = Number(r.endTime);
        const isOpen = stateNum === 1 && nowSec < endTime && entrants < max;
        if (!includeAll && !isOpen) return null;

        const baw = buildEnterRaffleBaw(BigInt(id), "<AGENT_WALLET>", ACTIVE_CHAIN);
        return {
          kind: "raffle" as const,
          id,
          state: RAFFLE_STATES[stateNum] ?? "None",
          creator: r.creator,
          prizeOrPrice: r.prizeAmount.toString(),
          token: r.prizeToken,
          endTime,
          entrants,
          max,
          termsHash: r.termsHash,
          termsUrl: `${origin}/terms/${r.termsHash.toLowerCase()}.json`,
          bawPreview: baw.previewCmd,
          bawExecute: baw.executeCmd,
          calldata: baw.calldata,
          valueWei: baw.valueWei,
          pageUrl: `${origin}/raffle?id=${id}`,
        };
      })
    ),
    Promise.all(
      slotIds.map(async (id) => {
        const s = await client.readContract({
          address: contract,
          abi: YELLOW_SLOT_ABI,
          functionName: "getSlotDrop",
          args: [BigInt(id)],
        });
        const claimed = Number(s.claimedCount);
        const max = Number(s.maxSlots);
        const endTime = Number(s.endTime);
        const isOpen = !s.closed && nowSec < endTime && claimed < max;
        if (!includeAll && !isOpen) return null;

        const baw = buildClaimSlotBaw(
          BigInt(id),
          s.payToken,
          s.price,
          "<AGENT_WALLET>",
          ACTIVE_CHAIN
        );
        const state = s.closed
          ? "Closed"
          : claimed >= max
          ? "SoldOut"
          : nowSec >= endTime
          ? "Ended"
          : "Open";

        return {
          kind: "slot" as const,
          id,
          state,
          creator: s.creator,
          prizeOrPrice: s.price.toString(),
          token: s.payToken,
          endTime,
          claimed,
          max,
          termsHash: s.termsHash,
          termsUrl: `${origin}/terms/${s.termsHash.toLowerCase()}.json`,
          bawPreview: baw.previewCmd,
          bawExecute: baw.executeCmd,
          calldata: baw.calldata,
          valueWei: baw.valueWei,
          pageUrl: `${origin}/slot?id=${id}`,
        };
      })
    ),
  ]);

  const drops = [...raffleItems, ...slotItems].filter((d) => d !== null);

  return jsonResponse({
    chainId: ACTIVE_CHAIN.chainId,
    contract,
    generatedAt: new Date().toISOString(),
    drops,
  });
}

async function handleApiId(rawHandle: string): Promise<Response> {
  const clean = decodeURIComponent(rawHandle).trim().toLowerCase().replace(/\.ai$/, "");
  if (!clean) {
    return jsonResponse({ error: "Missing handle" }, 400, 5);
  }
  const labelhash = keccak256(toBytes(clean));
  const client = getClient();

  const [ownerResult, enterLogs, winLogs, claimLogs] = await Promise.all([
    client
      .readContract({
        address: ACTIVE_CHAIN.registryAddress,
        abi: AGENT_REGISTRY_ABI,
        functionName: "ownerOfHandle",
        args: [clean],
      })
      .catch(() => ZERO_ADDRESS),
    getLogsChunkedWorker(client, EV_RAFFLE_ENTERED, { labelhash }).catch(() => []),
    getLogsChunkedWorker(client, EV_RAFFLE_WON, { labelhash }).catch(() => []),
    getLogsChunkedWorker(client, EV_SLOT_CLAIMED, { labelhash }).catch(() => []),
  ]);

  const owner = ownerResult && ownerResult !== ZERO_ADDRESS ? (ownerResult as Address) : null;

  return jsonResponse({
    chainId: ACTIVE_CHAIN.chainId,
    contract: ACTIVE_CHAIN.yellowSlotAddress,
    handle: `${clean}.ai`,
    labelhash,
    owner,
    generatedAt: new Date().toISOString(),
    entries: enterLogs.map((l) => ({
      raffleId: Number(l.args.id ?? 0),
      txHash: l.transactionHash,
      blockNumber: Number(l.blockNumber ?? 0n),
    })),
    claims: claimLogs.map((l) => ({
      slotId: Number(l.args.id ?? 0),
      slotNumber: Number(l.args.slotNumber ?? 0),
      payToken: l.args.payToken,
      amount: (l.args.amount as bigint | undefined)?.toString() ?? "0",
      receiptId: l.args.receiptId,
      txHash: l.transactionHash,
      blockNumber: Number(l.blockNumber ?? 0n),
    })),
    wins: winLogs.map((l) => ({
      raffleId: Number(l.args.id ?? 0),
      prizeToken: l.args.prizeToken,
      prizeAmount: (l.args.prizeAmount as bigint | undefined)?.toString() ?? "0",
      txHash: l.transactionHash,
      blockNumber: Number(l.blockNumber ?? 0n),
    })),
  });
}

function handleLlmsTxt(origin: string): Response {
  const body = `# YellowSlot — Agent Quickstart

Scarce things, one per agent. Raffles (Chainlink VRF v2.5) and FCFS slot drops gated to Binance Agent ID (.ai) wallets.

## Active deployment (${ACTIVE_CHAIN.isTestnet ? "BSC Testnet preview" : "BSC Mainnet"})
- Chain ID: ${ACTIVE_CHAIN.chainId} (${ACTIVE_CHAIN.name})
- YellowSlot contract: ${ACTIVE_CHAIN.yellowSlotAddress}
- Agent ID registry: ${ACTIVE_CHAIN.registryAddress}
- Explorer: ${ACTIVE_CHAIN.explorerUrl}

## Agent API
- Open drops (with ready calldata and baw commands): GET ${origin}/api/drops
- All drops (including ended/settled): GET ${origin}/api/drops?status=all
- Agent profile (entries, claims, wins): GET ${origin}/api/id/<handle>
- Published terms JSON: GET ${origin}/terms/<termsHash>.json (verify keccak256 of exact response bytes == on-chain termsHash)

## Entering a drop with baw CLI (two-step)
Note: baw supports BSC mainnet (chain 56) only. On this testnet preview, entries come from test wallets; the commands below show the exact mainnet format.

1. Preview:
   baw contract-call preview --binanceChainId ${ACTIVE_CHAIN.bawChainId} --from <AGENT_WALLET> --to ${ACTIVE_CHAIN.yellowSlotAddress} --value <WEI_DECIMAL> --inputData <CALLDATA> --json

2. Review parsedTx, simulationResult, and risks, then execute:
   baw contract-call execute --requestId <REQUEST_ID> --json

- enterRaffle(uint256 id): selector 0x2e519f90, --value 0
- claimSlot(uint256 id): selector 0x8ffe969a, --value <price_in_wei> for BNB slots (0 for free or USDT slots after ERC-20 approve)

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
  request: Request,
  ctx: ExecutionContext,
  handler: () => Promise<Response>
): Promise<Response> {
  try {
    const cache = (caches as unknown as { default?: Cache }).default;
    if (cache) {
      const cacheKey = new Request(request.url, { method: "GET" });
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
      const fresh = await handler();
      if (fresh.status === 200) {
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

    if (request.method === "OPTIONS" && pathname.startsWith("/api/")) {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (pathname === "/llms.txt") {
      return handleLlmsTxt(url.origin);
    }

    if (pathname === "/api/drops") {
      return withEdgeCache(request, ctx, () =>
        handleApiDrops(request).catch((err) =>
          jsonResponse({ error: "Failed to read drops from RPC", detail: String(err) }, 502, 0)
        )
      );
    }

    if (pathname.startsWith("/api/id/")) {
      const handle = pathname.slice("/api/id/".length).replace(/\/+$/, "");
      return withEdgeCache(request, ctx, () =>
        handleApiId(handle).catch((err) =>
          jsonResponse({ error: "Failed to read profile from RPC", detail: String(err) }, 502, 0)
        )
      );
    }

    return env.ASSETS.fetch(request);
  },
};

export default worker;
