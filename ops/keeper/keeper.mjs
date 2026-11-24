#!/usr/bin/env node
/**
 * YellowSlot future-block draw keeper (Node 22, ESM, viem).
 *
 * Usage:
 *   node keeper.mjs              # run once (ideal for systemd timer)
 *   node keeper.mjs --loop 120   # run every 120 seconds
 *
 * Env vars:
 *   RPC_URL                   - BNB Chain RPC endpoint(s), comma-separated for failover (required; never logged)
 *   CHAIN_ID                  - 56 (BSC Mainnet) or 97 (BSC Testnet, default)
 *   YELLOWSLOT_ADDRESS        - YellowSlot contract address (required)
 *   KEEPER_PRIVATE_KEY        - 0x-prefixed 32-byte private key (required unless DRY_RUN=1; never logged)
 *   MAX_GAS_PRICE_GWEI        - Legacy gasPrice cap in gwei (default: 5)
 *   DEADLINE_ESCALATE_BLOCKS  - Escalate up to 2x cap when draw deadline <= N blocks away (default: 600)
 *   MIN_BALANCE_BNB           - Minimum keeper BNB balance floor (default: 0.002)
 *   STATE_DIR                 - Directory for state and process-lifetime lock file (default: ./state)
 *   HEALTHCHECK_URL           - Optional URL pinged via HTTP GET on clean run (never logged with secrets)
 *   DRY_RUN                   - Set to 1 or true to simulate without broadcasting
 */

import fs from "node:fs";
import path from "node:path";
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  formatEther,
  fallback,
  formatGwei,
  http,
  isAddress,
  keccak256,
  parseEther,
  parseEventLogs,
  parseGwei,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bsc, bscTestnet } from "viem/chains";

const BSC_BLOCK_TIME_SEC = 0.45;
const POST_COMMIT_FOLLOWUP_MAX_SEC = 90;
const FINALITY_OFFSET_BLOCKS = 6n; // draw allowed from targetBlock + 6 (block.number > targetBlock + 5)
const LOCK_DEAD_GRACE_MS = 30 * 1000; // 30 seconds before reclaiming a dead/invalid lock
const PENDING_STALE_MS = 10 * 60 * 1000; // 10 minutes
const MAX_REPLACE_RETRIES = 2;
const MAX_DROPPED_RESUBMIT_RETRIES = 2;
const MAX_CANCEL_RETRIES = 2;

const ACTION_PRIORITY = {
  draw: 0,
  refundEmpty: 1,
  closeAndCommit: 2,
  voidRaffle: 3,
};

