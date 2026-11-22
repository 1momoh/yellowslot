import { encodeFunctionData, getAddress, isAddress, type Address, type Hex } from "viem";
import { YELLOW_SLOT_ABI } from "./abi/yellowSlot";
import { ERC20_ABI } from "./abi/erc20";
import { ACTIVE_CHAIN, ZERO_ADDRESS, type ChainConfig } from "./config";

export interface RawTxPayload {
  chainId: number;
  to: Address;
  data: Hex;
  value: string;
}

export interface BawApproveStep {
  token: Address;
  amount: string;
  calldata: Hex;
  valueWei: "0";
  /** Live executable baw preview command (null when bawSupported is false) */
  previewCmd: string | null;
  /** Live executable baw execute command (null when bawSupported is false) */
  executeCmd: string | null;
  /** Illustrative mainnet-format preview command (uses placeholders on testnet) */
  illustrativePreviewCmd: string;
  illustrativeExecuteCmd: string;
  rawTx: RawTxPayload;
}

export interface BawCommandBundle {
  bawSupported: boolean;
  calldata: Hex;
  valueWei: string;
  /** Live executable baw preview command (null when bawSupported is false) */
  previewCmd: string | null;
  /** Live executable baw execute command (null when bawSupported is false) */
  executeCmd: string | null;
  /** Illustrative mainnet-format preview command (uses <YELLOWSLOT_MAINNET> on testnet) */
  illustrativePreviewCmd: string;
  illustrativeExecuteCmd: string;
  agentPrompt: string;
  rawTx: RawTxPayload;
  approveStep?: BawApproveStep;
}

/**
 * Synchronously validates and checksums a sender address.
 * Never interpolates arbitrary or malformed input into shell commands.
 */
export function sanitizeFromAddress(fromAddress?: string): string {
  const trimmed = fromAddress?.trim() ?? "";
  if (trimmed && isAddress(trimmed)) {
    return getAddress(trimmed);
  }
  return "<AGENT_WALLET>";
}

function isBawLive(chain: ChainConfig): boolean {
  return (
    chain.bawSupported &&
    !chain.isTestnet &&
    chain.chainId === chain.bawChainId &&
    chain.yellowSlotAddress.toLowerCase() !== ZERO_ADDRESS
  );
}

export function buildEnterRaffleBaw(
  raffleId: bigint,
  fromAddress?: string,
  chain: ChainConfig = ACTIVE_CHAIN
): BawCommandBundle {
  const from = sanitizeFromAddress(fromAddress);
  const bawSupported = isBawLive(chain);
  const calldata = encodeFunctionData({
    abi: YELLOW_SLOT_ABI,
    functionName: "enterRaffle",
    args: [raffleId],
  });
  const valueWei = "0";
  const executeCmd = `baw contract-call execute --requestId <REQUEST_ID> --json`;
  const bawTo = bawSupported ? chain.yellowSlotAddress : "<YELLOWSLOT_MAINNET>";
  const illustrativePreviewCmd = `baw contract-call preview --binanceChainId ${chain.bawChainId} --from ${from} --to ${bawTo} --value ${valueWei} --inputData ${calldata} --json`;

  const agentPrompt = bawSupported
    ? `On BSC mainnet chain ${chain.bawChainId}, call enterRaffle(uint256 id = ${raffleId.toString()}) on ${chain.yellowSlotAddress} with value 0 from my wallet ${from}. Preview with baw, show parsedTx and risks, then execute after I confirm.`
    : `Enter YellowSlot raffle #${raffleId.toString()} on BNB Smart Chain Testnet (chain ${chain.chainId}): call enterRaffle(uint256 id = ${raffleId.toString()}) on ${chain.yellowSlotAddress} with value 0 from my wallet ${from}. On testnet, any testnet wallet can send this (the baw CLI is mainnet-only). Show me the network, destination, and fee, then wait for my approval before sending.`;

  return {
    bawSupported,
    calldata,
    valueWei,
    previewCmd: bawSupported ? illustrativePreviewCmd : null,
    executeCmd: bawSupported ? executeCmd : null,
    illustrativePreviewCmd,
    illustrativeExecuteCmd: executeCmd,
    agentPrompt,
    rawTx: {
      chainId: chain.chainId,
      to: chain.yellowSlotAddress,
      data: calldata,
      value: valueWei,
    },
  };
}

