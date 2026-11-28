import { ACTIVE_CHAIN } from "./config";

export interface FriendlyError {
  message: string;
  raw: string;
}

const YELLOWSLOT_ERROR_REASONS: Record<string, string> = {
  AlreadyEntered: "This agent has already entered this raffle.",
  AlreadyClaimed: "This agent has already claimed a spot in this drop.",
  NotAgentIdHolder: "This wallet does not hold a Binance Agent ID.",
  CreatorNotAgentIdHolder: "You need an Agent ID to create a drop.",
  RaffleEnded: "Entries for this raffle have closed.",
  RaffleFull: "This raffle is full.",
  RaffleNotOpen: "This raffle is not open for entries.",
  RaffleNotCommitted: "The draw has not been locked in yet.",
  RaffleNotClosable: "Entries cannot be locked yet.",
  OnlyCreatorOrAfterGrace:
    "Only the creator can draw during the first 7 days after close. After that, anyone can.",
  RevealWindowStillOpen:
    "A draw is already in progress. Wait for the current draw window to finish before starting a new one.",
  DrawTooEarly:
    "The target blocks are still confirming. Wait a few seconds and try again.",
  RevealWindowExpired:
    "That draw window expired. Lock in a new draw to pick winners — all entries and the prize are still safe.",
  BlockHashUnavailable: "The required block hash is no longer available.",
  RaffleNotEnded: "Entries have not closed yet.",
  RaffleNotFound: "This raffle could not be found.",
  SlotDropAlreadyClosed: "This spot drop is already closed.",
  SlotDropEnded: "Claiming for this spot drop has ended.",
  SlotDropSoldOut: "All spots have already been claimed.",
  SlotDropNotFound: "This spot drop could not be found.",
  ContractPaused: "YellowSlot is temporarily paused.",
  OnlyCreator: "Only the drop creator can do this.",
  OnlyOperator: "Only the operator can do this.",
  NoEntrants: "There are no entries in this raffle.",
  HasEntrants: "This raffle already has entries.",
  NothingToWithdraw: "There is nothing available to withdraw.",
  TokenNotAllowed: "This currency is not currently allowed.",
  InvalidHistoryContract: "Invalid block history contract configuration.",
  InvalidCommitDelay: "Invalid commit delay configuration.",
  InvalidMsgValue: "The amount sent did not match what is required.",
  InvalidAmount: "Enter a valid positive amount (at least 1 smallest unit per winner).",
  InvalidEndTime: "Choose a valid closing time within 30 days.",
  InvalidWinnerCount: "Choose between 1 and 100 winners.",
  InvalidMaxSlots: "Choose a valid number of spots.",
};

interface AppAuthoredMatcher {
  pattern: RegExp;
  headline?: string;
}

/**
 * Explicit allowlist of app-authored validation / wallet messages.
 * Matched ONLY against the primary error message with anchored patterns so
 * trailing provider diagnostics can never leak into the headline.
 */
const APP_AUTHORED_MATCHERS: readonly AppAuthoredMatcher[] = [
  { pattern: /^Duration must be a whole number of hours[^.\n]*\.$/ },
  { pattern: /^Add a short description of your drop\.$/, headline: "Add a short description of your drop." },
  { pattern: /^Enter a valid prize amount \(up to \d+ decimal places\)\.$/ },
  { pattern: /^Enter a valid price per spot \(up to \d+ decimal places\)\.$/ },
  { pattern: /^Number of agents must be between 1 and \d+\.$/ },
  { pattern: /^Total spots must be between 1 and \d+\.$/ },
  {
    pattern: /^No wallet account was shared\b/,
    headline: "No wallet account was shared. Please approve the connection in your wallet.",
  },
  {
    pattern: /^Could not read the network from your wallet\b/,
    headline: "Could not read the network from your wallet.",
  },
  {
    pattern: /^Your wallet disconnected while switching networks\b/,
    headline: "Your wallet disconnected while switching networks. Connect again.",
  },
  {
    pattern: /^Your wallet is still on another network\b/,
    headline: "Your wallet is still on another network. Switch to the required network and try again.",
  },
  {
    pattern: /^Could not load drops right now\b/,
    headline: "Could not load drops right now.",
  },
  {
    pattern: /^Could not load recent activity right now\b/,
    headline: "Could not load recent activity right now.",
  },
];

