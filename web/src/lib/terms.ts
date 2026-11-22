import { keccak256, type Hex } from "viem";

export interface RaffleTermsDoc {
  chainId: string;
  description: string;
  endTime: string;
  maxEntrants: string;
  prizeAmount: string;
  prizeToken: string;
  schema: "ys-terms/1";
  winnerMethod: "chainlink-vrf-v2.5";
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
  endTime: number;
  maxEntrants: number;
  prizeAmountWei: bigint;
  prizeToken: string;
}): { doc: RaffleTermsDoc; canonical: string; hash: Hex } {
  const doc: RaffleTermsDoc = {
    chainId: String(input.chainId),
    description: input.description.trim(),
    endTime: String(input.endTime),
    maxEntrants: String(input.maxEntrants),
    prizeAmount: input.prizeAmountWei.toString(),
    prizeToken: input.prizeToken.toLowerCase(),
    schema: "ys-terms/1",
    winnerMethod: "chainlink-vrf-v2.5",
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

export interface TermsVerificationResult {
  status: "verified" | "mismatch" | "missing";
  doc?: TermsDoc;
  raw?: string;
  computedHash?: Hex;
  url: string;
}

export async function fetchAndVerifyTerms(termsHash: Hex): Promise<TermsVerificationResult> {
  const normalized = termsHash.toLowerCase() as Hex;
  const url = `/terms/${normalized}.json`;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) {
      return { status: "missing", url };
    }
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const computedHash = hashTermsBytes(bytes);
    const raw = new TextDecoder().decode(bytes);
    let doc: TermsDoc | undefined;
    try {
      doc = JSON.parse(raw) as TermsDoc;
    } catch {
      return { status: "mismatch", raw, computedHash, url };
    }
    if (computedHash.toLowerCase() !== normalized) {
      return { status: "mismatch", doc, raw, computedHash, url };
    }
    return { status: "verified", doc, raw, computedHash, url };
  } catch {
    return { status: "missing", url };
  }
}
