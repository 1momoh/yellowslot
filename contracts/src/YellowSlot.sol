// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IAgentRegistry} from "./interfaces/IAgentRegistry.sol";

/// @title YellowSlot
/// @notice Fair access for AI agents: Agent ID-gated raffles (future-blockhash draw) and FCFS slot drops.
/// @dev Raffles use a free commit-and-reveal future-blockhash draw:
///      1. Entries close when `endTime` is reached or `maxEntrants` is filled.
///      2. Anyone calls `closeAndCommit(id)` to freeze the entrant list and commit `targetBlock = block.number + commitDelayBlocks`.
///      3. Once `block.number > targetBlock + 5` (i.e. from `targetBlock + 6`) and within `revealWindowBlocks`,
///         anyone calls `draw(id)` to derive
///         `seed = keccak256(abi.encode(h0, h1, h2, id, entrantCount, address(this), block.chainid))` from the block hashes
///         of `targetBlock`, `targetBlock + 1`, and `targetBlock + 2` (using native `blockhash` within 256 blocks and
///         EIP-2935 block history contract beyond 256 blocks when deployed). Winner selection, prize payout, and
///         caller `drawBounty` settlement happen in the same transaction.
///      4. If the reveal window expires without a draw, anyone can call `voidRaffle(id)` to permanently void the raffle
///         (no re-roll ever) and return prize + bounty to the creator. Empty raffles can be refunded immediately after
///         `endTime` via `refundEmpty(id)`.
///      `block.prevrandao` / `block.difficulty` is never used.
///      Credits are pooled per `(account, token)` across raffle prize/bounty/refund fallbacks and paid slot-drop proceeds.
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

    /// @notice Minimum native BNB draw bounty required for every raffle so drawing is always profitable.
    uint256 public constant MIN_DRAW_BOUNTY = 0.0005 ether;

    /// @notice Maximum native BNB draw bounty a raffle creator can attach.
    uint256 public constant MAX_DRAW_BOUNTY = 0.05 ether;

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

    /// @notice Gas stipend forwarded when pushing native BNB (prize, bounty, or refund).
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
        Voided,
        Refunded
    }

    struct Raffle {
        address creator;
        address prizeToken;
        uint256 prizeAmount;
        uint256 drawBounty;
        uint64 endTime;
        uint64 targetBlock;
        uint32 maxEntrants;
        uint32 winnerIndex;
        RaffleState state;
        bytes32 termsHash;
        bytes32 seed;
        address winner;
        bytes32 winnerLabelhash;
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
    ///      the practical entry/claim window. closeAndCommit, draw, voidRaffle, refundEmpty,
    ///      closeSlotDrop, withdraw, and withdrawTo are never blocked by pause.
    bool public paused;

    /// @notice Allowlist of vetted fixed-balance BEP-20 tokens (e.g. BSC USDT) permitted for prizes and paid slots.
    /// @dev Only vetted, non-rebasing, non-fee-on-transfer ERC-20 implementations should be allowlisted.
    ///      Delisting a token blocks new raffles, new slot drops, and new claims on existing paid drops,
    ///      but never blocks draw settlement, refunds, voids, or withdrawals.
    mapping(address => bool) public allowedTokens;

    /// @notice Next raffle ID to assign (1-indexed).
    uint256 public nextRaffleId = 1;

    /// @notice Next slot drop ID to assign (1-indexed).
    uint256 public nextSlotDropId = 1;

    mapping(uint256 => Raffle) internal _raffles;
    mapping(uint256 => Entrant[]) internal _raffleEntrants;
    mapping(uint256 => mapping(bytes32 => bool)) internal _raffleEntered;

    mapping(uint256 => SlotDrop) internal _slotDrops;
    mapping(uint256 => mapping(bytes32 => bool)) internal _slotClaimed;

    /// @notice Pooled pull-payment credits per `(account, token)`. `token == address(0)` represents native BNB.
    /// @dev Credits aggregate across a creator's slot drops, raffle refund/void fallbacks,
    ///      bounty fallbacks, and fallback raffle prize credits.
    mapping(address => mapping(address => uint256)) internal _credits;

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------

    event RaffleCreated(
        uint256 indexed id,
        address indexed creator,
        address prizeToken,
        uint256 prizeAmount,
        uint256 drawBounty,
        uint64 endTime,
        uint32 maxEntrants,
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
        uint32 winnerIndex,
        address indexed winner,
        address indexed bountyPaidTo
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

    event BountyCredited(
        uint256 indexed id,
        address indexed recipient,
        uint256 amount
    );

    event ReturnCredited(
        uint256 indexed id,
        address indexed creator,
        address indexed token,
        uint256 amount
    );

    event RaffleVoided(
        uint256 indexed id,
        address indexed creator,
        address prizeToken,
        uint256 prizeAmount,
        uint256 drawBounty,
        address indexed by
    );

    event RaffleRefunded(
        uint256 indexed id,
        address indexed creator,
        address prizeToken,
        uint256 prizeAmount,
        uint256 drawBounty,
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
    error DrawBountyTooLow();
    error DrawBountyTooHigh();
    error OnlyOperator();
    error OnlyCreator();
    error OnlySelf();
    error ContractPaused();
    error InvalidAmount();
    error InvalidEndTime();
    error InvalidMaxEntrants();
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
    error RaffleNotVoidable();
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
    ///      Never blocks closeAndCommit, draw, voidRaffle, refundEmpty, closeSlotDrop, withdraw, or withdrawTo.
    /// @param _paused New paused state.
    function setPaused(bool _paused) external onlyOperator {
        paused = _paused;
        emit PausedSet(_paused);
    }

    /// @notice Allow or disallow a vetted fixed-balance BEP-20 token (e.g. USDT) for prizes and paid slots.
    /// @dev Only vetted, non-rebasing, non-fee-on-transfer ERC-20 implementations should be allowlisted.
    ///      Delisting blocks new raffles, new slot drops, and new paid claims on existing drops,
    ///      but never blocks draw settlement, refunds, voids, or withdrawals.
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

    /// @notice Create a new Agent ID-gated raffle and escrow its prize plus mandatory native BNB draw bounty.
    /// @dev Caller must hold an Agent ID (`registry.balanceOf(msg.sender) > 0`), checked before taking funds or mutating state.
    ///      For BNB prizes, msg.value must equal `prizeAmount + drawBounty`.
    ///      For allowlisted ERC-20 prizes, msg.value must equal `drawBounty` and exact tokens are pulled.
    ///      `drawBounty` must be between `MIN_DRAW_BOUNTY` (0.0005 BNB) and `MAX_DRAW_BOUNTY` (0.05 BNB).
    /// @param prizeToken Prize token address, or address(0) for native BNB.
    /// @param prizeAmount Prize amount (must be > 0).
    /// @param endTime Unix timestamp when entry closes (must be in the future and <= now + MAX_DURATION).
    /// @param maxEntrants Maximum number of entrants (1..MAX_ENTRANTS).
    /// @param termsHash keccak256 of canonical JCS terms JSON (must be non-zero).
    /// @param drawBounty Native BNB reward paid to whoever triggers `draw(id)` (MIN_DRAW_BOUNTY..MAX_DRAW_BOUNTY).
    /// @return id Newly created raffle ID.
    function createRaffle(
        address prizeToken,
        uint256 prizeAmount,
        uint64 endTime,
        uint32 maxEntrants,
        bytes32 termsHash,
        uint256 drawBounty
    ) external payable nonReentrant whenNotPaused returns (uint256 id) {
        _requireCreatorAgentId(msg.sender);

        if (prizeAmount == 0) revert InvalidAmount();
        if (drawBounty < MIN_DRAW_BOUNTY) revert DrawBountyTooLow();
        if (drawBounty > MAX_DRAW_BOUNTY) revert DrawBountyTooHigh();
        if (endTime <= block.timestamp || endTime > block.timestamp + MAX_DURATION) revert InvalidEndTime();
        if (maxEntrants == 0 || maxEntrants > MAX_ENTRANTS) revert InvalidMaxEntrants();
        if (termsHash == bytes32(0)) revert InvalidTermsHash();

        if (prizeToken == NATIVE_TOKEN) {
            if (msg.value != prizeAmount + drawBounty) revert InvalidMsgValue();
        } else {
            if (!allowedTokens[prizeToken]) revert TokenNotAllowed();
            if (msg.value != drawBounty) revert InvalidMsgValue();
            _pullExactToken(prizeToken, msg.sender, prizeAmount);
        }

        id = nextRaffleId++;
        _raffles[id] = Raffle({
            creator: msg.sender,
            prizeToken: prizeToken,
            prizeAmount: prizeAmount,
            drawBounty: drawBounty,
            endTime: endTime,
            targetBlock: 0,
            maxEntrants: maxEntrants,
            winnerIndex: 0,
            state: RaffleState.Open,
            termsHash: termsHash,
            seed: bytes32(0),
            winner: address(0),
            winnerLabelhash: bytes32(0)
        });

        emit RaffleCreated(id, msg.sender, prizeToken, prizeAmount, drawBounty, endTime, maxEntrants, termsHash);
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
        if (_raffleEntrants[id].length >= r.maxEntrants) revert RaffleFull();

        bytes32 labelhash = _requireAgentId(msg.sender);
        if (_raffleEntered[id][labelhash]) revert AlreadyEntered();

        _raffleEntered[id][labelhash] = true;
        _raffleEntrants[id].push(Entrant({agent: msg.sender, labelhash: labelhash}));

        emit RaffleEntered(id, msg.sender, labelhash);
    }

    /// @notice Freeze the entrant list and commit a future target block for an ended or full raffle with >= 1 entrant.
    /// @dev Permissionless and never blocked by pause. Sets `targetBlock = block.number + commitDelayBlocks`.
    ///      If `entrantCount == 0` after `endTime`, call `refundEmpty(id)` instead.
    /// @param id Raffle ID.
    /// @return targetBlock First of the three consecutive future blocks used to derive the draw seed.
    function closeAndCommit(uint256 id) external returns (uint64 targetBlock) {
        Raffle storage r = _raffles[id];
        if (r.state == RaffleState.None) revert RaffleNotFound();
        if (r.state != RaffleState.Open) revert RaffleNotOpen();

        uint256 count = _raffleEntrants[id].length;
        if (count == 0) revert NoEntrants();
        if (block.timestamp < r.endTime && count < r.maxEntrants) revert RaffleNotClosable();

        targetBlock = uint64(block.number) + commitDelayBlocks;
        r.state = RaffleState.Committed;
        r.targetBlock = targetBlock;

        emit DrawCommitted(id, targetBlock, count);
    }

    /// @notice Draw the winner from the three consecutive committed future block hashes and settle prize + bounty.
    /// @dev Permissionless and never blocked by pause or token delisting.
    ///      Requires `state == Committed`, `block.number > targetBlock + 5` (i.e. from `targetBlock + 6`),
    ///      and `block.number <= targetBlock + revealWindowBlocks`.
    ///      Uses native `blockhash` when `block.number - n <= 256` and EIP-2935 history contract beyond 256 blocks.
    ///      Never uses `block.prevrandao` / `block.difficulty`.
    ///      Pushes prize to winner (credit fallback on failure) and pushes `drawBounty` to `msg.sender` (credit fallback on failure).
    ///      `RaffleDrawn.bountyPaidTo` is `msg.sender` when the bounty push succeeded directly, or `address(0)` when credited.
    /// @param id Raffle ID.
    function draw(uint256 id) external nonReentrant {
        Raffle storage r = _raffles[id];
        if (r.state == RaffleState.None) revert RaffleNotFound();
        if (r.state != RaffleState.Committed) revert RaffleNotCommitted();

        uint256 tBlock = uint256(r.targetBlock);
        if (block.number <= tBlock + DRAW_FINALITY_GUARD_BLOCKS) revert DrawTooEarly();
        if (block.number > tBlock + revealWindowBlocks) revert RevealWindowExpired();

        Entrant[] storage entrants = _raffleEntrants[id];
        bytes32 seed = _computeSeed(tBlock, id, entrants.length);
        uint32 winnerIndex = uint32(uint256(seed) % entrants.length);
        Entrant memory winnerEntrant = entrants[winnerIndex];

        address prizeToken = r.prizeToken;
        uint256 prizeAmount = r.prizeAmount;
        uint256 bounty = r.drawBounty;

        // Write terminal state BEFORE external pushes and gas reserve check (BD-11).
        r.state = RaffleState.Completed;
        r.seed = seed;
        r.winnerIndex = winnerIndex;
        r.winner = winnerEntrant.agent;
        r.winnerLabelhash = winnerEntrant.labelhash;

        // Reserve enough gas immediately before external pushes for both prize push and bounty push
        // plus fallback credit writes and trailing events.
        {
            uint256 prizePushGas = prizeToken == NATIVE_TOKEN ? NATIVE_PUSH_GAS_LIMIT : TOKEN_PUSH_GAS_LIMIT;
            uint256 bountyGas = bounty > 0 ? NATIVE_PUSH_GAS_LIMIT + SETTLE_FALLBACK_GAS_RESERVE : 0;
            if (gasleft() < prizePushGas + SETTLE_FALLBACK_GAS_RESERVE + bountyGas) revert InsufficientGas();
        }

        // Push prize to winner (fallback to credit).
        if (prizeToken == NATIVE_TOKEN) {
            if (!_tryPushNative(winnerEntrant.agent, prizeAmount)) {
                _credits[winnerEntrant.agent][NATIVE_TOKEN] += prizeAmount;
                emit PrizeCredited(id, winnerEntrant.agent, NATIVE_TOKEN, prizeAmount);
            }
        } else {
            try this._tryPushExactToken{gas: TOKEN_PUSH_GAS_LIMIT}(prizeToken, winnerEntrant.agent, prizeAmount) {} catch {
                _credits[winnerEntrant.agent][prizeToken] += prizeAmount;
                emit PrizeCredited(id, winnerEntrant.agent, prizeToken, prizeAmount);
            }
        }

        // Push draw bounty to caller (fallback to credit).
        address bountyPaidTo = address(0);
        if (bounty > 0) {
            if (_tryPushNative(msg.sender, bounty)) {
                bountyPaidTo = msg.sender;
            } else {
                _credits[msg.sender][NATIVE_TOKEN] += bounty;
                emit BountyCredited(id, msg.sender, bounty);
            }
        }

        emit RaffleDrawn(id, seed, winnerIndex, winnerEntrant.agent, bountyPaidTo);
        emit RaffleWon(id, winnerEntrant.agent, winnerEntrant.labelhash, prizeToken, prizeAmount, msg.sender);
    }

    /// @notice Permanently void a committed raffle whose reveal window expired.
    /// @dev Permissionless and never blocked by pause or token delisting. No re-roll is ever permitted.
    ///      Raffles with entrants cannot be voided while uncommitted; empty raffles use `refundEmpty(id)`.
    ///      Entrants paid only gas (entry is free). Returns escrowed prize AND drawBounty to creator (push, fallback credit).
    /// @param id Raffle ID.
    function voidRaffle(uint256 id) external nonReentrant {
        Raffle storage r = _raffles[id];
        if (r.state == RaffleState.None) revert RaffleNotFound();
        if (r.state != RaffleState.Committed || block.number <= uint256(r.targetBlock) + revealWindowBlocks) {
            revert RaffleNotVoidable();
        }

        address creator = r.creator;
        address prizeToken = r.prizeToken;
        uint256 prizeAmount = r.prizeAmount;
        uint256 bounty = r.drawBounty;

        r.state = RaffleState.Voided;
        emit RaffleVoided(id, creator, prizeToken, prizeAmount, bounty, msg.sender);

        // Check gas immediately before external pushes (after state writes and event).
        _requireReturnGas(prizeToken, bounty);
        _returnPrizeAndBounty(id, creator, prizeToken, prizeAmount, bounty);
    }

    /// @notice Refund an ended raffle that received zero entrants by returning prize and bounty to the creator.
    /// @dev Permissionless and never blocked by pause or token delisting. Pushes funds to creator with credit fallback.
    /// @param id Raffle ID.
    function refundEmpty(uint256 id) external nonReentrant {
        Raffle storage r = _raffles[id];
        if (r.state == RaffleState.None) revert RaffleNotFound();
        if (r.state != RaffleState.Open) revert RaffleNotOpen();
        if (block.timestamp < r.endTime) revert RaffleNotEnded();
        if (_raffleEntrants[id].length != 0) revert HasEntrants();

        address creator = r.creator;
        address prizeToken = r.prizeToken;
        uint256 prizeAmount = r.prizeAmount;
        uint256 bounty = r.drawBounty;

        r.state = RaffleState.Refunded;
        emit RaffleRefunded(id, creator, prizeToken, prizeAmount, bounty, msg.sender);

        // Check gas immediately before external pushes (after state writes and event).
        _requireReturnGas(prizeToken, bounty);
        _returnPrizeAndBounty(id, creator, prizeToken, prizeAmount, bounty);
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

    /// @dev Self-only wrapper around `_pushExactToken` so `draw`, `voidRaffle`, and `refundEmpty` can atomically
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

    /// @notice Returns true if `closeAndCommit(id)` can currently be called.
    function canCommit(uint256 id) external view returns (bool) {
        Raffle storage r = _raffles[id];
        if (r.state != RaffleState.Open) return false;
        uint256 count = _raffleEntrants[id].length;
        return count > 0 && (block.timestamp >= r.endTime || count >= r.maxEntrants);
    }

    /// @notice Returns true if `draw(id)` is height-eligible (simulate before sending to verify block hashes).
    function canDraw(uint256 id) external view returns (bool) {
        Raffle storage r = _raffles[id];
        if (r.state != RaffleState.Committed) return false;
        uint256 t = uint256(r.targetBlock);
        return block.number > t + DRAW_FINALITY_GUARD_BLOCKS && block.number <= t + revealWindowBlocks;
    }

    /// @notice Returns true if `voidRaffle(id)` can currently be called.
    function canVoid(uint256 id) external view returns (bool) {
        Raffle storage r = _raffles[id];
        return r.state == RaffleState.Committed && block.number > uint256(r.targetBlock) + revealWindowBlocks;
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
        return keccak256(abi.encode(h0, h1, h2, id, count, address(this), block.chainid));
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

    /// @dev Each outbound leg reserves its own `SETTLE_FALLBACK_GAS_RESERVE` so two fresh credit SSTOREs
    ///      and `ReturnCredited` events fit even if both pushes consume their full stipend and fail.
    function _requireReturnGas(address prizeToken, uint256 bounty) internal view {
        if (prizeToken == NATIVE_TOKEN) {
            if (gasleft() < NATIVE_PUSH_GAS_LIMIT + SETTLE_FALLBACK_GAS_RESERVE) revert InsufficientGas();
        } else {
            uint256 bountyGas = bounty > 0 ? NATIVE_PUSH_GAS_LIMIT + SETTLE_FALLBACK_GAS_RESERVE : 0;
            if (gasleft() < TOKEN_PUSH_GAS_LIMIT + SETTLE_FALLBACK_GAS_RESERVE + bountyGas) revert InsufficientGas();
        }
    }

    function _returnPrizeAndBounty(
        uint256 id,
        address creator,
        address prizeToken,
        uint256 prizeAmount,
        uint256 bounty
    ) internal {
        if (prizeToken == NATIVE_TOKEN) {
            uint256 totalNative = prizeAmount + bounty;
            if (!_tryPushNative(creator, totalNative)) {
                _credits[creator][NATIVE_TOKEN] += totalNative;
                emit ReturnCredited(id, creator, NATIVE_TOKEN, totalNative);
            }
        } else {
            try this._tryPushExactToken{gas: TOKEN_PUSH_GAS_LIMIT}(prizeToken, creator, prizeAmount) {} catch {
                _credits[creator][prizeToken] += prizeAmount;
                emit ReturnCredited(id, creator, prizeToken, prizeAmount);
            }
            if (bounty > 0) {
                if (!_tryPushNative(creator, bounty)) {
                    _credits[creator][NATIVE_TOKEN] += bounty;
                    emit ReturnCredited(id, creator, NATIVE_TOKEN, bounty);
                }
            }
        }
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
