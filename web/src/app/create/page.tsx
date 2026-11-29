"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { parseEventLogs, type Address, type Hex } from "viem";
import {
  ACTIVE_CHAIN,
  explorerTxUrl,
  isUnsafeAmountWei,
  MAX_DURATION_SECONDS,
  MAX_SLOTS,
  MAX_WINNERS,
  ZERO_ADDRESS,
} from "@/lib/config";
import { YELLOW_SLOT_ABI } from "@/lib/abi/yellowSlot";
import { ERC20_ABI } from "@/lib/abi/erc20";
import {
  checkCreatorAgentId,
  fetchLatestBlockTimestamp,
} from "@/lib/chain";
import {
  beginSenderLookup,
  getSenderEligibility,
  isSenderChecking,
  normalizeSenderAddress,
  pruneInactiveSenders,
  senderKey,
  settleSenderLookup,
  type CreatorEligibilityMap,
  type CreatorEligibilityStatus,
} from "@/lib/creatorEligibility";
import { buildRaffleTerms, buildSlotTerms, publishTerms } from "@/lib/terms";
import {
  BAW_ERROR_HELP,
  buildCreateRaffleBaw,
  buildCreateSlotDropBaw,
  TESTNET_BAW_NOTICE,
  type BawCommandBundle,
  FROM_HINT,
  expectedAction,
} from "@/lib/baw";
import {
  formatTokenAmount,
  formatUtcDate,
  parseStrictDecimal,
  shortAddress,
  shortHash,
} from "@/lib/format";
import { makeWalletClient } from "@/lib/wallet";
import { getPublicClient } from "@/lib/client";
import { WalletBar, type ConnectedWalletState } from "@/components/WalletBar";
import { WithdrawBalancePanel } from "@/components/WithdrawBalancePanel";
import { CopyBlock, copyPendingTextToClipboard, copyTextToClipboard } from "@/components/CopyBlock";
import { ErrorNotice } from "@/components/ErrorNotice";

type DropKind = "raffle" | "slot";
type TxStatus = "idle" | "pending" | "confirmed" | "reverted" | "timeout";

function isReceiptTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = "name" in err ? String((err as { name: unknown }).name) : "";
  const message = err instanceof Error ? err.message : String(err);
  return /timeout/i.test(name) || /timed out|timeout/i.test(message);
}

const DURATION_PRESETS = [
  { label: "1 day", hours: 24 },
  { label: "3 days", hours: 72 },
  { label: "7 days", hours: 168 },
] as const;

const WINNER_PRESETS = [1, 3, 5, 10] as const;

const MAX_HOURS = Math.floor(MAX_DURATION_SECONDS / 3600);
const MAX_CUSTOM_DAYS = Math.floor(MAX_HOURS / 24);
const MAX_TITLE_CHARS = 80;
const MAX_DESCRIPTION_CHARS = 500;

interface PreparedCommand {
  snapshotKey: string;
  kind: DropKind;
  tokenAddr: Address;
  amountWei: bigint;
  count: number; // winnerCount for raffle, maxSlots for slot
  termsHash: Hex;
  termsUrl: string;
  endTime: number;
  bundle: BawCommandBundle;
}

