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
    ? `On BSC mainnet chain ${chain.bawChainId}, call enterRaffle(${raffleId.toString()}) on ${chain.yellowSlotAddress} with value 0 from my wallet ${from}. Preview with baw, show parsedTx and risks, then execute after I confirm.`
    : `On BSC Testnet (chain ${chain.chainId}), send a raw transaction from ${from} to ${chain.yellowSlotAddress} with value 0 and calldata ${calldata} (enterRaffle(${raffleId.toString()})). Note: baw CLI supports BSC mainnet (chain 56) only and cannot run on testnet.`;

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
      : `On BSC mainnet chain ${chain.bawChainId}, call claimSlot(${slotId.toString()}) on ${chain.yellowSlotAddress} with value ${valueWei} from my wallet ${from}. Preview with baw, show parsedTx and risks, then execute after I confirm.`
    : isPaidToken
    ? `On BSC Testnet (chain ${chain.chainId}), first approve ${priceWei.toString()} raw units of ${payToken} to ${chain.yellowSlotAddress} and wait for confirmation (skip if existing allowance is already sufficient), then send claimSlot(${slotId.toString()}) to ${chain.yellowSlotAddress} with value 0 and calldata ${calldata} from ${from}. Note: baw CLI supports BSC mainnet (chain 56) only and cannot run on testnet.`
    : `On BSC Testnet (chain ${chain.chainId}), send a raw transaction from ${from} to ${chain.yellowSlotAddress} with value ${valueWei} and calldata ${calldata} (claimSlot(${slotId.toString()})). Note: baw CLI supports BSC mainnet (chain 56) only and cannot run on testnet.`;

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
  "baw CLI supports BSC mainnet (chain 56) only and cannot execute on testnet. Use the raw chain-97 transaction JSON below with a testnet wallet; the baw block shows the mainnet format with a placeholder contract.";