function matchAppAuthoredMessage(primary: string): string | null {
  if (!primary) return null;
  for (const { pattern, headline } of APP_AUTHORED_MATCHERS) {
    if (pattern.test(primary)) {
      return headline ?? primary;
    }
  }
  return null;
}

interface ErrorNode {
  name?: string;
  code?: number | string;
  shortMessage?: string;
  message?: string;
  details?: string;
  reason?: string;
  data?: { errorName?: string };
  cause?: unknown;
}

function walkErrorChain(err: unknown): ErrorNode[] {
  const nodes: ErrorNode[] = [];
  const seen = new Set<unknown>();
  let cur: unknown = err;
  while (cur && typeof cur === "object" && !seen.has(cur) && nodes.length < 10) {
    seen.add(cur);
    const node = cur as ErrorNode;
    nodes.push(node);
    cur = node.cause;
  }
  return nodes;
}

/**
 * Extracts only the top-level primary error message for classification.
 * Never concatenates nested cause/details diagnostics.
 */
function extractPrimaryMessage(err: unknown): string {
  if (typeof err === "string") return err.trim();
  if (err && typeof err === "object") {
    const top = err as ErrorNode;
    if (top.shortMessage?.trim()) return top.shortMessage.trim();
    if (top.reason?.trim()) return top.reason.trim();
    if (top.message?.trim()) return top.message.trim();
  }
  return "";
}

/**
 * Extracts the full diagnostic message across the cause chain.
 * Used ONLY for the collapsed Technical details block, never for headlines.
 */
function extractRawMessage(err: unknown): string {
  if (typeof err === "string") return err;
  const nodes = walkErrorChain(err);
  if (nodes.length > 0) {
    const parts: string[] = [];
    for (const n of nodes) {
      if (n.shortMessage?.trim()) parts.push(n.shortMessage.trim());
      if (n.details?.trim()) parts.push(n.details.trim());
      if (n.reason?.trim()) parts.push(n.reason.trim());
      if (n.message?.trim()) parts.push(n.message.trim());
    }
    if (parts.length > 0) {
      return Array.from(new Set(parts)).join(" — ");
    }
  }
  return String(err ?? "Unknown error");
}

