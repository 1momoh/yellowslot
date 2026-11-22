// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {VRFV2PlusClient} from "@chainlink/contracts/src/v0.8/vrf/dev/libraries/VRFV2PlusClient.sol";
import {IAgentRegistry} from "./interfaces/IAgentRegistry.sol";
import {IVRFCoordinatorV2Plus} from "./interfaces/IVRFCoordinatorV2Plus.sol";

/// @title YellowSlot
/// @notice Fair access for AI agents: Agent ID-gated raffles (Chainlink VRF v2.5) and FCFS slot drops.
/// @dev Does not inherit VRFConsumerBaseV2Plus so the VRF coordinator remains immutable.
///      Each raffle owns an isolated VRF v2.5 subscription funded in native BNB by its creator's snapshotted
///      draw deposit (`max(drawFee, requiredDrawBalance())`). Direct LINK funding of raffle subscriptions is unsupported (only native BNB deltas are
///      accounted for on cancellation). Native top-ups via `topUpDraw` are non-refundable contributions whose
///      unused remainder is credited to the raffle creator upon standalone `reclaimDrawFee(id)`.
///      Credits are pooled per `(account, token)` across raffle prize fallbacks, raffle refunds,
///      reclaimed unused draw fees, and paid slot-drop proceeds. Per-drop gross proceeds are reconstructable
///      from `SlotClaimed` logs.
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

    /// @notice Minimum allowed VRF callback gas limit (>= 2x measured cold callback gas).
    uint32 public constant MIN_CALLBACK_GAS_LIMIT = 150_000;

    /// @notice Maximum allowed VRF callback gas limit.
    uint32 public constant MAX_CALLBACK_GAS_LIMIT = 2_500_000;

    /// @notice Minimum allowed VRF request confirmations.
    uint16 public constant MIN_REQUEST_CONFIRMATIONS = 3;

    /// @notice Maximum allowed VRF request confirmations.
    uint16 public constant MAX_REQUEST_CONFIRMATIONS = 200;

    /// @notice Minimum BNB draw fee per raffle enforced in constructor and setDrawFee.
    uint256 public constant MIN_DRAW_FEE = 0.0005 ether;

    /// @notice Grace period after `endTime` before an undrawn entered raffle can be refunded via `refundUndrawn`.
    uint64 public constant DRAW_GRACE = 14 days;

    /// @notice Elapsed time in `Drawing` before `abortStuckDraw` becomes callable.
    uint64 public constant STUCK_DRAW_AFTER = 30 days;

    /// @notice Gas stipend forwarded when pushing a native BNB prize in `settle`.
    uint256 public constant NATIVE_PUSH_GAS_LIMIT = 50_000;

    /// @notice Gas stipend forwarded when pushing an ERC-20 prize via self-call in `settle`.
    uint256 public constant TOKEN_PUSH_GAS_LIMIT = 100_000;

    /// @notice Gas reserved in `settle` so the fallback credit write and event always fit if a push fails.
    uint256 public constant SETTLE_FALLBACK_GAS_RESERVE = 60_000;

    /// @notice Verification-gas allowance used in the VRF admission estimate (175,000 + gasAfterPaymentCalculation
    ///         exceeds Chainlink's published 200,000 service verification estimate with margin).
    uint256 public constant VRF_VERIFICATION_GAS = 175_000;

    // -------------------------------------------------------------------------
    // Immutables
    // -------------------------------------------------------------------------

    /// @notice Soulbound Agent ID HandleRegistry used for eligibility gating.
    IAgentRegistry public immutable registry;

    /// @notice Chainlink VRF v2.5 coordinator.
    IVRFCoordinatorV2Plus public immutable vrfCoordinator;

    /// @notice Chainlink VRF v2.5 key hash (gas lane).
    bytes32 public immutable vrfKeyHash;

    /// @notice Gas limit supplied to rawFulfillRandomWords.
    uint32 public immutable callbackGasLimit;

    /// @notice Minimum block confirmations for VRF requests.
    uint16 public immutable requestConfirmations;

    /// @notice Immutable operator authorised to pause, manage token allowlist, and update drawFee.
    address public immutable operator;

    // -------------------------------------------------------------------------
    // Types
    // -------------------------------------------------------------------------

    enum RaffleState {
        None,
        Open,
        Drawing,
        Drawn,
        Completed,
        Refunded
    }

    struct Raffle {
        address creator;
        address prizeToken;
        uint256 prizeAmount;
        uint256 drawFeePaid;
        uint64 endTime;
        uint64 drawRequestedAt;
        uint32 maxEntrants;
        RaffleState state;
        bool subCanceled;
        bytes32 termsHash;
        uint256 subId;
        uint256 vrfRequestId;
        uint256 randomWord;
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
    ///      the practical entry/claim window. Draws, settlement, refunds, aborts, top-ups, reclaims,
    ///      slot-drop closures, and withdrawals are never blocked by pause.
    bool public paused;

    /// @notice Native BNB fee paid by each raffle creator to fund that raffle's isolated VRF subscription.
    uint256 public drawFee;

    /// @notice Allowlist of vetted fixed-balance BEP-20 tokens (e.g. BSC USDT) permitted for prizes and paid slots.
    /// @dev Only vetted, non-rebasing, non-fee-on-transfer ERC-20 implementations should be allowlisted.
    ///      Delisting a token blocks new raffles, new slot drops, and new claims on existing paid drops,
    ///      but never blocks settlement, refunds, aborts, or withdrawals.
    mapping(address => bool) public allowedTokens;

    /// @notice Next raffle ID to assign (1-indexed).
    uint256 public nextRaffleId = 1;

    /// @notice Next slot drop ID to assign (1-indexed).
    uint256 public nextSlotDropId = 1;

    /// @notice Active reverse lookup from VRF requestId to raffle ID (cleared on fulfillment, rerequest, or abort).
    mapping(uint256 => uint256) public requestIdToRaffleId;

    mapping(uint256 => Raffle) internal _raffles;
    mapping(uint256 => Entrant[]) internal _raffleEntrants;
    mapping(uint256 => mapping(bytes32 => bool)) internal _raffleEntered;

    mapping(uint256 => SlotDrop) internal _slotDrops;
    mapping(uint256 => mapping(bytes32 => bool)) internal _slotClaimed;

    /// @notice Pooled pull-payment credits per `(account, token)`. `token == address(0)` represents native BNB.
    /// @dev Credits aggregate across a creator's slot drops, raffle refunds, reclaimed draw fees,
    ///      and any fallback raffle prize credits.
    mapping(address => mapping(address => uint256)) internal _credits;

    /// @notice Cached handle string per labelhash so settlement can emit handle without extra registry calls.
    mapping(bytes32 => string) internal _handleByLabelhash;

    /// @dev Storage gate allowing `receive()` to accept native BNB ONLY while a YellowSlot-initiated
    ///      `cancelSubscription` call is in progress, causing unsolicited coordinator transfers
    ///      (e.g. `ownerCancelSubscription`) to revert and roll back.
    bool internal _cancelingSub;

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------

    event RaffleCreated(
        uint256 indexed id,
        address indexed creator,
        address prizeToken,
        uint256 prizeAmount,
        uint256 drawFeePaid,
        uint64 endTime,
        uint32 maxEntrants,
        bytes32 termsHash
    );

    event RaffleEntered(
        uint256 indexed id,
        address indexed agent,
        bytes32 indexed labelhash,
        string handle
    );

    event DrawRequested(
        uint256 indexed id,
        uint256 indexed requestId,
        address indexed by
    );

    event RandomnessFulfilled(
        uint256 indexed id,
        uint256 indexed requestId
    );

    event RaffleWon(
        uint256 indexed id,
        address indexed agent,
        bytes32 indexed labelhash,
        string handle,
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

    event RaffleRefunded(
        uint256 indexed id,
        address indexed creator,
        address prizeToken,
        uint256 prizeAmount,
        address indexed by
    );

    event DrawAborted(
        uint256 indexed id,
        address indexed by
    );

    event DrawToppedUp(
        uint256 indexed id,
        uint256 indexed subId,
        address indexed by,
        uint256 amount
    );

    event DrawFeeReclaimed(
        uint256 indexed id,
        address indexed creator,
        uint256 amount,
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
        string handle,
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
    event DrawFeeSet(uint256 oldDrawFee, uint256 newDrawFee);

    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------

    error ZeroAddress();
    error InvalidRecipient();
    error InvalidVRFConfig();
    error VRFLaneUnavailable();
    error DrawFeeTooLow();
    error OnlyOperator();
    error OnlyCoordinator();
    error UnsolicitedCoordinatorRefund();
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
    error AlreadyEntered();
    error AlreadyClaimed();
    error RaffleNotFound();
    error RaffleNotOpen();
    error RaffleNotDrawing();
    error RaffleNotDrawn();
    error RaffleNotActive();
    error RaffleNotFinalized();
    error DrawRequestStillPending();
    error InsufficientDrawBalance(uint256 required, uint256 available);
    error DrawGraceNotElapsed();
    error DrawNotStuck();
    error SubscriptionAlreadyCanceled();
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
    // Constructor & Receive
    // -------------------------------------------------------------------------

    /// @notice Deploys YellowSlot with immutable registry, VRF v2.5 config, and operator.
    /// @param _registry Address of the Agent ID HandleRegistry.
    /// @param _vrfCoordinator Address of the Chainlink VRF v2.5 coordinator.
    /// @param _vrfKeyHash VRF gas-lane key hash.
    /// @param _callbackGasLimit Gas limit for rawFulfillRandomWords (150_000..2_500_000).
    /// @param _requestConfirmations Minimum block confirmations for VRF requests (3..200).
    /// @param _operator Immutable operator address.
    /// @param _initialDrawFee Initial BNB draw fee per raffle (>= MIN_DRAW_FEE).
    /// @param _initialAllowedTokens Optional initial allowlisted fixed-balance BEP-20 tokens (e.g. USDT).
    constructor(
        address _registry,
        address _vrfCoordinator,
        bytes32 _vrfKeyHash,
        uint32 _callbackGasLimit,
        uint16 _requestConfirmations,
        address _operator,
        uint256 _initialDrawFee,
        address[] memory _initialAllowedTokens
    ) {
        if (_registry == address(0) || _vrfCoordinator == address(0) || _operator == address(0)) {
            revert ZeroAddress();
        }
        if (
            _vrfKeyHash == bytes32(0) ||
            _callbackGasLimit < MIN_CALLBACK_GAS_LIMIT ||
            _callbackGasLimit > MAX_CALLBACK_GAS_LIMIT ||
            _requestConfirmations < MIN_REQUEST_CONFIRMATIONS ||
            _requestConfirmations > MAX_REQUEST_CONFIRMATIONS
        ) {
            revert InvalidVRFConfig();
        }
        if (_initialDrawFee < MIN_DRAW_FEE) {
            revert DrawFeeTooLow();
        }

        registry = IAgentRegistry(_registry);
        vrfCoordinator = IVRFCoordinatorV2Plus(_vrfCoordinator);
        vrfKeyHash = _vrfKeyHash;
        callbackGasLimit = _callbackGasLimit;
        requestConfirmations = _requestConfirmations;
        operator = _operator;
        drawFee = _initialDrawFee;

        for (uint256 i = 0; i < _initialAllowedTokens.length; ++i) {
            address token = _initialAllowedTokens[i];
            if (token == address(0)) revert ZeroAddress();
            allowedTokens[token] = true;
            emit TokenAllowedSet(token, true);
        }
    }

    /// @notice Accepts native BNB strictly from the immutable VRF coordinator during an active
    ///         YellowSlot-initiated subscription cancellation (`reclaimDrawFee`).
    /// @dev Rejects unsolicited coordinator transfers (such as `ownerCancelSubscription`) so they revert.
    receive() external payable {
        if (msg.sender != address(vrfCoordinator)) revert OnlyCoordinator();
        if (!_cancelingSub) revert UnsolicitedCoordinatorRefund();
    }

    // -------------------------------------------------------------------------
    // Operator Controls
    // -------------------------------------------------------------------------

    /// @notice Pause or unpause creation, raffle entry, and slot claims.
    /// @dev Time continues while paused and deadlines are not extended on unpause.
    ///      Never blocks requestDraw, rerequestDraw, rawFulfillRandomWords, settle, refundEmpty,
    ///      refundUndrawn, abortStuckDraw, topUpDraw, reclaimDrawFee, closeSlotDrop, withdraw, or withdrawTo.
    /// @param _paused New paused state.
    function setPaused(bool _paused) external onlyOperator {
        paused = _paused;
        emit PausedSet(_paused);
    }

    /// @notice Allow or disallow a vetted fixed-balance BEP-20 token (e.g. USDT) for prizes and paid slots.
    /// @dev Only vetted, non-rebasing, non-fee-on-transfer ERC-20 implementations should be allowlisted.
    ///      Delisting blocks new raffles, new slot drops, and new paid claims on existing drops,
    ///      but never blocks settlement, refunds, aborts, or withdrawals.
    /// @param token ERC-20 token address (must not be address(0)).
    /// @param allowed Whether the token is permitted.
    function setTokenAllowed(address token, bool allowed) external onlyOperator {
        if (token == address(0)) revert ZeroAddress();
        allowedTokens[token] = allowed;
        emit TokenAllowedSet(token, allowed);
    }

    /// @notice Update the BNB draw fee charged on newly created raffles (must be >= MIN_DRAW_FEE).
    /// @dev Snapshotted per raffle at creation; never affects existing raffles.
    /// @param newDrawFee New draw fee in wei.
    function setDrawFee(uint256 newDrawFee) external onlyOperator {
        if (newDrawFee < MIN_DRAW_FEE) revert DrawFeeTooLow();
        uint256 oldFee = drawFee;
        drawFee = newDrawFee;
        emit DrawFeeSet(oldFee, newDrawFee);
    }

    // -------------------------------------------------------------------------
    // Raffles
    // -------------------------------------------------------------------------

    /// @notice Create a new Agent ID-gated raffle, escrow its prize, and fund an isolated VRF v2.5 subscription.
    /// @dev Verifies the VRF lane is available (`_requireVRFLaneAvailable`) before collecting any funds.
    ///      The required per-raffle draw deposit is `currentDrawDeposit() = max(drawFee, requiredDrawBalance())`,
    ///      snapshotted in `drawFeePaid` for accounting.
    ///      For BNB prizes, msg.value must equal `prizeAmount + currentDrawDeposit()`.
    ///      For allowlisted ERC-20 prizes, msg.value must equal `currentDrawDeposit()` and exact tokens are pulled.
    ///      Unused VRF draw deposit is recovered to the creator's BNB credit via standalone `reclaimDrawFee(id)`
    ///      after the raffle reaches `Completed` or `Refunded`. Direct LINK funding is unsupported.
    /// @param prizeToken Prize token address, or address(0) for native BNB.
    /// @param prizeAmount Prize amount (must be > 0).
    /// @param endTime Unix timestamp when entry closes (must be in the future and <= now + MAX_DURATION).
    /// @param maxEntrants Maximum number of entrants (1..MAX_ENTRANTS).
    /// @param termsHash keccak256 of canonical JCS terms JSON (must be non-zero).
    /// @return id Newly created raffle ID.
    function createRaffle(
        address prizeToken,
        uint256 prizeAmount,
        uint64 endTime,
        uint32 maxEntrants,
        bytes32 termsHash
    ) external payable nonReentrant whenNotPaused returns (uint256 id) {
        if (prizeAmount == 0) revert InvalidAmount();
        if (endTime <= block.timestamp || endTime > block.timestamp + MAX_DURATION) revert InvalidEndTime();
        if (maxEntrants == 0 || maxEntrants > MAX_ENTRANTS) revert InvalidMaxEntrants();
        if (termsHash == bytes32(0)) revert InvalidTermsHash();
        _requireVRFLaneAvailable();

        uint256 deposit = currentDrawDeposit();

        if (prizeToken == NATIVE_TOKEN) {
            if (msg.value != prizeAmount + deposit) revert InvalidMsgValue();
        } else {
            if (!allowedTokens[prizeToken]) revert TokenNotAllowed();
            if (msg.value != deposit) revert InvalidMsgValue();
            _pullExactToken(prizeToken, msg.sender, prizeAmount);
        }

        uint256 subId = vrfCoordinator.createSubscription();
        vrfCoordinator.addConsumer(subId, address(this));
        vrfCoordinator.fundSubscriptionWithNative{value: deposit}(subId);

        id = nextRaffleId++;
        _raffles[id] = Raffle({
            creator: msg.sender,
            prizeToken: prizeToken,
            prizeAmount: prizeAmount,
            drawFeePaid: deposit,
            endTime: endTime,
            drawRequestedAt: 0,
            maxEntrants: maxEntrants,
            state: RaffleState.Open,
            subCanceled: false,
            termsHash: termsHash,
            subId: subId,
            vrfRequestId: 0,
            randomWord: 0,
            winner: address(0),
            winnerLabelhash: bytes32(0)
        });

        emit RaffleCreated(id, msg.sender, prizeToken, prizeAmount, deposit, endTime, maxEntrants, termsHash);
    }

    /// @notice Enter an open raffle as an Agent ID holder (one entry per Agent ID handle).
    /// @param id Raffle ID.
    function enterRaffle(uint256 id) external whenNotPaused {
        Raffle storage r = _raffles[id];
        if (r.state != RaffleState.Open) revert RaffleNotOpen();
        if (block.timestamp >= r.endTime) revert RaffleEnded();
        if (_raffleEntrants[id].length >= r.maxEntrants) revert RaffleFull();

        (string memory handle, bytes32 labelhash) = _requireAgentId(msg.sender);
        if (_raffleEntered[id][labelhash]) revert AlreadyEntered();

        _raffleEntered[id][labelhash] = true;
        _raffleEntrants[id].push(Entrant({agent: msg.sender, labelhash: labelhash}));
        if (bytes(_handleByLabelhash[labelhash]).length == 0) {
            _handleByLabelhash[labelhash] = handle;
        }

        emit RaffleEntered(id, msg.sender, labelhash, handle);
    }

    /// @notice Trigger Chainlink VRF v2.5 randomness request for an ended raffle with >= 1 entrant.
    /// @dev Permissionless and never blocked by pause. Verifies the coordinator proving key, config bounds,
    ///      and that the raffle's VRF subscription holds at least `requiredDrawBalance()` in native BNB
    ///      (transaction-independent admission estimate / worst-case at the lane max gas price). If unavailable
    ///      or underfunded, reverts and leaves the raffle `Open` (eligible for `topUpDraw` or `refundUndrawn`
    ///      after `DRAW_GRACE`).
    /// @param id Raffle ID.
    /// @return requestId VRF request ID returned by the coordinator.
    function requestDraw(uint256 id) external nonReentrant returns (uint256 requestId) {
        Raffle storage r = _raffles[id];
        if (r.state != RaffleState.Open) revert RaffleNotOpen();
        if (block.timestamp < r.endTime) revert RaffleNotEnded();
        if (_raffleEntrants[id].length == 0) revert NoEntrants();

        _requireVRFLaneAvailable();
        _requireSufficientDrawFunding(r);

        r.state = RaffleState.Drawing;
        r.drawRequestedAt = uint64(block.timestamp);

        requestId = vrfCoordinator.requestRandomWords(
            VRFV2PlusClient.RandomWordsRequest({
                keyHash: vrfKeyHash,
                subId: r.subId,
                requestConfirmations: requestConfirmations,
                callbackGasLimit: callbackGasLimit,
                numWords: 1,
                extraArgs: VRFV2PlusClient._argsToBytes(
                    VRFV2PlusClient.ExtraArgsV1({nativePayment: true})
                )
            })
        );

        r.vrfRequestId = requestId;
        requestIdToRaffleId[requestId] = id;

        emit DrawRequested(id, requestId, msg.sender);
    }

    /// @notice Authenticated retry for a `Drawing` raffle whose prior VRF request was consumed by the coordinator
    ///         without fulfilling YellowSlot (e.g. a billed callback failure).
    /// @dev Permissionless and never blocked by pause. Allowed ONLY when `pendingRequestExists(subId) == false`,
    ///      the VRF lane is available, and subscription native balance is `>= requiredDrawBalance()`
    ///      (independent of the original `drawFeePaid` deposit).
    ///      Because each raffle owns an isolated subscription with YellowSlot as sole consumer, the absence of a
    ///      pending request while in `Drawing` proves the original randomness can never be delivered, so valid
    ///      randomness is never discarded. If a request is still pending (e.g. insufficient balance), the only
    ///      remedy is `topUpDraw(id)` (or `abortStuckDraw(id)` after `STUCK_DRAW_AFTER`).
    /// @param id Raffle ID.
    /// @return requestId New VRF request ID returned by the coordinator.
    function rerequestDraw(uint256 id) external nonReentrant returns (uint256 requestId) {
        Raffle storage r = _raffles[id];
        if (r.state != RaffleState.Drawing) revert RaffleNotDrawing();
        if (vrfCoordinator.pendingRequestExists(r.subId)) revert DrawRequestStillPending();

        _requireVRFLaneAvailable();
        _requireSufficientDrawFunding(r);

        delete requestIdToRaffleId[r.vrfRequestId];
        r.drawRequestedAt = uint64(block.timestamp);

        requestId = vrfCoordinator.requestRandomWords(
            VRFV2PlusClient.RandomWordsRequest({
                keyHash: vrfKeyHash,
                subId: r.subId,
                requestConfirmations: requestConfirmations,
                callbackGasLimit: callbackGasLimit,
                numWords: 1,
                extraArgs: VRFV2PlusClient._argsToBytes(
                    VRFV2PlusClient.ExtraArgsV1({nativePayment: true})
                )
            })
        );

        r.vrfRequestId = requestId;
        requestIdToRaffleId[requestId] = id;

        emit DrawRequested(id, requestId, msg.sender);
    }

    /// @notice Minimal Chainlink VRF v2.5 callback. Records the random word and transitions Drawing -> Drawn.
    /// @dev Only callable by the immutable vrfCoordinator. Unknown, stale, duplicate, or wrong-state callbacks are ignored.
    ///      Performs no winner computation, credits, or external calls to minimize callback gas and eliminate failure modes.
    /// @param requestId VRF request ID.
    /// @param randomWords Array of random words (uses randomWords[0]).
    function rawFulfillRandomWords(uint256 requestId, uint256[] calldata randomWords) external {
        if (msg.sender != address(vrfCoordinator)) revert OnlyCoordinator();
        if (randomWords.length == 0) return;

        uint256 id = requestIdToRaffleId[requestId];
        if (id == 0) return;

        Raffle storage r = _raffles[id];
        if (r.state != RaffleState.Drawing || r.vrfRequestId != requestId) return;

        r.randomWord = randomWords[0];
        r.state = RaffleState.Drawn;
        delete requestIdToRaffleId[requestId];

        emit RandomnessFulfilled(id, requestId);
    }

    /// @notice Permissionlessly settle a `Drawn` raffle: compute winner and push prize (crediting on push failure).
    /// @dev Never blocked by pause or token delisting. Does not cancel the VRF subscription; unused BNB draw fees
    ///      are recovered separately via `reclaimDrawFee(id)`.
    ///      Native BNB is pushed with a zero-output assembly CALL (50,000 gas, discarding returndata); ERC-20 is pushed
    ///      via a gas-bounded atomic exact-delta self-call (100,000 gas) with `SETTLE_FALLBACK_GAS_RESERVE` reserved so
    ///      the fallback credit write always fits.
    /// @param id Raffle ID.
    function settle(uint256 id) external nonReentrant {
        Raffle storage r = _raffles[id];
        if (r.state != RaffleState.Drawn) revert RaffleNotDrawn();

        Entrant[] storage entrants = _raffleEntrants[id];
        Entrant memory winnerEntrant = entrants[r.randomWord % entrants.length];

        r.state = RaffleState.Completed;
        r.winner = winnerEntrant.agent;
        r.winnerLabelhash = winnerEntrant.labelhash;

        address prizeToken = r.prizeToken;
        uint256 prizeAmount = r.prizeAmount;

        emit RaffleWon(
            id,
            winnerEntrant.agent,
            winnerEntrant.labelhash,
            _handleByLabelhash[winnerEntrant.labelhash],
            prizeToken,
            prizeAmount,
            msg.sender
        );

        if (prizeToken == NATIVE_TOKEN) {
            if (gasleft() < NATIVE_PUSH_GAS_LIMIT + SETTLE_FALLBACK_GAS_RESERVE) revert InsufficientGas();
            bool ok;
            address recipient = winnerEntrant.agent;
            assembly {
                ok := call(NATIVE_PUSH_GAS_LIMIT, recipient, prizeAmount, 0, 0, 0, 0)
            }
            if (!ok) {
                _credits[recipient][NATIVE_TOKEN] += prizeAmount;
                emit PrizeCredited(id, recipient, NATIVE_TOKEN, prizeAmount);
            }
        } else {
            if (gasleft() < TOKEN_PUSH_GAS_LIMIT + SETTLE_FALLBACK_GAS_RESERVE) revert InsufficientGas();
            try this._tryPushExactToken{gas: TOKEN_PUSH_GAS_LIMIT}(prizeToken, winnerEntrant.agent, prizeAmount) {} catch {
                _credits[winnerEntrant.agent][prizeToken] += prizeAmount;
                emit PrizeCredited(id, winnerEntrant.agent, prizeToken, prizeAmount);
            }
        }
    }

    /// @notice Refund an ended raffle that received zero entrants by crediting the creator.
    /// @dev Permissionless and never blocked by pause or token delisting. Unused draw fee is recovered separately
    ///      via `reclaimDrawFee(id)`.
    /// @param id Raffle ID.
    function refundEmpty(uint256 id) external nonReentrant {
        Raffle storage r = _raffles[id];
        if (r.state != RaffleState.Open) revert RaffleNotOpen();
        if (block.timestamp < r.endTime) revert RaffleNotEnded();
        if (_raffleEntrants[id].length != 0) revert HasEntrants();

        r.state = RaffleState.Refunded;
        _credits[r.creator][r.prizeToken] += r.prizeAmount;

        emit RaffleRefunded(id, r.creator, r.prizeToken, r.prizeAmount, msg.sender);
    }

    /// @notice Refund an entered raffle that remained `Open` for at least `DRAW_GRACE` (14 days) after `endTime`.
    /// @dev Permissionless and never blocked by pause or token delisting. Provides a strand-protection exit if VRF
    ///      draws are impossible (e.g. gas lane removed or coordinator config incompatible). Because no randomness
    ///      exists yet, this cannot be used to dodge a known winner. Unused draw fee is recovered separately via
    ///      `reclaimDrawFee(id)`.
    /// @param id Raffle ID.
    function refundUndrawn(uint256 id) external nonReentrant {
        Raffle storage r = _raffles[id];
        if (r.state != RaffleState.Open) revert RaffleNotOpen();
        if (_raffleEntrants[id].length == 0) revert NoEntrants();
        if (block.timestamp < uint256(r.endTime) + DRAW_GRACE) revert DrawGraceNotElapsed();

        r.state = RaffleState.Refunded;
        _credits[r.creator][r.prizeToken] += r.prizeAmount;

        emit RaffleRefunded(id, r.creator, r.prizeToken, r.prizeAmount, msg.sender);
    }

    /// @notice Last-resort exit for a `Drawing` raffle that has remained unfulfilled for at least
    ///         `STUCK_DRAW_AFTER` (30 days) — whether a VRF request is still pending (e.g. lane removed after
    ///         admission) or was consumed by a failed callback with incompatible coordinator settings.
    /// @dev Permissionless and never blocked by pause or token delisting. Anyone should call `topUpDraw(id)` well
    ///      before 30 days if a pending request is merely underfunded. When no request is pending, `rerequestDraw(id)`
    ///      also remains available and whichever lands first wins. Credits the prize back to the creator and
    ///      transitions the raffle to `Refunded`. Unused native BNB can be recovered via `reclaimDrawFee(id)` once no
    ///      pending request exists on the coordinator.
    /// @param id Raffle ID.
    function abortStuckDraw(uint256 id) external nonReentrant {
        Raffle storage r = _raffles[id];
        if (r.state != RaffleState.Drawing) revert RaffleNotDrawing();
        if (block.timestamp < uint256(r.drawRequestedAt) + STUCK_DRAW_AFTER) revert DrawNotStuck();

        delete requestIdToRaffleId[r.vrfRequestId];
        r.state = RaffleState.Refunded;
        _credits[r.creator][r.prizeToken] += r.prizeAmount;

        emit DrawAborted(id, msg.sender);
        emit RaffleRefunded(id, r.creator, r.prizeToken, r.prizeAmount, msg.sender);
    }

    /// @notice Top up a raffle's isolated VRF v2.5 subscription with native BNB.
    /// @dev Permissionless and never blocked by pause. Only valid while the raffle is `Open` or `Drawing`.
    ///      Native top-ups are non-refundable contributions whose unused remainder is credited to the raffle creator
    ///      upon `reclaimDrawFee(id)`. Direct LINK funding of raffle subscriptions is unsupported.
    /// @param id Raffle ID.
    function topUpDraw(uint256 id) external payable nonReentrant {
        if (msg.value == 0) revert InvalidAmount();
        Raffle storage r = _raffles[id];
        if (r.state != RaffleState.Open && r.state != RaffleState.Drawing) revert RaffleNotActive();

        vrfCoordinator.fundSubscriptionWithNative{value: msg.value}(r.subId);
        emit DrawToppedUp(id, r.subId, msg.sender, msg.value);
    }

    /// @notice Cancel a finalized (`Completed` or `Refunded`) raffle's VRF subscription and credit any unused native
    ///         BNB to the raffle creator.
    /// @dev Standalone and permissionless; never blocked by pause. Sets `_cancelingSub` around the coordinator call so
    ///      `receive()` accepts the refund. Direct LINK balances on the subscription are unsupported and not credited.
    /// @param id Raffle ID.
    function reclaimDrawFee(uint256 id) external nonReentrant {
        Raffle storage r = _raffles[id];
        if (r.state != RaffleState.Completed && r.state != RaffleState.Refunded) revert RaffleNotFinalized();
        if (r.subCanceled) revert SubscriptionAlreadyCanceled();

        uint256 balBefore = address(this).balance;
        _cancelingSub = true;
        vrfCoordinator.cancelSubscription(r.subId, address(this));
        _cancelingSub = false;

        r.subCanceled = true;
        uint256 recovered = address(this).balance - balBefore;
        if (recovered > 0) {
            _credits[r.creator][NATIVE_TOKEN] += recovered;
        }
        emit DrawFeeReclaimed(id, r.creator, recovered, msg.sender);
    }

    // -------------------------------------------------------------------------
    // Slot Drops
    // -------------------------------------------------------------------------

    /// @notice Create a new Agent ID-gated FCFS slot drop (free allowlist or paid in BNB / allowlisted token).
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

    /// @notice Claim a slot in an open FCFS slot drop as an Agent ID holder (one claim per Agent ID handle).
    /// @dev Paid slot proceeds are added to the creator's pooled credit balance for `payToken`.
    ///      Delisting `payToken` blocks new claims on existing paid drops.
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

        (string memory handle, bytes32 labelhash) = _requireAgentId(msg.sender);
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

        emit SlotClaimed(id, msg.sender, labelhash, handle, slotNumber, payToken, price, receiptId);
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

    /// @dev Self-only wrapper around `_pushExactToken` so `settle` can atomically catch
    ///      transfer failures and unexpected balance deltas without losing escrowed tokens.
    function _tryPushExactToken(address token, address to, uint256 expectedAmount) external {
        if (msg.sender != address(this)) revert OnlySelf();
        _pushExactToken(token, to, expectedAmount);
    }

    // -------------------------------------------------------------------------
    // View Helpers
    // -------------------------------------------------------------------------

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

    /// @notice Returns entrant address and labelhash at `index` for raffle `id`.
    function entrantAt(uint256 id, uint256 index) external view returns (address agent, bytes32 labelhash) {
        Entrant storage e = _raffleEntrants[id][index];
        return (e.agent, e.labelhash);
    }

    /// @notice Returns true if `labelhash` has entered raffle `id`.
    function hasEnteredRaffle(uint256 id, bytes32 labelhash) external view returns (bool) {
        return _raffleEntered[id][labelhash];
    }

    /// @notice Returns true if `labelhash` has claimed a slot in slot drop `id`.
    function hasClaimedSlot(uint256 id, bytes32 labelhash) external view returns (bool) {
        return _slotClaimed[id][labelhash];
    }

    /// @notice Returns pooled withdrawable credit balance of `account` for `token` (address(0) for BNB).
    function credits(address account, address token) external view returns (uint256) {
        return _credits[account][token];
    }

    /// @notice Computes the deterministic receipt ID for a slot claim.
    function computeReceiptId(uint256 id, bytes32 labelhash) external view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), id, labelhash));
    }

    /// @notice Returns the transaction-independent admission estimate / worst-case at the lane max gas price
    ///         required in native BNB for one VRF fulfillment on the configured gas lane.
    /// @dev Computed from live coordinator inputs:
    ///      - `s_provingKeys(vrfKeyHash).maxGas` (lane max gas price)
    ///      - `s_config().gasAfterPaymentCalculation`
    ///      - `s_config().nativePremiumPercentage`
    ///      - `s_config().fulfillmentFlatFeeNativePPM`
    ///      combined with `VRF_VERIFICATION_GAS` (175,000) and `callbackGasLimit`.
    ///      This is an admission estimate, not an immutable billing guarantee: the coordinator meters actual
    ///      fulfillment gas and reads `s_config()` at fulfillment time, so extra top-up via `topUpDraw(id)`
    ///      may be needed if coordinator config changes after creation or request (or after a billed failure).
    ///      All arithmetic is performed in `uint256`; given `uint32` gas limits, `uint64` `laneMaxGas`,
    ///      `uint8` `nativePremiumPercentage` (<= 255), and `uint32` `fulfillmentFlatFeeNativePPM`, the maximum
    ///      intermediate product is < 2^110 and cannot overflow `uint256`.
    /// @return required Admission estimate in wei for one fulfillment at the lane max gas price.
    function requiredDrawBalance() public view returns (uint256 required) {
        (, uint64 laneMaxGas) = vrfCoordinator.s_provingKeys(vrfKeyHash);
        (
            ,
            ,
            ,
            ,
            uint32 gasAfterPaymentCalculation,
            uint32 fulfillmentFlatFeeNativePPM,
            ,
            uint8 nativePremiumPercentage,
        ) = vrfCoordinator.s_config();

        uint256 totalGas = VRF_VERIFICATION_GAS + uint256(callbackGasLimit) + uint256(gasAfterPaymentCalculation);
        uint256 gasCost = (totalGas * uint256(laneMaxGas) * (100 + uint256(nativePremiumPercentage))) / 100;
        uint256 flatFeeNative = 1e12 * uint256(fulfillmentFlatFeeNativePPM);
        required = gasCost + flatFeeNative;
    }

    /// @notice Returns the exact native BNB draw deposit required by `createRaffle`:
    ///         `max(drawFee, requiredDrawBalance())`.
    /// @return deposit Required native BNB draw deposit in wei.
    function currentDrawDeposit() public view returns (uint256 deposit) {
        uint256 quote = requiredDrawBalance();
        uint256 fee = drawFee;
        deposit = fee >= quote ? fee : quote;
    }

    /// @notice Returns the required and currently available native BNB balance on raffle `id`'s VRF subscription.
    /// @dev Reverts with `RaffleNotFound` if `id` does not correspond to an existing raffle.
    /// @param id Raffle ID.
    /// @return required Minimum native BNB balance required by `requestDraw` / `rerequestDraw`.
    /// @return available Current native BNB balance on the raffle's VRF subscription (0 if already canceled).
    function drawFundingStatus(uint256 id) external view returns (uint256 required, uint256 available) {
        Raffle storage r = _raffles[id];
        if (r.state == RaffleState.None) revert RaffleNotFound();
        required = requiredDrawBalance();
        if (!r.subCanceled) {
            (, uint96 nativeBalance,,,) = vrfCoordinator.getSubscription(r.subId);
            available = uint256(nativeBalance);
        }
    }

    // -------------------------------------------------------------------------
    // Internal Helpers
    // -------------------------------------------------------------------------

    function _requireSufficientDrawFunding(Raffle storage r) internal view {
        (, uint96 nativeBalance,,,) = vrfCoordinator.getSubscription(r.subId);
        uint256 available = uint256(nativeBalance);
        uint256 required = requiredDrawBalance();
        if (available < required) {
            revert InsufficientDrawBalance(required, available);
        }
    }

    function _requireVRFLaneAvailable() internal view {
        (bool exists,) = vrfCoordinator.s_provingKeys(vrfKeyHash);
        (uint16 minConfirmations, uint32 maxGasLimit,,,,,,,) = vrfCoordinator.s_config();
        if (!exists || minConfirmations > requestConfirmations || maxGasLimit < callbackGasLimit) {
            revert VRFLaneUnavailable();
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

    function _requireAgentId(address account) internal view returns (string memory handle, bytes32 labelhash) {
        handle = registry.handleOf(account);
        if (bytes(handle).length == 0) revert NotAgentIdHolder();
        labelhash = keccak256(bytes(handle));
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