const KEEPER_ABI = [
  {
    type: "function",
    name: "revealWindowBlocks",
    inputs: [],
    outputs: [{ name: "", type: "uint64" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "raffleCount",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "getRaffle",
    inputs: [{ name: "id", type: "uint256" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "creator", type: "address" },
          { name: "prizeToken", type: "address" },
          { name: "prizeAmount", type: "uint256" },
          { name: "drawBounty", type: "uint256" },
          { name: "endTime", type: "uint64" },
          { name: "targetBlock", type: "uint64" },
          { name: "maxEntrants", type: "uint32" },
          { name: "winnerIndex", type: "uint32" },
          { name: "state", type: "uint8" },
          { name: "termsHash", type: "bytes32" },
          { name: "seed", type: "bytes32" },
          { name: "winner", type: "address" },
          { name: "winnerLabelhash", type: "bytes32" },
        ],
      },
    ],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "revealDeadlineBlock",
    inputs: [{ name: "id", type: "uint256" }],
    outputs: [{ name: "", type: "uint64" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "canCommit",
    inputs: [{ name: "id", type: "uint256" }],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "canDraw",
    inputs: [{ name: "id", type: "uint256" }],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "canVoid",
    inputs: [{ name: "id", type: "uint256" }],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "canRefundEmpty",
    inputs: [{ name: "id", type: "uint256" }],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "closeAndCommit",
    inputs: [{ name: "id", type: "uint256" }],
    outputs: [{ name: "targetBlock", type: "uint64" }],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "draw",
    inputs: [{ name: "id", type: "uint256" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "voidRaffle",
    inputs: [{ name: "id", type: "uint256" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "refundEmpty",
    inputs: [{ name: "id", type: "uint256" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "event",
    name: "DrawCommitted",
    inputs: [
      { name: "id", type: "uint256", indexed: true },
      { name: "targetBlock", type: "uint64", indexed: false },
      { name: "entrantCount", type: "uint256", indexed: false },
    ],
  },
];

let activeLockFile = null;
let lockHandlersInstalled = false;

function redactString(value) {
  return String(value)
    .replace(/0x[0-9a-fA-F]{64}/g, "[REDACTED_HEX]")
    .replace(/[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s"']+/g, "[REDACTED_URL]")
    .replace(/([A-Za-z0-9_-]{24,})/g, (m) => (/^0x[0-9a-fA-F]{40}$/.test(m) ? m : "[REDACTED_TOKEN]"));
}

function logEvent(level, fields) {
  const payload = {
    ts: new Date().toISOString(),
    level,
    ...fields,
  };
  const line = JSON.stringify(payload, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.log(line);
  }
}

function classifyError(err) {
  if (!err || typeof err !== "object") return "unknown_error";
  const name = String(err.name || "");
  const msg = String(err.shortMessage || err.message || "").toLowerCase();
  if (name.includes("ContractFunctionReverted") || msg.includes("revert")) return "contract_revert";
  if (name.includes("Timeout") || msg.includes("timeout") || msg.includes("timed out")) return "rpc_timeout";
  if (msg.includes("nonce")) return "nonce_error";
  if (msg.includes("insufficient funds")) return "insufficient_funds";
  if (msg.includes("429") || msg.includes("rate limit")) return "rpc_rate_limited";
  if (name.includes("HttpRequest") || msg.includes("fetch") || msg.includes("network")) return "rpc_network_error";
  return "execution_error";
}

function isTxNotFoundError(err) {
  if (!err || typeof err !== "object") return false;
  const name = String(err.name || "");
  if (name === "TransactionReceiptNotFoundError" || name === "TransactionNotFoundError") {
    return true;
  }
  const msg = String(err.shortMessage || err.message || "").toLowerCase();
  if (
    msg.includes("could not be found") &&
    !msg.includes("http") &&
    !msg.includes("timeout") &&
    !msg.includes("network") &&
    !msg.includes("fetch")
  ) {
    return true;
  }
  return false;
}

function parseArgs(argv) {
  let loopSeconds = null;
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === "--loop") {
      const next = argv[i + 1];
      const parsed = Number(next);
      if (!Number.isFinite(parsed) || parsed < 5) {
        throw new Error("--loop requires a number of seconds >= 5");
      }
      loopSeconds = Math.floor(parsed);
      i += 1;
    }
  }
  return { loopSeconds };
}

/**
 * Sign locally, derive the tx hash, persist it via `persist(hash)` BEFORE broadcasting, then send.
 * Ambiguous broadcast outcomes (timeouts, "already known", "nonce too low") keep the persisted hash so
 * the next run reconciles it instead of re-planning the action with a new nonce.
 * A definite rejection calls `rollback()` and rethrows.
 */
async function signPersistBroadcastRaw(
  cfg,
  publicClient,
  { to, data, value = 0n, gasPrice, gas, nonce, previousHash = null },
  persist,
  rollback
) {
  const serialized = await cfg.account.signTransaction({
    to,
    data,
    value,
    gas,
    gasPrice,
    nonce,
    chainId: cfg.chain.id,
    type: "legacy",
  });
  const hash = keccak256(serialized);
  persist(hash, serialized);
  try {
    await publicClient.sendRawTransaction({ serializedTransaction: serialized });
  } catch (err) {
    // Treat every broadcast error as ambiguous (keep the persisted hash for reconciliation) unless the
    // node clearly rejected the transaction itself.
    const m = String(err?.shortMessage || err?.message || "").toLowerCase();
    // "already known" is ambiguous (the node may hold exactly these bytes), so keep the candidate hash.
    void previousHash;
    const definiteReject =
      !m.includes("already known") &&
      (m.includes("insufficient funds") ||
      m.includes("intrinsic gas") ||
      m.includes("underpriced") ||
      m.includes("fee too low") ||
      m.includes("gas price too low") ||
      m.includes("exceeds block gas limit") ||
      m.includes("invalid sender") ||
      m.includes("invalid transaction"));
    if (definiteReject) {
      rollback();
      throw err;
    }
  }
  return hash;
}

// Highest confirmed ("latest") nonce reported by any configured RPC; null if none answered.
async function maxConfirmedNonceAcrossRpcs(cfg) {
  const urls = cfg.rpcUrl.split(",").map((u) => u.trim()).filter(Boolean);
  const results = await Promise.all(
    urls.map(async (url) => {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 5000);
        t.unref?.();
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "eth_getTransactionCount",
            params: [cfg.account.address, "latest"],
          }),
          signal: ctrl.signal,
        });
        const j = await res.json();
        clearTimeout(t);
        return typeof j?.result === "string" ? Number(BigInt(j.result)) : null;
      } catch {
        return null;
      }
    })
  );
  const ok = results.filter((n) => Number.isInteger(n));
  return ok.length ? Math.max(...ok) : null;
}

async function signPersistBroadcast(
  cfg,
  publicClient,
  request,
  { gasPrice, gas, nonce, previousHash = null },
  persist,
  rollback
) {
  const data = encodeFunctionData({ abi: request.abi, functionName: request.functionName, args: request.args });
  return signPersistBroadcastRaw(
    cfg,
    publicClient,
    { to: request.address, data, value: 0n, gasPrice, gas, nonce, previousHash },
    persist,
    rollback
  );
}

function loadConfig() {
  const rpcUrl = (process.env.RPC_URL || "").trim();
  if (!rpcUrl) throw new Error("Missing required env var: RPC_URL");

  const chainId = Number(process.env.CHAIN_ID || "97");
  if (chainId !== 56 && chainId !== 97) {
    throw new Error(`Unsupported CHAIN_ID=${chainId} (expected 56 or 97)`);
  }

  const yellowSlotAddress = (process.env.YELLOWSLOT_ADDRESS || "").trim();
  if (!isAddress(yellowSlotAddress)) {
    throw new Error("Missing or invalid env var: YELLOWSLOT_ADDRESS");
  }

  const dryRun =
    process.env.DRY_RUN === "1" ||
    String(process.env.DRY_RUN || "").toLowerCase() === "true";

  const rawKey = (process.env.KEEPER_PRIVATE_KEY || "").trim();
  let account = null;
  if (rawKey) {
    const normalizedKey = rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`;
    if (!/^0x[0-9a-fA-F]{64}$/.test(normalizedKey)) {
      throw new Error("Invalid KEEPER_PRIVATE_KEY format (expected 32-byte hex)");
    }
    account = privateKeyToAccount(normalizedKey);
  } else if (!dryRun) {
    throw new Error("Missing required env var: KEEPER_PRIVATE_KEY (or set DRY_RUN=1)");
  }

  const maxGasPriceGwei = process.env.MAX_GAS_PRICE_GWEI || "5";
  const maxGasPriceWei = parseGwei(maxGasPriceGwei);

  const deadlineEscalateBlocks = BigInt(
    Math.max(1, Number(process.env.DEADLINE_ESCALATE_BLOCKS || "600"))
  );

  const minBalanceBnb = process.env.MIN_BALANCE_BNB || "0.002";
  const minBalanceWei = parseEther(minBalanceBnb);

  const stateDir = path.resolve((process.env.STATE_DIR || "./state").trim());
  const healthcheckUrl = (process.env.HEALTHCHECK_URL || "").trim() || null;

  return {
    rpcUrl,
    chain: chainId === 56 ? bsc : bscTestnet,
    chainId,
    yellowSlotAddress,
    account,
    dryRun,
    maxGasPriceWei,
    maxGasPriceGwei,
    deadlineEscalateBlocks,
    minBalanceWei,
    minBalanceBnb,
    stateDir,
    healthcheckUrl,
  };
}

function getStatePaths(cfg) {
  const key = `${cfg.chainId}-${cfg.yellowSlotAddress.toLowerCase().slice(2, 12)}`;
  return {
    stateFile: path.join(cfg.stateDir, `state-${key}.json`),
    lockFile: path.join(cfg.stateDir, `lock-${key}.lock`),
  };
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === "EPERM");
  }
}

function writeLockAtomic(lockFile) {
  const tmpFile = `${lockFile}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`;
  const payload = JSON.stringify({
    pid: process.pid,
    ts: new Date().toISOString(),
    startedAtMs: Date.now(),
  });
  fs.writeFileSync(tmpFile, payload, { mode: 0o600 });
  try {
    // Hard-link is atomic and fails with EEXIST if lockFile already exists;
    // lockFile is never observable in an empty or half-written state.
    fs.linkSync(tmpFile, lockFile);
  } finally {
    try {
      fs.unlinkSync(tmpFile);
    } catch {
      // ignore temp cleanup error
    }
  }
}

function releaseActiveLock() {
  const lockFile = activeLockFile;
  if (!lockFile) return;
  activeLockFile = null;
  try {
    const raw = fs.readFileSync(lockFile, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && Number(parsed.pid) !== process.pid) {
      return;
    }
  } catch {
    // If lock is missing or unreadable, attempt unlink below
  }
  try {
    fs.unlinkSync(lockFile);
  } catch {
    // ignore cleanup error
  }
}

function installLockHandlers() {
  if (lockHandlersInstalled) return;
  lockHandlersInstalled = true;
  process.once("exit", releaseActiveLock);
  const onSignal = (code) => () => {
    releaseActiveLock();
    process.exit(code);
  };
  process.once("SIGINT", onSignal(130));
  process.once("SIGTERM", onSignal(143));
  process.once("SIGHUP", onSignal(129));
}

function acquireProcessLock(lockFile) {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  try {
    writeLockAtomic(lockFile);
  } catch (err) {
    if (!err || err.code !== "EEXIST") throw err;

    // Inspect existing lock: NEVER steal a live owner's lock based on time.
    // Reclaim only if the recorded PID is dead/invalid AND the lock file is older than 30 s.
    let lockPid = NaN;
    let lockAgeMs = 0;
    let statMissing = false;
    try {
      const st = fs.statSync(lockFile);
      lockAgeMs = Date.now() - st.mtimeMs;
    } catch (statErr) {
      if (statErr && statErr.code === "ENOENT") {
        statMissing = true;
      } else {
        throw new Error("lock_held");
      }
    }

    if (!statMissing) {
      try {
        const raw = fs.readFileSync(lockFile, "utf8");
        const parsed = JSON.parse(raw);
        lockPid = Number(parsed?.pid);
      } catch {
        lockPid = NaN;
      }

      if (isPidAlive(lockPid)) {
        throw new Error("lock_held");
      }

      if (lockAgeMs <= LOCK_DEAD_GRACE_MS) {
        throw new Error("lock_held");
      }

      logEvent("warn", {
        event: "lock_stale_takeover",
        status: "recovered",
        staleReason: "pid_not_alive",
      });

      try {
        fs.unlinkSync(lockFile);
      } catch {
        // ignore race if another process removed it
      }
    }

    try {
      writeLockAtomic(lockFile);
    } catch (retryErr) {
      if (retryErr && retryErr.code === "EEXIST") {
        throw new Error("lock_held");
      }
      throw retryErr;
    }
  }

  activeLockFile = lockFile;
  installLockHandlers();
}

function loadState(stateFile) {
  try {
    const raw = fs.readFileSync(stateFile, "utf8");
    const parsed = JSON.parse(raw);
    const rawFloor = Number(parsed.nonceFloor);
    const nonceFloor = Number.isInteger(rawFloor) && rawFloor >= 0 ? rawFloor : 0;
    return {
      lowestNonTerminalId: Number(parsed.lowestNonTerminalId || 1),
      terminalIds: Array.isArray(parsed.terminalIds) ? parsed.terminalIds.map(Number) : [],
      pendingTx: parsed.pendingTx || null,
      nonceFloor,
    };
  } catch {
    return { lowestNonTerminalId: 1, terminalIds: [], pendingTx: null, nonceFloor: 0 };
  }
}

function advanceNonceFloor(state, minNextNonce) {
  const n = Number(minNextNonce);
  if (!Number.isInteger(n) || n < 0) return false;
  const current = Number.isInteger(state.nonceFloor) && state.nonceFloor >= 0 ? state.nonceFloor : 0;
  if (n > current) {
    state.nonceFloor = n;
    return true;
  }
  return false;
}

function saveState(stateFile, state) {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  const tmp = `${stateFile}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, stateFile);
}

function isTerminalState(stateCode) {
  // Completed (3), Voided (4), Refunded (5)
  return stateCode === 3 || stateCode === 4 || stateCode === 5;
}

function markTerminal(state, idNum) {
  if (!state.terminalIds.includes(idNum)) {
    state.terminalIds.push(idNum);
    state.terminalIds.sort((a, b) => a - b);
  }
  const set = new Set(state.terminalIds);
  while (set.has(state.lowestNonTerminalId)) {
    state.lowestNonTerminalId += 1;
  }
  // Prune terminal IDs below lowestNonTerminalId so the file stays compact
  state.terminalIds = state.terminalIds.filter((id) => id >= state.lowestNonTerminalId);
}

async function getMaxConfirmedNonce(publicClient, rpcClients, address) {
  const clients = rpcClients && rpcClients.length > 0 ? rpcClients : [publicClient];
  const results = await Promise.allSettled(
    clients.map((c) => c.getTransactionCount({ address, blockTag: "latest" }))
  );
  let maxNonce = null;
  let lastErr = null;
  for (const r of results) {
    if (r.status === "fulfilled") {
      const n = Number(r.value);
      if (maxNonce === null || n > maxNonce) maxNonce = n;
    } else {
      lastErr = r.reason;
    }
  }
  if (maxNonce === null) {
    throw lastErr || new Error("failed_to_read_confirmed_nonce");
  }
  return maxNonce;
}

async function rebroadcastExhaustedRawTx(
  publicClient,
  cfg,
  state,
  stateFile,
  pending,
  errorCategory,
  opts = {}
) {
  let rebroadcastAttempted = false;
  let rebroadcastOk = false;

  // For an obsolete action only a signed cancellation may be rebroadcast; resending the stale action
  // would revert on-chain and burn gas.
  const rawAllowed = !opts.isObsolete || pending.kind === "cancel";
  if (!cfg.dryRun && cfg.account && pending.rawTx && rawAllowed) {
    rebroadcastAttempted = true;
    try {
      await publicClient.sendRawTransaction({ serializedTransaction: pending.rawTx });
      rebroadcastOk = true;
    } catch (err) {
      const m = String(err?.shortMessage || err?.message || "").toLowerCase();
      if (m.includes("already known")) {
        rebroadcastOk = true;
      }
    }
    return {
      clear: false,
      failed: true,
      exhausted: true,
      errorCategory,
      rebroadcastAttempted,
      rebroadcastOk,
    };
  }

  // Legacy pending record without rawTx: rebuild and sign a same-nonce replacement for the same action
  // (or a same-nonce 0-value self-cancel if obsolete) at a bumped gas price within MAX_GAS_PRICE_GWEI.
  // If the gas cap prevents a bump, return so runOnce logs one error per run while future runs keep
  // checking whether the nonce got consumed.
  const hasNonce = pending.nonce !== undefined && pending.nonce !== null;
  if (!cfg.dryRun && cfg.account && !pending.rawTx && hasNonce) {
    const nonce = Number(pending.nonce);
    const isCancelOrObsolete =
      Boolean(opts.isObsolete) || pending.kind === "cancel" || pending.action === "cancel";
    const prevGasPrice = BigInt(pending.gasPriceWei || "0");
    const cap = cfg.maxGasPriceWei;
    const minBumped =
      prevGasPrice > 0n
        ? (prevGasPrice * 115n + 99n) / 100n > prevGasPrice
          ? (prevGasPrice * 115n + 99n) / 100n
          : prevGasPrice + 1n
        : 0n;

    if (prevGasPrice >= cap || minBumped > cap) {
      return {
        clear: false,
        failed: true,
        exhausted: true,
        errorCategory: "legacy_pending_gas_cap_prevents_bump",
        rebroadcastAttempted: false,
        rebroadcastOk: false,
      };
    }

    try {
      const networkGasPrice = await publicClient.getGasPrice();
      const desired = minBumped > networkGasPrice ? minBumped : networkGasPrice;
      const bumpedGasPrice = desired <= cap ? desired : cap;

      if (isCancelOrObsolete) {
        const gasLimit = 21_000n;
        const maxCostWei = gasLimit * bumpedGasPrice;
        const balance = await publicClient.getBalance({ address: cfg.account.address });
        if (balance < maxCostWei) {
          return {
            clear: false,
            failed: true,
            exhausted: true,
            errorCategory: "insufficient_funds",
            rebroadcastAttempted: false,
            rebroadcastOk: false,
          };
        }

        rebroadcastAttempted = true;
        const rebuiltHash = await signPersistBroadcastRaw(
          cfg,
          publicClient,
          {
            to: cfg.account.address,
            data: "0x",
            value: 0n,
            gasPrice: bumpedGasPrice,
            gas: gasLimit,
            nonce,
            previousHash: pending.txHash,
          },
          (h, serialized) => {
            state.pendingTx = {
              ...pending,
              kind: "cancel",
              action: "cancel",
              originalAction: pending.originalAction || pending.action,
              txHash: h,
              rawTx: serialized,
              nonce,
              gasPriceWei: bumpedGasPrice.toString(),
              gasLimit: gasLimit.toString(),
              submittedAt: new Date().toISOString(),
              submittedAtMs: Date.now(),
            };
            saveState(stateFile, state);
          },
          () => {
            state.pendingTx = pending;
            saveState(stateFile, state);
          }
        );

        rebroadcastOk = true;
        logEvent("warn", {
          event: "pending_legacy_rebuilt",
          action: "cancel",
          raffleId: pending.raffleId,
          txHash: rebuiltHash,
          nonce,
          gasPriceGwei: formatGwei(bumpedGasPrice),
          status: "submitted",
        });

        try {
          const receipt = await publicClient.waitForTransactionReceipt({
            hash: rebuiltHash,
            timeout: 60_000,
          });
          advanceNonceFloor(state, nonce + 1);
          state.pendingTx = null;
          saveState(stateFile, state);
          logEvent("info", {
            event: "pending_obsolete_cancelled",
            action: "cancel",
            raffleId: pending.raffleId,
            txHash: rebuiltHash,
            nonce,
            gasUsed: receipt.gasUsed,
            status: receipt.status,
          });
          return { clear: true, failed: false };
        } catch {
          return {
            clear: false,
            failed: true,
            exhausted: true,
            errorCategory,
            rebroadcastAttempted: true,
            rebroadcastOk: true,
          };
        }
      } else if (opts.request) {
        const estimatedGas = await publicClient.estimateContractGas({
          address: cfg.yellowSlotAddress,
          abi: KEEPER_ABI,
          functionName: pending.action,
          args: [BigInt(pending.raffleId)],
          account: cfg.account.address,
        });
        const gasLimit = (estimatedGas * 120n) / 100n;
        const maxCostWei = gasLimit * bumpedGasPrice;
        const balance = await publicClient.getBalance({ address: cfg.account.address });
        if (balance < maxCostWei || balance < cfg.minBalanceWei) {
          return {
            clear: false,
            failed: true,
            exhausted: true,
            errorCategory: "insufficient_funds",
            rebroadcastAttempted: false,
            rebroadcastOk: false,
          };
        }

        rebroadcastAttempted = true;
        const rebuiltHash = await signPersistBroadcast(
          cfg,
          publicClient,
          opts.request,
          { gasPrice: bumpedGasPrice, gas: gasLimit, nonce, previousHash: pending.txHash },
          (h, serialized) => {
            state.pendingTx = {
              ...pending,
              kind: "action",
              txHash: h,
              rawTx: serialized,
              nonce,
              gasPriceWei: bumpedGasPrice.toString(),
              gasLimit: gasLimit.toString(),
              submittedAt: new Date().toISOString(),
              submittedAtMs: Date.now(),
            };
            saveState(stateFile, state);
          },
          () => {
            state.pendingTx = pending;
            saveState(stateFile, state);
          }
        );

        rebroadcastOk = true;
        logEvent("warn", {
          event: "pending_legacy_rebuilt",
          action: pending.action,
          raffleId: pending.raffleId,
          txHash: rebuiltHash,
          nonce,
          gasPriceGwei: formatGwei(bumpedGasPrice),
          status: "submitted",
        });

        try {
          const receipt = await publicClient.waitForTransactionReceipt({
            hash: rebuiltHash,
            timeout: 60_000,
          });
          advanceNonceFloor(state, nonce + 1);
          state.pendingTx = null;
          saveState(stateFile, state);
          const ok = receipt.status === "success";
          logEvent(ok ? "info" : "error", {
            event: "pending_reconciled",
            action: pending.action,
            raffleId: pending.raffleId,
            txHash: rebuiltHash,
            nonce,
            gasUsed: receipt.gasUsed,
            status: receipt.status,
            ...(ok ? {} : { errorCategory: "tx_reverted" }),
          });
          return { clear: true, failed: !ok };
        } catch {
          return {
            clear: false,
            failed: true,
            exhausted: true,
            errorCategory,
            rebroadcastAttempted: true,
            rebroadcastOk: true,
          };
        }
      }
    } catch {
      return {
        clear: false,
        failed: true,
        exhausted: true,
        errorCategory,
        rebroadcastAttempted,
        rebroadcastOk: false,
      };
    }
  }

  return {
    clear: false,
    failed: true,
    exhausted: true,
    errorCategory,
    rebroadcastAttempted,
    rebroadcastOk,
  };
}

async function sendCancelSelfTransfer(
  publicClient,
  cfg,
  state,
  stateFile,
  pending,
  nonce,
  txInMempool
) {
  const isAlreadyCancel = pending.kind === "cancel" || pending.action === "cancel";
  const cancelRetries = Number(pending.cancelRetries || 0);
  const prevGasPrice = BigInt(pending.gasPriceWei || "0");
  const cap = cfg.maxGasPriceWei;
  const atCap = prevGasPrice >= cap;

  if (cfg.dryRun || !cfg.account) {
    logEvent("warn", {
      event: "pending_cancel_skipped",
      action: pending.action,
      raffleId: pending.raffleId,
      txHash: pending.txHash,
      nonce,
      status: "pending",
    });
    return { clear: false, failed: true };
  }

  // Track cancellation attempts separately from the original action's retries.
  // Once bounded cancellation attempts are exhausted (even from rejected initial cancels)
  // or a cancel is already in mempool at gas cap, rebroadcast the last signed raw tx at this nonce.
  if (cancelRetries >= MAX_CANCEL_RETRIES) {
    return rebroadcastExhaustedRawTx(
      publicClient,
      cfg,
      state,
      stateFile,
      pending,
      "cancel_retries_exhausted",
      { isObsolete: true }
    );
  }
  if (isAlreadyCancel && atCap && txInMempool) {
    return rebroadcastExhaustedRawTx(
      publicClient,
      cfg,
      state,
      stateFile,
      pending,
      "cancel_gas_cap_reached",
      { isObsolete: true }
    );
  }

  try {
    const networkGasPrice = await publicClient.getGasPrice();
    let cancelGasPrice;
    if (atCap) {
      // Dropped from mempool (or initial cancel when original action was at cap): use cap at the same nonce.
      cancelGasPrice = cap;
    } else {
      const bumped =
        prevGasPrice > 0n
          ? (prevGasPrice * 115n + 99n) / 100n > prevGasPrice
            ? (prevGasPrice * 115n + 99n) / 100n
            : prevGasPrice + 1n
          : networkGasPrice;
      const desired = bumped > networkGasPrice ? bumped : networkGasPrice;
      cancelGasPrice = desired <= cap ? desired : cap;
    }

    const gasLimit = 21_000n;
    const maxCostWei = gasLimit * cancelGasPrice;
    const balance = await publicClient.getBalance({ address: cfg.account.address });
    if (balance < maxCostWei) {
      logEvent("error", {
        event: "insufficient_balance",
        action: "cancel",
        raffleId: pending.raffleId,
        nonce,
        balanceBnb: formatEther(balance),
        estimatedCostBnb: formatEther(maxCostWei),
        status: "failed",
        errorCategory: "insufficient_funds",
      });
      return { clear: false, failed: true };
    }

    const nextCancelRetries = isAlreadyCancel ? cancelRetries + 1 : 0;
    const cancelHash = await signPersistBroadcastRaw(
      cfg,
      publicClient,
      {
        to: cfg.account.address,
        data: "0x",
        value: 0n,
        gasPrice: cancelGasPrice,
        gas: gasLimit,
        nonce,
        previousHash: pending.txHash,
      },
      (h, serialized) => {
        state.pendingTx = {
          ...pending,
          kind: "cancel",
          action: "cancel",
          originalAction: pending.originalAction || pending.action,
          txHash: h,
          rawTx: serialized,
          nonce,
          gasPriceWei: cancelGasPrice.toString(),
          gasLimit: gasLimit.toString(),
          submittedAt: new Date().toISOString(),
          submittedAtMs: Date.now(),
          retries: Number(pending.retries || 0),
          cancelRetries: nextCancelRetries,
        };
        saveState(stateFile, state);
      },
      () => {
        state.pendingTx = {
          ...pending,
          cancelRetries: cancelRetries + 1,
        };
        saveState(stateFile, state);
      }
    );

    logEvent("warn", {
      event: isAlreadyCancel ? "pending_cancel_replaced" : "pending_obsolete_cancel_sent",
      action: "cancel",
      raffleId: pending.raffleId,
      txHash: cancelHash,
      nonce,
      cancelRetries: nextCancelRetries,
      gasPriceGwei: formatGwei(cancelGasPrice),
      status: "submitted",
    });

    try {
      const receipt = await publicClient.waitForTransactionReceipt({
        hash: cancelHash,
        timeout: 60_000,
      });
      advanceNonceFloor(state, nonce + 1);
      state.pendingTx = null;
      saveState(stateFile, state);
      logEvent("info", {
        event: "pending_obsolete_cancelled",
        action: "cancel",
        raffleId: pending.raffleId,
        txHash: cancelHash,
        nonce,
        gasUsed: receipt.gasUsed,
        status: receipt.status,
      });
      return { clear: true, failed: false };
    } catch (waitErr) {
      logEvent("warn", {
        event: "tx_wait_failed",
        action: "cancel",
        raffleId: pending.raffleId,
        txHash: cancelHash,
        nonce,
        status: "pending",
        errorCategory: classifyError(waitErr),
      });
      return { clear: false, failed: true };
    }
  } catch (err) {
    logEvent("error", {
      event: "pending_cancel_failed",
      action: "cancel",
      raffleId: pending.raffleId,
      txHash: pending.txHash,
      nonce,
      status: "failed",
      errorCategory: classifyError(err),
    });
    return { clear: false, failed: true };
  }
}

async function replacePendingTx(publicClient, walletClient, cfg, state, stateFile, pending, txInMempool) {
  const isCancel = pending.kind === "cancel" || pending.action === "cancel";
  const retries = Number(pending.retries || 0);
  const resubmitRetries = Number(pending.resubmitRetries || (pending.resubmittedAtCap ? 1 : 0));
  const raffleId = BigInt(pending.raffleId);
  const action = pending.action;
  const nonce = Number(pending.nonce);
  const prevGasPrice = BigInt(pending.gasPriceWei || "0");

  // If we are already tracking a self-transfer cancellation at this nonce, manage it with its own cancelRetries budget.
  if (isCancel) {
    return sendCancelSelfTransfer(publicClient, cfg, state, stateFile, pending, nonce, txInMempool);
  }

  // Check on-chain whether the original action is now obsolete (terminal state or simulate reverts).
  // Because pending.nonce is still unconsumed, obsolete actions MUST be cancelled at pending.nonce
  // with a 0-value self-transfer so the nonce is freed before clearing pendingTx.
  let isObsolete = false;
  try {
    const r = await publicClient.readContract({
      address: cfg.yellowSlotAddress,
      abi: KEEPER_ABI,
      functionName: "getRaffle",
      args: [raffleId],
    });
    if (isTerminalState(Number(r.state))) {
      isObsolete = true;
    }
  } catch {
    // Fall through to simulateContract check below
  }

  if (cfg.dryRun || !walletClient || !cfg.account) {
    logEvent("warn", {
      event: "pending_replace_skipped",
      action: pending.action,
      raffleId: pending.raffleId,
      txHash: pending.txHash,
      nonce,
      status: "pending",
    });
    return { clear: false, failed: true };
  }

  let request = null;
  if (!isObsolete) {
    try {
      const sim = await publicClient.simulateContract({
        address: cfg.yellowSlotAddress,
        abi: KEEPER_ABI,
        functionName: action,
        args: [raffleId],
        account: cfg.account.address,
      });
      request = sim.request;
    } catch (err) {
      const category = classifyError(err);
      if (category === "contract_revert") {
        isObsolete = true;
      } else {
        logEvent("error", {
          event: "pending_replace_sim_failed",
          action,
          raffleId: pending.raffleId,
          txHash: pending.txHash,
          nonce,
          status: "failed",
          errorCategory: category,
        });
        return { clear: false, failed: true };
      }
    }
  }

  if (isObsolete) {
    return sendCancelSelfTransfer(publicClient, cfg, state, stateFile, pending, nonce, txInMempool);
  }

  const cap = action === "draw" ? cfg.maxGasPriceWei * 2n : cfg.maxGasPriceWei;
  const atGasCap = prevGasPrice >= cap;
  const replacementExhausted = retries >= MAX_REPLACE_RETRIES || atGasCap;

  // Treat "already at gas cap" as replacement-exhausted.
  // Never clear pendingTx while pending.nonce is unconsumed; never allocate a new nonce.
  // Allow bounded same-nonce resubmissions when dropped from mempool; once all bounded attempts
  // are exhausted, keep rebroadcasting the last signed raw tx at pending.nonce each run.
  if (replacementExhausted) {
    if (!txInMempool && resubmitRetries < MAX_DROPPED_RESUBMIT_RETRIES) {
      try {
        const networkGasPrice = await publicClient.getGasPrice();
        const basePrice = prevGasPrice > networkGasPrice ? prevGasPrice : networkGasPrice;
        const resubmitGasPrice = basePrice <= cap ? basePrice : cap;

        const estimatedGas = await publicClient.estimateContractGas({
          address: cfg.yellowSlotAddress,
          abi: KEEPER_ABI,
          functionName: action,
          args: [raffleId],
          account: cfg.account.address,
        });
        const gasLimit = (estimatedGas * 120n) / 100n;
        const maxCostWei = gasLimit * resubmitGasPrice;

        const balance = await publicClient.getBalance({ address: cfg.account.address });
        if (balance < maxCostWei || balance < cfg.minBalanceWei) {
          logEvent("error", {
            event: "insufficient_balance",
            action,
            raffleId: pending.raffleId,
            nonce,
            balanceBnb: formatEther(balance),
            estimatedCostBnb: formatEther(maxCostWei),
            status: "failed",
            errorCategory: "insufficient_funds",
          });
          return { clear: false, failed: true };
        }

        const nextResubmitRetries = resubmitRetries + 1;
        const newHash = await signPersistBroadcast(
          cfg,
          publicClient,
          request,
          { gasPrice: resubmitGasPrice, gas: gasLimit, nonce, previousHash: pending.txHash },
          (h, serialized) => {
            state.pendingTx = {
              ...pending,
              kind: "action",
              txHash: h,
              rawTx: serialized,
              nonce,
              gasPriceWei: resubmitGasPrice.toString(),
              gasLimit: gasLimit.toString(),
              submittedAt: new Date().toISOString(),
              submittedAtMs: Date.now(),
              retries,
              resubmitRetries: nextResubmitRetries,
            };
            saveState(stateFile, state);
          },
          () => {
            state.pendingTx = {
              ...pending,
              resubmitRetries: nextResubmitRetries,
            };
            saveState(stateFile, state);
          }
        );

        logEvent("warn", {
          event: "pending_dropped_same_nonce_resubmit",
          action,
          raffleId: pending.raffleId,
          txHash: newHash,
          nonce,
          resubmitRetries: nextResubmitRetries,
          gasPriceGwei: formatGwei(resubmitGasPrice),
          status: "submitted",
        });

        try {
          const receipt = await publicClient.waitForTransactionReceipt({
            hash: newHash,
            timeout: 60_000,
          });
          advanceNonceFloor(state, nonce + 1);
          state.pendingTx = null;
          saveState(stateFile, state);
          const ok = receipt.status === "success";
          logEvent(ok ? "info" : "error", {
            event: "pending_reconciled",
            action,
            raffleId: pending.raffleId,
            txHash: newHash,
            nonce,
            gasUsed: receipt.gasUsed,
            status: receipt.status,
            ...(ok ? {} : { errorCategory: "tx_reverted" }),
          });
          return { clear: true, failed: !ok };
        } catch (waitErr) {
          logEvent("warn", {
            event: "tx_wait_failed",
            action,
            raffleId: pending.raffleId,
            txHash: newHash,
            nonce,
            status: "pending",
            errorCategory: classifyError(waitErr),
          });
          return { clear: false, failed: true };
        }
      } catch (err) {
        logEvent("error", {
          event: "pending_replace_failed",
          action,
          raffleId: pending.raffleId,
          txHash: pending.txHash,
          nonce,
          status: "failed",
          errorCategory: classifyError(err),
        });
        return { clear: false, failed: true };
      }
    }

    return rebroadcastExhaustedRawTx(
      publicClient,
      cfg,
      state,
      stateFile,
      pending,
      atGasCap ? "gas_cap_reached" : "replace_retries_exhausted",
      { isObsolete: false, request }
    );
  }

  try {
    const networkGasPrice = await publicClient.getGasPrice();

    const bumpedFromPrev =
      prevGasPrice > 0n
        ? (prevGasPrice * 115n + 99n) / 100n > prevGasPrice
          ? (prevGasPrice * 115n + 99n) / 100n
          : prevGasPrice + 1n
        : networkGasPrice;
    const desired = bumpedFromPrev > networkGasPrice ? bumpedFromPrev : networkGasPrice;
    const replacementGasPrice = desired <= cap ? desired : cap;

    const estimatedGas = await publicClient.estimateContractGas({
      address: cfg.yellowSlotAddress,
      abi: KEEPER_ABI,
      functionName: action,
      args: [raffleId],
      account: cfg.account.address,
    });
    const gasLimit = (estimatedGas * 120n) / 100n;
    const maxCostWei = gasLimit * replacementGasPrice;

    const balance = await publicClient.getBalance({ address: cfg.account.address });
    if (balance < maxCostWei || balance < cfg.minBalanceWei) {
      logEvent("error", {
        event: "insufficient_balance",
        action,
        raffleId: pending.raffleId,
        nonce,
        balanceBnb: formatEther(balance),
        estimatedCostBnb: formatEther(maxCostWei),
        status: "failed",
        errorCategory: "insufficient_funds",
      });
      return { clear: false, failed: true };
    }

    void walletClient;
    const newHash = await signPersistBroadcast(
      cfg,
      publicClient,
      request,
      { gasPrice: replacementGasPrice, gas: gasLimit, nonce, previousHash: pending.txHash },
      (h, serialized) => {
        state.pendingTx = {
          ...pending,
          kind: "action",
          txHash: h,
          rawTx: serialized,
          nonce,
          gasPriceWei: replacementGasPrice.toString(),
          gasLimit: gasLimit.toString(),
          submittedAt: new Date().toISOString(),
          submittedAtMs: Date.now(),
          retries: retries + 1,
        };
        saveState(stateFile, state);
      },
      () => {
        state.pendingTx = {
          ...pending,
          retries: retries + 1,
        };
        saveState(stateFile, state);
      }
    );

    logEvent("warn", {
      event: "pending_replaced",
      action,
      raffleId: pending.raffleId,
      txHash: newHash,
      nonce,
      retries: retries + 1,
      gasPriceGwei: formatGwei(replacementGasPrice),
      status: "submitted",
    });

    try {
      const receipt = await publicClient.waitForTransactionReceipt({
        hash: newHash,
        timeout: 60_000,
      });
      advanceNonceFloor(state, nonce + 1);
      state.pendingTx = null;
      saveState(stateFile, state);
      const ok = receipt.status === "success";
      logEvent(ok ? "info" : "error", {
        event: "pending_reconciled",
        action,
        raffleId: pending.raffleId,
        txHash: newHash,
        nonce,
        gasUsed: receipt.gasUsed,
        status: receipt.status,
        ...(ok ? {} : { errorCategory: "tx_reverted" }),
      });
      return { clear: true, failed: !ok };
    } catch (waitErr) {
      logEvent("warn", {
        event: "tx_wait_failed",
        action,
        raffleId: pending.raffleId,
        txHash: newHash,
        nonce,
        status: "pending",
        errorCategory: classifyError(waitErr),
      });
      return { clear: false, failed: true };
    }
  } catch (err) {
    logEvent("error", {
      event: "pending_replace_failed",
      action,
      raffleId: pending.raffleId,
      txHash: pending.txHash,
      nonce,
      status: "failed",
      errorCategory: classifyError(err),
    });
    return { clear: false, failed: true };
  }
}

async function reconcilePendingTx(publicClient, rpcClients, walletClient, cfg, state, stateFile) {
  if (!state.pendingTx) return { clear: true, failed: false };
  const pending = state.pendingTx;

  // 1. Check receipt first; distinguish RPC errors from receipt-not-found
  try {
    const receipt = await publicClient.getTransactionReceipt({ hash: pending.txHash });
    logEvent(receipt.status === "success" ? "info" : "error", {
      event: "pending_reconciled",
      action: pending.action,
      raffleId: pending.raffleId,
      txHash: pending.txHash,
      nonce: pending.nonce,
      gasUsed: receipt.gasUsed,
      status: receipt.status,
      ...(receipt.status === "success" ? {} : { errorCategory: "tx_reverted" }),
    });
    if (pending.nonce !== undefined && pending.nonce !== null) {
      advanceNonceFloor(state, Number(pending.nonce) + 1);
    }
    state.pendingTx = null;
    saveState(stateFile, state);
    return { clear: true, failed: receipt.status !== "success" };
  } catch (err) {
    if (!isTxNotFoundError(err)) {
      logEvent("error", {
        event: "pending_rpc_error",
        action: pending.action,
        raffleId: pending.raffleId,
        txHash: pending.txHash,
        nonce: pending.nonce,
        status: "pending",
        errorCategory: classifyError(err),
      });
      return { clear: false, failed: true };
    }
  }

  // 2. Receipt not found; check mempool visibility, distinguishing RPC errors from tx-not-found
  let txInMempool = false;
  try {
    const tx = await publicClient.getTransaction({ hash: pending.txHash });
    txInMempool = Boolean(tx);
  } catch (err) {
    if (!isTxNotFoundError(err)) {
      logEvent("error", {
        event: "pending_rpc_error",
        action: pending.action,
        raffleId: pending.raffleId,
        txHash: pending.txHash,
        nonce: pending.nonce,
        status: "pending",
        errorCategory: classifyError(err),
      });
      return { clear: false, failed: true };
    }
    txInMempool = false;
  }

  // 3. Check confirmed nonce across configured RPCs (any RPC reporting latest > pending.nonce confirms consumption)
  let confirmedNonce = null;
  if (cfg.account) {
    try {
      confirmedNonce = await getMaxConfirmedNonce(publicClient, rpcClients, cfg.account.address);
      if (advanceNonceFloor(state, confirmedNonce)) {
        saveState(stateFile, state);
      }
    } catch (err) {
      logEvent("error", {
        event: "pending_rpc_error",
        action: pending.action,
        raffleId: pending.raffleId,
        txHash: pending.txHash,
        nonce: pending.nonce,
        status: "pending",
        errorCategory: classifyError(err),
      });
      return { clear: false, failed: true };
    }
  }

  const submittedAtMs = Number(pending.submittedAtMs || Date.parse(pending.submittedAt) || 0);
  const ageMs = submittedAtMs > 0 ? Date.now() - submittedAtMs : PENDING_STALE_MS + 1;
  const isStale = ageMs >= PENDING_STALE_MS;
  const hasNonce = pending.nonce !== undefined && pending.nonce !== null;
  const nonceConsumed = hasNonce && confirmedNonce !== null && confirmedNonce > Number(pending.nonce);

  // Confirmed nonce > pending.nonce proves this nonce is permanently consumed on-chain
  if (nonceConsumed) {
    logEvent("warn", {
      event: "pending_nonce_consumed",
      action: pending.action,
      raffleId: pending.raffleId,
      txHash: pending.txHash,
      nonce: pending.nonce,
      confirmedNonce,
      status: "cleared",
    });
    advanceNonceFloor(state, Math.max(confirmedNonce, Number(pending.nonce) + 1));
    state.pendingTx = null;
    saveState(stateFile, state);
    return { clear: true, failed: false };
  }

  // Fresh tx still in mempool: wait without broadcasting new txs
  if (txInMempool && !isStale) {
    logEvent("warn", {
      event: "pending_still_in_mempool",
      action: pending.action,
      raffleId: pending.raffleId,
      txHash: pending.txHash,
      nonce: pending.nonce,
      status: "pending",
    });
    return { clear: false, failed: false };
  }

  // Nonce not consumed and tx is either stale (>10 min) or dropped from mempool:
  // cancel obsolete actions at the same nonce or replace/resubmit at the same nonce.
  return replacePendingTx(publicClient, walletClient, cfg, state, stateFile, pending, txInMempool);
}

async function readRaffleBatch(publicClient, contract, ids, blockNumber) {
  if (ids.length === 0) return [];
  const callsPerRaffle = 6;
  const contracts = [];
  for (const id of ids) {
    contracts.push(
      { address: contract, abi: KEEPER_ABI, functionName: "getRaffle", args: [id] },
      { address: contract, abi: KEEPER_ABI, functionName: "revealDeadlineBlock", args: [id] },
      { address: contract, abi: KEEPER_ABI, functionName: "canDraw", args: [id] },
      { address: contract, abi: KEEPER_ABI, functionName: "canRefundEmpty", args: [id] },
      { address: contract, abi: KEEPER_ABI, functionName: "canCommit", args: [id] },
      { address: contract, abi: KEEPER_ABI, functionName: "canVoid", args: [id] }
    );
  }

  try {
    const res = await publicClient.multicall({
      blockNumber,
      allowFailure: false,
      contracts,
    });
    const out = [];
    for (let i = 0; i < ids.length; i += 1) {
      const base = i * callsPerRaffle;
      out.push({
        id: ids[i],
        raffle: res[base],
        deadlineBlock: BigInt(res[base + 1]),
        canDraw: Boolean(res[base + 2]),
        canRefundEmpty: Boolean(res[base + 3]),
        canCommit: Boolean(res[base + 4]),
        canVoid: Boolean(res[base + 5]),
      });
    }
    return out;
  } catch {
    // Sequential pinned fallback when multicall is unavailable
    const out = [];
    for (const id of ids) {
      const [raffle, deadlineBlock, canDraw, canRefundEmpty, canCommit, canVoid] =
        await Promise.all([
          publicClient.readContract({ address: contract, abi: KEEPER_ABI, functionName: "getRaffle", args: [id], blockNumber }),
          publicClient.readContract({ address: contract, abi: KEEPER_ABI, functionName: "revealDeadlineBlock", args: [id], blockNumber }),
          publicClient.readContract({ address: contract, abi: KEEPER_ABI, functionName: "canDraw", args: [id], blockNumber }),
          publicClient.readContract({ address: contract, abi: KEEPER_ABI, functionName: "canRefundEmpty", args: [id], blockNumber }),
          publicClient.readContract({ address: contract, abi: KEEPER_ABI, functionName: "canCommit", args: [id], blockNumber }),
          publicClient.readContract({ address: contract, abi: KEEPER_ABI, functionName: "canVoid", args: [id], blockNumber }),
        ]);
      out.push({
        id,
        raffle,
        deadlineBlock: BigInt(deadlineBlock),
        canDraw: Boolean(canDraw),
        canRefundEmpty: Boolean(canRefundEmpty),
        canCommit: Boolean(canCommit),
        canVoid: Boolean(canVoid),
      });
    }
    return out;
  }
}

async function executeAction(
  publicClient,
  walletClient,
  cfg,
  state,
  stateFile,
  raffleId,
  action,
  deadlineBlock,
  currentBlock
) {
  const accountAddr = cfg.account ? cfg.account.address : undefined;

  const { request, result } = await publicClient.simulateContract({
    address: cfg.yellowSlotAddress,
    abi: KEEPER_ABI,
    functionName: action,
    args: [raffleId],
    account: accountAddr,
  });

  if (cfg.dryRun) {
    logEvent("info", {
      event: "dry_run",
      action,
      raffleId,
      status: "simulated",
    });
    return { ok: true, result, unresolved: false };
  }

  // Fresh legacy gasPrice check with deadline escalation
  const networkGasPrice = await publicClient.getGasPrice();
  const blocksToDeadline =
    action === "draw" && deadlineBlock > 0n && deadlineBlock >= currentBlock
      ? deadlineBlock - currentBlock
      : null;
  const nearDeadline =
    blocksToDeadline !== null && blocksToDeadline <= cfg.deadlineEscalateBlocks;

  let chosenGasPrice = networkGasPrice;
  if (networkGasPrice > cfg.maxGasPriceWei) {
    if (nearDeadline) {
      const escalatedCap = cfg.maxGasPriceWei * 2n;
      chosenGasPrice = networkGasPrice <= escalatedCap ? networkGasPrice : escalatedCap;
      logEvent("warn", {
        event: "gas_price_escalated",
        action,
        raffleId,
        gasPriceGwei: formatGwei(chosenGasPrice),
        blocksToDeadline,
        status: "escalated",
      });
    } else {
      logEvent("warn", {
        event: "gas_price_skipped",
        action,
        raffleId,
        gasPriceGwei: formatGwei(networkGasPrice),
        capGwei: cfg.maxGasPriceGwei,
        status: "skipped_gas_cap",
      });
      return { ok: false, skipped: true, unresolved: false };
    }
  }

  const estimatedGas = await publicClient.estimateContractGas({
    address: cfg.yellowSlotAddress,
    abi: KEEPER_ABI,
    functionName: action,
    args: [raffleId],
    account: accountAddr,
  });
  const gasLimit = (estimatedGas * 120n) / 100n;
  const maxCostWei = gasLimit * chosenGasPrice;

  const balance = await publicClient.getBalance({ address: cfg.account.address });
  if (balance < maxCostWei || balance < cfg.minBalanceWei) {
    logEvent("error", {
      event: "insufficient_balance",
      action,
      raffleId,
      balanceBnb: formatEther(balance),
      estimatedCostBnb: formatEther(maxCostWei),
      status: "failed",
      errorCategory: "insufficient_funds",
    });
    return { ok: false, unresolved: false };
  }

  const pendingCount = Number(
    await publicClient.getTransactionCount({
      address: cfg.account.address,
      blockTag: "pending",
    })
  );
  // Ask every configured RPC for its confirmed count so a lagging first RPC can never hand us a consumed nonce.
  const confirmedMax = await maxConfirmedNonceAcrossRpcs(cfg);
  if (confirmedMax !== null && (!Number.isInteger(state.nonceFloor) || confirmedMax > state.nonceFloor)) {
    state.nonceFloor = confirmedMax;
    saveState(stateFile, state);
  }
  const floor = Number.isInteger(state.nonceFloor) && state.nonceFloor >= 0 ? state.nonceFloor : 0;
  const nonce = Math.max(pendingCount, floor);

  // Persist pending tx hash + nonce + gasPrice BEFORE broadcasting so crashes/timeouts reconcile cleanly
  void walletClient;
  const hash = await signPersistBroadcast(
    cfg,
    publicClient,
    request,
    { gasPrice: chosenGasPrice, gas: gasLimit, nonce },
    (h, serialized) => {
      state.pendingTx = {
        kind: "action",
        txHash: h,
        rawTx: serialized,
        nonce,
        raffleId: raffleId.toString(),
        action,
        gasPriceWei: chosenGasPrice.toString(),
        gasLimit: gasLimit.toString(),
        submittedAt: new Date().toISOString(),
        submittedAtMs: Date.now(),
        retries: 0,
        resubmitRetries: 0,
        cancelRetries: 0,
      };
      saveState(stateFile, state);
    },
    () => {
      state.pendingTx = null;
      saveState(stateFile, state);
    }
  );

  let receipt;
  try {
    receipt = await publicClient.waitForTransactionReceipt({
      hash,
      timeout: 60_000,
    });
  } catch (waitErr) {
    // Leave state.pendingTx persisted and halt further broadcasts in this run
    logEvent("warn", {
      event: "tx_wait_failed",
      action,
      raffleId,
      txHash: hash,
      status: "pending",
      errorCategory: classifyError(waitErr),
    });
    return { ok: false, unresolved: true };
  }

  advanceNonceFloor(state, nonce + 1);
  state.pendingTx = null;
  saveState(stateFile, state);

  const ok = receipt.status === "success";
  logEvent(ok ? "info" : "error", {
    event: "tx_confirmed",
    action,
    raffleId,
    txHash: hash,
    gasUsed: receipt.gasUsed,
    status: receipt.status,
    ...(ok ? {} : { errorCategory: "tx_reverted" }),
  });

  return { ok, result, receipt, unresolved: false };
}

async function extractCommittedTargetBlock(publicClient, cfg, raffleId, receipt) {
  if (receipt && Array.isArray(receipt.logs)) {
    try {
      const parsed = parseEventLogs({
        abi: KEEPER_ABI,
        eventName: "DrawCommitted",
        logs: receipt.logs,
      });
      const match = parsed.find(
        (log) =>
          log.address &&
          log.address.toLowerCase() === cfg.yellowSlotAddress.toLowerCase() &&
          log.args &&
          BigInt(log.args.id) === raffleId
      );
      if (match && match.args.targetBlock !== undefined) {
        return BigInt(match.args.targetBlock);
      }
    } catch {
      // Fall through to getRaffle read
    }
  }

  // Fallback: read confirmed raffle state after mining
  const raffle = await publicClient.readContract({
    address: cfg.yellowSlotAddress,
    abi: KEEPER_ABI,
    functionName: "getRaffle",
    args: [raffleId],
    ...(receipt && receipt.blockNumber ? { blockNumber: receipt.blockNumber } : {}),
  });
  return BigInt(raffle.targetBlock || 0);
}

async function waitForTargetAndDraw(
  publicClient,
  walletClient,
  cfg,
  state,
  stateFile,
  raffleId,
  targetBlock
) {
  if (!targetBlock || targetBlock <= 0n) {
    return { ok: true, drawn: false, terminal: false, unresolved: false };
  }

  const readyBlock = BigInt(targetBlock) + FINALITY_OFFSET_BLOCKS;
  const nowBlock = await publicClient.getBlockNumber();
  const blocksToWait = readyBlock > nowBlock ? readyBlock - nowBlock : 0n;
  const estWaitSec = Number(blocksToWait) * BSC_BLOCK_TIME_SEC;

  if (estWaitSec > POST_COMMIT_FOLLOWUP_MAX_SEC) {
    return { ok: true, drawn: false, terminal: false, unresolved: false };
  }

  const deadlineMs = Date.now() + POST_COMMIT_FOLLOWUP_MAX_SEC * 1000;
  while (Date.now() < deadlineMs) {
    const head = await publicClient.getBlockNumber();
    const [raffle, canDrawNow, deadlineBlock] = await Promise.all([
      publicClient.readContract({
        address: cfg.yellowSlotAddress,
        abi: KEEPER_ABI,
        functionName: "getRaffle",
        args: [raffleId],
        blockNumber: head,
      }),
      publicClient.readContract({
        address: cfg.yellowSlotAddress,
        abi: KEEPER_ABI,
        functionName: "canDraw",
        args: [raffleId],
        blockNumber: head,
      }),
      publicClient.readContract({
        address: cfg.yellowSlotAddress,
        abi: KEEPER_ABI,
        functionName: "revealDeadlineBlock",
        args: [raffleId],
        blockNumber: head,
      }),
    ]);

    const stateCode = Number(raffle.state);
    if (isTerminalState(stateCode)) {
      return { ok: true, drawn: stateCode === 3, terminal: true, unresolved: false };
    }

    const deadlineBig = BigInt(deadlineBlock);
    if (deadlineBig > 0n && head > deadlineBig) {
      return { ok: true, drawn: false, terminal: false, unresolved: false };
    }

    if (head >= readyBlock && canDrawNow) {
      const res = await executeAction(
        publicClient,
        walletClient,
        cfg,
        state,
        stateFile,
        raffleId,
        "draw",
        deadlineBig,
        head
      );
      return {
        ok: res.ok,
        drawn: res.ok,
        terminal: res.ok,
        unresolved: Boolean(res.unresolved),
      };
    }

    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 0) break;
    await new Promise((r) => setTimeout(r, Math.min(2_000, remainingMs)));
  }

  return { ok: true, drawn: false, terminal: false, unresolved: false };
}

async function validateStartup(publicClient, cfg) {
  const rpcChainId = await publicClient.getChainId();
  if (rpcChainId !== cfg.chainId) {
    throw new Error("chain_id_mismatch");
  }
  const code = await publicClient.getBytecode({ address: cfg.yellowSlotAddress });
  if (!code || code === "0x") {
    throw new Error("contract_no_code");
  }

  // Verify the target exposes block-draw YellowSlot views (rejects legacy VRF deployments)
  const [revealWindow, count, canDrawZero] = await Promise.all([
    publicClient.readContract({
      address: cfg.yellowSlotAddress,
      abi: KEEPER_ABI,
      functionName: "revealWindowBlocks",
    }),
    publicClient.readContract({
      address: cfg.yellowSlotAddress,
      abi: KEEPER_ABI,
      functionName: "raffleCount",
    }),
    publicClient.readContract({
      address: cfg.yellowSlotAddress,
      abi: KEEPER_ABI,
      functionName: "canDraw",
      args: [0n],
    }),
  ]);

  if (
    typeof revealWindow !== "bigint" ||
    revealWindow <= 0n ||
    typeof count !== "bigint" ||
    typeof canDrawZero !== "boolean"
  ) {
    throw new Error("contract_abi_mismatch");
  }
}

async function pingHealthcheck(url) {
  if (!url) return;
  try {
    const response = await fetch(url, { method: "GET", signal: AbortSignal.timeout(10_000) });
    if (response.ok) {
      logEvent("info", { event: "healthcheck_ok", status: "ok", httpStatus: response.status });
    } else {
      logEvent("warn", {
        event: "healthcheck_failed",
        status: "warn",
        httpStatus: response.status,
        errorCategory: "http_error",
      });
    }
  } catch (err) {
    logEvent("warn", {
      event: "healthcheck_failed",
      status: "warn",
      errorCategory: classifyError(err),
    });
  }
}

async function runOnce(publicClient, rpcClients, walletClient, cfg) {
  const { stateFile } = getStatePaths(cfg);
  let hadFailure = false;

  const state = loadState(stateFile);
  const pendingRes = await reconcilePendingTx(
    publicClient,
    rpcClients,
    walletClient,
    cfg,
    state,
    stateFile
  );
  if (pendingRes.failed) hadFailure = true;
  const sendsBlockedByPending = !pendingRes.clear || Boolean(state.pendingTx);

  const blockNumber = await publicClient.getBlockNumber();
  const count = await publicClient.readContract({
    address: cfg.yellowSlotAddress,
    abi: KEEPER_ABI,
    functionName: "raffleCount",
    blockNumber,
  });

  const terminalSet = new Set(state.terminalIds);
  const activeIds = [];
  for (let id = BigInt(Math.max(1, state.lowestNonTerminalId)); id <= count; id += 1n) {
    if (!terminalSet.has(Number(id))) {
      activeIds.push(id);
    }
  }

  const snapshots = await readRaffleBatch(
    publicClient,
    cfg.yellowSlotAddress,
    activeIds,
    blockNumber
  );

  // First pass: mark terminal raffles and collect eligible actions across all raffles
  let stateDirty = false;
  const plannedActions = [];
  for (const snap of snapshots) {
    const stateCode = Number(snap.raffle.state);
    if (isTerminalState(stateCode)) {
      markTerminal(state, Number(snap.id));
      stateDirty = true;
      continue;
    }

    const action = snap.canDraw
      ? "draw"
      : snap.canRefundEmpty
      ? "refundEmpty"
      : snap.canCommit
      ? "closeAndCommit"
      : snap.canVoid
      ? "voidRaffle"
      : null;

    if (action) {
      plannedActions.push({ snap, action, priority: ACTION_PRIORITY[action] });
    }
  }
  if (stateDirty) {
    saveState(stateFile, state);
  }

  // Global draw priority across all raffles: all draws first (soonest deadline first), then refunds, commits, voids
  plannedActions.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.action === "draw" && a.snap.deadlineBlock !== b.snap.deadlineBlock) {
      return a.snap.deadlineBlock < b.snap.deadlineBlock ? -1 : 1;
    }
    return a.snap.id < b.snap.id ? -1 : a.snap.id > b.snap.id ? 1 : 0;
  });

  if (sendsBlockedByPending) {
    // Keep reads/logging running, skip sending new txs until the unresolved nonce clears,
    // and log one clear error event per run.
    logEvent("error", {
      event: "pending_tx_blocking_sends",
      kind: state.pendingTx?.kind ?? "action",
      action: state.pendingTx?.action ?? "unknown",
      raffleId: state.pendingTx?.raffleId ?? null,
      txHash: state.pendingTx?.txHash ?? null,
      nonce: state.pendingTx?.nonce ?? null,
      blockNumber,
      activeChecked: activeIds.length,
      skippedActions: plannedActions.length,
      status: "blocked",
      errorCategory: pendingRes.errorCategory || "unresolved_pending_nonce",
      ...(pendingRes.rebroadcastAttempted
        ? {
            rebroadcastAttempted: true,
            rebroadcastOk: Boolean(pendingRes.rebroadcastOk),
          }
        : {}),
    });
    return { ok: false };
  }

  let actionsAttempted = 0;

  for (const item of plannedActions) {
    if (state.pendingTx) {
      // Never broadcast a new tx while any send is unresolved
      hadFailure = true;
      break;
    }

    const { snap, action } = item;
    actionsAttempted += 1;
    try {
      const res = await executeAction(
        publicClient,
        walletClient,
        cfg,
        state,
        stateFile,
        snap.id,
        action,
        snap.deadlineBlock,
        blockNumber
      );
      if (res.unresolved || state.pendingTx) {
        hadFailure = true;
        break;
      }
      if (!res.ok) {
        hadFailure = true;
        continue;
      }
      if (!cfg.dryRun && (action === "draw" || action === "refundEmpty" || action === "voidRaffle")) {
        markTerminal(state, Number(snap.id));
        saveState(stateFile, state);
      }
      if (!cfg.dryRun && action === "closeAndCommit") {
        const minedTargetBlock = await extractCommittedTargetBlock(
          publicClient,
          cfg,
          snap.id,
          res.receipt
        );
        const follow = await waitForTargetAndDraw(
          publicClient,
          walletClient,
          cfg,
          state,
          stateFile,
          snap.id,
          minedTargetBlock
        );
        if (follow.unresolved || state.pendingTx) {
          hadFailure = true;
          break;
        }
        if (!follow.ok) {
          hadFailure = true;
        } else if (follow.terminal) {
          markTerminal(state, Number(snap.id));
          saveState(stateFile, state);
        }
      }
    } catch (err) {
      hadFailure = true;
      logEvent("error", {
        event: "action_failed",
        action,
        raffleId: snap.id,
        status: "failed",
        errorCategory: classifyError(err),
      });
      if (state.pendingTx) {
        break;
      }
    }
  }

  if (actionsAttempted === 0) {
    logEvent("info", {
      event: "idle",
      chainId: cfg.chainId,
      blockNumber,
      raffles: count,
      activeChecked: activeIds.length,
      status: "ok",
    });
  }

  if (!hadFailure && !cfg.dryRun) {
    await pingHealthcheck(cfg.healthcheckUrl);
  }

  return { ok: !hadFailure };
}

