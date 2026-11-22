import { encodeFunctionData, type Address, type Hex } from "viem";
import { YELLOW_SLOT_ABI } from "./abi/yellowSlot";
import { ERC20_ABI } from "./abi/erc20";
import { ACTIVE_CHAIN, ZERO_ADDRESS, type ChainConfig } from "./config";

export interface BawCommandBundle {
  calldata: Hex;
  valueWei: string;
  previewCmd: string;
  executeCmd: string;
  agentPrompt: string;
  rawTx: {
    to: Address;
    data: Hex;
    value: string;
    chainId: number;
  };
  approveStep?: {
    token: Address;
    calldata: Hex;
    previewCmd: string;
    executeCmd: string;
    rawTx: {
      to: Address;
      data: Hex;
      value: string;
      chainId: number;
    };
  };
}

export function buildEnterRaffleBaw(
  raffleId: bigint,
  fromAddress?: string,
  chain: ChainConfig = ACTIVE_CHAIN
): BawCommandBundle {
  const from = fromAddress && fromAddress.trim() ? fromAddress.trim() : "<AGENT_WALLET>";
  const calldata = encodeFunctionData({
    abi: YELLOW_SLOT_ABI,
    functionName: "enterRaffle",
    args: [raffleId],
  });
  const valueWei = "0";
  const previewCmd = `baw contract-call preview --binanceChainId ${chain.bawChainId} --from ${from} --to ${chain.yellowSlotAddress} --value ${valueWei} --inputData ${calldata} --json`;
  const executeCmd = `baw contract-call execute --requestId <REQUEST_ID> --json`;
  const agentPrompt = `On BSC mainnet chain ${chain.bawChainId}, call enterRaffle(${raffleId.toString()}) on ${chain.yellowSlotAddress} with value 0 from my wallet ${from}. Preview with baw, show parsedTx and risks, then execute after I confirm. Testnet is not supported.`;

  return {
    calldata,
    valueWei,
    previewCmd,
    executeCmd,
    agentPrompt,
    rawTx: {
      to: chain.yellowSlotAddress,
      data: calldata,
      value: valueWei,
      chainId: chain.chainId,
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
  const from = fromAddress && fromAddress.trim() ? fromAddress.trim() : "<AGENT_WALLET>";
  const isNative = payToken.toLowerCase() === ZERO_ADDRESS;
  const isPaidToken = !isNative && priceWei > 0n;

  const calldata = encodeFunctionData({
    abi: YELLOW_SLOT_ABI,
    functionName: "claimSlot",
    args: [slotId],
  });

  const valueWei = isNative ? priceWei.toString() : "0";
  const previewCmd = `baw contract-call preview --binanceChainId ${chain.bawChainId} --from ${from} --to ${chain.yellowSlotAddress} --value ${valueWei} --inputData ${calldata} --json`;
  const executeCmd = `baw contract-call execute --requestId <REQUEST_ID> --json`;

  let approveStep: BawCommandBundle["approveStep"];
  if (isPaidToken) {
    const approveCalldata = encodeFunctionData({
      abi: ERC20_ABI,
      functionName: "approve",
      args: [chain.yellowSlotAddress, priceWei],
    });
    approveStep = {
      token: payToken,
      calldata: approveCalldata,
      previewCmd: `baw contract-call preview --binanceChainId ${chain.bawChainId} --from ${from} --to ${payToken} --value 0 --inputData ${approveCalldata} --json`,
      executeCmd,
      rawTx: {
        to: payToken,
        data: approveCalldata,
        value: "0",
        chainId: chain.chainId,
      },
    };
  }

  const agentPrompt = isPaidToken
    ? `On BSC mainnet chain ${chain.bawChainId}, first approve ${priceWei.toString()} raw units of ${payToken} to ${chain.yellowSlotAddress}, then call claimSlot(${slotId.toString()}) on ${chain.yellowSlotAddress} with value 0 from my wallet ${from}. Preview each step with baw, show parsedTx and risks, then execute after I confirm. Testnet is not supported.`
    : `On BSC mainnet chain ${chain.bawChainId}, call claimSlot(${slotId.toString()}) on ${chain.yellowSlotAddress} with value ${valueWei} from my wallet ${from}. Preview with baw, show parsedTx and risks, then execute after I confirm. Testnet is not supported.`;

  return {
    calldata,
    valueWei,
    previewCmd,
    executeCmd,
    agentPrompt,
    rawTx: {
      to: chain.yellowSlotAddress,
      data: calldata,
      value: valueWei,
      chainId: chain.chainId,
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
  "baw supports BSC mainnet only. On this testnet preview, entries come from test wallets; the commands show the exact mainnet format.";
