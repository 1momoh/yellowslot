import { custom, type Transport } from "viem";

/**
 * Rotating JSON-RPC over a list of free public endpoints.
 * - Tries endpoints in order starting from a random healthy one, with a short per-request timeout.
 * - Rotates on network errors, timeouts, HTTP 429/5xx/non-200, and provider-side refusals
 *   (rate limit, "limit exceeded", block-range caps, method not supported, API key required).
 * - Contract reverts (JSON-RPC code 3 / "execution reverted") are returned immediately, never rotated.
 * - An endpoint that fails is cooled down for COOLDOWN_MS (per isolate / browser tab).
 */

const COOLDOWN_MS = 60_000;
const cooldownUntil = new Map<string, number>();

export class RpcCallError extends Error {
  code?: number;
  data?: unknown;
  constructor(message: string, code?: number, data?: unknown) {
    super(message);
    this.name = "RpcCallError";
    this.code = code;
    this.data = data;
  }
}

function isRevert(err: { code?: number; message?: string }): boolean {
  const msg = String(err.message ?? "").toLowerCase();
  return err.code === 3 || msg.includes("execution reverted");
}

function orderedEndpoints(urls: readonly string[], shuffle: boolean): string[] {
  const now = Date.now();
  const healthy = urls.filter((u) => (cooldownUntil.get(u) ?? 0) <= now);
  const cooling = urls.filter((u) => (cooldownUntil.get(u) ?? 0) > now);
  let list = healthy;
  if (shuffle && healthy.length > 1) {
    // Rotate the start among the first (preferred) few healthy endpoints to spread load.
    const span = Math.min(3, healthy.length);
    const k = Math.floor(Math.random() * span);
    list = [...healthy.slice(k), ...healthy.slice(0, k)];
  }
  return [...list, ...cooling];
}

let idCounter = 1;

/** Shared per-invocation fetch budget (Cloudflare counts every outbound fetch as a subrequest). */
export interface FetchBudget {
  left: number;
}

export async function rpcCall(
  urls: readonly string[],
  method: string,
  params: unknown,
  opts: { timeoutMs?: number; shuffle?: boolean; maxAttempts?: number; budget?: FetchBudget } = {}
): Promise<unknown> {
  const timeoutMs = opts.timeoutMs ?? 7_000;
  const order = orderedEndpoints(urls, opts.shuffle ?? true);
  const maxAttempts = Math.min(order.length, opts.maxAttempts ?? order.length);
  let lastErr: unknown = new RpcCallError("No RPC endpoints configured");
  for (let i = 0; i < maxAttempts; i++) {
    const url = order[i];
    if (opts.budget) {
      if (opts.budget.left <= 0) throw new RpcCallError("RPC fetch budget exhausted");
      opts.budget.left -= 1;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: idCounter++, method, params: params ?? [] }),
        signal: controller.signal,
      });
      type RpcBody = { result?: unknown; error?: { code?: number; message?: string; data?: unknown } };
      let body: RpcBody | null;
      try {
        body = (await res.json()) as RpcBody;
      } catch {
        body = null;
      }
      // Inspect JSON-RPC errors first: a revert must pass through even on a non-2xx status.
      if (body && body.error) {
        if (isRevert(body.error)) {
          // Normalise to code 3 so viem decodes the revert data as a contract error.
          throw new RpcCallError(body.error.message ?? "execution reverted", 3, body.error.data);
        }
        lastErr = new RpcCallError(body.error.message ?? "RPC error", body.error.code, body.error.data);
        cooldownUntil.set(url, Date.now() + COOLDOWN_MS);
        continue;
      }
      if (!res.ok) {
        lastErr = new RpcCallError(`HTTP ${res.status} from RPC`, res.status);
        cooldownUntil.set(url, Date.now() + COOLDOWN_MS);
        continue;
      }
      if (!body || !("result" in body)) {
        lastErr = new RpcCallError("Malformed RPC response");
        cooldownUntil.set(url, Date.now() + COOLDOWN_MS);
        continue;
      }
      return body.result;
    } catch (err) {
      if (err instanceof RpcCallError && (err.code === 3 || String(err.message).includes("budget"))) throw err;
      lastErr = err;
      cooldownUntil.set(url, Date.now() + COOLDOWN_MS);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

export function isBudgetExhaustedError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const msg = String((err as { message?: string }).message ?? "").toLowerCase();
  return msg.includes("budget exhausted");
}

/** viem transport backed by rpcCall (viem's own retries disabled; rotation handles failover). */
export function rotatingTransport(
  urls: readonly string[],
  opts: { timeoutMs?: number; shuffle?: boolean; maxAttempts?: number; budget?: FetchBudget } = {}
): Transport {
  return custom(
    {
      async request({ method, params }) {
        return rpcCall(urls, method, params, opts);
      },
    },
    { retryCount: 0 }
  );
}
