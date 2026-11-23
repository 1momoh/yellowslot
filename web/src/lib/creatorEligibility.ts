import { getAddress, isAddress, type Address } from "viem";

export type CreatorEligibilityStatus = "unknown" | "holder" | "not_holder";

export interface CreatorEligibilityEntry {
  requestId: number;
  status: CreatorEligibilityStatus;
  checking: boolean;
}

export type CreatorEligibilityMap = Record<string, CreatorEligibilityEntry>;

/**
 * Resolves the normalized sender address for the primary create command once.
 * - Trims the Agent wallet input.
 * - If non-empty: returns checksummed Address when valid, or null (placeholder) when invalid.
 * - If blank (empty or whitespace-only): falls back to the connected wallet if valid, else null.
 */
export function resolveCommandSender(
  agentWalletInput: string,
  connectedAccount?: string | null
): Address | null {
  const trimmedInput = agentWalletInput.trim();
  if (trimmedInput) {
    return isAddress(trimmedInput) ? getAddress(trimmedInput) : null;
  }
  const trimmedWallet = connectedAccount?.trim() ?? "";
  if (trimmedWallet && isAddress(trimmedWallet)) {
    return getAddress(trimmedWallet);
  }
  return null;
}

export function normalizeSenderAddress(account?: string | null): Address | null {
  const trimmed = account?.trim() ?? "";
  return trimmed && isAddress(trimmed) ? getAddress(trimmed) : null;
}

export function senderKey(address: Address): string {
  return address.toLowerCase();
}

export function getSenderEligibility(
  map: CreatorEligibilityMap,
  address: Address | null
): CreatorEligibilityStatus {
  if (!address) return "unknown";
  return map[senderKey(address)]?.status ?? "unknown";
}

export function isSenderChecking(
  map: CreatorEligibilityMap,
  address: Address | null
): boolean {
  if (!address) return false;
  return map[senderKey(address)]?.checking ?? false;
}

/**
 * Starts a new lookup for `address`, immediately resetting its status to "unknown".
 */
export function beginSenderLookup(
  map: CreatorEligibilityMap,
  address: Address,
  requestId: number
): CreatorEligibilityMap {
  const key = senderKey(address);
  return {
    ...map,
    [key]: {
      requestId,
      status: "unknown",
      checking: true,
    },
  };
}

/**
 * Applies a lookup result only if `requestId` matches the latest active lookup for `address`.
 */
export function settleSenderLookup(
  map: CreatorEligibilityMap,
  address: Address,
  requestId: number,
  status: CreatorEligibilityStatus
): CreatorEligibilityMap {
  const key = senderKey(address);
  const current = map[key];
  if (!current || current.requestId !== requestId) {
    return map;
  }
  return {
    ...map,
    [key]: {
      requestId,
      status,
      checking: false,
    },
  };
}

/**
 * Drops entries for senders that are no longer active so stale results cannot reappear.
 */
export function pruneInactiveSenders(
  map: CreatorEligibilityMap,
  activeAddresses: ReadonlyArray<Address | null>
): CreatorEligibilityMap {
  const activeKeys = new Set<string>();
  for (const addr of activeAddresses) {
    if (addr) activeKeys.add(senderKey(addr));
  }
  let changed = false;
  const next: CreatorEligibilityMap = {};
  for (const [key, entry] of Object.entries(map)) {
    if (activeKeys.has(key)) {
      next[key] = entry;
    } else {
      changed = true;
    }
  }
  return changed ? next : map;
}