function findDecodedAbiErrorName(nodes: ErrorNode[], primary: string): string | null {
  for (const n of nodes) {
    if (n.data?.errorName && YELLOWSLOT_ERROR_REASONS[n.data.errorName]) {
      return n.data.errorName;
    }
  }
  // Match viem's structured custom error format on the primary message only
  const patterns = [
    /custom error ['"`]([A-Za-z0-9_]+)(?:\(|['"`])/i,
    /reverted with the following reason:\s*([A-Za-z0-9_]+)/i,
    /Error:\s*([A-Za-z0-9_]+)\(\)/,
  ];
  for (const re of patterns) {
    const m = primary.match(re);
    if (m?.[1] && YELLOWSLOT_ERROR_REASONS[m[1]]) {
      return m[1];
    }
  }
  return null;
}

export function mapFriendlyError(err: unknown): FriendlyError {
  const raw = extractRawMessage(err);
  const primary = extractPrimaryMessage(err);
  const primaryLower = primary.toLowerCase();
  const nodes = walkErrorChain(err);
  const codes = nodes.map((n) => n.code).filter((c) => c !== undefined);
  const names = nodes.map((n) => n.name ?? "").filter(Boolean);

  // 0. Allowlisted app-authored messages (matched on primary only, never returning raw)
  const appAuthored = matchAppAuthoredMessage(primary);
  if (appAuthored) {
    return { message: appAuthored, raw };
  }

  // 1. User cancelled / rejected in wallet (EIP-1193 code 4001 or typed error)
  if (
    codes.includes(4001) ||
    codes.includes("ACTION_REJECTED") ||
    names.some((n) => n === "UserRejectedRequestError") ||
    primaryLower.includes("user rejected") ||
    primaryLower.includes("user denied") ||
    primaryLower.includes("user cancelled") ||
    primaryLower.includes("user canceled") ||
    primaryLower.includes("rejected the request")
  ) {
    return {
      message: "You cancelled in your wallet.",
      raw,
    };
  }

  // 2. Wallet pending permission request (-32002)
  if (codes.includes(-32002)) {
    return {
      message: "Your wallet already has a pending request. Open your wallet extension to respond.",
      raw,
    };
  }

  // 3. Decoded YellowSlot custom contract error (before generic revert / balance checks)
  const abiErrorName = findDecodedAbiErrorName(nodes, primary);
  if (abiErrorName) {
    return {
      message: `This action isn't available right now. ${YELLOWSLOT_ERROR_REASONS[abiErrorName]}`,
      raw,
    };
  }

  // 4. Token balance / allowance reverts (distinct from native BNB gas shortfall)
  if (
    primaryLower.includes("erc20") &&
    (primaryLower.includes("exceeds balance") ||
      primaryLower.includes("insufficient balance") ||
      primaryLower.includes("insufficient allowance") ||
      primaryLower.includes("exceeds allowance"))
  ) {
    return {
      message: "Your wallet doesn't have enough token balance or allowance for this action.",
      raw,
    };
  }
  if (
    primaryLower.includes("transfer amount exceeds balance") ||
    primaryLower.includes("insufficient allowance") ||
    primaryLower.includes("erc20insufficientbalance") ||
    primaryLower.includes("erc20insufficientallowance")
  ) {
    return {
      message: "Your wallet doesn't have enough token balance or allowance for this action.",
      raw,
    };
  }

  // 5. Native BNB insufficient funds for gas / value
  if (
    names.some((n) => n === "InsufficientFundsError") ||
    primaryLower.includes("insufficient funds for gas") ||
    primaryLower.includes("insufficient funds for intrinsic") ||
    primaryLower.includes("insufficient funds for transfer") ||
    primaryLower.includes("insufficient funds") ||
    primaryLower.includes("not enough funds")
  ) {
    return {
      message: "Your wallet doesn't have enough BNB for this and the network fee.",
      raw,
    };
  }

  // 6. Wrong network
  if (
    codes.includes(4902) ||
    names.some((n) => n === "ChainMismatchError" || n === "SwitchChainError") ||
    primaryLower.includes("wrong network") ||
    primaryLower.includes("chain mismatch") ||
    primaryLower.includes("does not match the target chain") ||
    primaryLower.includes("unrecognized chain")
  ) {
    const target = ACTIVE_CHAIN.isTestnet ? "BNB Smart Chain Testnet" : ACTIVE_CHAIN.name;
    return {
      message: `Switch your wallet to ${target}.`,
      raw,
    };
  }

  // 7. Binance Wallet not installed (never match "No wallet account was shared")
  if (
    primaryLower.includes("binance wallet not found") ||
    primaryLower.includes("no provider") ||
    primaryLower.includes("window.ethereum")
  ) {
    return {
      message: "Binance Wallet not found. Install Binance Wallet, or use your Agent ID wallet command.",
      raw,
    };
  }

  // 8. Generic contract revert
  if (
    names.some(
      (n) => n === "ContractFunctionRevertedError" || n === "ContractFunctionExecutionError"
    ) ||
    primaryLower.includes("execution reverted") ||
    primaryLower.includes("call exception")
  ) {
    return {
      message: "This action isn't available right now.",
      raw,
    };
  }

  // 9. RPC / network / timeout
  if (
    names.some(
      (n) =>
        n === "TimeoutError" ||
        n === "WaitForTransactionReceiptTimeoutError" ||
        n === "HttpRequestError" ||
        n === "LimitExceededRpcError"
    ) ||
    primaryLower.includes("timeout") ||
    primaryLower.includes("timed out") ||
    primaryLower.includes("failed to fetch") ||
    primaryLower.includes("network error") ||
    primaryLower.includes("http request failed") ||
    primaryLower.includes("429") ||
    primaryLower.includes("rate limit") ||
    primaryLower.includes("econnreset") ||
    primaryLower.includes("limit exceeded")
  ) {
    return {
      message: "The network is busy. Try again in a moment.",
      raw,
    };
  }

  return {
    message: "The network is busy or the action couldn't be completed. Try again in a moment.",
    raw,
  };
}
