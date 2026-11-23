import { keccak256, type Hex } from "viem";
import { MAX_DRAW_BOUNTY_WEI, MIN_DRAW_BOUNTY_WEI } from "./config";

export interface RaffleTermsDoc {
  chainId: string;
  description: string;
  drawBounty: string;
  endTime: string;
  maxEntrants: string;
  prizeAmount: string;
  prizeToken: string;
  schema: "ys-terms/1";
  winnerMethod: "future-blockhash-v1";
}

export interface SlotTermsDoc {
  chainId: string;
  description: string;
  endTime: string;
  maxSlots: string;
  payToken: string;
  price: string;
  schema: "ys-terms/1";
}

export type TermsDoc = RaffleTermsDoc | SlotTermsDoc;

export type ExpectedTermsFields =
  | {
      kind: "raffle";
      chainId: number;
      drawBounty: bigint;
      endTime: number;
      maxEntrants: number;
      prizeAmount: bigint;
      prizeToken: string;
    }
  | {
      kind: "slot";
      chainId: number;
      endTime: number;
      maxSlots: number;
      payToken: string;
      price: bigint;
    };

/**
 * RFC 8785-style canonical JSON serialization:
 * keys sorted lexicographically by UTF-16 code units, no extra whitespace,
 * addresses lowercased, numbers represented as decimal strings.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries = keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(obj[k])}`);
  return `{${entries.join(",")}}`;
}

export function buildRaffleTerms(input: {
  chainId: number;
  description: string;
  drawBountyWei: bigint;
  endTime: number;
  maxEntrants: number;
  prizeAmountWei: bigint;
  prizeToken: string;
}): { doc: RaffleTermsDoc; canonical: string; hash: Hex } {
  const doc: RaffleTermsDoc = {
    chainId: String(input.chainId),
    description: input.description.trim(),
    drawBounty: input.drawBountyWei.toString(),
    endTime: String(input.endTime),
    maxEntrants: String(input.maxEntrants),
    prizeAmount: input.prizeAmountWei.toString(),
    prizeToken: input.prizeToken.toLowerCase(),
    schema: "ys-terms/1",
    winnerMethod: "future-blockhash-v1",
  };
  const canonical = canonicalizeJson(doc);
  const hash = hashTermsString(canonical);
  return { doc, canonical, hash };
}

export function buildSlotTerms(input: {
  chainId: number;
  description: string;
  endTime: number;
  maxSlots: number;
  payToken: string;
  priceWei: bigint;
}): { doc: SlotTermsDoc; canonical: string; hash: Hex } {
  const doc: SlotTermsDoc = {
    chainId: String(input.chainId),
    description: input.description.trim(),
    endTime: String(input.endTime),
    maxSlots: String(input.maxSlots),
    payToken: input.payToken.toLowerCase(),
    price: input.priceWei.toString(),
    schema: "ys-terms/1",
  };
  const canonical = canonicalizeJson(doc);
  const hash = hashTermsString(canonical);
  return { doc, canonical, hash };
}

export function hashTermsBytes(bytes: Uint8Array): Hex {
  return keccak256(bytes);
}

export function hashTermsString(canonical: string): Hex {
  const encoder = new TextEncoder();
  return keccak256(encoder.encode(canonical));
}

export async function publishTerms(doc: TermsDoc): Promise<{ termsHash: Hex; url: string }> {
  const canonical = canonicalizeJson(doc);
  const localHash = hashTermsString(canonical).toLowerCase() as Hex;
  const res = await fetch("/api/terms", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: canonical,
  });
  let body: { termsHash?: string; url?: string; error?: string } | null = null;
  try {
    body = (await res.json()) as { termsHash?: string; url?: string; error?: string };
  } catch {
    body = null;
  }
  if (!res.ok || !body?.termsHash || !body?.url) {
    throw new Error(body?.error || `Couldn't save rules (HTTP ${res.status}).`);
  }
  if (body.termsHash.toLowerCase() !== localHash) {
    throw new Error("Published rules hash did not match the form contents. Please try again.");
  }
  return {
    termsHash: localHash,
    url: body.url,
  };
}

export interface TermsVerificationResult {
  status: "verified" | "fields-differ" | "mismatch" | "missing" | "error";
  doc?: TermsDoc;
  raw?: string;
  computedHash?: Hex;
  url: string;
  diffFields?: string[];
  errorDetail?: string;
}

interface CachedTermsPayload {
  raw: string;
  computedHash: Hex;
  parsed: Record<string, unknown> | null;
  utf8Valid: boolean;
}

const rawTermsCache = new Map<string, CachedTermsPayload>();
const inflightTermsFetches = new Map<string, Promise<CachedTermsPayload | { status: "missing" | "error"; errorDetail?: string }>>();

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function validateTermsDocument(
  parsed: Record<string, unknown> | null,
  expected?: ExpectedTermsFields
): { ok: boolean; doc?: TermsDoc; diffFields: string[] } {
  const diffs: string[] = [];
  if (!parsed) {
    return { ok: false, diffFields: ["json"] };
  }

  if (parsed.schema !== "ys-terms/1") {
    diffs.push("schema");
  }
  if (typeof parsed.description !== "string") {
    diffs.push("description");
  }
  if (typeof parsed.chainId !== "string") {
    diffs.push("chainId");
  }
  if (typeof parsed.endTime !== "string") {
    diffs.push("endTime");
  }

  if (expected) {
    if (parsed.chainId !== String(expected.chainId)) {
      if (!diffs.includes("chainId")) diffs.push("chainId");
    }
    if (parsed.endTime !== String(expected.endTime)) {
      if (!diffs.includes("endTime")) diffs.push("endTime");
    }

    if (expected.kind === "raffle") {
      if (parsed.winnerMethod !== "future-blockhash-v1") diffs.push("winnerMethod");
      if (parsed.drawBounty !== expected.drawBounty.toString()) diffs.push("drawBounty");
      if (parsed.maxEntrants !== String(expected.maxEntrants)) diffs.push("maxEntrants");
      if (parsed.prizeAmount !== expected.prizeAmount.toString()) diffs.push("prizeAmount");
      if (
        typeof parsed.prizeToken !== "string" ||
        parsed.prizeToken.toLowerCase() !== expected.prizeToken.toLowerCase()
      ) {
        diffs.push("prizeToken");
      }
    } else {
      if (parsed.maxSlots !== String(expected.maxSlots)) diffs.push("maxSlots");
      if (parsed.price !== expected.price.toString()) diffs.push("price");
      if (
        typeof parsed.payToken !== "string" ||
        parsed.payToken.toLowerCase() !== expected.payToken.toLowerCase()
      ) {
        diffs.push("payToken");
      }
    }
  } else {
    // Generic schema scalar check when no expected drop fields are supplied
    const drawBountyValid =
      typeof parsed.drawBounty === "string" &&
      /^(0|[1-9]\d*)$/.test(parsed.drawBounty) &&
      BigInt(parsed.drawBounty) >= MIN_DRAW_BOUNTY_WEI &&
      BigInt(parsed.drawBounty) <= MAX_DRAW_BOUNTY_WEI;
    const isRaffleShape =
      typeof parsed.maxEntrants === "string" &&
      typeof parsed.prizeAmount === "string" &&
      typeof parsed.prizeToken === "string" &&
      drawBountyValid &&
      parsed.winnerMethod === "future-blockhash-v1";
    const isSlotShape =
      typeof parsed.maxSlots === "string" &&
      typeof parsed.price === "string" &&
      typeof parsed.payToken === "string";
    if (!isRaffleShape && !isSlotShape) {
      diffs.push("fields");
    }
  }

  if (diffs.length > 0) {
    return { ok: false, diffFields: diffs };
  }

  return { ok: true, doc: parsed as unknown as TermsDoc, diffFields: [] };
}

function evaluatePayload(
  normalizedHash: Hex,
  url: string,
  payload: CachedTermsPayload,
  expected?: ExpectedTermsFields
): TermsVerificationResult {
  if (payload.computedHash.toLowerCase() !== normalizedHash) {
    return {
      status: "mismatch",
      raw: payload.raw,
      computedHash: payload.computedHash,
      url,
    };
  }

  if (!payload.utf8Valid || !payload.parsed) {
    return {
      status: "fields-differ",
      raw: payload.raw,
      computedHash: payload.computedHash,
      url,
      diffFields: ["invalid UTF-8 or JSON"],
    };
  }

  const validated = validateTermsDocument(payload.parsed, expected);
  if (!validated.ok) {
    return {
      status: "fields-differ",
      raw: payload.raw,
      computedHash: payload.computedHash,
      url,
      diffFields: validated.diffFields,
    };
  }

  return {
    status: "verified",
    doc: validated.doc,
    raw: payload.raw,
    computedHash: payload.computedHash,
    url,
  };
}

export async function fetchAndVerifyTerms(
  termsHash: Hex,
  expected?: ExpectedTermsFields,
  options?: { bypassCache?: boolean }
): Promise<TermsVerificationResult> {
  const normalized = termsHash.toLowerCase() as Hex;
  const url = `/terms/${normalized}.json`;

  if (!options?.bypassCache) {
    const cached = rawTermsCache.get(normalized);
    if (cached) {
      return evaluatePayload(normalized, url, cached, expected);
    }
  }

  let promise = !options?.bypassCache ? inflightTermsFetches.get(normalized) : undefined;
  if (!promise) {
    promise = (async () => {
      try {
        const res = await fetch(url, { cache: "no-store" });
        if (res.status === 404) {
          return { status: "missing" as const };
        }
        if (!res.ok) {
          return { status: "error" as const, errorDetail: `HTTP ${res.status}` };
        }
        const buf = await res.arrayBuffer();
        const bytes = new Uint8Array(buf);
        const computedHash = hashTermsBytes(bytes);
        let raw = "";
        let utf8Valid = true;
        try {
          raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
        } catch {
          utf8Valid = false;
          raw = new TextDecoder("utf-8").decode(bytes);
        }
        let parsed: Record<string, unknown> | null = null;
        if (utf8Valid) {
          try {
            const p = JSON.parse(raw);
            if (isPlainObject(p)) {
              parsed = p;
            }
          } catch {
            parsed = null;
          }
        }
        const payload: CachedTermsPayload = { raw, computedHash, parsed, utf8Valid };
        if (computedHash.toLowerCase() === normalized) {
          rawTermsCache.set(normalized, payload);
        }
        return payload;
      } catch (err) {
        return {
          status: "error" as const,
          errorDetail: err instanceof Error ? err.message : "Network error",
        };
      } finally {
        inflightTermsFetches.delete(normalized);
      }
    })();
    if (!options?.bypassCache) {
      inflightTermsFetches.set(normalized, promise);
    }
  }

  const fetched = await promise;
  if ("status" in fetched) {
    return { status: fetched.status, url, errorDetail: fetched.errorDetail };
  }
  return evaluatePayload(normalized, url, fetched, expected);
}
