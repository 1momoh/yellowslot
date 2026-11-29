import { encodeFunctionData, getAddress, isAddress, type Address, type Hex } from "viem";
import { YELLOW_SLOT_ABI } from "./abi/yellowSlot";
import { ERC20_ABI } from "./abi/erc20";
import { ACTIVE_CHAIN, isUnsafeAmountWei, ZERO_ADDRESS, type ChainConfig } from "./config";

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
/** Placeholder the agent replaces with its own wallet address; the user never pastes one. */
export const AGENT_WALLET_PLACEHOLDER = "<YOUR_AGENT_WALLET>";
export const FROM_HINT = "Your agent puts its own wallet address after --from. You don't paste anything.";

export function sanitizeFromAddress(fromAddress?: string): string {
  const trimmed = fromAddress?.trim() ?? "";
  if (trimmed && isAddress(trimmed)) {
    return getAddress(trimmed);
  }
  return AGENT_WALLET_PLACEHOLDER;
}

function isBawLive(chain: ChainConfig): boolean {
  return (
    chain.bawSupported &&
    !chain.isTestnet &&
    chain.chainId === chain.bawChainId &&
    chain.yellowSlotAddress.toLowerCase() !== ZERO_ADDRESS
  );
}

function assertSafeAmount(amountWei: bigint, label: string): void {
  if (isUnsafeAmountWei(amountWei)) {
    throw new Error(`${label} is out of safe bounds (must be <= 1e30 wei and never uint256.max).`);
  }
}