export function buildClaimSlotBaw(
  slotId: bigint,
  payToken: Address,
  priceWei: bigint,
  fromAddress?: string,
  chain: ChainConfig = ACTIVE_CHAIN
): BawCommandBundle {
  const from = sanitizeFromAddress(fromAddress);
  const bawSupported = isBawLive(chain);
  const isNative = payToken.toLowerCase() === ZERO_ADDRESS;
  const isPaidToken = !isNative && priceWei > 0n;

  const calldata = encodeFunctionData({
    abi: YELLOW_SLOT_ABI,
    functionName: "claimSlot",
    args: [slotId],
  });

  const valueWei = isNative ? priceWei.toString() : "0";
  const executeCmd = `baw contract-call execute --requestId <REQUEST_ID> --json`;
  const bawTo = bawSupported ? chain.yellowSlotAddress : "<YELLOWSLOT_MAINNET>";
  const illustrativePreviewCmd = `baw contract-call preview --binanceChainId ${chain.bawChainId} --from ${from} --to ${bawTo} --value ${valueWei} --inputData ${calldata} --json`;

  let approveStep: BawApproveStep | undefined;
  if (isPaidToken) {
    const approveCalldata = encodeFunctionData({
      abi: ERC20_ABI,
      functionName: "approve",
      args: [chain.yellowSlotAddress, priceWei],
    });
    const bawTokenTo = bawSupported ? payToken : "<TOKEN_MAINNET>";
    const approveIllustrativePreview = `baw contract-call preview --binanceChainId ${chain.bawChainId} --from ${from} --to ${bawTokenTo} --value 0 --inputData ${approveCalldata} --json`;

    approveStep = {
      token: payToken,
      amount: priceWei.toString(),
      calldata: approveCalldata,
      valueWei: "0",
      previewCmd: bawSupported ? approveIllustrativePreview : null,
      executeCmd: bawSupported ? executeCmd : null,
      illustrativePreviewCmd: approveIllustrativePreview,
      illustrativeExecuteCmd: executeCmd,
      rawTx: {
        chainId: chain.chainId,
        to: payToken,
        data: approveCalldata,
        value: "0",
      },
    };
  }

  const agentPrompt = bawSupported
    ? isPaidToken
      ? `On BSC mainnet chain ${chain.bawChainId}, first check ERC-20 allowance for ${payToken} to ${chain.yellowSlotAddress}. If below ${priceWei.toString()} raw units, approve ${priceWei.toString()} raw units and wait for confirmation before previewing claimSlot(${slotId.toString()}) on ${chain.yellowSlotAddress} with value 0 from my wallet ${from}. Preview each step with baw, show parsedTx and risks, then execute after I confirm.`
      : `On BSC mainnet chain ${chain.bawChainId}, call claimSlot(uint256 id = ${slotId.toString()}) on ${chain.yellowSlotAddress} with value ${valueWei} from my wallet ${from}. Preview with baw, show parsedTx and risks, then execute after I confirm.`
    : isPaidToken
    ? `Claim a spot in YellowSlot drop #${slotId.toString()} on BNB Smart Chain Testnet (chain ${chain.chainId}) from my wallet ${from}. First check ERC-20 allowance of ${payToken} for ${chain.yellowSlotAddress}; if below ${priceWei.toString()} raw units, call approve(address spender = ${chain.yellowSlotAddress}, uint256 amount = ${priceWei.toString()}) on ${payToken} with value 0 and wait for confirmation, then call claimSlot(uint256 id = ${slotId.toString()}) on ${chain.yellowSlotAddress} with value 0. On testnet, any testnet wallet can send this (the baw CLI is mainnet-only). Show me each transaction's network, destination, amount, and fee, then wait for my approval before each send.`
    : `Claim a spot in YellowSlot drop #${slotId.toString()} on BNB Smart Chain Testnet (chain ${chain.chainId}): call claimSlot(uint256 id = ${slotId.toString()}) on ${chain.yellowSlotAddress} with value ${valueWei} wei from my wallet ${from}. On testnet, any testnet wallet can send this (the baw CLI is mainnet-only). Show me the network, destination, amount, and fee, then wait for my approval before sending.`;

  return {
    bawSupported,
    calldata,
    valueWei,
    previewCmd: bawSupported ? illustrativePreviewCmd : null,
    executeCmd: bawSupported ? executeCmd : null,
    illustrativePreviewCmd,
    illustrativeExecuteCmd: executeCmd,
    agentPrompt,
    rawTx: {
      chainId: chain.chainId,
      to: chain.yellowSlotAddress,
      data: calldata,
      value: valueWei,
    },
    approveStep,
  };
}

export const BAW_ERROR_HELP = [
  {
    code: "351801 / 351802",
    message:
      "Developer Mode is off or expired. Binance App, Agentic Wallet, Settings, Developer Mode, accept the warning, approve. It lasts 7 days.",
  },
  {
    code: "351803",
    message: "Blocked by risk control: <blockReason>. Nothing was sent, do not retry.",
  },
  {
    code: "351804",
    message:
      "Balance is above the Developer Mode cap, so it was switched off. Bring the balance under the cap and re-enable.",
  },
  {
    code: "NOT_LOGGED_IN (10003000)",
    message: "Wallet not signed in. Run baw auth signin, then baw auth verify.",
  },
  {
    code: "App confirmation & 351818",
    message:
      "Developer Mode is App-only, 7-day expiry, each use extends it. requireConfirmation=true gives PENDING_CONFIRMATION, approve in App; wallets set to auto-reject fail with 351818.",
  },
  {
    code: "351806 / 351820 / 351807",
    message:
      "Preview expired (351806/351820) — re-run preview for a fresh requestId. Developer Mode daily limit hit (351807).",
  },
] as const;

export const TESTNET_BAW_NOTICE =
  "You are on BNB Smart Chain Testnet (chain 97). Use a wallet that supports this test network. If your agent can only use the Binance Agentic Wallet (baw) CLI, it supports BSC mainnet (chain 56) only — use a browser wallet on testnet instead. The mainnet-format CLI commands below are examples only.";