export default function CreatePage() {
  const [kind, setKind] = useState<DropKind>("raffle");
  const [title, setTitle] = useState("");
  const [extraDescription, setExtraDescription] = useState("");
  const [tokenMode, setTokenMode] = useState<"native" | "usdt">(
    ACTIVE_CHAIN.usdtAddress ? "usdt" : "native"
  );
  const [prizeAmountStr, setPrizeAmountStr] = useState(ACTIVE_CHAIN.usdtAddress ? "10" : "0.01");
  const [winnerCountStr, setWinnerCountStr] = useState("1");

  // Spot drop fields
  const [slotPricing, setSlotPricing] = useState<"free" | "paid">("free");
  const [slotPriceStr, setSlotPriceStr] = useState("1");
  const [maxSlotsStr, setMaxSlotsStr] = useState("100");

  // Duration
  const [durationHours, setDurationHours] = useState("72");
  const [customDuration, setCustomDuration] = useState(false);
  const [customDaysStr, setCustomDaysStr] = useState("2");
  const [customHoursStr, setCustomHoursStr] = useState("0");

  const [usdtDecimals, setUsdtDecimals] = useState<number | null>(null);
  const [usdtDecimalsLoading, setUsdtDecimalsLoading] = useState(false);
  const [usdtDecimalsError, setUsdtDecimalsError] = useState<string | null>(null);

  const [chainBaseSec, setChainBaseSec] = useState<number | null>(null);

  // Terms publish + command snapshot
  const publishSeqRef = useRef(0);
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<PreparedCommand | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<"idle" | "copied" | "failed">("idle");

  // Primary path: Binance Wallet direct create
  const [wallet, setWallet] = useState<ConnectedWalletState | null>(null);
  const [eligibilityBySender, setEligibilityBySender] = useState<CreatorEligibilityMap>({});
  const eligibilityReqSeqRef = useRef(0);
  const activeLookupTimersRef = useRef<Map<string, number>>(new Map());
  const activeRequestIdBySenderRef = useRef<Map<string, number>>(new Map());
  const prevActiveSendersRef = useRef<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [checkingTx, setCheckingTx] = useState(false);
  const [txStep, setTxStep] = useState<"idle" | "approving" | "creating">("idle");
  const [txStatus, setTxStatus] = useState<TxStatus>("idle");
  const [txHash, setTxHash] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [createdDropHref, setCreatedDropHref] = useState<string | null>(null);
  const pendingKindRef = useRef<DropKind>("raffle");

  const loadChainTimestamp = useCallback(async () => {
    try {
      const block = await fetchLatestBlockTimestamp();
      setChainBaseSec(block.blockTimestamp);
    } catch {
      // fall back to local clock until publish
    }
  }, []);

  useEffect(() => {
    setChainBaseSec(Math.floor(Date.now() / 1000));
    loadChainTimestamp();
  }, [loadChainTimestamp]);

  const connectedSender = useMemo(
    () => normalizeSenderAddress(wallet?.account),
    [wallet?.account]
  );
  const commandSender = connectedSender;

  const runSenderLookup = useCallback((address: Address, delayMs: number) => {
    const key = senderKey(address);
    const existingTimer = activeLookupTimersRef.current.get(key);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      activeLookupTimersRef.current.delete(key);
    }

    const reqId = ++eligibilityReqSeqRef.current;
    activeRequestIdBySenderRef.current.set(key, reqId);
    setEligibilityBySender((prev) => beginSenderLookup(prev, address, reqId));

    const execute = async () => {
      activeLookupTimersRef.current.delete(key);
      try {
        const res = await checkCreatorAgentId(address);
        if (activeRequestIdBySenderRef.current.get(key) !== reqId) return;
        const nextStatus: CreatorEligibilityStatus =
          res.validAddress && res.hasAgentId
            ? "holder"
            : res.validAddress
            ? "not_holder"
            : "unknown";
        setEligibilityBySender((prev) => settleSenderLookup(prev, address, reqId, nextStatus));
      } catch {
        if (activeRequestIdBySenderRef.current.get(key) !== reqId) return;
        setEligibilityBySender((prev) => settleSenderLookup(prev, address, reqId, "unknown"));
      }
    };

    if (delayMs > 0) {
      const timer = window.setTimeout(() => {
        void execute();
      }, delayMs);
      activeLookupTimersRef.current.set(key, timer);
    } else {
      void execute();
    }
  }, []);

  useEffect(() => {
    const activeMap = new Map<string, Address>();
    if (commandSender) {
      activeMap.set(senderKey(commandSender), commandSender);
    }
    if (connectedSender) {
      activeMap.set(senderKey(connectedSender), connectedSender);
    }
    const activeList = Array.from(activeMap.values());

    for (const prevKey of prevActiveSendersRef.current) {
      if (!activeMap.has(prevKey)) {
        const timer = activeLookupTimersRef.current.get(prevKey);
        if (timer !== undefined) {
          window.clearTimeout(timer);
          activeLookupTimersRef.current.delete(prevKey);
        }
        activeRequestIdBySenderRef.current.delete(prevKey);
      }
    }

    setEligibilityBySender((prev) => pruneInactiveSenders(prev, activeList));

    for (const [key, addr] of activeMap.entries()) {
      if (!prevActiveSendersRef.current.has(key)) {
        const isTypedOnly =
          commandSender !== null &&
          senderKey(commandSender) === key &&
          (!connectedSender || senderKey(connectedSender) !== key);
        runSenderLookup(addr, isTypedOnly ? 200 : 0);
      }
    }

    prevActiveSendersRef.current = new Set(activeMap.keys());
  }, [commandSender, connectedSender, runSenderLookup]);

  useEffect(() => {
    const timers = activeLookupTimersRef.current;
    const reqIds = activeRequestIdBySenderRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
      reqIds.clear();
      prevActiveSendersRef.current = new Set();
    };
  }, []);

  const walletStatus = getSenderEligibility(eligibilityBySender, connectedSender);
  const walletChecking = isSenderChecking(eligibilityBySender, connectedSender);
  const walletHasNoAgentId = walletStatus === "not_holder";

  const commandStatus = getSenderEligibility(eligibilityBySender, commandSender);
  const commandHasNoAgentId = commandStatus === "not_holder";

  const effectiveTokenMode: "native" | "usdt" =
    kind === "slot" && slotPricing === "free"
      ? "native"
      : tokenMode === "usdt" && ACTIVE_CHAIN.usdtAddress
      ? "usdt"
      : "native";

  // Verify on-chain decimals() === 18 whenever USDT is active
  useEffect(() => {
    if (effectiveTokenMode !== "usdt") {
      setUsdtDecimals(null);
      setUsdtDecimalsError(null);
      setUsdtDecimalsLoading(false);
      return;
    }
    if (!ACTIVE_CHAIN.usdtAddress) {
      setUsdtDecimals(null);
      setUsdtDecimalsError("USDT is not configured on this network.");
      setUsdtDecimalsLoading(false);
      return;
    }
    let cancelled = false;
    setUsdtDecimalsLoading(true);
    setUsdtDecimalsError(null);
    getPublicClient()
      .readContract({
        address: ACTIVE_CHAIN.usdtAddress,
        abi: ERC20_ABI,
        functionName: "decimals",
      })
      .then((dec) => {
        if (cancelled) return;
        const n = Number(dec);
        setUsdtDecimals(n);
        if (n !== 18) {
          setUsdtDecimalsError(`Token reports ${n} decimals; only 18-decimal tokens are supported.`);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setUsdtDecimals(null);
        setUsdtDecimalsError("Could not verify USDT on-chain right now. Try again.");
      })
      .finally(() => {
        if (!cancelled) setUsdtDecimalsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [effectiveTokenMode]);

  const formSnapshotKey = useMemo(
    () =>
      JSON.stringify({
        kind,
        title: title.trim(),
        extraDescription: extraDescription.trim(),
        prizeAmountStr: prizeAmountStr.trim(),
        winnerCountStr: winnerCountStr.trim(),
        slotPricing,
        slotPriceStr: slotPriceStr.trim(),
        maxSlotsStr: maxSlotsStr.trim(),
        durationHours: durationHours.trim(),
        effectiveTokenMode,
        commandSender: commandSender?.toLowerCase() ?? "",
        walletAccount: connectedSender?.toLowerCase() ?? "",
      }),
    [
      kind,
      title,
      extraDescription,
      prizeAmountStr,
      winnerCountStr,
      slotPricing,
      slotPriceStr,
      maxSlotsStr,
      durationHours,
      effectiveTokenMode,
      commandSender,
      connectedSender,
    ]
  );

  useEffect(() => {
    publishSeqRef.current += 1;
    setPrepared(null);
    setPublishError(null);
    setCopyFeedback("idle");
    setPublishing(false);
    return () => {
      publishSeqRef.current += 1;
      setPublishing(false);
    };
  }, [formSnapshotKey]);

  const selectedToken: Address | null = useMemo(() => {
    if (effectiveTokenMode === "native") return ZERO_ADDRESS;
    if (effectiveTokenMode === "usdt" && ACTIVE_CHAIN.usdtAddress) return ACTIVE_CHAIN.usdtAddress;
    return null;
  }, [effectiveTokenMode]);

  const selectedTokenSymbol =
    effectiveTokenMode === "usdt" ? "USDT" : ACTIVE_CHAIN.nativeSymbol;

  const parsedHours = /^\d+$/.test(durationHours.trim()) ? Number(durationHours.trim()) : NaN;
  const validDuration =
    Number.isInteger(parsedHours) && parsedHours >= 1 && parsedHours <= MAX_HOURS;

  const applyCustomDuration = (daysStr: string, hoursStr: string) => {
    const d = daysStr.trim() === "" ? 0 : /^\d+$/.test(daysStr.trim()) ? Number(daysStr.trim()) : NaN;
    const h = hoursStr.trim() === "" ? 0 : /^\d+$/.test(hoursStr.trim()) ? Number(hoursStr.trim()) : NaN;
    if (!Number.isFinite(d) || !Number.isFinite(h) || h > 23) {
      setDurationHours("invalid");
      return;
    }
    setDurationHours(String(d * 24 + h));
  };

  const parsedPrizeWei = useMemo(
    () => parseStrictDecimal(prizeAmountStr, 18),
    [prizeAmountStr]
  );

  const parsedWinnerCount = /^\d+$/.test(winnerCountStr.trim())
    ? Number(winnerCountStr.trim())
    : NaN;
  const validWinnerCount =
    Number.isInteger(parsedWinnerCount) &&
    parsedWinnerCount >= 1 &&
    parsedWinnerCount <= MAX_WINNERS;

  const parsedSlotPriceWei = useMemo(() => {
    if (slotPricing === "free") return 0n;
    return parseStrictDecimal(slotPriceStr, 18);
  }, [slotPricing, slotPriceStr]);

  const parsedMaxSlots = /^\d+$/.test(maxSlotsStr.trim()) ? Number(maxSlotsStr.trim()) : NaN;
  const validMaxSlots =
    Number.isInteger(parsedMaxSlots) && parsedMaxSlots >= 1 && parsedMaxSlots <= MAX_SLOTS;

  const fullDescription = useMemo(() => {
    const t = title.trim();
    const extra = extraDescription.trim();
    return extra ? `${t} — ${extra}` : t;
  }, [title, extraDescription]);

  const isNativeToken = selectedToken?.toLowerCase() === ZERO_ADDRESS.toLowerCase();
  const wrongChain = Boolean(wallet && wallet.chainId !== ACTIVE_CHAIN.chainId);

  // Live prize split preview
  const prizePreview = useMemo(() => {
    if (!parsedPrizeWei || !validWinnerCount || !selectedToken) return null;
    const countBig = BigInt(parsedWinnerCount);
    if (parsedPrizeWei < countBig) return null;
    const perWinnerWei = parsedPrizeWei / countBig;
    const dustWei = parsedPrizeWei - perWinnerWei * countBig;
    return {
      totalLabel: formatTokenAmount(parsedPrizeWei, selectedToken, { exact: true }),
      perWinnerLabel: formatTokenAmount(perWinnerWei, selectedToken, { exact: true }),
      hasDust: dustWei > 0n,
      dustLabel: dustWei > 0n ? formatTokenAmount(dustWei, selectedToken, { exact: true }) : null,
      winners: parsedWinnerCount,
    };
  }, [parsedPrizeWei, parsedWinnerCount, validWinnerCount, selectedToken]);

  function validateForm(): string | null {
    const t = title.trim();
    if (!t) return "Add a title for your drop.";
    if (t.length > MAX_TITLE_CHARS) return `Title must be ${MAX_TITLE_CHARS} characters or fewer.`;
    if (fullDescription.length > MAX_DESCRIPTION_CHARS) {
      return `Title + description must be ${MAX_DESCRIPTION_CHARS} characters or fewer.`;
    }
    if (!validDuration) return `Choose a duration between 1 hour and ${MAX_CUSTOM_DAYS} days.`;
    if (!selectedToken) return "Selected currency is not available on this network.";
    if (!isNativeToken) {
      if (usdtDecimalsLoading) return "Checking USDT on BNB Chain…";
      if (usdtDecimalsError || usdtDecimals !== 18) {
        return usdtDecimalsError || "Only 18-decimal tokens are supported.";
      }
    }
    if (kind === "raffle") {
      if (!parsedPrizeWei || parsedPrizeWei <= 0n) return "Enter a positive prize amount.";
      if (isUnsafeAmountWei(parsedPrizeWei)) {
        return "Prize amount is too large.";
      }
      if (!validWinnerCount) return `Choose between 1 and ${MAX_WINNERS} winners.`;
      if (parsedPrizeWei < BigInt(parsedWinnerCount)) {
        return "Prize amount is too small to split across that many winners.";
      }
    } else {
      if (parsedSlotPriceWei === null) return "Enter a valid price per spot.";
      if (slotPricing === "paid" && parsedSlotPriceWei <= 0n) {
        return "Enter a positive price per spot, or switch to Free spots.";
      }
      if (isUnsafeAmountWei(parsedSlotPriceWei)) {
        return "Price is too large.";
      }
      if (!validMaxSlots) return `Choose between 1 and ${MAX_SLOTS.toLocaleString("en-US")} spots.`;
    }
    return null;
  }

  async function publishAndBuildCommand(): Promise<PreparedCommand | null> {
    const validationErr = validateForm();
    if (validationErr) {
      setPublishError(validationErr);
      return null;
    }

    const seq = ++publishSeqRef.current;
    const snapKind = kind;
    const snapKey = formSnapshotKey;
    const snapDescription = fullDescription;
    const snapHours = parsedHours;
    const snapCount = snapKind === "raffle" ? parsedWinnerCount : parsedMaxSlots;
    const snapAmountWei = snapKind === "raffle" ? parsedPrizeWei! : parsedSlotPriceWei!;
    const snapTokenAddr: Address =
      snapKind === "slot" && snapAmountWei === 0n ? ZERO_ADDRESS : selectedToken!;
    setPublishing(true);
    setPublishError(null);

    try {
      if (snapTokenAddr.toLowerCase() !== ZERO_ADDRESS.toLowerCase()) {
        const dec = Number(
          await getPublicClient().readContract({
            address: snapTokenAddr,
            abi: ERC20_ABI,
            functionName: "decimals",
          })
        );
        if (dec !== 18) {
          throw new Error(`Token reports ${dec} decimals; only 18-decimal tokens are supported.`);
        }
      }

      const { blockTimestamp } = await fetchLatestBlockTimestamp();
      if (seq !== publishSeqRef.current) return null;

      setChainBaseSec(blockTimestamp);
      const freshEndTime = blockTimestamp + snapHours * 3600;

      const builtTerms =
        snapKind === "raffle"
          ? buildRaffleTerms({
              chainId: ACTIVE_CHAIN.chainId,
              description: snapDescription,
              endTime: freshEndTime,
              prizeAmountWei: snapAmountWei,
              prizeToken: snapTokenAddr,
              winnerCount: snapCount,
            })
          : buildSlotTerms({
              chainId: ACTIVE_CHAIN.chainId,
              description: snapDescription,
              endTime: freshEndTime,
              maxSlots: snapCount,
              payToken: snapTokenAddr,
              priceWei: snapAmountWei,
            });

      const published = await publishTerms(builtTerms.doc);
      if (seq !== publishSeqRef.current) return null;
      if (published.termsHash.toLowerCase() !== builtTerms.hash.toLowerCase()) {
        throw new Error("Saved rules did not match your form. Please try again.");
      }

      const bundle =
        snapKind === "raffle"
          ? buildCreateRaffleBaw({
              prizeToken: snapTokenAddr,
              prizeAmountWei: snapAmountWei,
              endTime: freshEndTime,
              winnerCount: snapCount,
              termsHash: published.termsHash,
              fromAddress: undefined,
              chain: ACTIVE_CHAIN,
            })
          : buildCreateSlotDropBaw({
              payToken: snapTokenAddr,
              priceWei: snapAmountWei,
              maxSlots: snapCount,
              endTime: freshEndTime,
              termsHash: published.termsHash,
              fromAddress: undefined,
              chain: ACTIVE_CHAIN,
            });

      const next: PreparedCommand = {
        snapshotKey: snapKey,
        kind: snapKind,
        tokenAddr: snapTokenAddr,
        amountWei: snapAmountWei,
        count: snapCount,
        termsHash: published.termsHash,
        termsUrl: published.url,
        endTime: freshEndTime,
        bundle,
      };
      setPrepared(next);
      return next;
    } catch (err) {
      if (seq === publishSeqRef.current) {
        setPublishError(err instanceof Error ? err.message : "Couldn't save rules — try again.");
      }
      return null;
    } finally {
      if (seq === publishSeqRef.current) {
        setPublishing(false);
      }
    }
  }

  function hrefFromCreateReceipt(dropKind: DropKind, logs: Parameters<typeof parseEventLogs>[0]["logs"]) {
    if (dropKind === "raffle") {
      const events = parseEventLogs({
        abi: YELLOW_SLOT_ABI,
        eventName: "RaffleCreated",
        logs,
      });
      const newId = events[0]?.args?.id;
      return typeof newId === "bigint" ? `/raffle?id=${newId.toString()}` : null;
    }
    const events = parseEventLogs({
      abi: YELLOW_SLOT_ABI,
      eventName: "SlotDropCreated",
      logs,
    });
    const newId = events[0]?.args?.id;
    return typeof newId === "bigint" ? `/slot?id=${newId.toString()}` : null;
  }

  async function handleDirectWalletCreate() {
    if (!wallet || wrongChain || walletHasNoAgentId) return;
    if (submitting || checkingTx || txStatus === "pending" || txStatus === "timeout") return;
    if (txStatus === "confirmed" && createdDropHref) return;
    setSubmitError(null);
    setTxHash(null);
    setTxStatus("idle");
    setTxStep("idle");
    setCreatedDropHref(null);

    const cmd =
      prepared &&
      prepared.snapshotKey === formSnapshotKey &&
      prepared.endTime > Math.floor(Date.now() / 1000) + 600
        ? prepared
        : await publishAndBuildCommand();
    if (!cmd) return;

    pendingKindRef.current = cmd.kind;
    setSubmitting(true);
    let timedOut = false;
    try {
      const pc = getPublicClient();
      const wc = makeWalletClient(wallet.provider, wallet.account);
      const snapIsNative = cmd.tokenAddr.toLowerCase() === ZERO_ADDRESS.toLowerCase();

      const waitReceipt = async (hash: Hex, step: "approving" | "creating") => {
        setTxHash(hash);
        setTxStatus("pending");
        try {
          return await pc.waitForTransactionReceipt({ hash, timeout: 120_000 });
        } catch (err) {
          if (isReceiptTimeoutError(err)) {
            timedOut = true;
            setTxStep(step);
            setTxStatus("timeout");
            return null;
          }
          throw err;
        }
      };

      if (cmd.kind === "raffle") {
        if (!snapIsNative) {
          const allowance = await pc.readContract({
            address: cmd.tokenAddr,
            abi: ERC20_ABI,
            functionName: "allowance",
            args: [wallet.account, ACTIVE_CHAIN.yellowSlotAddress],
          });
          if (allowance < cmd.amountWei) {
            setTxStep("approving");
            await pc.simulateContract({
              address: cmd.tokenAddr,
              abi: ERC20_ABI,
              functionName: "approve",
              args: [ACTIVE_CHAIN.yellowSlotAddress, cmd.amountWei],
              account: wallet.account,
            });
            const approveHash = await wc.writeContract({
              address: cmd.tokenAddr,
              abi: ERC20_ABI,
              functionName: "approve",
              args: [ACTIVE_CHAIN.yellowSlotAddress, cmd.amountWei],
              account: wallet.account,
              chain: wc.chain,
            });
            const approveReceipt = await waitReceipt(approveHash, "approving");
            if (!approveReceipt) return;
            if (approveReceipt.status === "reverted") {
              setTxStatus("reverted");
              setSubmitError(new Error("execution reverted"));
              return;
            }
          }
        }

        setTxStep("creating");
        const exactValue = snapIsNative ? cmd.amountWei : 0n;

        await pc.simulateContract({
          address: ACTIVE_CHAIN.yellowSlotAddress,
          abi: YELLOW_SLOT_ABI,
          functionName: "createRaffle",
          args: [
            cmd.tokenAddr,
            cmd.amountWei,
            BigInt(cmd.endTime),
            cmd.count,
            cmd.termsHash,
          ],
          value: exactValue,
          account: wallet.account,
        });

        const hash = await wc.writeContract({
          address: ACTIVE_CHAIN.yellowSlotAddress,
          abi: YELLOW_SLOT_ABI,
          functionName: "createRaffle",
          args: [
            cmd.tokenAddr,
            cmd.amountWei,
            BigInt(cmd.endTime),
            cmd.count,
            cmd.termsHash,
          ],
          value: exactValue,
          account: wallet.account,
          chain: wc.chain,
        });

        const receipt = await waitReceipt(hash, "creating");
        if (!receipt) return;
        if (receipt.status === "reverted") {
          setTxStatus("reverted");
          setSubmitError(new Error("execution reverted"));
          return;
        }
        setTxStatus("confirmed");
        const href = hrefFromCreateReceipt("raffle", receipt.logs);
        if (href) setCreatedDropHref(href);
      } else {
        setTxStep("creating");
        await pc.simulateContract({
          address: ACTIVE_CHAIN.yellowSlotAddress,
          abi: YELLOW_SLOT_ABI,
          functionName: "createSlotDrop",
          args: [
            cmd.tokenAddr,
            cmd.amountWei,
            cmd.count,
            BigInt(cmd.endTime),
            cmd.termsHash,
          ],
          account: wallet.account,
        });

        const hash = await wc.writeContract({
          address: ACTIVE_CHAIN.yellowSlotAddress,
          abi: YELLOW_SLOT_ABI,
          functionName: "createSlotDrop",
          args: [
            cmd.tokenAddr,
            cmd.amountWei,
            cmd.count,
            BigInt(cmd.endTime),
            cmd.termsHash,
          ],
          account: wallet.account,
          chain: wc.chain,
        });

        const receipt = await waitReceipt(hash, "creating");
        if (!receipt) return;
        if (receipt.status === "reverted") {
          setTxStatus("reverted");
          setSubmitError(new Error("execution reverted"));
          return;
        }
        setTxStatus("confirmed");
        const href = hrefFromCreateReceipt("slot", receipt.logs);
        if (href) setCreatedDropHref(href);
      }
    } catch (err) {
      if (isReceiptTimeoutError(err)) {
        timedOut = true;
        setTxStatus("timeout");
      } else {
        setSubmitError(err);
      }
    } finally {
      setSubmitting(false);
      if (!timedOut) setTxStep("idle");
    }
  }

  async function handleRecheckTx() {
    if (!txHash || checkingTx || submitting) return;
    setSubmitError(null);
    setCheckingTx(true);
    setTxStatus("pending");
    try {
      const pc = getPublicClient();
      const receipt = await pc.waitForTransactionReceipt({
        hash: txHash as Hex,
        timeout: 120_000,
      });
      if (receipt.status === "reverted") {
        setTxStatus("reverted");
        setSubmitError(new Error("execution reverted"));
        setTxStep("idle");
        return;
      }
      if (txStep === "approving") {
        // USDT is approved; prize is not locked yet. Unlock so the user can finish creating.
        setTxStatus("idle");
        setTxStep("idle");
        return;
      }
      setTxStatus("confirmed");
      setTxStep("idle");
      const href = hrefFromCreateReceipt(pendingKindRef.current, receipt.logs);
      if (href) setCreatedDropHref(href);
    } catch (err) {
      if (isReceiptTimeoutError(err)) {
        setTxStatus("timeout");
      } else {
        setTxStatus("timeout");
        setSubmitError(err);
      }
    } finally {
      setCheckingTx(false);
    }
  }

  async function handleCopyCreateCommand() {
    if (commandHasNoAgentId) return;
    const ready =
      prepared &&
      prepared.snapshotKey === formSnapshotKey &&
      prepared.endTime > Math.floor(Date.now() / 1000) + 600
        ? prepared
        : null;
    // Start the copy inside the tap so phones keep clipboard permission across the network call.
    const ok = ready
      ? await copyTextToClipboard(ready.bundle.agentPrompt)
      : await copyPendingTextToClipboard(
          publishAndBuildCommand().then((cmd) => cmd?.bundle.agentPrompt ?? null)
        );
    setCopyFeedback(ok ? "copied" : "failed");
    window.setTimeout(() => setCopyFeedback("idle"), 2800);
  }

  const rawPayloadJson = prepared
    ? JSON.stringify(
        prepared.bundle.approveStep
          ? {
              approve: prepared.bundle.approveStep.rawTx,
              create: prepared.bundle.rawTx,
              note: "Confirm exact-amount approve on-chain first, then send create.",
            }
          : prepared.bundle.rawTx,
        null,
        2
      )
    : "";

  const estimatedEndTime =
    chainBaseSec !== null
      ? validDuration
        ? chainBaseSec + parsedHours * 3600
        : chainBaseSec + 86400
      : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24, maxWidth: 700, width: "100%", marginInline: "auto" }}>
      {/* Header + 3 short steps */}
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div>
          <h1 className="display page-title">Create a drop</h1>
          <p className="muted prose" style={{ margin: "6px 0 0", fontSize: 15 }}>
            Launch a raffle or first-come spot drop for Binance Agent ID holders.
          </p>
        </div>

        <ol className="create-steps" aria-label="Three steps to create a drop">
          <li>
            <span className="mono text-yellow">1</span>
            <span>{kind === "raffle" ? "Set the prize" : "Set spots & price"}</span>
          </li>
          <li>
            <span className="mono text-yellow">2</span>
            <span>{kind === "raffle" ? "Choose winners & how long" : "Choose how long"}</span>
          </li>
          <li>
            <span className="mono text-yellow">3</span>
            <span>Confirm and pay</span>
          </li>
        </ol>
      </div>

      {/* Type selector: Raffle / Spots */}
      <div className="tab-row" role="tablist" aria-label="Drop type">
        <button
          type="button"
          role="tab"
          aria-selected={kind === "raffle"}
          className={`tab-btn${kind === "raffle" ? " active" : ""}`}
          onClick={() => setKind("raffle")}
        >
          Raffle
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={kind === "slot"}
          className={`tab-btn${kind === "slot" ? " active" : ""}`}
          onClick={() => setKind("slot")}
        >
          Spot drop
        </button>
      </div>

      <div className="panel" style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        {/* Title */}
        <div className="field">
          <label className="field-label" htmlFor="drop-title">
            Title
          </label>
          <input
            id="drop-title"
            type="text"
            className="input"
            maxLength={MAX_TITLE_CHARS}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={kind === "raffle" ? "e.g. Weekend 100 USDT Raffle" : "e.g. Early Beta Access"}
          />
        </div>

        {kind === "raffle" ? (
          <>
            {/* Prize currency up front */}
            <div className="field">
              <span className="field-label">Prize currency</span>
              <div className="currency-grid" role="radiogroup" aria-label="Prize currency">
                {ACTIVE_CHAIN.usdtAddress && (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={tokenMode === "usdt"}
                    className={`currency-card${tokenMode === "usdt" ? " is-selected" : ""}`}
                    onClick={() => {
                      setTokenMode("usdt");
                      if (prizeAmountStr === "0.01" || prizeAmountStr === "0.005") {
                        setPrizeAmountStr("10");
                      }
                    }}
                  >
                    <span className="currency-card-sym mono">USDT</span>
                    <span className="muted" style={{ fontSize: 12 }}>
                      BSC stablecoin
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  role="radio"
                  aria-checked={tokenMode === "native"}
                  className={`currency-card${tokenMode === "native" ? " is-selected" : ""}`}
                  onClick={() => {
                    setTokenMode("native");
                    if (prizeAmountStr === "10" || prizeAmountStr === "100") {
                      setPrizeAmountStr("0.05");
                    }
                  }}
                >
                  <span className="currency-card-sym mono">{ACTIVE_CHAIN.nativeSymbol}</span>
                  <span className="muted" style={{ fontSize: 12 }}>
                    Native BNB Chain coin
                  </span>
                </button>
              </div>
              {tokenMode === "usdt" && usdtDecimalsLoading && (
                <span className="muted" style={{ fontSize: 12 }}>
                  Checking USDT on BNB Chain…
                </span>
              )}
              {tokenMode === "usdt" && usdtDecimalsError && (
                <span className="text-error" style={{ fontSize: 12 }}>
                  {usdtDecimalsError}
                </span>
              )}
            </div>

            {/* Prize amount + Number of winners */}
            <div className="create-two-col">
              <div className="field">
                <label className="field-label" htmlFor="prize-amount">
                  Total prize ({selectedTokenSymbol})
                </label>
                <input
                  id="prize-amount"
                  type="text"
                  inputMode="decimal"
                  className="input input-mono"
                  value={prizeAmountStr}
                  onChange={(e) => setPrizeAmountStr(e.target.value)}
                  placeholder={effectiveTokenMode === "usdt" ? "100" : "0.1"}
                />
              </div>

              <div className="field">
                <label className="field-label" htmlFor="winner-count">
                  Number of winners (1–{MAX_WINNERS})
                </label>
                <input
                  id="winner-count"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={MAX_WINNERS}
                  step={1}
                  className="input input-mono"
                  value={winnerCountStr}
                  onChange={(e) => setWinnerCountStr(e.target.value)}
                />
                <div className="preset-chips" aria-label="Quick winner counts">
                  {WINNER_PRESETS.map((n) => (
                    <button
                      key={n}
                      type="button"
                      className={`preset-chip mono${parsedWinnerCount === n ? " active" : ""}`}
                      onClick={() => setWinnerCountStr(String(n))}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Live split preview */}
            {prizePreview && (
              <div className="split-preview" role="status" aria-live="polite">
                <div className="mono text-yellow" style={{ fontWeight: 700, fontSize: 15 }}>
                  {prizePreview.winners === 1
                    ? `1 winner gets ${prizePreview.perWinnerLabel}`
                    : `${prizePreview.winners} winners get ${prizePreview.perWinnerLabel} each`}
                </div>
                {prizePreview.hasDust && (
                  <p className="muted" style={{ margin: "4px 0 0", fontSize: 13 }}>
                    That amount doesn&apos;t divide evenly — the leftover ({prizePreview.dustLabel}) comes back to you automatically.
                  </p>
                )}
              </div>
            )}
          </>
        ) : (
          <>
            {/* Spot drop: Free vs Paid up front */}
            <div className="field">
              <span className="field-label">Spot pricing</span>
              <div className="currency-grid" role="radiogroup" aria-label="Spot pricing">
                <button
                  type="button"
                  role="radio"
                  aria-checked={slotPricing === "free"}
                  className={`currency-card${slotPricing === "free" ? " is-selected" : ""}`}
                  onClick={() => setSlotPricing("free")}
                >
                  <span className="currency-card-sym mono">FREE</span>
                  <span className="muted" style={{ fontSize: 12 }}>
                    First come, gas only
                  </span>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={slotPricing === "paid"}
                  className={`currency-card${slotPricing === "paid" ? " is-selected" : ""}`}
                  onClick={() => setSlotPricing("paid")}
                >
                  <span className="currency-card-sym mono">PAID</span>
                  <span className="muted" style={{ fontSize: 12 }}>
                    Charge per spot
                  </span>
                </button>
              </div>
            </div>

            {slotPricing === "paid" && ACTIVE_CHAIN.usdtAddress && (
              <div className="field">
                <span className="field-label">Payment currency</span>
                <div className="currency-grid" role="radiogroup" aria-label="Payment currency">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={tokenMode === "usdt"}
                    className={`currency-card${tokenMode === "usdt" ? " is-selected" : ""}`}
                    onClick={() => setTokenMode("usdt")}
                  >
                    <span className="currency-card-sym mono">USDT</span>
                    <span className="muted" style={{ fontSize: 12 }}>
                      BSC stablecoin
                    </span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={tokenMode === "native"}
                    className={`currency-card${tokenMode === "native" ? " is-selected" : ""}`}
                    onClick={() => setTokenMode("native")}
                  >
                    <span className="currency-card-sym mono">{ACTIVE_CHAIN.nativeSymbol}</span>
                    <span className="muted" style={{ fontSize: 12 }}>
                      Native BNB Chain coin
                    </span>
                  </button>
                </div>
              </div>
            )}

            <div className={slotPricing === "paid" ? "create-two-col" : undefined}>
              {slotPricing === "paid" && (
                <div className="field">
                  <label className="field-label" htmlFor="slot-price">
                    Price per spot ({selectedTokenSymbol})
                  </label>
                  <input
                    id="slot-price"
                    type="text"
                    inputMode="decimal"
                    className="input input-mono"
                    value={slotPriceStr}
                    onChange={(e) => setSlotPriceStr(e.target.value)}
                    placeholder="1"
                  />
                </div>
              )}
              <div className="field">
                <label className="field-label" htmlFor="max-slots">
                  Number of spots (1–{MAX_SLOTS.toLocaleString("en-US")})
                </label>
                <input
                  id="max-slots"
                  type="number"
                  min={1}
                  max={MAX_SLOTS}
                  step={1}
                  className="input input-mono"
                  value={maxSlotsStr}
                  onChange={(e) => setMaxSlotsStr(e.target.value)}
                />
              </div>
            </div>
          </>
        )}

        {/* How long: 1 day / 3 days / 7 days / Custom */}
        <div className="field">
          <span className="field-label">How long</span>
          <div className="tab-row" style={{ gap: 8, flexWrap: "wrap" }}>
            {DURATION_PRESETS.map((p) => (
              <button
                key={p.hours}
                type="button"
                className={`tab-btn${!customDuration && parsedHours === p.hours ? " active" : ""}`}
                onClick={() => {
                  setCustomDuration(false);
                  setDurationHours(String(p.hours));
                }}
              >
                {p.label}
              </button>
            ))}
            <button
              type="button"
              className={`tab-btn${customDuration ? " active" : ""}`}
              aria-expanded={customDuration}
              onClick={() => {
                setCustomDuration(true);
                applyCustomDuration(customDaysStr, customHoursStr);
              }}
            >
              Custom
            </button>
          </div>
          {customDuration && (
            <div className="duration-custom">
              <label className="duration-unit">
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={MAX_CUSTOM_DAYS}
                  step={1}
                  className="input input-mono"
                  aria-label="Days"
                  value={customDaysStr}
                  onChange={(e) => {
                    setCustomDaysStr(e.target.value);
                    applyCustomDuration(e.target.value, customHoursStr);
                  }}
                />
                <span>days</span>
              </label>
              <label className="duration-unit">
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={23}
                  step={1}
                  className="input input-mono"
                  aria-label="Hours"
                  value={customHoursStr}
                  onChange={(e) => {
                    setCustomHoursStr(e.target.value);
                    applyCustomDuration(customDaysStr, e.target.value);
                  }}
                />
                <span>hours</span>
              </label>
            </div>
          )}
          {customDuration && !validDuration ? (
            <span className="text-error" style={{ fontSize: 12 }}>
              Pick between 1 hour and {MAX_CUSTOM_DAYS} days.
            </span>
          ) : (
            <span className="muted mono" style={{ fontSize: 12 }}>
              {estimatedEndTime !== null ? `Closes ${formatUtcDate(estimatedEndTime)}` : "Closes —"}
              {customDuration ? ` · 1 hour to ${MAX_CUSTOM_DAYS} days` : ""}
            </span>
          )}
        </div>

        {/* Optional note */}
        <details className="tech-details">
          <summary>Add a note (optional)</summary>
          <div style={{ display: "flex", flexDirection: "column", gap: 14, marginTop: 12 }}>
            <div className="field">
              <label className="field-label" htmlFor="extra-desc">
                Description
              </label>
              <textarea
                id="extra-desc"
                className="textarea"
                maxLength={MAX_DESCRIPTION_CHARS}
                value={extraDescription}
                onChange={(e) => setExtraDescription(e.target.value)}
                placeholder="Any extra details or notes for entrants…"
              />
            </div>
          </div>
        </details>

        {/* Plain-language summary (always visible before the button) */}
        <div className="panel-inset create-summary" aria-label="Summary before paying">
          {kind === "raffle" ? (
            <ul className="create-summary-list">
              <li>
                You pay{" "}
                <strong className="mono text-yellow">
                  {prizePreview ? prizePreview.totalLabel : "your prize"}
                </strong>{" "}
                now (plus a small network fee). It is locked in the contract until the raffle is drawn or, if nobody enters, returned to you.
              </li>
              <li>
                After it closes, <strong>only you</strong> can draw the winners for 7 days. If you don&apos;t, anyone can draw so entrants are not stuck. Drawing is unpaid — only a small network fee.
              </li>
              {prizePreview && prizePreview.winners > 1 && (
                <li>
                  If fewer than {prizePreview.winners} people enter, each entrant gets{" "}
                  <strong className="mono">{prizePreview.perWinnerLabel}</strong> and the rest comes back to you.
                </li>
              )}
              <li>
                You need a Binance Agent ID in your wallet to create a raffle. <Link href="/agent-id" className="inline-link">How to get one</Link>.
              </li>
            </ul>
          ) : (
            <ul className="create-summary-list">
              <li>
                Creating a spot drop costs only a small network fee. You can close it early at any time.
              </li>
              <li>
                {slotPricing === "paid"
                  ? "Payments from claimed spots go into your withdrawable balance on YellowSlot."
                  : "Claiming is free (gas only), one spot per Binance Agent ID."}
              </li>
              <li>
                You need a Binance Agent ID in your wallet to create a spot drop. <Link href="/agent-id" className="inline-link">How to get one</Link>.
              </li>
            </ul>
          )}
        </div>

        {publishError && (
          <div className="notice notice-error" role="alert">
            {publishError}
          </div>
        )}

        {/* PRIMARY ACTION: Use Binance Wallet */}
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <WalletBar wallet={wallet} onChange={setWallet} compact />

          {connectedSender && walletChecking && (
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              Checking your Agent ID…
            </p>
          )}

          {walletHasNoAgentId && (
            <div className="notice notice-error" role="alert">
              This wallet doesn&apos;t hold a Binance Agent ID yet. Switch to a wallet with an Agent ID to create a drop. <Link href="/agent-id" className="inline-link">How to get a Binance Agent ID</Link>.{" "}
              {connectedSender && (
                <button
                  type="button"
                  className="text-btn-link"
                  onClick={() => runSenderLookup(connectedSender, 0)}
                >
                  Check again
                </button>
              )}
            </div>
          )}

          <button
            type="button"
            className="btn btn-primary btn-lg btn-full"
            disabled={
              !wallet ||
              wrongChain ||
              submitting ||
              publishing ||
              checkingTx ||
              walletHasNoAgentId ||
              txStatus === "pending" ||
              txStatus === "timeout" ||
              (txStatus === "confirmed" && !!createdDropHref)
            }
            onClick={handleDirectWalletCreate}
          >
            {publishing
              ? "Saving rules…"
              : txStatus === "timeout" || checkingTx
              ? "Still confirming…"
              : txStep === "approving"
              ? "Step 1/2: Approve USDT in Binance Wallet…"
              : submitting || txStatus === "pending"
              ? "Confirm in Binance Wallet…"
              : txStatus === "confirmed" && createdDropHref
              ? "Drop created"
              : !wallet
              ? "Connect Binance Wallet above to create"
              : kind === "raffle"
              ? `Create raffle & lock ${prizePreview ? prizePreview.totalLabel : "prize"}`
              : "Create spot drop"}
          </button>

          {effectiveTokenMode === "usdt" && kind === "raffle" && (
            <p className="muted" style={{ margin: 0, fontSize: 12 }}>
              USDT prizes take two quick approvals in your wallet: first approve the exact amount, then create the raffle.
            </p>
          )}

          {txHash && (
            <div className={txStatus === "reverted" ? "notice notice-error" : "notice"}>
              {txStatus === "pending" && !checkingTx && "Waiting for confirmation: "}
              {checkingTx && "Checking confirmation: "}
              {txStatus === "timeout" && !checkingTx && "Still confirming: "}
              {txStatus === "confirmed" && "Drop created: "}
              {txStatus === "reverted" && "Transaction failed: "}
              {txStatus === "idle" && "Last transaction: "}
              <a
                href={explorerTxUrl(txHash)}
                target="_blank"
                rel="noreferrer"
                className="mono inline-link"
              >
                {shortAddress(txHash)}
              </a>
              {txStatus === "timeout" && !checkingTx && (
                <>
                  {" — this can take a little longer. Don’t send another transaction. "}
                  <button
                    type="button"
                    className="text-btn-link"
                    onClick={() => void handleRecheckTx()}
                  >
                    Check status
                  </button>
                </>
              )}
              {txStatus === "idle" && txHash && !createdDropHref && (
                <>
                  {" — USDT approved. Click above to finish creating the drop."}
                </>
              )}
              {createdDropHref && (
                <>
                  {" · "}
                  <Link href={createdDropHref} className="inline-link">
                    Open drop →
                  </Link>
                </>
              )}
            </div>
          )}
          {submitError ? <ErrorNotice error={submitError} /> : null}
        </div>

        {/* SECONDARY OPTION: For AI agents (baw CLI command) */}
        <details className="tech-details">
          <summary>For AI agents — copy baw command instead</summary>
          <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}>
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              Copy this command and give it to your AI agent. The agent&apos;s own wallet is the sender — you don&apos;t need to paste an address.
            </p>

            {commandHasNoAgentId && (
              <div className="notice notice-error" role="alert">
                That wallet doesn&apos;t hold a Binance Agent ID.{" "}
                {commandSender && (
                  <button
                    type="button"
                    className="text-btn-link"
                    onClick={() => runSenderLookup(commandSender, 0)}
                  >
                    Check again
                  </button>
                )}
              </div>
            )}

            <button
              type="button"
              className="btn btn-full"
              disabled={publishing || commandHasNoAgentId}
              onClick={handleCopyCreateCommand}
            >
              {publishing
                ? "Saving rules…"
                : copyFeedback === "copied"
                ? "Copied agent command"
                : copyFeedback === "failed"
                ? "Copy failed — see CLI commands below"
                : "Copy command for AI agent"}
            </button>

            {prepared && !commandHasNoAgentId && (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div className="mono muted wrap-anywhere" style={{ fontSize: 12 }}>
                  Rules hash: {shortHash(prepared.termsHash, 14, 10)} ·{" "}
                  <a
                    href={prepared.termsUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-link"
                  >
                    View saved rules
                  </a>
                </div>

                {!prepared.bundle.bawSupported && (
                  <div className="notice">{TESTNET_BAW_NOTICE}</div>
                )}

                <CopyBlock
                  label="Agent prompt"
                  hint={
                    prepared.bundle.bawSupported
                      ? `Preview check: parsedTx action should be ${
                          prepared.bundle.approveStep
                            ? `${expectedAction(prepared.bundle.approveStep.calldata)} (approve), then `
                            : ""
                        }${expectedAction(prepared.bundle.calldata)} (${prepared.kind === "raffle" ? "createRaffle" : "createSlotDrop"}).`
                      : undefined
                  }
                  content={prepared.bundle.agentPrompt}
                />
                <CopyBlock
                  label={`Calldata (${prepared.kind === "raffle" ? "createRaffle" : "createSlotDrop"})`}
                  hint={`${prepared.bundle.calldata.slice(0, 10)} selector + ${prepared.bundle.calldata.length - 10} hex characters`}
                  content={prepared.bundle.calldata}
                />
                <CopyBlock label="Terms hash" content={prepared.termsHash} />

                {!prepared.bundle.bawSupported ? (
                  <>
                    <CopyBlock
                      label={`Raw transaction JSON (chain ${ACTIVE_CHAIN.chainId})`}
                      content={rawPayloadJson}
                    />
                    {prepared.bundle.approveStep && (
                      <CopyBlock hint={FROM_HINT}
                        label="Example: 1a. Preview exact-amount approve (Mainnet format)"
                        content={prepared.bundle.approveStep.illustrativePreviewCmd}
                      />
                    )}
                    <CopyBlock hint={FROM_HINT}
                      label="Example: Preview create (Mainnet format)"
                      content={prepared.bundle.illustrativePreviewCmd}
                    />
                    <CopyBlock
                      label="Example: Execute (Mainnet format)"
                      content={prepared.bundle.illustrativeExecuteCmd}
                    />
                  </>
                ) : (
                  <>
                    {prepared.bundle.approveStep?.previewCmd &&
                      prepared.bundle.approveStep?.executeCmd && (
                        <>
                          <CopyBlock hint={FROM_HINT}
                            label="1a. Preview exact-amount approve"
                            content={prepared.bundle.approveStep.previewCmd}
                          />
                          <CopyBlock
                            label="1b. Execute approve (after confirmation)"
                            content={prepared.bundle.approveStep.executeCmd}
                          />
                        </>
                      )}
                    {prepared.bundle.previewCmd && prepared.bundle.executeCmd && (
                      <>
                        <CopyBlock hint={FROM_HINT} label="1. Preview create" content={prepared.bundle.previewCmd} />
                        <CopyBlock
                          label="2. Execute create (after confirmation)"
                          content={prepared.bundle.executeCmd}
                        />
                      </>
                    )}
                  </>
                )}

                <ul className="data-list" style={{ fontSize: 12 }}>
                  {BAW_ERROR_HELP.map((item) => (
                    <li key={item.code} className="data-row" style={{ alignItems: "flex-start" }}>
                      <span className="mono text-yellow" style={{ minWidth: 120 }}>
                        {item.code}
                      </span>
                      <span className="muted wrap-anywhere" style={{ flex: "1 1 160px" }}>
                        {item.message}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </details>
      </div>

      <WithdrawBalancePanel
        wallet={wallet}
        agentAddress={commandSender}
        refreshKey={txStatus === "confirmed" ? 1 : 0}
      />
    </div>
  );
}