function buildExactApproveStep(
  token: Address,
  amountWei: bigint,
  from: string,
  chain: ChainConfig,
  bawSupported: boolean
): BawApproveStep {
  assertSafeAmount(amountWei, "Approval amount");
  const executeCmd = `baw contract-call execute --requestId <REQUEST_ID> --json`;
  const approveCalldata = encodeFunctionData({
    abi: ERC20_ABI,
    functionName: "approve",
    args: [chain.yellowSlotAddress, amountWei],
  });
  const bawTokenTo = bawSupported ? token : "<TOKEN_MAINNET>";
  const bawInputData = bawSupported ? approveCalldata : "<APPROVE_CALLDATA_FOR_MAINNET_SPENDER>";
  const approveIllustrativePreview = `baw contract-call preview --binanceChainId ${chain.bawChainId} --from ${from} --to ${bawTokenTo} --value 0 --inputData ${bawInputData} --json`;

  return {
    token,
    amount: amountWei.toString(),
    calldata: approveCalldata,
    valueWei: "0",
    previewCmd: bawSupported ? approveIllustrativePreview : null,
    executeCmd: bawSupported ? executeCmd : null,
    illustrativePreviewCmd: approveIllustrativePreview,
    illustrativeExecuteCmd: executeCmd,
    rawTx: {
      chainId: chain.chainId,
      to: token,
      data: approveCalldata,
      value: "0",
    },
  };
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
    ? `On BSC mainnet chain ${chain.bawChainId}, call enterRaffle(uint256 id = ${raffleId.toString()}) on ${chain.yellowSlotAddress} with value 0 from your own Binance Agent ID wallet (use the wallet you control; don't ask me for an address). First run baw contract-call preview (set --from to your own wallet address), show me parsedTx, simulationResult, and any risks, and only run baw contract-call execute --requestId <REQUEST_ID> after I explicitly confirm.`
    : `Enter YellowSlot raffle #${raffleId.toString()} on BNB Smart Chain Testnet (chain ${chain.chainId}): call enterRaffle(uint256 id = ${raffleId.toString()}) on ${chain.yellowSlotAddress} with value 0 from your own wallet (use the wallet you control; don't ask me for an address). On testnet, use a testnet wallet (the baw CLI supports BSC mainnet only). Show me the network, destination, and estimated gas fee, then wait for my explicit approval before sending.`;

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
  assertSafeAmount(priceWei, "Spot price");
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

  const approveStep = isPaidToken
    ? buildExactApproveStep(payToken, priceWei, from, chain, bawSupported)
    : undefined;

  const agentPrompt = bawSupported
    ? isPaidToken
      ? `On BSC mainnet chain ${chain.bawChainId}, first check ERC-20 allowance for ${payToken} to ${chain.yellowSlotAddress}. If below ${priceWei.toString()} raw units, approve ONLY the exact price (${priceWei.toString()} raw units, never unlimited) and wait for confirmation before previewing claimSlot(${slotId.toString()}) on ${chain.yellowSlotAddress} with value 0 from your own Binance Agent ID wallet (use the wallet you control; don't ask me for an address). For each step, run baw contract-call preview first, show me parsedTx, simulationResult, and any risks, and only run baw contract-call execute --requestId <REQUEST_ID> after I explicitly confirm.`
      : `On BSC mainnet chain ${chain.bawChainId}, call claimSlot(uint256 id = ${slotId.toString()}) on ${chain.yellowSlotAddress} with value ${valueWei} from your own Binance Agent ID wallet (use the wallet you control; don't ask me for an address). First run baw contract-call preview (set --from to your own wallet address), show me parsedTx, simulationResult, and any risks, and only run baw contract-call execute --requestId <REQUEST_ID> after I explicitly confirm.`
    : isPaidToken
    ? `Claim a spot in YellowSlot drop #${slotId.toString()} on BNB Smart Chain Testnet (chain ${chain.chainId}) from your own wallet (use the wallet you control; don't ask me for an address). First check ERC-20 allowance of ${payToken} for ${chain.yellowSlotAddress}; if below ${priceWei.toString()} raw units, call approve(address spender = ${chain.yellowSlotAddress}, uint256 amount = ${priceWei.toString()}) on ${payToken} (exact price only, never unlimited) with value 0 and wait for confirmation, then call claimSlot(uint256 id = ${slotId.toString()}) on ${chain.yellowSlotAddress} with value 0. On testnet, use a testnet wallet (the baw CLI supports BSC mainnet only). Show me each transaction's network, destination, amount, and estimated gas fee, then wait for my explicit approval before each send.`
    : `Claim a spot in YellowSlot drop #${slotId.toString()} on BNB Smart Chain Testnet (chain ${chain.chainId}): call claimSlot(uint256 id = ${slotId.toString()}) on ${chain.yellowSlotAddress} with value ${valueWei} wei from your own wallet (use the wallet you control; don't ask me for an address). On testnet, use a testnet wallet (the baw CLI supports BSC mainnet only). Show me the network, destination, amount, and estimated gas fee, then wait for my explicit approval before sending.`;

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

export function buildCreateRaffleBaw(input: {
  prizeToken: Address;
  prizeAmountWei: bigint;
  endTime: number;
  winnerCount: number;
  termsHash: Hex;
  fromAddress?: string;
  chain?: ChainConfig;
}): BawCommandBundle {
  assertSafeAmount(input.prizeAmountWei, "Prize amount");
  const chain = input.chain ?? ACTIVE_CHAIN;
  const from = sanitizeFromAddress(input.fromAddress);
  const bawSupported = isBawLive(chain);
  const isNative = input.prizeToken.toLowerCase() === ZERO_ADDRESS;

  const calldata = encodeFunctionData({
    abi: YELLOW_SLOT_ABI,
    functionName: "createRaffle",
    args: [
      input.prizeToken,
      input.prizeAmountWei,
      BigInt(input.endTime),
      input.winnerCount,
      input.termsHash,
    ],
  });

  const valueWei = isNative ? input.prizeAmountWei.toString() : "0";

  const executeCmd = `baw contract-call execute --requestId <REQUEST_ID> --json`;
  const bawTo = bawSupported ? chain.yellowSlotAddress : "<YELLOWSLOT_MAINNET>";
  const illustrativePreviewCmd = `baw contract-call preview --binanceChainId ${chain.bawChainId} --from ${from} --to ${bawTo} --value ${valueWei} --inputData ${calldata} --json`;

  const approveStep = !isNative
    ? buildExactApproveStep(input.prizeToken, input.prizeAmountWei, from, chain, bawSupported)
    : undefined;

  const winnersLabel =
    input.winnerCount === 1 ? "1 winner" : `${input.winnerCount} winners`;

  const agentPrompt = bawSupported
    ? isNative
      ? `On BSC mainnet chain ${chain.bawChainId}, call createRaffle (${winnersLabel}) on ${chain.yellowSlotAddress} from your own Binance Agent ID wallet (use the wallet you control; don't ask me for an address) with value ${valueWei} wei (prize ${input.prizeAmountWei.toString()} wei, no fee to draw) and calldata ${calldata}. Terms hash: ${input.termsHash}. First run baw contract-call preview (set --from to your own wallet address), show me parsedTx, simulationResult, value, and any risks, and only run baw contract-call execute --requestId <REQUEST_ID> after I explicitly confirm.`
      : `On BSC mainnet chain ${chain.bawChainId}, create an ERC-20 prize raffle (${winnersLabel}) on ${chain.yellowSlotAddress} from your own Binance Agent ID wallet (use the wallet you control; don't ask me for an address). Step 1: check ERC-20 allowance of ${input.prizeToken} for ${chain.yellowSlotAddress}; if below ${input.prizeAmountWei.toString()} raw units, approve ONLY the exact prize amount (${input.prizeAmountWei.toString()} raw units, never unlimited) using baw contract-call preview (set --from to your own wallet address), show me the preview, wait for my explicit confirmation, then execute and wait for on-chain confirmation. Step 2: call createRaffle on ${chain.yellowSlotAddress} with value 0 and calldata ${calldata} (termsHash ${input.termsHash}) using baw contract-call preview first (set --from to your own wallet address), show me the preview, and only execute after I explicitly confirm.`
    : isNative
    ? `Create a YellowSlot raffle (${winnersLabel}) on BNB Smart Chain Testnet (chain ${chain.chainId}) from your own wallet (use the wallet you control; don't ask me for an address): call createRaffle on ${chain.yellowSlotAddress} with value ${valueWei} wei and calldata ${calldata}. Terms hash: ${input.termsHash}. On testnet, use a testnet wallet (the baw CLI supports BSC mainnet only). Show me the network, destination, total value, and estimated gas fee, then wait for my explicit approval before sending.`
    : `Create a YellowSlot ERC-20 raffle (${winnersLabel}) on BNB Smart Chain Testnet (chain ${chain.chainId}) from your own wallet (use the wallet you control; don't ask me for an address). Step 1: approve ONLY the exact prize amount (${input.prizeAmountWei.toString()} raw units, never unlimited) on ${input.prizeToken} for spender ${chain.yellowSlotAddress} (value 0) and wait for confirmation. Step 2: call createRaffle on ${chain.yellowSlotAddress} with value 0 and calldata ${calldata} (termsHash ${input.termsHash}). On testnet, use a testnet wallet (the baw CLI supports BSC mainnet only). Show me each transaction's network, destination, amount, and estimated gas fee, then wait for my explicit approval before each send.`;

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

export function buildCreateSlotDropBaw(input: {
  payToken: Address;
  priceWei: bigint;
  maxSlots: number;
  endTime: number;
  termsHash: Hex;
  fromAddress?: string;
  chain?: ChainConfig;
}): BawCommandBundle {
  assertSafeAmount(input.priceWei, "Spot price");
  const chain = input.chain ?? ACTIVE_CHAIN;
  const from = sanitizeFromAddress(input.fromAddress);
  const bawSupported = isBawLive(chain);

  const calldata = encodeFunctionData({
    abi: YELLOW_SLOT_ABI,
    functionName: "createSlotDrop",
    args: [
      input.payToken,
      input.priceWei,
      input.maxSlots,
      BigInt(input.endTime),
      input.termsHash,
    ],
  });

  const valueWei = "0";
  const executeCmd = `baw contract-call execute --requestId <REQUEST_ID> --json`;
  const bawTo = bawSupported ? chain.yellowSlotAddress : "<YELLOWSLOT_MAINNET>";
  const illustrativePreviewCmd = `baw contract-call preview --binanceChainId ${chain.bawChainId} --from ${from} --to ${bawTo} --value ${valueWei} --inputData ${calldata} --json`;

  const agentPrompt = bawSupported
    ? `On BSC mainnet chain ${chain.bawChainId}, call createSlotDrop on ${chain.yellowSlotAddress} from your own Binance Agent ID wallet (use the wallet you control; don't ask me for an address) with value 0 and calldata ${calldata}. Terms hash: ${input.termsHash}. First run baw contract-call preview (set --from to your own wallet address), show me parsedTx, simulationResult, and any risks, and only run baw contract-call execute --requestId <REQUEST_ID> after I explicitly confirm.`
    : `Create a YellowSlot spot drop on BNB Smart Chain Testnet (chain ${chain.chainId}) from your own wallet (use the wallet you control; don't ask me for an address): call createSlotDrop on ${chain.yellowSlotAddress} with value 0 and calldata ${calldata}. Terms hash: ${input.termsHash}. On testnet, use a testnet wallet (the baw CLI supports BSC mainnet only). Show me the network, destination, and estimated gas fee, then wait for my explicit approval before sending.`;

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

export function buildWithdrawBaw(
  token: Address,
  fromAddress?: string,
  chain: ChainConfig = ACTIVE_CHAIN
): BawCommandBundle {
  const from = sanitizeFromAddress(fromAddress);
  const bawSupported = isBawLive(chain);
  const calldata = encodeFunctionData({
    abi: YELLOW_SLOT_ABI,
    functionName: "withdraw",
    args: [token],
  });
  const valueWei = "0";
  const executeCmd = `baw contract-call execute --requestId <REQUEST_ID> --json`;
  const bawTo = bawSupported ? chain.yellowSlotAddress : "<YELLOWSLOT_MAINNET>";
  const illustrativePreviewCmd = `baw contract-call preview --binanceChainId ${chain.bawChainId} --from ${from} --to ${bawTo} --value ${valueWei} --inputData ${calldata} --json`;

  const agentPrompt = bawSupported
    ? `On BSC mainnet chain ${chain.bawChainId}, call withdraw(address token = ${token}) on ${chain.yellowSlotAddress} with value 0 from your own Binance Agent ID wallet (use the wallet you control; don't ask me for an address). First run baw contract-call preview (set --from to your own wallet address), show me parsedTx, simulationResult, and any risks, and only run baw contract-call execute --requestId <REQUEST_ID> after I explicitly confirm.`
    : `Withdraw credited balance on BNB Smart Chain Testnet (chain ${chain.chainId}): call withdraw(address token = ${token}) on ${chain.yellowSlotAddress} with value 0 from your own wallet (use the wallet you control; don't ask me for an address). On testnet, use a testnet wallet (the baw CLI supports BSC mainnet only). Show me the network, destination, and estimated gas fee, then wait for my explicit approval before sending.`;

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

export function buildCloseAndCommitBaw(
  raffleId: bigint,
  fromAddress?: string,
  chain: ChainConfig = ACTIVE_CHAIN
): BawCommandBundle {
  const from = sanitizeFromAddress(fromAddress);
  const bawSupported = isBawLive(chain);
  const calldata = encodeFunctionData({
    abi: YELLOW_SLOT_ABI,
    functionName: "closeAndCommit",
    args: [raffleId],
  });
  const valueWei = "0";
  const executeCmd = `baw contract-call execute --requestId <REQUEST_ID> --json`;
  const bawTo = bawSupported ? chain.yellowSlotAddress : "<YELLOWSLOT_MAINNET>";
  const illustrativePreviewCmd = `baw contract-call preview --binanceChainId ${chain.bawChainId} --from ${from} --to ${bawTo} --value ${valueWei} --inputData ${calldata} --json`;
  const id = raffleId.toString();

  const agentPrompt = bawSupported
    ? `On BSC mainnet chain ${chain.bawChainId}, call closeAndCommit(uint256 id = ${id}) on ${chain.yellowSlotAddress} with value 0 from your own Binance Agent ID wallet (the one that created the raffle; don't ask me for an address). First run baw contract-call preview (set --from to your own wallet address), show me parsedTx, simulationResult, and any risks, and only run baw contract-call execute --requestId <REQUEST_ID> after I explicitly confirm.`
    : `Lock in YellowSlot raffle #${id} on BNB Smart Chain Testnet (chain ${chain.chainId}): call closeAndCommit(uint256 id = ${id}) on ${chain.yellowSlotAddress} with value 0 from your own wallet (use the wallet you control; don't ask me for an address). On testnet, use a testnet wallet (the baw CLI supports BSC mainnet only). Show me the network, destination, and estimated gas fee, then wait for my explicit approval before sending.`;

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

export function buildDrawBaw(
  raffleId: bigint,
  fromAddress?: string,
  chain: ChainConfig = ACTIVE_CHAIN
): BawCommandBundle {
  const from = sanitizeFromAddress(fromAddress);
  const bawSupported = isBawLive(chain);
  const calldata = encodeFunctionData({
    abi: YELLOW_SLOT_ABI,
    functionName: "draw",
    args: [raffleId],
  });
  const valueWei = "0";
  const executeCmd = `baw contract-call execute --requestId <REQUEST_ID> --json`;
  const bawTo = bawSupported ? chain.yellowSlotAddress : "<YELLOWSLOT_MAINNET>";
  const illustrativePreviewCmd = `baw contract-call preview --binanceChainId ${chain.bawChainId} --from ${from} --to ${bawTo} --value ${valueWei} --inputData ${calldata} --json`;
  const id = raffleId.toString();

  const agentPrompt = bawSupported
    ? `On BSC mainnet chain ${chain.bawChainId}, call draw(uint256 id = ${id}) on ${chain.yellowSlotAddress} with value 0 from your own Binance Agent ID wallet (the one that created the raffle; don't ask me for an address). First run baw contract-call preview (set --from to your own wallet address), show me parsedTx, simulationResult, and any risks, and only run baw contract-call execute --requestId <REQUEST_ID> after I explicitly confirm.`
    : `Draw YellowSlot raffle #${id} on BNB Smart Chain Testnet (chain ${chain.chainId}): call draw(uint256 id = ${id}) on ${chain.yellowSlotAddress} with value 0 from your own wallet (use the wallet you control; don't ask me for an address). On testnet, use a testnet wallet (the baw CLI supports BSC mainnet only). Show me the network, destination, and estimated gas fee, then wait for my explicit approval before sending.`;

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

export function buildRefundEmptyBaw(
  raffleId: bigint,
  fromAddress?: string,
  chain: ChainConfig = ACTIVE_CHAIN
): BawCommandBundle {
  const from = sanitizeFromAddress(fromAddress);
  const bawSupported = isBawLive(chain);
  const calldata = encodeFunctionData({
    abi: YELLOW_SLOT_ABI,
    functionName: "refundEmpty",
    args: [raffleId],
  });
  const valueWei = "0";
  const executeCmd = `baw contract-call execute --requestId <REQUEST_ID> --json`;
  const bawTo = bawSupported ? chain.yellowSlotAddress : "<YELLOWSLOT_MAINNET>";
  const illustrativePreviewCmd = `baw contract-call preview --binanceChainId ${chain.bawChainId} --from ${from} --to ${bawTo} --value ${valueWei} --inputData ${calldata} --json`;
  const id = raffleId.toString();

  const agentPrompt = bawSupported
    ? `On BSC mainnet chain ${chain.bawChainId}, call refundEmpty(uint256 id = ${id}) on ${chain.yellowSlotAddress} with value 0 from your own Binance Agent ID wallet (use the wallet you control; don't ask me for an address). Nobody entered, so this returns the full prize to the creator; anyone can send it. First run baw contract-call preview (set --from to your own wallet address), show me parsedTx, simulationResult, and any risks, and only run baw contract-call execute --requestId <REQUEST_ID> after I explicitly confirm.`
    : `Refund empty YellowSlot raffle #${id} on BNB Smart Chain Testnet (chain ${chain.chainId}): call refundEmpty(uint256 id = ${id}) on ${chain.yellowSlotAddress} with value 0 from your own wallet (use the wallet you control; don't ask me for an address). On testnet, use a testnet wallet (the baw CLI supports BSC mainnet only). Show me the network, destination, and estimated gas fee, then wait for my explicit approval before sending.`;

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

export function buildDrawRaffleAgentPrompt(
  raffleId: bigint,
  chain: ChainConfig = ACTIVE_CHAIN
): string {
  const id = raffleId.toString();
  const addr = chain.yellowSlotAddress;
  if (isBawLive(chain)) {
    return [
      `Draw my YellowSlot raffle #${id} on BSC mainnet (chain ${chain.bawChainId}).`,
      `The contract is ${addr}. Use your own Binance Agent ID wallet (the one that created the raffle). Don't ask me for an address; your wallet is the sender.`,
      ``,
      `7-day creator window: only the raffle creator can lock in the draw and pick winners for 7 days after the raffle closes. After that, anyone can, so entrants are not stuck.`,
      ``,
      `Do these steps in order, one transaction at a time. For each transaction: run baw contract-call preview, show me parsedTx, simulationResult, and any risks, then wait for my explicit confirmation before running baw contract-call execute --requestId <REQUEST_ID> --json. Never skip the preview. Never ask me for seed phrases, keys, or API secrets.`,
      ``,
      `1. closeAndCommit(uint256 id = ${id}) on ${addr} with value 0. This freezes the entrant list and locks 3 future BNB Chain blocks (about 9 seconds ahead).`,
      `2. Wait until block.number is at least targetBlock + 6 (the contract needs those 3 block hashes). Then draw(uint256 id = ${id}) on ${addr} with value 0. This pays each winner an equal share and returns any leftover to me.`,
      `3. If the reveal window was missed, run closeAndCommit again to lock a fresh target block (entries and the prize stay safe), wait, then draw.`,
    ].join("\n");
  }
  return [
    `Draw my YellowSlot raffle #${id} on BNB Smart Chain Testnet (chain ${chain.chainId}). The contract is ${addr}.`,
    `The baw CLI supports BSC mainnet only, so on testnet send raw chain-${chain.chainId} transactions with a testnet wallet.`,
    `Only the creator can lock in and draw for 7 days after close; after that anyone can.`,
    `First call closeAndCommit(${id}) with value 0, wait until block.number >= targetBlock + 6, then call draw(${id}) with value 0.`,
    `If the reveal window was missed, call closeAndCommit again, wait, then draw. Show me the network, destination, and estimated gas, and wait for my explicit approval before each send.`,
  ].join("\n");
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
      "Developer Mode is App-only, 7-day expiry, each use extends it. requireConfirmation=true gives PENDING_CONFIRMATION, approve in App; wallets configured to reject confirmation prompts fail with 351818.",
  },
  {
    code: "351806 / 351820 / 351807",
    message:
      "Preview expired (351806/351820) — re-run preview for a fresh requestId. Developer Mode daily limit hit (351807).",
  },
] as const;

export const TESTNET_BAW_NOTICE =
  "You are on BNB Smart Chain Testnet (chain 97). The Binance Agentic Wallet (baw) CLI supports BSC mainnet (chain 56) only. On testnet, send the raw chain-97 transaction with a testnet wallet or use the wallet option below. The mainnet-format baw commands below are examples only.";
