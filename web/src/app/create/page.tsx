"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { parseEventLogs, type Address, type Hex } from "viem";
import {
  ACTIVE_CHAIN,
  DEFAULT_DRAW_BOUNTY_BNB,
  explorerTxUrl,
  isUnsafeAmountWei,
  MAX_DRAW_BOUNTY_WEI,
  MAX_DURATION_SECONDS,
  MAX_ENTRANTS,
  MAX_SLOTS,
  MIN_DRAW_BOUNTY_BNB,
  MIN_DRAW_BOUNTY_WEI,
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
  resolveCommandSender,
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
import { CopyBlock, copyTextToClipboard } from "@/components/CopyBlock";
import { ErrorNotice } from "@/components/ErrorNotice";

type DropKind = "raffle" | "slot";
type TxStatus = "idle" | "pending" | "confirmed" | "reverted" | "timeout";

const DURATION_PRESETS = [
  { label: "1 day", hours: 24 },
  { label: "3 days", hours: 72 },
  { label: "7 days", hours: 168 },
] as const;

const MAX_HOURS = Math.floor(MAX_DURATION_SECONDS / 3600);
const MAX_CUSTOM_DAYS = Math.floor(MAX_HOURS / 24);
const MAX_TITLE_CHARS = 80;
const MAX_DESCRIPTION_CHARS = 500;

interface PreparedCommand {
  snapshotKey: string;
  kind: DropKind;
  tokenAddr: Address;
  amountWei: bigint;
  drawBountyWei: bigint;
  maxCount: number;
  termsHash: Hex;
  termsUrl: string;
  endTime: number;
  bundle: BawCommandBundle;
}

export default function CreatePage() {
  const [kind, setKind] = useState<DropKind>("raffle");
  const [title, setTitle] = useState("");
  const [extraDescription, setExtraDescription] = useState("");
  const [prizeAmountStr, setPrizeAmountStr] = useState("0.005");
  const [drawBountyStr, setDrawBountyStr] = useState(DEFAULT_DRAW_BOUNTY_BNB);
  const [slotPriceStr, setSlotPriceStr] = useState("0");
  const [maxSlotsStr, setMaxSlotsStr] = useState("100");
  const [maxEntrantsStr, setMaxEntrantsStr] = useState("500");
  const [durationHours, setDurationHours] = useState("72");
  const [customDuration, setCustomDuration] = useState(false);
  const [customDaysStr, setCustomDaysStr] = useState("2");
  const [customHoursStr, setCustomHoursStr] = useState("0");
  const [tokenMode, setTokenMode] = useState<"native" | "usdt">("native");
  const [agentWalletInput, setAgentWalletInput] = useState("");

  const [usdtDecimals, setUsdtDecimals] = useState<number | null>(null);
  const [usdtDecimalsLoading, setUsdtDecimalsLoading] = useState(false);
  const [usdtDecimalsError, setUsdtDecimalsError] = useState<string | null>(null);

  const [chainBaseSec, setChainBaseSec] = useState<number | null>(null);

  // Auto-published terms + generated agent command (bound to immutable snapshot)
  const publishSeqRef = useRef(0);
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [prepared, setPrepared] = useState<PreparedCommand | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<"idle" | "copied" | "failed">("idle");

  // Secondary path: Binance Wallet direct create
  const [wallet, setWallet] = useState<ConnectedWalletState | null>(null);
  const [eligibilityBySender, setEligibilityBySender] = useState<CreatorEligibilityMap>({});
  const eligibilityReqSeqRef = useRef(0);
  const activeLookupTimersRef = useRef<Map<string, number>>(new Map());
  const activeRequestIdBySenderRef = useRef<Map<string, number>>(new Map());
  const prevActiveSendersRef = useRef<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [txStatus, setTxStatus] = useState<TxStatus>("idle");
  const [txHash, setTxHash] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [createdDropHref, setCreatedDropHref] = useState<string | null>(null);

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

  // Resolve normalized senders once:
  // - commandSender is shared by both primary eligibility lookup and BAW command generation
  //   (blank/invalid resolves to null => unknown placeholder `<AGENT_WALLET>`).
  // - connectedSender is checked independently for direct Binance Wallet submission.
  const connectedSender = useMemo(
    () => normalizeSenderAddress(wallet?.account),
    [wallet?.account]
  );
  const commandSender = useMemo(
    () => resolveCommandSender(agentWalletInput, connectedSender),
    [agentWalletInput, connectedSender]
  );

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

    // Cancel pending timers & invalidate in-flight lookups for inactive senders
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

    // Prune inactive senders so stale results cannot become active again on address switch
    setEligibilityBySender((prev) => pruneInactiveSenders(prev, activeList));

    // Start fresh lookups for newly active senders (resetting to unknown immediately)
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

  const primaryCreatorStatus = getSenderEligibility(eligibilityBySender, commandSender);
  const primaryCreatorChecking = isSenderChecking(eligibilityBySender, commandSender);
  const primaryCreatorHasNoAgentId = primaryCreatorStatus === "not_holder";
  const primaryCreatorIsHolder = primaryCreatorStatus === "holder";

  const walletStatus = getSenderEligibility(eligibilityBySender, connectedSender);
  const walletHasNoAgentId = walletStatus === "not_holder";

  // Verify on-chain decimals() === 18 whenever configured USDT is selected
  useEffect(() => {
    if (tokenMode !== "usdt") {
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
        setUsdtDecimalsError("Could not verify token decimals on-chain. Try again.");
      })
      .finally(() => {
        if (!cancelled) setUsdtDecimalsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tokenMode]);

  const formSnapshotKey = useMemo(
    () =>
      JSON.stringify({
        kind,
        title: title.trim(),
        extraDescription: extraDescription.trim(),
        prizeAmountStr: prizeAmountStr.trim(),
        drawBountyStr: drawBountyStr.trim(),
        slotPriceStr: slotPriceStr.trim(),
        maxSlotsStr: maxSlotsStr.trim(),
        maxEntrantsStr: maxEntrantsStr.trim(),
        durationHours: durationHours.trim(),
        tokenMode,
        commandSender: commandSender?.toLowerCase() ?? "",
        walletAccount: connectedSender?.toLowerCase() ?? "",
      }),
    [
      kind,
      title,
      extraDescription,
      prizeAmountStr,
      drawBountyStr,
      slotPriceStr,
      maxSlotsStr,
      maxEntrantsStr,
      durationHours,
      tokenMode,
      commandSender,
      connectedSender,
    ]
  );

  // Invalidate prepared command AND any in-flight publish whenever form inputs change
  useEffect(() => {
    publishSeqRef.current += 1;
    setPrepared(null);
    setPublishError(null);
    setCopyFeedback("idle");
  }, [formSnapshotKey]);

  const selectedToken: Address | null = useMemo(() => {
    if (tokenMode === "native") return ZERO_ADDRESS;
    if (tokenMode === "usdt" && ACTIVE_CHAIN.usdtAddress) return ACTIVE_CHAIN.usdtAddress;
    return null;
  }, [tokenMode]);

  const selectedTokenSymbol = tokenMode === "usdt" ? "USDT" : ACTIVE_CHAIN.nativeSymbol;

  const parsedHours = /^\d+$/.test(durationHours.trim()) ? Number(durationHours.trim()) : NaN;
  const validDuration =
    Number.isInteger(parsedHours) && parsedHours >= 1 && parsedHours <= MAX_HOURS;

  // Custom duration: whole days + hours, 1 hour .. MAX_DURATION (contract: endTime <= now + 30 days).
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

  const parsedDrawBountyWei = useMemo(() => {
    const trimmed = drawBountyStr.trim();
    if (trimmed === "" || trimmed === "0" || trimmed === "0.0") return 0n;
    return parseStrictDecimal(trimmed, 18);
  }, [drawBountyStr]);

  const parsedSlotPriceWei = useMemo(() => {
    const trimmed = slotPriceStr.trim();
    if (trimmed === "" || trimmed === "0" || trimmed === "0.0") return 0n;
    return parseStrictDecimal(trimmed, 18);
  }, [slotPriceStr]);

  const parsedMaxEntrants = /^\d+$/.test(maxEntrantsStr.trim()) ? Number(maxEntrantsStr.trim()) : NaN;
  const validMaxEntrants =
    Number.isInteger(parsedMaxEntrants) && parsedMaxEntrants >= 1 && parsedMaxEntrants <= MAX_ENTRANTS;

  const parsedMaxSlots = /^\d+$/.test(maxSlotsStr.trim()) ? Number(maxSlotsStr.trim()) : NaN;
  const validMaxSlots =
    Number.isInteger(parsedMaxSlots) && parsedMaxSlots >= 1 && parsedMaxSlots <= MAX_SLOTS;

  const fullDescription = useMemo(() => {
    const t = title.trim();
    const extra = extraDescription.trim();
    return extra ? `${t} — ${extra}` : t;
  }, [title, extraDescription]);

  const isNativeToken = selectedToken?.toLowerCase() === ZERO_ADDRESS.toLowerCase();
  const wrongChain = wallet && wallet.chainId !== ACTIVE_CHAIN.chainId;

  function validateForm(): string | null {
    const t = title.trim();
    if (!t) return "Add a title for your drop.";
    if (t.length > MAX_TITLE_CHARS) return `Title must be ${MAX_TITLE_CHARS} characters or fewer.`;
    if (fullDescription.length > MAX_DESCRIPTION_CHARS) {
      return `Title + description must be ${MAX_DESCRIPTION_CHARS} characters or fewer.`;
    }
    if (!validDuration) return `Duration must be between 1 and ${MAX_HOURS} hours (30 days).`;
    if (!selectedToken) return "Selected token is not available on this network.";
    if (!isNativeToken) {
      if (usdtDecimalsLoading) return "Verifying token decimals on-chain…";
      if (usdtDecimalsError || usdtDecimals !== 18) {
        return usdtDecimalsError || "Only 18-decimal tokens are supported.";
      }
    }
    if (kind === "raffle") {
      if (!parsedPrizeWei || parsedPrizeWei <= 0n) return "Enter a positive prize amount.";
      if (isUnsafeAmountWei(parsedPrizeWei)) {
        return "Prize amount is too large (maximum 1,000,000,000,000 tokens).";
      }
      if (parsedDrawBountyWei === null || parsedDrawBountyWei < MIN_DRAW_BOUNTY_WEI) {
        return `Draw bounty must be at least ${MIN_DRAW_BOUNTY_BNB} ${ACTIVE_CHAIN.nativeSymbol}.`;
      }
      if (parsedDrawBountyWei > MAX_DRAW_BOUNTY_WEI) {
        return `Draw bounty must be ${formatTokenAmount(MAX_DRAW_BOUNTY_WEI, ZERO_ADDRESS)} or less.`;
      }
      if (!validMaxEntrants) return `Max entrants must be between 1 and ${MAX_ENTRANTS}.`;
    } else {
      if (parsedSlotPriceWei === null) return "Enter 0 for free spots, or a valid price.";
      if (isUnsafeAmountWei(parsedSlotPriceWei)) {
        return "Price is too large (maximum 1,000,000,000,000 tokens).";
      }
      if (parsedSlotPriceWei === 0n && !isNativeToken) {
        return "Free spots must use native token (address 0).";
      }
      if (!validMaxSlots) return `Number of spots must be between 1 and ${MAX_SLOTS}.`;
    }
    return null;
  }

  async function publishAndBuildCommand(): Promise<PreparedCommand | null> {
    const validationErr = validateForm();
    if (validationErr) {
      setPublishError(validationErr);
      return null;
    }

    // Freeze an immutable snapshot of all form inputs for this publish request
    const seq = ++publishSeqRef.current;
    const snapKind = kind;
    const snapKey = formSnapshotKey;
    const snapDescription = fullDescription;
    const snapHours = parsedHours;
    const snapMaxCount = snapKind === "raffle" ? parsedMaxEntrants : parsedMaxSlots;
    const snapAmountWei = snapKind === "raffle" ? parsedPrizeWei! : parsedSlotPriceWei!;
    const snapDrawBountyWei = snapKind === "raffle" ? parsedDrawBountyWei! : 0n;
    const snapTokenAddr: Address =
      snapKind === "slot" && snapAmountWei === 0n ? ZERO_ADDRESS : selectedToken!;
    const snapFromAddr = commandSender ?? undefined;

    setPublishing(true);
    setPublishError(null);

    try {
      // Re-verify on-chain decimals() === 18 for any non-native token before publishing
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
              drawBountyWei: snapDrawBountyWei,
              endTime: freshEndTime,
              maxEntrants: snapMaxCount,
              prizeAmountWei: snapAmountWei,
              prizeToken: snapTokenAddr,
            })
          : buildSlotTerms({
              chainId: ACTIVE_CHAIN.chainId,
              description: snapDescription,
              endTime: freshEndTime,
              maxSlots: snapMaxCount,
              payToken: snapTokenAddr,
              priceWei: snapAmountWei,
            });

      // CP-11: publish terms automatically before showing/copying the command; block if publishing fails
      // publishTerms also verifies returned termsHash === locally computed hash
      const published = await publishTerms(builtTerms.doc);
      if (seq !== publishSeqRef.current) return null;
      if (published.termsHash.toLowerCase() !== builtTerms.hash.toLowerCase()) {
        throw new Error("Published rules hash did not match local terms. Please try again.");
      }

      const bundle =
        snapKind === "raffle"
          ? buildCreateRaffleBaw({
              prizeToken: snapTokenAddr,
              prizeAmountWei: snapAmountWei,
              drawBountyWei: snapDrawBountyWei,
              endTime: freshEndTime,
              maxEntrants: snapMaxCount,
              termsHash: published.termsHash,
              fromAddress: snapFromAddr,
              chain: ACTIVE_CHAIN,
            })
          : buildCreateSlotDropBaw({
              payToken: snapTokenAddr,
              priceWei: snapAmountWei,
              maxSlots: snapMaxCount,
              endTime: freshEndTime,
              termsHash: published.termsHash,
              fromAddress: snapFromAddr,
              chain: ACTIVE_CHAIN,
            });

      const next: PreparedCommand = {
        snapshotKey: snapKey,
        kind: snapKind,
        tokenAddr: snapTokenAddr,
        amountWei: snapAmountWei,
        drawBountyWei: snapDrawBountyWei,
        maxCount: snapMaxCount,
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

  async function handleCopyCreateCommand() {
    if (primaryCreatorHasNoAgentId) return;
    const cmd =
      prepared &&
      prepared.snapshotKey === formSnapshotKey &&
      // Rebuild terms + calldata if the prepared deadline is close or past (contract: endTime > block.timestamp).
      prepared.endTime > Math.floor(Date.now() / 1000) + 600
        ? prepared
        : await publishAndBuildCommand();
    if (!cmd) return;
    const ok = await copyTextToClipboard(cmd.bundle.agentPrompt);
    setCopyFeedback(ok ? "copied" : "failed");
    window.setTimeout(() => setCopyFeedback("idle"), 2800);
  }

  async function handleDirectWalletCreate() {
    if (!wallet || wrongChain || walletHasNoAgentId) return;
    setSubmitError(null);
    setTxHash(null);
    setTxStatus("idle");
    setCreatedDropHref(null);

    const cmd =
      prepared &&
      prepared.snapshotKey === formSnapshotKey &&
      // Rebuild terms + calldata if the prepared deadline is close or past (contract: endTime > block.timestamp).
      prepared.endTime > Math.floor(Date.now() / 1000) + 600
        ? prepared
        : await publishAndBuildCommand();
    if (!cmd) return;

    setSubmitting(true);
    try {
      const pc = getPublicClient();
      const wc = makeWalletClient(wallet.provider, wallet.account);
      const snapIsNative = cmd.tokenAddr.toLowerCase() === ZERO_ADDRESS.toLowerCase();

      if (cmd.kind === "raffle") {
        // ERC-20 prize requires exact-amount approve first (using immutable snapshot)
        if (!snapIsNative) {
          const allowance = await pc.readContract({
            address: cmd.tokenAddr,
            abi: ERC20_ABI,
            functionName: "allowance",
            args: [wallet.account, ACTIVE_CHAIN.yellowSlotAddress],
          });
          if (allowance < cmd.amountWei) {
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
            setTxHash(approveHash);
            setTxStatus("pending");
            const approveReceipt = await pc.waitForTransactionReceipt({
              hash: approveHash,
              timeout: 120_000,
            });
            if (approveReceipt.status === "reverted") {
              setTxStatus("reverted");
              setSubmitError(new Error("execution reverted"));
              return;
            }
          }
        }

        const exactValue = snapIsNative ? cmd.amountWei + cmd.drawBountyWei : cmd.drawBountyWei;

        await pc.simulateContract({
          address: ACTIVE_CHAIN.yellowSlotAddress,
          abi: YELLOW_SLOT_ABI,
          functionName: "createRaffle",
          args: [
            cmd.tokenAddr,
            cmd.amountWei,
            BigInt(cmd.endTime),
            cmd.maxCount,
            cmd.termsHash,
            cmd.drawBountyWei,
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
            cmd.maxCount,
            cmd.termsHash,
            cmd.drawBountyWei,
          ],
          value: exactValue,
          account: wallet.account,
          chain: wc.chain,
        });

        setTxHash(hash);
        setTxStatus("pending");
        const receipt = await pc.waitForTransactionReceipt({ hash, timeout: 120_000 });
        if (receipt.status === "reverted") {
          setTxStatus("reverted");
          setSubmitError(new Error("execution reverted"));
          return;
        }
        setTxStatus("confirmed");
        const events = parseEventLogs({
          abi: YELLOW_SLOT_ABI,
          eventName: "RaffleCreated",
          logs: receipt.logs,
        });
        const newId = events[0]?.args?.id;
        if (typeof newId === "bigint") {
          setCreatedDropHref(`/raffle?id=${newId.toString()}`);
        }
      } else {
        await pc.simulateContract({
          address: ACTIVE_CHAIN.yellowSlotAddress,
          abi: YELLOW_SLOT_ABI,
          functionName: "createSlotDrop",
          args: [
            cmd.tokenAddr,
            cmd.amountWei,
            cmd.maxCount,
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
            cmd.maxCount,
            BigInt(cmd.endTime),
            cmd.termsHash,
          ],
          account: wallet.account,
          chain: wc.chain,
        });

        setTxHash(hash);
        setTxStatus("pending");
        const receipt = await pc.waitForTransactionReceipt({ hash, timeout: 120_000 });
        if (receipt.status === "reverted") {
          setTxStatus("reverted");
          setSubmitError(new Error("execution reverted"));
          return;
        }
        setTxStatus("confirmed");
        const events = parseEventLogs({
          abi: YELLOW_SLOT_ABI,
          eventName: "SlotDropCreated",
          logs: receipt.logs,
        });
        const newId = events[0]?.args?.id;
        if (typeof newId === "bigint") {
          setCreatedDropHref(`/slot?id=${newId.toString()}`);
        }
      }
    } catch (err) {
      setSubmitError(err);
    } finally {
      setSubmitting(false);
    }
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
    <div style={{ display: "flex", flexDirection: "column", gap: 24, maxWidth: 680, width: "100%", marginInline: "auto" }}>
      <div>
        <h1 className="display page-title">Create a drop</h1>
        <p className="muted prose" style={{ margin: "6px 0 0", fontSize: 15 }}>
          Create a raffle or spot drop with your Binance Agent ID wallet.
        </p>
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
          Spots
        </button>
      </div>

      {/* Minimal form */}
      <div className="panel" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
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
            placeholder={kind === "raffle" ? "e.g. Weekend BNB Raffle" : "e.g. Beta Access Spots"}
          />
        </div>

        {kind === "raffle" ? (
          <div className="field">
            <label className="field-label" htmlFor="prize-amount">
              Prize amount ({selectedTokenSymbol})
            </label>
            <input
              id="prize-amount"
              type="text"
              inputMode="decimal"
              className="input input-mono"
              value={prizeAmountStr}
              onChange={(e) => setPrizeAmountStr(e.target.value)}
              placeholder="0.005"
            />
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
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
                placeholder="0 for free"
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="max-slots">
                Number of spots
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
              Pick between 1 hour and {MAX_CUSTOM_DAYS} days (the contract limit).
            </span>
          ) : (
            <span className="muted mono" style={{ fontSize: 12 }}>
              {estimatedEndTime !== null ? `Closes ${formatUtcDate(estimatedEndTime)}` : "Closes —"}
              {customDuration ? ` · 1 hour to ${MAX_CUSTOM_DAYS} days` : ""}
            </span>
          )}
        </div>

        {/* More options (collapsed) */}
        <details className="tech-details">
          <summary>More options</summary>
          <div style={{ display: "flex", flexDirection: "column", gap: 14, marginTop: 12 }}>
            <div className="field">
              <label className="field-label" htmlFor="token-select">
                Token
              </label>
              <select
                id="token-select"
                className="select"
                value={tokenMode}
                onChange={(e) => setTokenMode(e.target.value as "native" | "usdt")}
              >
                <option value="native">{ACTIVE_CHAIN.nativeSymbol} (native, 18 decimals)</option>
                {ACTIVE_CHAIN.usdtAddress && <option value="usdt">USDT (18 decimals)</option>}
              </select>
              {tokenMode === "usdt" && usdtDecimalsLoading && (
                <span className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                  Verifying token decimals on-chain…
                </span>
              )}
              {tokenMode === "usdt" && usdtDecimalsError && (
                <span className="text-error" style={{ fontSize: 12, marginTop: 4 }}>
                  {usdtDecimalsError}
                </span>
              )}
            </div>

            {kind === "raffle" && (
              <>
                <div className="field">
                  <label className="field-label" htmlFor="draw-bounty">
                    Draw bounty ({ACTIVE_CHAIN.nativeSymbol}, {MIN_DRAW_BOUNTY_BNB}–0.05)
                  </label>
                  <input
                    id="draw-bounty"
                    type="text"
                    inputMode="decimal"
                    className="input input-mono"
                    value={drawBountyStr}
                    onChange={(e) => setDrawBountyStr(e.target.value)}
                    placeholder={DEFAULT_DRAW_BOUNTY_BNB}
                  />
                  <span className="muted" style={{ fontSize: 12 }}>
                    Paid to the keeper or anyone who triggers the draw (covers gas).
                  </span>
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="max-entrants">
                    Max entrants (1–{MAX_ENTRANTS.toLocaleString("en-US")})
                  </label>
                  <input
                    id="max-entrants"
                    type="number"
                    min={1}
                    max={MAX_ENTRANTS}
                    step={1}
                    className="input input-mono"
                    value={maxEntrantsStr}
                    onChange={(e) => setMaxEntrantsStr(e.target.value)}
                  />
                </div>
              </>
            )}

            <div className="field">
              <label className="field-label" htmlFor="extra-desc">
                Description (optional)
              </label>
              <textarea
                id="extra-desc"
                className="textarea"
                maxLength={MAX_DESCRIPTION_CHARS}
                value={extraDescription}
                onChange={(e) => setExtraDescription(e.target.value)}
                placeholder="Any extra details or delivery notes..."
              />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="agent-wallet">
                Agent wallet address (optional)
              </label>
              <input
                id="agent-wallet"
                type="text"
                className="input input-mono"
                placeholder="0x…"
                value={agentWalletInput}
                onChange={(e) => setAgentWalletInput(e.target.value)}
                spellCheck={false}
                autoComplete="off"
              />
            </div>
          </div>
        </details>

        {/* Plain cost summary */}
        <div className="panel-inset" style={{ fontSize: 13 }}>
          {kind === "raffle" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <div>
                <strong>You pay:</strong> the prize (
                <span className="mono">
                  {parsedPrizeWei
                    ? formatTokenAmount(parsedPrizeWei, selectedToken ?? ZERO_ADDRESS, { exact: true })
                    : "—"}
                </span>
                )
                {parsedDrawBountyWei !== null && parsedDrawBountyWei > 0n && (
                  <>
                    {" "}
                    + draw bounty (
                    <span className="mono">
                      {formatTokenAmount(parsedDrawBountyWei, ZERO_ADDRESS, { exact: true })}
                    </span>
                    )
                  </>
                )}{" "}
                + gas.
              </div>
              <span className="muted">
                No draw deposit required. The draw bounty pays the gas for whoever triggers the draw
                (or returns to you if the raffle is cancelled or has no entries).
              </span>
            </div>
          ) : (
            <div className="muted">
              Creating a spot drop costs gas only. Paid spot proceeds go to your withdrawable balance.
            </div>
          )}
        </div>

        {publishError && (
          <div className="notice notice-error" role="alert">
            {publishError}{" "}
            <button
              type="button"
              className="text-btn-link"
              onClick={() => void publishAndBuildCommand()}
            >
              Try again
            </button>
          </div>
        )}

        {/* PRIMARY ACTION: Agent ID wallet command */}
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {primaryCreatorHasNoAgentId ? (
            <div className="notice notice-error" role="alert">
              You need an Agent ID to create a drop. Use your Binance Agent ID wallet (
              <code>baw</code>) with a registered Agent ID.{" "}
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
          ) : !primaryCreatorIsHolder ? (
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              {primaryCreatorChecking ? "Checking Agent ID…" : "Creators need an Agent ID."}
            </p>
          ) : null}

          {prepared && (
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <span className="stamp stamp-solid">Rules saved</span>
              <span className="muted" style={{ fontSize: 13 }}>
                Paste the command to your AI agent. It previews first and waits for your confirmation.
              </span>
            </div>
          )}

          <button
            type="button"
            className="btn btn-primary btn-lg btn-full"
            disabled={publishing || primaryCreatorHasNoAgentId}
            onClick={handleCopyCreateCommand}
          >
            {publishing
              ? "Saving rules…"
              : copyFeedback === "copied"
              ? "Copied create command"
              : copyFeedback === "failed"
              ? "Copy failed — open Technical details"
              : "Copy create command"}
          </button>

          {prepared && !primaryCreatorHasNoAgentId && (
            <details className="tech-details">
              <summary>Technical details (CLI, rules hash &amp; raw tx)</summary>
              <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}>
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

                <CopyBlock label="Agent prompt" content={prepared.bundle.agentPrompt} />

                {!prepared.bundle.bawSupported ? (
                  <>
                    <CopyBlock
                      label={`Raw transaction JSON (chain ${ACTIVE_CHAIN.chainId})`}
                      content={rawPayloadJson}
                    />
                    {prepared.bundle.approveStep && (
                      <CopyBlock
                        label="Example: 1a. Preview exact-amount approve (Mainnet format)"
                        content={prepared.bundle.approveStep.illustrativePreviewCmd}
                      />
                    )}
                    <CopyBlock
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
                          <CopyBlock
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
                        <CopyBlock label="1. Preview create" content={prepared.bundle.previewCmd} />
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
            </details>
          )}
        </div>

        {/* SECONDARY PATH: Use Binance Wallet */}
        <details className="tech-details">
          <summary>Use Binance Wallet</summary>
          <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 12 }}>
            <WalletBar wallet={wallet} onChange={setWallet} compact />

            {walletHasNoAgentId && (
              <div className="notice notice-error" role="alert">
                You need an Agent ID to create a drop. Use your Binance Agent ID wallet (
                <code>baw</code>) instead.{" "}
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
              className="btn btn-full"
              disabled={!wallet || !!wrongChain || submitting || publishing || walletHasNoAgentId}
              onClick={handleDirectWalletCreate}
            >
              {submitting
                ? "Confirm in Binance Wallet…"
                : kind === "raffle"
                ? "Create raffle with Binance Wallet"
                : "Create spot drop with Binance Wallet"}
            </button>

            {txHash && (
              <div className={txStatus === "reverted" ? "notice notice-error" : "notice"}>
                {txStatus === "pending" && "Waiting for confirmation: "}
                {txStatus === "confirmed" && "Drop created: "}
                {txStatus === "reverted" && "Transaction failed: "}
                <a
                  href={explorerTxUrl(txHash)}
                  target="_blank"
                  rel="noreferrer"
                  className="mono inline-link"
                >
                  {shortAddress(txHash)}
                </a>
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