async function main() {
  const { loopSeconds } = parseArgs(process.argv);
  const cfg = loadConfig();
  const { lockFile } = getStatePaths(cfg);

  // Acquire process-lifetime lock before startup RPC checks / runs
  try {
    acquireProcessLock(lockFile);
  } catch (err) {
    if (err && err.message === "lock_held") {
      logEvent("info", {
        event: "skipped_lock_held",
        chainId: cfg.chainId,
        status: "skipped",
      });
      return;
    }
    throw err;
  }

  // RPC_URL may list several endpoints (comma-separated); viem fallback rotates on errors/timeouts.
  // Broadcasting the same signed tx to a second node is harmless (same hash).
  const rpcList = cfg.rpcUrl.split(",").map((u) => u.trim()).filter(Boolean);
  const transport =
    rpcList.length > 1
      ? fallback(rpcList.map((u) => http(u, { timeout: 10_000, retryCount: 1 })), { rank: false, retryCount: 1 })
      : http(rpcList[0], { timeout: 15_000, retryCount: 2 });
  const publicClient = createPublicClient({ chain: cfg.chain, transport });
  const rpcClients = rpcList.map((u) =>
    createPublicClient({ chain: cfg.chain, transport: http(u, { timeout: 10_000, retryCount: 0 }) })
  );
  const walletClient = cfg.account
    ? createWalletClient({ account: cfg.account, chain: cfg.chain, transport })
    : null;

  await validateStartup(publicClient, cfg);

  if (loopSeconds === null) {
    try {
      const res = await runOnce(publicClient, rpcClients, walletClient, cfg);
      if (!res.ok) process.exitCode = 1;
    } catch (err) {
      logEvent("error", {
        event: "run_failed",
        status: "failed",
        errorCategory: err && err.message === "lock_held" ? "lock_held" : classifyError(err),
      });
      process.exitCode = 1;
    } finally {
      releaseActiveLock();
    }
    return;
  }

  logEvent("info", {
    event: "start",
    chainId: cfg.chainId,
    contract: cfg.yellowSlotAddress,
    loopSeconds,
    dryRun: cfg.dryRun,
    status: "running",
  });

  while (true) {
    try {
      await runOnce(publicClient, rpcClients, walletClient, cfg);
    } catch (err) {
      logEvent("error", {
        event: "run_failed",
        status: "failed",
        errorCategory: err && err.message === "lock_held" ? "lock_held" : classifyError(err),
      });
    }
    await new Promise((resolve) => setTimeout(resolve, loopSeconds * 1000));
  }
}

main().catch((err) => {
  releaseActiveLock();
  if (err && err.message === "lock_held") {
    logEvent("info", {
      event: "skipped_lock_held",
      status: "skipped",
    });
    process.exit(0);
  }
  logEvent("error", {
    event: "fatal",
    status: "failed",
    errorCategory: classifyError(err),
    detail: redactString(err instanceof Error ? err.name : "fatal"),
  });
  process.exit(1);
});
