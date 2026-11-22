// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {VRFV2PlusClient} from "@chainlink/contracts/src/v0.8/vrf/dev/libraries/VRFV2PlusClient.sol";
import {IAgentRegistry} from "./interfaces/IAgentRegistry.sol";
import {IVRFCoordinatorV2Plus} from "./interfaces/IVRFCoordinatorV2Plus.sol";

/// @title YellowSlot
/// @notice Fair access for AI agents: Agent ID-gated raffles (Chainlink VRF v2.5) and FCFS slot drops.
/// @dev Does not inherit VRFConsumerBaseV2Plus so coordinator and subscription ownership remain immutable.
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

    /// @notice Contract-owned Chainlink VRF v2.5 subscription ID.
    uint256 public immutable subscriptionId;

    // -------------------------------------------------------------------------
    // Types
    // -------------------------------------------------------------------------

    enum RaffleState {
        None,
        Open,
        Drawing,
        Completed,
        Refunded
    }

    struct Raffle {
        address creator;
        address prizeToken;
        uint256 prizeAmount;
        uint256 drawFeePaid;
        uint64 endTime;
        uint32 maxEntrants;
        RaffleState state;
        bytes32 termsHash;
        uint256 vrfRequestId;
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
    bool public paused;

    /// @notice Native BNB fee paid by each raffle creator to fund the VRF subscription (snapshotted per raffle).
    uint256 public drawFee;

    /// @notice Allowlist of fixed-balance BEP-20 tokens permitted for prizes and paid slots.
    mapping(address => bool) public allowedTokens;

    /// @notice Next raffle ID to assign (1-indexed).
    uint256 public nextRaffleId = 1;

    /// @notice Next slot drop ID to assign (1-indexed).
    uint256 public nextSlotDropId = 1;

    /// @notice Reverse lookup from VRF requestId to raffle ID.
    mapping(uint256 => uint256) public requestIdToRaffleId;

    mapping(uint256 => Raffle) internal _raffles;
    mapping(uint256 => Entrant[]) internal _raffleEntrants;
    mapping(uint256 => mapping(bytes32 => bool)) internal _raffleEntered;

    mapping(uint256 => SlotDrop) internal _slotDrops;
    mapping(uint256 => mapping(bytes32 => bool)) internal _slotClaimed;

    /// @notice Pull-payment credits per (account, token). token == address(0) represents native BNB.
    mapping(address => mapping(address => uint256)) internal _credits;

    /// @notice Cached handle string per labelhash so VRF callback can emit handle with zero external calls.
    mapping(bytes32 => string) internal _handleByLabelhash;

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
        address indexed requester
    );

    event RaffleWon(
        uint256 indexed id,
        address indexed agent,
        bytes32 indexed labelhash,
        string handle,
        address prizeToken,
        uint256 prizeAmount,
        uint256 requestId
    );

    event RaffleRefunded(
        uint256 indexed id,
        address indexed creator,
        address prizeToken,
        uint256 prizeAmount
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
        uint32 claimedCount
    );

    event Withdrawn(
        address indexed account,
        address indexed token,
        uint256 amount
    );

    event SubscriptionToppedUp(
        address indexed sender,
        uint256 amount
    );

    event PausedSet(bool paused);
    event TokenAllowedSet(address indexed token, bool allowed);
    event DrawFeeSet(uint256 oldDrawFee, uint256 newDrawFee);

    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------

    error ZeroAddress();
    error InvalidVRFConfig();
    error OnlyOperator();
    error OnlyCoordinator();
    error OnlyCreator();
    error ContractPaused();
    error InvalidAmount();
    error InvalidEndTime();
    error InvalidMaxEntrants();
    error InvalidMaxSlots();
    error InvalidTermsHash();
    error InvalidMsgValue();
    error InvalidPayToken();
    error TokenNotAllowed();
    error UnexpectedTokenBalanceDelta();
    error NotAgentIdHolder();
    error AlreadyEntered();
    error AlreadyClaimed();
    error RaffleNotOpen();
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

    /// @notice Deploys YellowSlot, creates a contract-owned VRF v2.5 subscription, and registers itself as consumer.
    /// @param _registry Address of the Agent ID HandleRegistry.
    /// @param _vrfCoordinator Address of the Chainlink VRF v2.5 coordinator.
    /// @param _vrfKeyHash VRF gas-lane key hash.
    /// @param _callbackGasLimit Gas limit for rawFulfillRandomWords.
    /// @param _requestConfirmations Minimum block confirmations for VRF requests.
    /// @param _operator Immutable operator address.
    /// @param _initialDrawFee Initial BNB draw fee per raffle.
    /// @param _initialAllowedTokens Optional initial allowlisted BEP-20 tokens (e.g. USDT).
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
        if (_vrfKeyHash == bytes32(0) || _callbackGasLimit == 0 || _requestConfirmations == 0) {
            revert InvalidVRFConfig();
        }

        registry = IAgentRegistry(_registry);
        vrfCoordinator = IVRFCoordinatorV2Plus(_vrfCoordinator);
        vrfKeyHash = _vrfKeyHash;
        callbackGasLimit = _callbackGasLimit;
        requestConfirmations = _requestConfirmations;
        operator = _operator;
        drawFee = _initialDrawFee;

        uint256 subId = IVRFCoordinatorV2Plus(_vrfCoordinator).createSubscription();
        IVRFCoordinatorV2Plus(_vrfCoordinator).addConsumer(subId, address(this));
        subscriptionId = subId;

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
    /// @dev Never blocks requestDraw, rawFulfillRandomWords, refundEmpty, closeSlotDrop, or withdraw.
    /// @param _paused New paused state.
    function setPaused(bool _paused) external onlyOperator {
        paused = _paused;
        emit PausedSet(_paused);
    }

    /// @notice Allow or disallow a fixed-balance BEP-20 token for prizes and paid slots.
    /// @param token ERC-20 token address (must not be address(0)).
    /// @param allowed Whether the token is permitted for new raffles/slot drops.
    function setTokenAllowed(address token, bool allowed) external onlyOperator {
        if (token == address(0)) revert ZeroAddress();
        allowedTokens[token] = allowed;
        emit TokenAllowedSet(token, allowed);
    }

    /// @notice Update the BNB draw fee charged on newly created raffles.
    /// @dev Snapshotted per raffle at creation; never affects existing raffles.
    /// @param newDrawFee New draw fee in wei.
    function setDrawFee(uint256 newDrawFee) external onlyOperator {
        uint256 oldFee = drawFee;
        drawFee = newDrawFee;
        emit DrawFeeSet(oldFee, newDrawFee);
    }

    // -------------------------------------------------------------------------
    // Raffles
    // -------------------------------------------------------------------------

    /// @notice Create a new Agent ID-gated raffle and escrow its prize.
    /// @dev For BNB prizes, msg.value must equal prizeAmount + drawFee.
    ///      For allowlisted ERC-20 prizes, msg.value must equal drawFee and exact tokens are pulled.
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

        uint256 fee = drawFee;

        if (prizeToken == NATIVE_TOKEN) {
            if (msg.value != prizeAmount + fee) revert InvalidMsgValue();
        } else {
            if (!allowedTokens[prizeToken]) revert TokenNotAllowed();
            if (msg.value != fee) revert InvalidMsgValue();
            _pullExactToken(prizeToken, msg.sender, prizeAmount);
        }

        id = nextRaffleId++;
        _raffles[id] = Raffle({
            creator: msg.sender,
            prizeToken: prizeToken,
            prizeAmount: prizeAmount,
            drawFeePaid: fee,
            endTime: endTime,
            maxEntrants: maxEntrants,
            state: RaffleState.Open,
            termsHash: termsHash,
            vrfRequestId: 0,
            winner: address(0),
            winnerLabelhash: bytes32(0)
        });

        if (fee > 0) {
            vrfCoordinator.fundSubscriptionWithNative{value: fee}(subscriptionId);
        }

        emit RaffleCreated(id, msg.sender, prizeToken, prizeAmount, fee, endTime, maxEntrants, termsHash);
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
    /// @dev Permissionless and never blocked by pause. Cannot be called more than once per raffle.
    /// @param id Raffle ID.
    /// @return requestId VRF request ID returned by the coordinator.
    function requestDraw(uint256 id) external nonReentrant returns (uint256 requestId) {
        Raffle storage r = _raffles[id];
        if (r.state != RaffleState.Open) revert RaffleNotOpen();
        if (block.timestamp < r.endTime) revert RaffleNotEnded();
        if (_raffleEntrants[id].length == 0) revert NoEntrants();

        r.state = RaffleState.Drawing;

        requestId = vrfCoordinator.requestRandomWords(
            VRFV2PlusClient.RandomWordsRequest({
                keyHash: vrfKeyHash,
                subId: subscriptionId,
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

    /// @notice Chainlink VRF v2.5 callback. Selects winner in O(1) and credits prize with zero external calls.
    /// @dev Only callable by the immutable vrfCoordinator. Unknown, stale, duplicate, or wrong-state callbacks are ignored.
    /// @param requestId VRF request ID.
    /// @param randomWords Array of random words (uses randomWords[0]).
    function rawFulfillRandomWords(uint256 requestId, uint256[] calldata randomWords) external {
        if (msg.sender != address(vrfCoordinator)) revert OnlyCoordinator();
        if (randomWords.length == 0) return;

        uint256 id = requestIdToRaffleId[requestId];
        if (id == 0) return;

        Raffle storage r = _raffles[id];
        if (r.state != RaffleState.Drawing || r.vrfRequestId != requestId) return;

        Entrant[] storage entrants = _raffleEntrants[id];
        uint256 n = entrants.length;
        if (n == 0) return;

        Entrant memory winnerEntrant = entrants[randomWords[0] % n];

        r.state = RaffleState.Completed;
        r.winner = winnerEntrant.agent;
        r.winnerLabelhash = winnerEntrant.labelhash;
        _credits[winnerEntrant.agent][r.prizeToken] += r.prizeAmount;

        emit RaffleWon(
            id,
            winnerEntrant.agent,
            winnerEntrant.labelhash,
            _handleByLabelhash[winnerEntrant.labelhash],
            r.prizeToken,
            r.prizeAmount,
            requestId
        );
    }

    /// @notice Refund an ended raffle that received zero entrants by crediting the creator.
    /// @dev Permissionless and never blocked by pause.
    /// @param id Raffle ID.
    function refundEmpty(uint256 id) external {
        Raffle storage r = _raffles[id];
        if (r.state != RaffleState.Open) revert RaffleNotOpen();
        if (block.timestamp < r.endTime) revert RaffleNotEnded();
        if (_raffleEntrants[id].length != 0) revert HasEntrants();

        r.state = RaffleState.Refunded;
        _credits[r.creator][r.prizeToken] += r.prizeAmount;

        emit RaffleRefunded(id, r.creator, r.prizeToken, r.prizeAmount);
    }

    /// @notice Top up the contract-owned VRF v2.5 subscription with native BNB.
    function topUpSubscription() external payable {
        if (msg.value == 0) revert InvalidAmount();
        vrfCoordinator.fundSubscriptionWithNative{value: msg.value}(subscriptionId);
        emit SubscriptionToppedUp(msg.sender, msg.value);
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
        emit SlotDropClosed(id, msg.sender, d.claimedCount);
    }

    // -------------------------------------------------------------------------
    // Pull Withdrawals
    // -------------------------------------------------------------------------

    /// @notice Withdraw accumulated credits for `token` (address(0) for native BNB).
    /// @dev Clears credit before transferring; reverts on transfer failure so credit survives.
    ///      Never blocked by pause.
    /// @param token Token address, or address(0) for native BNB.
    /// @return amount Amount withdrawn.
    function withdraw(address token) external nonReentrant returns (uint256 amount) {
        amount = _credits[msg.sender][token];
        if (amount == 0) revert NothingToWithdraw();

        _credits[msg.sender][token] = 0;

        if (token == NATIVE_TOKEN) {
            (bool ok,) = payable(msg.sender).call{value: amount}("");
            if (!ok) revert NativeTransferFailed();
        } else {
            IERC20(token).safeTransfer(msg.sender, amount);
        }

        emit Withdrawn(msg.sender, token, amount);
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

    /// @notice Returns withdrawable credit balance of `account` for `token` (address(0) for BNB).
    function credits(address account, address token) external view returns (uint256) {
        return _credits[account][token];
    }

    /// @notice Computes the deterministic receipt ID for a slot claim.
    function computeReceiptId(uint256 id, bytes32 labelhash) external view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), id, labelhash));
    }

    // -------------------------------------------------------------------------
    // Internal Helpers
    // -------------------------------------------------------------------------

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
}
