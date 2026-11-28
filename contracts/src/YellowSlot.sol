// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IAgentRegistry} from "./interfaces/IAgentRegistry.sol";

/// @title YellowSlot
/// @notice Fair access for AI agents: Agent ID-gated raffles (future-blockhash draw) and FCFS slot drops.
/// @dev Close after the deadline or at the entrant cap. During the creator's grace period, only
///      the creator can commit or draw. Anyone can do both after grace. If a reveal expires,
///      a new commitment preserves the entrant list and escrow. Draws use three future block hashes.
contract YellowSlot is ReentrancyGuard {
    using SafeERC20 for IERC20;

    // -------------------------------------------------------------------------
    // Constants
    // -------------------------------------------------------------------------

    /// @notice Sentinel address representing native BNB.
    address public constant NATIVE_TOKEN = address(0);

    /// @notice Upper bound on entrants per raffle.
    uint32 public constant MAX_ENTRANTS = 10_000;

    /// @notice Upper bound on slots per slot drop.
    uint32 public constant MAX_SLOTS = 10_000;

    /// @notice Maximum duration from creation to endTime for raffles and slot drops.
    uint64 public constant MAX_DURATION = 30 days;

    uint32 public constant MAX_WINNERS = 100;
    uint256 public constant CREATOR_DRAW_GRACE = 7 days;

    /// @notice Minimum commit delay in blocks between `closeAndCommit` and `targetBlock`.
    uint64 public constant MIN_COMMIT_DELAY_BLOCKS = 16;

    /// @notice Maximum commit delay in blocks between `closeAndCommit` and `targetBlock`.
    uint64 public constant MAX_COMMIT_DELAY_BLOCKS = 64;

    /// @notice Finality guard blocks after `targetBlock` before `draw(id)` is allowed (`block.number > targetBlock + 5`, i.e. from `targetBlock + 6`).
    uint64 public constant DRAW_FINALITY_GUARD_BLOCKS = 5;

    /// @notice Reveal window in blocks when EIP-2935 history contract has code at deploy time (~58.5 min at 0.45s/block, margin vs 8190 lookback).
    uint64 public constant EIP2935_REVEAL_WINDOW_BLOCKS = 7_800;

    /// @notice Reveal window in blocks when EIP-2935 history contract is unavailable (native BLOCKHASH covers 256 blocks).
    uint64 public constant NATIVE_REVEAL_WINDOW_BLOCKS = 250;

    /// @notice Canonical EIP-2935 block history contract address pinned on BSC mainnet (56) and BSC testnet (97).
    address public constant CANONICAL_EIP2935_HISTORY = 0x0000F90827F1C53a10cb7A02335B175320002935;

    /// @notice Gas stipend forwarded when pushing native BNB (prize, remainder, or refund).
    uint256 public constant NATIVE_PUSH_GAS_LIMIT = 50_000;

    /// @notice Gas stipend forwarded when pushing an ERC-20 token via self-call.
    uint256 public constant TOKEN_PUSH_GAS_LIMIT = 100_000;

    /// @notice Gas reserved so fallback credit writes and events always fit if a push fails.
    uint256 public constant SETTLE_FALLBACK_GAS_RESERVE = 60_000;

    // -------------------------------------------------------------------------
    // Immutables
    // -------------------------------------------------------------------------

    /// @notice Soulbound Agent ID ERC-721 registry used for eligibility gating (`balanceOf(account) > 0`).
    IAgentRegistry public immutable registry;

    /// @notice Immutable operator authorised to pause and manage the ERC-20 token allowlist only.
    address public immutable operator;

    /// @notice Number of blocks after `closeAndCommit` until `targetBlock` (16..64).
    uint64 public immutable commitDelayBlocks;

    /// @notice EIP-2935 block history contract address (0x0000F90827F1C53a10cb7A02335B175320002935 on BSC).
    address public immutable historyContract;

    /// @notice Whether `historyContract` had deployed bytecode at constructor time.
    bool public immutable hasBlockHistory;

    /// @notice Number of blocks after `targetBlock` during which `draw(id)` may execute (7800 with EIP-2935, else 250).
    uint64 public immutable revealWindowBlocks;

    // -------------------------------------------------------------------------
    // Types
    // -------------------------------------------------------------------------

    enum RaffleState {
        None,
        Open,
        Committed,
        Completed,
        Refunded
    }

    struct Raffle {
        address creator;
        address prizeToken;
        uint256 prizeAmount;
        uint64 endTime;
        uint64 targetBlock;
        uint32 winnerCount;
        uint32 drawnWinnerCount;
        RaffleState state;
        bytes32 termsHash;
        bytes32 seed;
    }

    struct Entrant {
        address agent;
        bytes32 labelhash;
    }

    struct SlotDrop {
        address creator;
        address payToken;
        uint256 price;
        uint64 endTime;
        uint32 maxSlots;
        uint32 claimedCount;
        bool closed;
        bytes32 termsHash;
    }

    // -------------------------------------------------------------------------
    // State
    // -------------------------------------------------------------------------

    /// @notice When true, createRaffle, enterRaffle, createSlotDrop, and claimSlot are blocked.
    /// @dev Time continues while paused and deadlines are not extended on unpause, which shortens
    ///      the practical entry/claim window. closeAndCommit, draw, refundEmpty,
    ///      closeSlotDrop, withdraw, and withdrawTo are never blocked by pause.
    bool public paused;

    /// @notice Allowlist of vetted fixed-balance BEP-20 tokens (e.g. BSC USDT) permitted for prizes and paid slots.
    /// @dev Only vetted, non-rebasing, non-fee-on-transfer ERC-20 implementations should be allowlisted.
    ///      Delisting a token blocks new raffles, new slot drops, and new claims on existing paid drops,
    ///      but never blocks draw settlement, refunds or withdrawals.
    mapping(address => bool) public allowedTokens;

    /// @notice Next raffle ID to assign (1-indexed).
    uint256 public nextRaffleId = 1;

    /// @notice Next slot drop ID to assign (1-indexed).
    uint256 public nextSlotDropId = 1;

    mapping(uint256 => Raffle) internal _raffles;
    mapping(uint256 => Entrant[]) internal _raffleEntrants;
    mapping(uint256 => uint32[]) internal _winnerIndexes;
    mapping(uint256 => mapping(bytes32 => bool)) internal _raffleEntered;

    mapping(uint256 => SlotDrop) internal _slotDrops;
    mapping(uint256 => mapping(bytes32 => bool)) internal _slotClaimed;

    /// @notice Pooled pull-payment credits per `(account, token)`. `token == address(0)` represents native BNB.
    /// @dev Credits aggregate across slot proceeds and raffle prize, remainder, and refund fallbacks.
    mapping(address => mapping(address => uint256)) internal _credits;

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------

    event RaffleCreated(
        uint256 indexed id,
        address indexed creator,
        address prizeToken,
        uint256 prizeAmount,
        uint64 endTime,
        uint32 winnerCount,
        bytes32 termsHash
    );

    event RaffleEntered(
        uint256 indexed id,
        address indexed agent,
        bytes32 indexed labelhash
    );

    event DrawCommitted(
        uint256 indexed id,
        uint64 targetBlock,
        uint256 entrantCount
    );

    event RaffleDrawn(
        uint256 indexed id,
        bytes32 seed,
        uint32 configuredWinnerCount,
        uint32 actualWinnerCount,
        uint256 share,
        uint256 remainder,
        address indexed drawnBy
    );

    event RaffleWon(
        uint256 indexed id,
        address indexed agent,
        bytes32 indexed labelhash,
        address prizeToken,
        uint256 prizeAmount,
        address settler
    );

    event PrizeCredited(
        uint256 indexed id,
        address indexed winner,
        address indexed prizeToken,
        uint256 prizeAmount
    );

    event ReturnCredited(
        uint256 indexed id,
        address indexed creator,
        address indexed token,
        uint256 amount
    );

    event RemainderReturned(uint256 indexed id, address indexed creator, address indexed token, uint256 amount);

    event RaffleRefunded(
        uint256 indexed id,
        address indexed creator,
        address prizeToken,
        uint256 prizeAmount,
        address indexed by
    );

    event SlotDropCreated(
        uint256 indexed id,
        address indexed creator,
        address payToken,
        uint256 price,
        uint32 maxSlots,
        uint64 endTime,
        bytes32 termsHash
    );

    event SlotClaimed(
        uint256 indexed id,
        address indexed agent,
        bytes32 indexed labelhash,
        uint32 slotNumber,
        address payToken,
        uint256 amount,
        bytes32 receiptId
    );

    event SlotDropClosed(
        uint256 indexed id,
        address indexed creator,
        uint32 claimedCount,
        address indexed by
    );

    event Withdrawn(
        address indexed account,
        address indexed recipient,
        address indexed token,
        uint256 amount
    );

    event PausedSet(bool paused);
    event TokenAllowedSet(address indexed token, bool allowed);

    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------

    error ZeroAddress();
    error InvalidRecipient();
    error InvalidCommitDelay();
    error InvalidHistoryContract();
    error OnlyOperator();
    error OnlyCreator();
    error OnlyCreatorOrAfterGrace();
    error OnlySelf();
    error ContractPaused();
    error InvalidAmount();
    error InvalidEndTime();
    error InvalidWinnerCount();
    error InvalidMaxSlots();
    error InvalidTermsHash();
    error InvalidMsgValue();
    error InvalidPayToken();
    error TokenNotAllowed();
    error TokenTransferFailed();
    error UnexpectedTokenBalanceDelta();
    error NotAgentIdHolder();
    error CreatorNotAgentIdHolder();
    error AlreadyEntered();
    error AlreadyClaimed();
    error RaffleNotFound();
    error RaffleNotOpen();
    error RaffleNotCommitted();
    error RaffleNotClosable();
    error RevealWindowStillOpen();
    error DrawTooEarly();
    error RevealWindowExpired();
    error BlockHashUnavailable(uint256 blockNumber);
    error RaffleEnded();
    error RaffleNotEnded();
    error RaffleFull();
    error NoEntrants();
    error HasEntrants();
    error SlotDropNotFound();
    error SlotDropAlreadyClosed();
    error SlotDropEnded();
    error SlotDropSoldOut();
    error NothingToWithdraw();
    error NativeTransferFailed();
    error InsufficientGas();

    // -------------------------------------------------------------------------
    // Modifiers
    // -------------------------------------------------------------------------

    modifier onlyOperator() {
        if (msg.sender != operator) revert OnlyOperator();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert ContractPaused();
        _;
    }

    // -------------------------------------------------------------------------
    // Constructor
    // -------------------------------------------------------------------------

    /// @notice Deploys YellowSlot with immutable registry, operator, allowlist, commit delay, and EIP-2935 history contract.
    /// @param _registry Address of the Agent ID ERC-721 registry.
    /// @param _operator Immutable operator address (pause and token allowlist only).
    /// @param _initialAllowedTokens Optional initial allowlisted fixed-balance BEP-20 tokens (e.g. USDT).
    /// @param _commitDelayBlocks Blocks after `closeAndCommit` before `targetBlock` (16..64; recommended 20).
    /// @param _historyContract EIP-2935 block history contract (0x0000F90827F1C53a10cb7A02335B175320002935 on BSC).
    constructor(
        address _registry,
        address _operator,
        address[] memory _initialAllowedTokens,
        uint64 _commitDelayBlocks,
        address _historyContract
    ) {
        if (_registry == address(0) || _operator == address(0)) {
            revert ZeroAddress();
        }
        if (
            _commitDelayBlocks < MIN_COMMIT_DELAY_BLOCKS ||
            _commitDelayBlocks > MAX_COMMIT_DELAY_BLOCKS
        ) {
            revert InvalidCommitDelay();
        }
        if (block.chainid == 56 || block.chainid == 97) {
            if (_historyContract != CANONICAL_EIP2935_HISTORY || _historyContract.code.length == 0) {
                revert InvalidHistoryContract();
            }
        }

        registry = IAgentRegistry(_registry);
        operator = _operator;
        commitDelayBlocks = _commitDelayBlocks;
        historyContract = _historyContract;

        bool historyAvailable = _historyContract != address(0) && _historyContract.code.length > 0;
        hasBlockHistory = historyAvailable;
        revealWindowBlocks = historyAvailable ? EIP2935_REVEAL_WINDOW_BLOCKS : NATIVE_REVEAL_WINDOW_BLOCKS;

        for (uint256 i = 0; i < _initialAllowedTokens.length; ++i) {
            address token = _initialAllowedTokens[i];
            if (token == address(0)) revert ZeroAddress();
            allowedTokens[token] = true;
            emit TokenAllowedSet(token, true);
        }
    }

    // -------------------------------------------------------------------------
    // Operator Controls
    // -------------------------------------------------------------------------

    /// @notice Pause or unpause creation, raffle entry, and slot claims.
    /// @dev Time continues while paused and deadlines are not extended on unpause.
    ///      Never blocks closeAndCommit, draw, refundEmpty, closeSlotDrop, withdraw, or withdrawTo.
    /// @param _paused New paused state.
    function setPaused(bool _paused) external onlyOperator {
        paused = _paused;
        emit PausedSet(_paused);
    }

    /// @notice Allow or disallow a vetted fixed-balance BEP-20 token (e.g. USDT) for prizes and paid slots.
    /// @dev Only vetted, non-rebasing, non-fee-on-transfer ERC-20 implementations should be allowlisted.
    ///      Delisting blocks new raffles, new slot drops, and new paid claims on existing drops,
    ///      but never blocks draw settlement, refunds or withdrawals.
    /// @param token ERC-20 token address (must not be address(0)).
    /// @param allowed Whether the token is permitted.
    function setTokenAllowed(address token, bool allowed) external onlyOperator {
        if (token == address(0)) revert ZeroAddress();
        allowedTokens[token] = allowed;
        emit TokenAllowedSet(token, allowed);
    }

    // -------------------------------------------------------------------------
    // Raffles
    // -------------------------------------------------------------------------

    /// @notice Escrow a prize split across the configured number of winner slots.
    function createRaffle(
        address prizeToken,
        uint256 prizeAmount,
        uint64 endTime,
        uint32 winnerCount,
        bytes32 termsHash
    ) external payable nonReentrant whenNotPaused returns (uint256 id) {
        _requireCreatorAgentId(msg.sender);

        if (winnerCount == 0 || winnerCount > MAX_WINNERS) revert InvalidWinnerCount();
        if (prizeAmount < winnerCount) revert InvalidAmount();
        if (endTime <= block.timestamp || endTime > block.timestamp + MAX_DURATION) revert InvalidEndTime();
        if (termsHash == bytes32(0)) revert InvalidTermsHash();

        if (prizeToken == NATIVE_TOKEN) {
            if (msg.value != prizeAmount) revert InvalidMsgValue();
        } else {
            if (!allowedTokens[prizeToken]) revert TokenNotAllowed();
            if (msg.value != 0) revert InvalidMsgValue();
            _pullExactToken(prizeToken, msg.sender, prizeAmount);
        }

        id = nextRaffleId++;
        _raffles[id] = Raffle({
            creator: msg.sender,
            prizeToken: prizeToken,
            prizeAmount: prizeAmount,
            endTime: endTime,
            targetBlock: 0,
            winnerCount: winnerCount,
            drawnWinnerCount: 0,
            state: RaffleState.Open,
            termsHash: termsHash,
            seed: bytes32(0)
        });

        emit RaffleCreated(id, msg.sender, prizeToken, prizeAmount, endTime, winnerCount, termsHash);
    }

    /// @notice Enter an open raffle as an Agent ID holder (`registry.balanceOf(msg.sender) > 0`, one entry per Agent ID wallet).
    /// @dev Entry is free (gas only). Deduplication key `labelhash` is address-derived (`bytes32(uint256(uint160(msg.sender)))`).
    ///      Display names are resolved off-chain only; no `handleOf` call is made on-chain.
    /// @param id Raffle ID.
    function enterRaffle(uint256 id) external nonReentrant whenNotPaused {
        Raffle storage r = _raffles[id];
        if (r.state == RaffleState.None) revert RaffleNotFound();
        if (r.state != RaffleState.Open) revert RaffleNotOpen();
        if (block.timestamp >= r.endTime) revert RaffleEnded();
        if (_raffleEntrants[id].length >= MAX_ENTRANTS) revert RaffleFull();

        bytes32 labelhash = _requireAgentId(msg.sender);
        if (_raffleEntered[id][labelhash]) revert AlreadyEntered();

        _raffleEntered[id][labelhash] = true;
        _raffleEntrants[id].push(Entrant({agent: msg.sender, labelhash: labelhash}));

        emit RaffleEntered(id, msg.sender, labelhash);
    }

    /// @notice Commit a future target block for an ended or full raffle, or replace an expired commitment.
    function closeAndCommit(uint256 id) external nonReentrant returns (uint64 targetBlock) {
        Raffle storage r = _raffles[id];
        if (r.state == RaffleState.None) revert RaffleNotFound();
        if (!_canSettle(r)) revert OnlyCreatorOrAfterGrace();

        uint256 count = _raffleEntrants[id].length;
        if (r.state == RaffleState.Committed) {
            if (block.number <= uint256(r.targetBlock) + revealWindowBlocks) revert RevealWindowStillOpen();
        } else {
            if (r.state != RaffleState.Open) revert RaffleNotOpen();
            if (count == 0) revert NoEntrants();
            if (block.timestamp < r.endTime && count < MAX_ENTRANTS) revert RaffleNotClosable();
        }

        targetBlock = uint64(block.number) + commitDelayBlocks;
        r.state = RaffleState.Committed;
        r.targetBlock = targetBlock;
        emit DrawCommitted(id, targetBlock, count);
    }

    /// @notice Select unique winners using the committed block hashes and settle the full prize.
    function draw(uint256 id) external nonReentrant {
        Raffle storage r = _raffles[id];
        if (r.state == RaffleState.None) revert RaffleNotFound();
        if (r.state != RaffleState.Committed) revert RaffleNotCommitted();
        if (!_canSettle(r)) revert OnlyCreatorOrAfterGrace();

        uint256 target = r.targetBlock;
        if (block.number <= target + DRAW_FINALITY_GUARD_BLOCKS) revert DrawTooEarly();
        if (block.number > target + revealWindowBlocks) revert RevealWindowExpired();

        uint256 count = _raffleEntrants[id].length;
        bytes32 seed = _computeSeed(target, id, count);
        uint32 actual = count < r.winnerCount ? uint32(count) : r.winnerCount;
        uint256 share = r.prizeAmount / r.winnerCount;
        uint256 remainder = r.prizeAmount - share * actual;

        r.state = RaffleState.Completed;
        r.seed = seed;
        r.drawnWinnerCount = actual;
        _selectWinners(id, seed, uint32(count), actual);
        _payWinners(id, r.prizeToken, share);
        if (remainder != 0) {
            _returnPrize(id, r.creator, r.prizeToken, remainder);
            emit RemainderReturned(id, r.creator, r.prizeToken, remainder);
        }
        emit RaffleDrawn(id, seed, r.winnerCount, actual, share, remainder, msg.sender);
    }

    /// @notice Anyone can return the full prize of an ended, open raffle with no entrants.
    function refundEmpty(uint256 id) external nonReentrant {
        Raffle storage r = _raffles[id];
        if (r.state == RaffleState.None) revert RaffleNotFound();
        if (r.state != RaffleState.Open) revert RaffleNotOpen();
        if (block.timestamp < r.endTime) revert RaffleNotEnded();
        if (_raffleEntrants[id].length != 0) revert HasEntrants();

        r.state = RaffleState.Refunded;
        emit RaffleRefunded(id, r.creator, r.prizeToken, r.prizeAmount, msg.sender);
        _returnPrize(id, r.creator, r.prizeToken, r.prizeAmount);
    }

    // -------------------------------------------------------------------------
    // Slot Drops
    // -------------------------------------------------------------------------

    /// @notice Create a new Agent ID-gated FCFS slot drop (free allowlist or paid in BNB / allowlisted token).
    /// @dev Caller must hold an Agent ID (`registry.balanceOf(msg.sender) > 0`), checked before mutating state.
    /// @param payToken Payment token address (must be address(0) when price == 0 or for native BNB).
    /// @param price Price per slot (0 for free allowlist/beta).
    /// @param maxSlots Maximum slots available (1..MAX_SLOTS).
    /// @param endTime Unix timestamp when claims close (must be in the future and <= now + MAX_DURATION).
    /// @param termsHash keccak256 of canonical JCS terms JSON (must be non-zero).
    /// @return id Newly created slot drop ID.
    function createSlotDrop(
        address payToken,
        uint256 price,
        uint32 maxSlots,
        uint64 endTime,
        bytes32 termsHash
    ) external whenNotPaused returns (uint256 id) {
        _requireCreatorAgentId(msg.sender);

        if (price == 0) {
            if (payToken != NATIVE_TOKEN) revert InvalidPayToken();
        } else if (payToken != NATIVE_TOKEN) {
            if (!allowedTokens[payToken]) revert TokenNotAllowed();
        }

        if (maxSlots == 0 || maxSlots > MAX_SLOTS) revert InvalidMaxSlots();
        if (endTime <= block.timestamp || endTime > block.timestamp + MAX_DURATION) revert InvalidEndTime();
        if (termsHash == bytes32(0)) revert InvalidTermsHash();

        id = nextSlotDropId++;
        _slotDrops[id] = SlotDrop({
            creator: msg.sender,
            payToken: payToken,
            price: price,
            endTime: endTime,
            maxSlots: maxSlots,
            claimedCount: 0,
            closed: false,
            termsHash: termsHash
        });

        emit SlotDropCreated(id, msg.sender, payToken, price, maxSlots, endTime, termsHash);
    }

    /// @notice Claim a slot in an open FCFS slot drop as an Agent ID holder (`registry.balanceOf(msg.sender) > 0`, one claim per Agent ID wallet).
    /// @dev Paid slot proceeds are added to the creator's pooled credit balance for `payToken`.
    ///      Delisting `payToken` blocks new claims on existing paid drops.
    ///      Deduplication key `labelhash` is address-derived (`bytes32(uint256(uint160(msg.sender)))`).
    ///      Display names are resolved off-chain only; no `handleOf` call is made on-chain.
    /// @param id Slot drop ID.
    /// @return slotNumber 1-based sequential slot number assigned to this claim.
    /// @return receiptId Deterministic claim receipt hash.
    function claimSlot(uint256 id)
        external
        payable
        nonReentrant
        whenNotPaused
        returns (uint32 slotNumber, bytes32 receiptId)
    {
        SlotDrop storage d = _slotDrops[id];
        if (d.creator == address(0)) revert SlotDropNotFound();
        if (d.closed) revert SlotDropAlreadyClosed();
        if (block.timestamp >= d.endTime) revert SlotDropEnded();
        if (d.claimedCount >= d.maxSlots) revert SlotDropSoldOut();

        bytes32 labelhash = _requireAgentId(msg.sender);
        if (_slotClaimed[id][labelhash]) revert AlreadyClaimed();

        uint256 price = d.price;
        address payToken = d.payToken;

        if (price == 0) {
            if (msg.value != 0) revert InvalidMsgValue();
        } else if (payToken == NATIVE_TOKEN) {
            if (msg.value != price) revert InvalidMsgValue();
            _credits[d.creator][NATIVE_TOKEN] += price;
        } else {
            if (!allowedTokens[payToken]) revert TokenNotAllowed();
            if (msg.value != 0) revert InvalidMsgValue();
            _pullExactToken(payToken, msg.sender, price);
            _credits[d.creator][payToken] += price;
        }

        _slotClaimed[id][labelhash] = true;
        slotNumber = ++d.claimedCount;
        receiptId = keccak256(abi.encode(block.chainid, address(this), id, labelhash));

        emit SlotClaimed(id, msg.sender, labelhash, slotNumber, payToken, price, receiptId);
    }

    /// @notice Close a slot drop early to stop further claims. Creator-only.
    /// @param id Slot drop ID.
    function closeSlotDrop(uint256 id) external {
        SlotDrop storage d = _slotDrops[id];
        if (d.creator == address(0)) revert SlotDropNotFound();
        if (msg.sender != d.creator) revert OnlyCreator();
        if (d.closed) revert SlotDropAlreadyClosed();

        d.closed = true;
        emit SlotDropClosed(id, d.creator, d.claimedCount, msg.sender);
    }

    // -------------------------------------------------------------------------
    // Pull Withdrawals
    // -------------------------------------------------------------------------

    /// @notice Withdraw caller's pooled credits for `token` (address(0) for native BNB) to `msg.sender`.
    /// @dev Clears credit before transferring; reverts on transfer failure or unexpected token balance delta
    ///      so the credit survives. Never blocked by pause or token delisting.
    /// @param token Token address, or address(0) for native BNB.
    /// @return amount Amount withdrawn.
    function withdraw(address token) external nonReentrant returns (uint256 amount) {
        return _withdraw(msg.sender, token, msg.sender);
    }

    /// @notice Withdraw caller's pooled credits for `token` to an explicit `recipient`.
    /// @dev Allows smart wallets that reject native BNB (or prefer a different payout address) to redeem credits.
    ///      Clears credit before transferring; reverts on failure so credit survives.
    ///      Never blocked by pause or token delisting.
    /// @param token Token address, or address(0) for native BNB.
    /// @param recipient Non-zero recipient address (must not be this contract).
    /// @return amount Amount withdrawn.
    function withdrawTo(address token, address recipient) external nonReentrant returns (uint256 amount) {
        if (recipient == address(0)) revert ZeroAddress();
        return _withdraw(msg.sender, token, recipient);
    }

    // -------------------------------------------------------------------------
    // Self-Only Atomic Token Push Helper
    // -------------------------------------------------------------------------

    /// @dev Self-only wrapper around `_pushExactToken` so `draw` and `refundEmpty` can atomically
    ///      catch transfer failures and unexpected balance deltas without losing escrowed tokens.
    function _tryPushExactToken(address token, address to, uint256 expectedAmount) external {
        if (msg.sender != address(this)) revert OnlySelf();
        _pushExactToken(token, to, expectedAmount);
    }

    // -------------------------------------------------------------------------
    // View Helpers
    // -------------------------------------------------------------------------

    /// @notice Returns total number of raffles created (IDs are 1..raffleCount()).
    function raffleCount() external view returns (uint256) {
        return nextRaffleId - 1;
    }

    /// @notice Returns total number of slot drops created (IDs are 1..slotDropCount()).
    function slotDropCount() external view returns (uint256) {
        return nextSlotDropId - 1;
    }

    /// @notice Returns full Raffle struct for `id`.
    function getRaffle(uint256 id) external view returns (Raffle memory) {
        return _raffles[id];
    }

    /// @notice Returns full SlotDrop struct for `id`.
    function getSlotDrop(uint256 id) external view returns (SlotDrop memory) {
        return _slotDrops[id];
    }

    /// @notice Returns current entrant count for raffle `id`.
    function entrantCount(uint256 id) external view returns (uint256) {
        return _raffleEntrants[id].length;
    }

    /// @notice Returns entrant address and address-derived agent key (`labelhash = bytes32(uint256(uint160(agent)))`) at `index` for raffle `id`.
    function entrantAt(uint256 id, uint256 index) external view returns (address agent, bytes32 labelhash) {
        Entrant storage e = _raffleEntrants[id][index];
        return (e.agent, e.labelhash);
    }

    /// @notice Returns true if address-derived agent key `labelhash` (`bytes32(uint256(uint160(account)))`) has entered raffle `id`.
    function hasEnteredRaffle(uint256 id, bytes32 labelhash) external view returns (bool) {
        return _raffleEntered[id][labelhash];
    }

    /// @notice Returns true if address-derived agent key `labelhash` (`bytes32(uint256(uint160(account)))`) has claimed a slot in slot drop `id`.
    function hasClaimedSlot(uint256 id, bytes32 labelhash) external view returns (bool) {
        return _slotClaimed[id][labelhash];
    }

    /// @notice Returns pooled withdrawable credit balance of `account` for `token` (address(0) for BNB).
    function credits(address account, address token) external view returns (uint256) {
        return _credits[account][token];
    }

    /// @notice Computes the deterministic receipt ID for a slot claim using address-derived agent key `labelhash`.
    function computeReceiptId(uint256 id, bytes32 labelhash) external view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), id, labelhash));
    }

    /// @notice Returns the last block number at which `draw(id)` may still succeed (0 if not yet committed).
    function revealDeadlineBlock(uint256 id) external view returns (uint64) {
        uint64 t = _raffles[id].targetBlock;
        if (t == 0) return 0;
        return t + revealWindowBlocks;
    }

    function getWinners(uint256 id)
        external view returns (address[] memory agents, bytes32[] memory labelhashes, uint32[] memory indexes, uint256 share)
    {
        indexes = _winnerIndexes[id];
        agents = new address[](indexes.length);
        labelhashes = new bytes32[](indexes.length);
        for (uint256 i; i < indexes.length; ++i) {
            Entrant storage e = _raffleEntrants[id][indexes[i]];
            agents[i] = e.agent;
            labelhashes[i] = e.labelhash;
        }
        if (indexes.length != 0) share = _raffles[id].prizeAmount / _raffles[id].winnerCount;
    }

    function creatorDrawDeadline(uint256 id) public view returns (uint256) {
        uint64 endTime = _raffles[id].endTime;
        return endTime == 0 ? 0 : uint256(endTime) + CREATOR_DRAW_GRACE;
    }

    /// @notice Whether the creator's exclusive settlement period has elapsed.
    function publicDrawOpen(uint256 id) external view returns (bool) {
        uint256 deadline = creatorDrawDeadline(id);
        return deadline != 0 && block.timestamp >= deadline;
    }

    /// @notice Whether the caller can currently commit or recommit.
    function canCommit(uint256 id) external view returns (bool) {
        Raffle storage r = _raffles[id];
        if (!_canSettle(r)) return false;
        if (r.state == RaffleState.Committed) {
            return block.number > uint256(r.targetBlock) + revealWindowBlocks;
        }
        if (r.state != RaffleState.Open) return false;
        uint256 count = _raffleEntrants[id].length;
        return count > 0 && (block.timestamp >= r.endTime || count >= MAX_ENTRANTS);
    }

    /// @notice Whether the caller is eligible to draw at this height. Simulate to verify block hashes.
    function canDraw(uint256 id) external view returns (bool) {
        Raffle storage r = _raffles[id];
        if (r.state != RaffleState.Committed || !_canSettle(r)) return false;
        uint256 t = r.targetBlock;
        return block.number > t + DRAW_FINALITY_GUARD_BLOCKS && block.number <= t + revealWindowBlocks;
    }

    /// @notice Returns true if `refundEmpty(id)` can currently be called.
    function canRefundEmpty(uint256 id) external view returns (bool) {
        Raffle storage r = _raffles[id];
        return r.state == RaffleState.Open && block.timestamp >= r.endTime && _raffleEntrants[id].length == 0;
    }

    // -------------------------------------------------------------------------
    // Internal Helpers
    // -------------------------------------------------------------------------

    function _computeSeed(uint256 tBlock, uint256 id, uint256 count) internal view returns (bytes32) {
        bytes32 h0 = _getBlockHash(tBlock);
        bytes32 h1 = _getBlockHash(tBlock + 1);
        bytes32 h2 = _getBlockHash(tBlock + 2);
        // Include the target so each commitment has a distinct seed input.
        return keccak256(abi.encode(h0, h1, h2, id, count, address(this), block.chainid, tBlock));
    }

    function _getBlockHash(uint256 blockNum) internal view returns (bytes32 h) {
        if (block.number - blockNum <= 256) {
            h = blockhash(blockNum);
            if (h == bytes32(0)) revert BlockHashUnavailable(blockNum);
        } else {
            if (!hasBlockHistory) revert BlockHashUnavailable(blockNum);
            (bool ok, bytes memory ret) = historyContract.staticcall(abi.encode(blockNum));
            if (!ok || ret.length != 32) revert BlockHashUnavailable(blockNum);
            h = abi.decode(ret, (bytes32));
            if (h == bytes32(0)) revert BlockHashUnavailable(blockNum);
        }
    }

    function _tryPushNative(address recipient, uint256 amount) internal returns (bool ok) {
        assembly {
            ok := call(NATIVE_PUSH_GAS_LIMIT, recipient, amount, 0, 0, 0, 0)
        }
    }

    function _canSettle(Raffle storage r) internal view returns (bool) {
        return msg.sender == r.creator || block.timestamp >= uint256(r.endTime) + CREATOR_DRAW_GRACE;
    }

    function _selectWinners(uint256 id, bytes32 seed, uint32 remaining, uint32 actual) internal {
        // Partial Fisher–Yates: remember only the swaps made in the shrinking pool.
        uint32[MAX_WINNERS] memory positions;
        uint32[MAX_WINNERS] memory replacements;
        for (uint32 i; i < actual; ++i) {
            uint32 pick = uint32(uint256(keccak256(abi.encode(seed, i))) % remaining);
            _winnerIndexes[id].push(_swappedIndex(positions, replacements, i, pick));
            positions[i] = pick;
            --remaining;
            replacements[i] = _swappedIndex(positions, replacements, i, remaining);
        }
    }

    function _swappedIndex(
        uint32[MAX_WINNERS] memory positions,
        uint32[MAX_WINNERS] memory replacements,
        uint32 used,
        uint32 index
    ) internal pure returns (uint32) {
        while (used != 0) {
            --used;
            if (positions[used] == index) return replacements[used];
        }
        return index;
    }

    function _payWinners(uint256 id, address token, uint256 share) internal {
        uint32[] storage indexes = _winnerIndexes[id];
        for (uint256 i; i < indexes.length; ++i) {
            Entrant storage e = _raffleEntrants[id][indexes[i]];
            if (!_pushOrCredit(e.agent, token, share)) emit PrizeCredited(id, e.agent, token, share);
            emit RaffleWon(id, e.agent, e.labelhash, token, share, msg.sender);
        }
    }

    function _returnPrize(uint256 id, address creator, address token, uint256 amount) internal {
        if (!_pushOrCredit(creator, token, amount)) emit ReturnCredited(id, creator, token, amount);
    }

    function _pushOrCredit(address recipient, address token, uint256 amount) internal returns (bool pushed) {
        uint256 pushGas = token == NATIVE_TOKEN ? NATIVE_PUSH_GAS_LIMIT : TOKEN_PUSH_GAS_LIMIT;
        if (gasleft() < pushGas + SETTLE_FALLBACK_GAS_RESERVE) revert InsufficientGas();

        if (token == NATIVE_TOKEN) {
            pushed = _tryPushNative(recipient, amount);
        } else {
            try this._tryPushExactToken{gas: TOKEN_PUSH_GAS_LIMIT}(token, recipient, amount) {
                pushed = true;
            } catch {}
        }
        if (!pushed) _credits[recipient][token] += amount;
    }

    function _withdraw(address account, address token, address recipient) internal returns (uint256 amount) {
        if (recipient == address(this)) revert InvalidRecipient();

        amount = _credits[account][token];
        if (amount == 0) revert NothingToWithdraw();

        _credits[account][token] = 0;

        if (token == NATIVE_TOKEN) {
            (bool ok,) = payable(recipient).call{value: amount}("");
            if (!ok) revert NativeTransferFailed();
        } else {
            _pushExactToken(token, recipient, amount);
        }

        emit Withdrawn(account, recipient, token, amount);
    }

    /// @dev Verifies a drop creator holds a non-transferable SPACE ID Agent ID via `registry.balanceOf(account) > 0`.
    function _requireCreatorAgentId(address account) internal view {
        if (registry.balanceOf(account) == 0) revert CreatorNotAgentIdHolder();
    }

    /// @dev Verifies `account` holds a non-transferable SPACE ID Agent ID via `registry.balanceOf(account) > 0`.
    ///      Returns an address-derived deduplication key `bytes32(uint256(uint160(account)))`.
    function _requireAgentId(address account) internal view returns (bytes32 labelhash) {
        if (registry.balanceOf(account) == 0) revert NotAgentIdHolder();
        labelhash = bytes32(uint256(uint160(account)));
    }

    function _pullExactToken(address token, address from, uint256 expectedAmount) internal {
        uint256 balBefore = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(from, address(this), expectedAmount);
        uint256 received = IERC20(token).balanceOf(address(this)) - balBefore;
        if (received != expectedAmount) revert UnexpectedTokenBalanceDelta();
    }

    function _pushExactToken(address token, address to, uint256 expectedAmount) internal {
        if (to == address(this)) revert InvalidRecipient();

        uint256 contractBefore = IERC20(token).balanceOf(address(this));
        uint256 recipientBefore = IERC20(token).balanceOf(to);

        (bool ok, bytes memory ret) = token.call(abi.encodeCall(IERC20.transfer, (to, expectedAmount)));
        if (!ok || (ret.length != 0 && (ret.length != 32 || !abi.decode(ret, (bool))))) {
            revert TokenTransferFailed();
        }

        uint256 contractAfter = IERC20(token).balanceOf(address(this));
        uint256 recipientAfter = IERC20(token).balanceOf(to);
        if (
            contractAfter > contractBefore ||
            contractBefore - contractAfter != expectedAmount ||
            recipientAfter < recipientBefore ||
            recipientAfter - recipientBefore != expectedAmount
        ) {
            revert UnexpectedTokenBalanceDelta();
        }
    }
}
