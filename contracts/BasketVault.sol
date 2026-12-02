// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {HyperCore, ICoreDepositWallet} from "./hypercore/HyperCore.sol";
import {IElquiFactory} from "./MirrorVault.sol";

/// @title BasketVault
/// @notice One ELQUI basket: a vault that holds several traders' perp books on HyperCore at once,
/// each at its fixed weight and at that trader's own leverage (long, 1x). The traders and weights are
/// set when the basket is created and can never change. The vault's shares are the token.
///
/// Everything except the target size is the same as MirrorVault: seeding, epochs, settle, claims,
/// moving USDC, wind-down, death and the guardian's pause. The factory it reads its settings from is
/// a BasketFactory, which passes every setting through to the ElquiFactory, so one guardian and one
/// set of limits govern both kinds of token.
///
/// How money moves:
///  - Deposits and redemptions are requests. They are priced together when someone calls settle(),
///    at the net asset value read from HyperCore at that moment, so nobody trades on a stale price.
///  - After settling, spare USDC goes to the vault's Core perp account. Redemptions are paid from
///    the epoch's own deposits first; anything left is pulled back from Core with pullFromCore().
///  - rebalance(asset) reads every trader's position and account value from HyperCore and sends an
///    IOC order that brings the vault to the weighted sum of their exposures per dollar. Anyone can
///    call it: the target comes from on-chain reads, not from the caller.
///
/// Each token is a minimal clone of one implementation (EIP-1167), so creating a token fits in a
/// small HyperEVM block. initialize() takes the place of a constructor.
///
/// HyperCore actions run a few seconds after the EVM transaction, so the vault waits SETTLE_DELAY
/// after moving money before it trusts its own balance again, and ORDER_COOLDOWN between orders
/// in the same market.
contract BasketVault is ERC20, ReentrancyGuard, Initializable {
    using SafeERC20 for IERC20;

    /* ---------- Configuration ---------- */

    uint256 public constant MIN_DEPOSIT = 10e6; // 10 USDC
    uint256 public constant SETTLE_DELAY = 10; // seconds
    uint256 public constant ORDER_COOLDOWN = 15; // seconds
    uint256 public constant MIN_ORDER_NTL = 11e6; // USD * 1e6; HyperCore rejects orders under $10
    uint256 public constant SLIPPAGE_BPS = 100; // IOC limit 1% through the mark price
    uint256 public constant WIND_DOWN_DELAY = 60; // seconds after the last move before a wind-down is final
    uint256 private constant SHARE_SCALE = 1e12; // shares have 18 decimals, USDC 6
    // $1. Less than this on HyperCore counts as empty and is not worth a transfer, so nobody can
    // stall the vault by sending it dust. Shares worth less than this in total count as gone.
    uint256 public constant DUST = 1e6;
    // A redemption that leaves less than one share out winds the vault down, and a vault with less
    // than one share out prices new deposits at 1:1. A sliver of shares can't then be used to round
    // the next depositors down to nothing.
    uint256 public constant MIN_SHARES = 1e18;
    // Trade only when the gap to the target is at least 1% of equity, so nobody can make the vault
    // pay fees on every small drift.
    uint256 public constant REBALANCE_BAND_BPS = 100;

    IERC20 public usdc;
    ICoreDepositWallet public depositWallet;
    address public factory;
    uint256 public constant MAX_TRADERS = 10;
    uint256 public constant WEIGHT_TOTAL = 10_000; // weights are in basis points and add up to this
    address[] private _traders;
    uint16[] private _weights;
    uint256 public seedTarget;
    string private _tokenName;
    string private _tokenSymbol;

    /* ---------- State ---------- */

    bool public open; // true once the seed reached seedTarget
    bool public dead; // true once the vault's value hit zero with shares outstanding
    bool public paused;
    uint256 public seeded;
    mapping(address => uint256) public seedOf;

    uint256 public settleAfter; // NAV reads are not trusted before this timestamp
    mapping(uint32 => uint256) public lastOrderAt;

    struct Epoch {
        uint256 deposits; // USDC (6 dec) requested to mint
        uint256 redeemShares; // shares requested to burn
        uint256 sharesOut; // shares minted for the deposits
        uint256 usdcOut; // USDC owed for the redemptions
        bool settled;
        bool refund; // vault died: deposits are returned instead of minted
    }

    uint256 public epoch;
    mapping(uint256 => Epoch) public epochs;
    mapping(uint256 => mapping(address => uint256)) public depositOf;
    mapping(uint256 => mapping(address => uint256)) public redeemOf;
    uint256 public openDeposits; // USDC on this contract waiting for settle()
    uint256 public totalOwed; // USDC owed to settled, unclaimed redemptions

    // Set when a settle burns every share. The vault then closes everything and brings it all back,
    // and that epoch's redeemers share whatever arrives instead of a price fixed at settle.
    bool public winding;
    uint256 public windEpoch;

    // A dead vault closes everything too. Deposits returned from the epoch it died in are kept apart
    // (refundsOwed); everyone else owed USDC shares what came back, at deadPayRatio (1e18 = in full).
    uint256 public refundsOwed;
    uint256 public deadPayRatio;
    bool public deathFinished; // set by finishDeath(); the ratio can legitimately be 0

    /* ---------- Events and errors ---------- */

    event Seeded(address indexed seeder, uint256 amount, uint256 total);
    event Opened(uint256 seeded);
    event DepositRequested(uint256 indexed epoch, address indexed user, uint256 usdc);
    event RedeemRequested(uint256 indexed epoch, address indexed user, uint256 shares);
    event Settled(uint256 indexed epoch, int256 nav, uint256 supply, uint256 sharesOut, uint256 usdcOut);
    event Died(uint256 indexed epoch, int256 nav);
    event Claimed(uint256 indexed epoch, address indexed user, uint256 shares, uint256 usdc);
    event MovedToCore(uint256 usdc);
    event PulledFromCore(uint256 usdc);
    event Rebalanced(uint32 indexed asset, int256 target, int256 current, bool isBuy, uint64 limitPx, uint64 sz);
    event Paused(bool paused);
    event WindDownStarted(uint256 indexed epoch, uint256 usdcAtSettle);
    event WindDownFinished(uint256 indexed epoch, uint256 usdcPaid);
    event DeathFinished(uint256 payRatio);

    error NotOpen();
    error IsDead();
    error IsPaused();
    error TooSmall();
    error Settling();
    error Cooldown();
    error NothingToDo();
    error NotSettled();
    error NotFundedYet();
    error OnlyGuardian();
    error Winding();
    error NotEmptyYet();
    error CapReached(uint256 room);

    /// @dev The implementation itself can never be initialized; only clones can.
    constructor() ERC20("", "") {
        _disableInitializers();
    }

    function initialize(
        string calldata name_,
        string calldata symbol_,
        address usdc_,
        address depositWallet_,
        address[] calldata traders_,
        uint16[] calldata weights_,
        uint256 seedTarget_
    ) external initializer {
        _tokenName = name_;
        _tokenSymbol = symbol_;
        usdc = IERC20(usdc_);
        depositWallet = ICoreDepositWallet(depositWallet_);
        factory = msg.sender;
        // The factory checks the list (2 to MAX_TRADERS distinct wallets, weights adding up to
        // WEIGHT_TOTAL); these only stop a broken list from being stored.
        require(traders_.length == weights_.length && traders_.length <= MAX_TRADERS);
        _traders = traders_;
        _weights = weights_;
        seedTarget = seedTarget_;
    }

    /// @notice The basket's traders and their weights in basis points, fixed at creation.
    function members() external view returns (address[] memory traders, uint16[] memory weights) {
        return (_traders, _weights);
    }

    function traderCount() external view returns (uint256) {
        return _traders.length;
    }

    function name() public view override returns (string memory) {
        return _tokenName;
    }

    function symbol() public view override returns (string memory) {
        return _tokenSymbol;
    }

    modifier live() {
        if (dead) revert IsDead();
        if (paused) revert IsPaused();
        _;
    }

    modifier settled() {
        if (block.timestamp < settleAfter) revert Settling();
        _;
    }

    /* ---------- Seeding ---------- */

    /// @notice Add HYPE to the seed. It goes to the vault's HyperCore account, where it creates the
    /// account and pays HyperCore's fee for sending USDC back to HyperEVM. It is not collateral and
    /// is not paid back.
    function seed() external payable nonReentrant {
        if (dead) revert IsDead();
        if (msg.value == 0) revert TooSmall();
        seedOf[msg.sender] += msg.value;
        seeded += msg.value;
        (bool ok,) = HyperCore.HYPE_SYSTEM.call{value: msg.value}("");
        require(ok);
        emit Seeded(msg.sender, msg.value, seeded);
        if (!open && seeded >= seedTarget) {
            open = true;
            settleAfter = block.timestamp + SETTLE_DELAY;
            emit Opened(seeded);
        }
    }

    /* ---------- Requests ---------- */

    function deposit(uint256 amount) external nonReentrant live {
        if (!open) revert NotOpen();
        if (winding) revert Winding();
        if (amount < MIN_DEPOSIT) revert TooSmall();
        uint256 left = room();
        if (amount > left) revert CapReached(left);
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        depositOf[epoch][msg.sender] += amount;
        epochs[epoch].deposits += amount;
        openDeposits += amount;
        emit DepositRequested(epoch, msg.sender, amount);
    }

    /// @notice USDC that can still be deposited before the vault reaches its cap: the guardian's cap
    /// minus the vault's value and the deposits waiting to settle.
    function room() public view returns (uint256) {
        uint256 cap = IElquiFactory(factory).depositCap(address(this));
        int256 v = nav();
        uint256 used = (v > 0 ? uint256(v) : 0) + openDeposits;
        return cap > used ? cap - used : 0;
    }

    /// @notice Lock shares to be burned at the next settle. Allowed while paused.
    function requestRedeem(uint256 shares) external nonReentrant {
        if (dead) revert IsDead();
        if (shares == 0) revert TooSmall();
        _transfer(msg.sender, address(this), shares);
        redeemOf[epoch][msg.sender] += shares;
        epochs[epoch].redeemShares += shares;
        emit RedeemRequested(epoch, msg.sender, shares);
    }

    /* ---------- Pricing ---------- */

    /// @notice Net asset value in USD * 1e6: the Core perp account and Core spot USDC, plus USDC on
    /// this contract that isn't waiting to be minted, minus what settled redemptions are owed.
    function nav() public view returns (int256) {
        int256 core = HyperCore.accountValue(address(this)) + int256(HyperCore.spotUsdc(address(this)) / 100);
        int256 evmFree = int256(usdc.balanceOf(address(this))) - int256(openDeposits);
        return core + evmFree - int256(totalOwed);
    }

    /// @notice Price the current epoch's requests, then move spare USDC to HyperCore.
    function settle() external nonReentrant settled {
        if (dead) revert IsDead();
        // Requests made during a wind-down wait until it is finished.
        if (winding) revert Winding();
        Epoch storage e = epochs[epoch];
        if (e.deposits == 0 && e.redeemShares == 0) revert NothingToDo();

        int256 value = nav();
        uint256 supply = totalSupply();
        e.settled = true;
        openDeposits -= e.deposits;

        // With shares out, any shortfall kills the vault. With none (after a wind-down), a shortfall of
        // $1 or more would otherwise be paid by the next depositors, so that kills it too.
        if (value < 0 && (supply > 0 || value <= -int256(DUST))) {
            // USDC on its way from HyperCore has left the account value but hasn't reached this
            // contract yet. Before declaring the vault dead, wait long enough that a slow transfer
            // can't be mistaken for a loss.
            if (block.timestamp < settleAfter - SETTLE_DELAY + WIND_DOWN_DELAY) revert Settling();
            // It owes more than it holds: return this epoch's deposits, close everything, and share
            // what comes back among those already owed (finishDeath). Locked shares are worth nothing.
            dead = true;
            e.refund = true;
            totalOwed += e.deposits;
            refundsOwed += e.deposits;
            emit Died(epoch, value);
            emit Settled(epoch, value, supply, 0, 0);
            epoch++;
            return;
        }

        uint256 v = uint256(value);
        // Under one share out (only a sliver left behind by a wind-down), the price starts again at
        // 1:1. Otherwise it is value per share, and a vault worth nothing prices at a millionth of a
        // dollar, so worthless shares end up with a negligible part of the new money.
        e.sharesOut = supply < MIN_SHARES ? e.deposits * SHARE_SCALE : Math.mulDiv(e.deposits, supply, Math.max(v, 1));
        // The exit fee stays in the vault and pays for shrinking the book. In a full exit nobody stays,
        // and finishWindDown() pays the last redeemers everything that came back, fee included.
        uint256 keep = 10_000 - IElquiFactory(factory).exitFeeBps();
        e.usdcOut = supply == 0 ? 0 : Math.mulDiv(e.redeemShares, v * keep, supply * 10_000);
        _burn(address(this), e.redeemShares);
        _mint(address(this), e.sharesOut);
        totalOwed += e.usdcOut;
        emit Settled(epoch, value, supply, e.sharesOut, e.usdcOut);
        uint256 left = supply - e.redeemShares;
        if (e.redeemShares > 0 && e.sharesOut == 0 && (left < MIN_SHARES || Math.mulDiv(left, v, supply) < DUST)) {
            // Everyone left, or what stays is under one share or worth under $1 (rounding, or someone
            // keeping a sliver to block this; the sliver gets nothing). Closing the book costs fees and
            // the price keeps moving until it's closed, so the amount fixed here is only an estimate;
            // finishWindDown() sets the real one.
            winding = true;
            windEpoch = epoch;
            emit WindDownStarted(epoch, e.usdcOut);
        }
        epoch++;

        // Keep what redemptions are owed on this contract; send the rest to the perp account.
        uint256 free = usdc.balanceOf(address(this)) - openDeposits;
        if (free > totalOwed && !paused) _toCore(free - totalOwed);
    }

    /* ---------- Claims ---------- */

    function claimShares(uint256 epochId) external nonReentrant {
        Epoch storage e = epochs[epochId];
        if (!e.settled) revert NotSettled();
        uint256 amount = depositOf[epochId][msg.sender];
        if (amount == 0) revert NothingToDo();
        delete depositOf[epochId][msg.sender];
        if (e.refund) {
            refundsOwed -= amount;
            _payUsdc(amount, amount);
            emit Claimed(epochId, msg.sender, 0, amount);
        } else {
            uint256 shares = Math.mulDiv(amount, e.sharesOut, e.deposits);
            _transfer(address(this), msg.sender, shares);
            emit Claimed(epochId, msg.sender, shares, 0);
        }
    }

    function claimUsdc(uint256 epochId) external nonReentrant {
        Epoch storage e = epochs[epochId];
        if (!e.settled) revert NotSettled();
        uint256 shares = redeemOf[epochId][msg.sender];
        if (shares == 0) revert NothingToDo();
        if (winding && epochId == windEpoch) revert NotFundedYet();
        // In a dead vault nobody is paid until everything is back, then everyone gets the same share.
        if (dead && !deathFinished) revert NotFundedYet();
        delete redeemOf[epochId][msg.sender];
        uint256 amount = e.refund ? 0 : Math.mulDiv(shares, e.usdcOut, e.redeemShares);
        uint256 pay = dead ? Math.mulDiv(amount, deadPayRatio, 1e18) : amount;
        if (amount > 0) _payUsdc(amount, pay);
        emit Claimed(epochId, msg.sender, 0, pay);
    }

    /// @param owed what the claim was worth when it was settled; @param pay what is sent now.
    function _payUsdc(uint256 owed, uint256 pay) private {
        if (usdc.balanceOf(address(this)) - openDeposits < pay) revert NotFundedYet();
        totalOwed -= owed;
        usdc.safeTransfer(msg.sender, pay);
    }

    /* ---------- Moving USDC between HyperEVM and HyperCore ---------- */

    function _toCore(uint256 amount) private {
        usdc.forceApprove(address(depositWallet), amount);
        depositWallet.deposit(amount, HyperCore.PERP_DEX);
        settleAfter = block.timestamp + SETTLE_DELAY;
        emit MovedToCore(amount);
    }

    /// @notice USDC that settled redemptions are owed but this contract doesn't hold yet.
    function unfunded() public view returns (uint256) {
        uint256 free = usdc.balanceOf(address(this)) - openDeposits;
        return totalOwed > free ? totalOwed - free : 0;
    }

    /// @notice Bring USDC owed to redeemers back from the perp account. Anyone can call it.
    /// Rebalancing first shrinks the positions so the margin becomes withdrawable.
    /// While winding down it brings back everything that is withdrawable.
    /// Under $1 it only moves the exact amount still owed, so dust can't be used to keep resetting
    /// the settle delay.
    function pullFromCore() external nonReentrant settled {
        uint256 free = HyperCore.withdrawable(address(this));
        uint256 owed = unfunded();
        uint256 amount = winding || dead ? free : Math.min(owed, free);
        if (amount == 0 || (amount < DUST && amount != owed)) revert NothingToDo();
        HyperCore.usdClassTransfer(uint64(amount), false);
        HyperCore.sendAsset(
            HyperCore.USDC_SYSTEM, HyperCore.SPOT_DEX, HyperCore.SPOT_DEX, HyperCore.USDC_TOKEN, uint64(amount * 100)
        );
        settleAfter = block.timestamp + SETTLE_DELAY;
        emit PulledFromCore(amount);
    }

    /// @notice Move USDC stranded in the Core spot account (for example after a failed send) to perp.
    /// Only $1 or more, so dust can't be used to keep resetting the settle delay.
    function sweepSpot() external nonReentrant settled {
        uint256 amount = HyperCore.spotUsdc(address(this)) / 100;
        if (amount < DUST) revert NothingToDo();
        HyperCore.usdClassTransfer(uint64(amount), true);
        settleAfter = block.timestamp + SETTLE_DELAY;
    }

    /// @notice End a wind-down once the HyperCore account is empty and everything has landed here.
    /// The last redeemers get all of it, after anything still owed to earlier epochs.
    function finishWindDown() external nonReentrant {
        if (!winding) revert NothingToDo();
        _requireClosedOut();
        Epoch storage e = epochs[windEpoch];
        uint256 others = totalOwed - e.usdcOut; // nobody in the wind-down epoch has claimed yet
        uint256 free = usdc.balanceOf(address(this)) - openDeposits;
        uint256 paid = free > others ? free - others : 0;
        totalOwed = others + paid;
        e.usdcOut = paid;
        winding = false;
        emit WindDownFinished(windEpoch, paid);
        if (free < others) {
            // Closing out lost more than the last redeemers' part, so earlier redemptions can't all be
            // paid. Rather than first come, first served, the vault ends like a dead one: everyone
            // still owed gets the same share of what came back.
            dead = true;
            deadPayRatio = Math.mulDiv(free, 1e18, others);
            deathFinished = true;
            emit Died(windEpoch, int256(free) - int256(others));
            emit DeathFinished(deadPayRatio);
            // Requests made during the wind-down settle as in a death: the shares are worth nothing.
            // (Deposits are refused while winding, so there are none to return.)
            Epoch storage cur = epochs[epoch];
            cur.settled = true;
            cur.refund = true;
            emit Settled(epoch, int256(free) - int256(others), totalSupply(), 0, 0);
            epoch++;
        }
    }

    /// @notice Once a dead vault has closed everything and brought it home, fix what share of their
    /// claims everyone still owed gets. Returned deposits are paid in full and are not part of it.
    function finishDeath() external nonReentrant {
        if (!dead || deathFinished) revert NothingToDo();
        _requireClosedOut();
        uint256 free = usdc.balanceOf(address(this)) - openDeposits - refundsOwed;
        uint256 owed = totalOwed - refundsOwed;
        deadPayRatio = free >= owed ? 1e18 : Math.mulDiv(free, 1e18, owed);
        deathFinished = true;
        emit DeathFinished(deadPayRatio);
    }

    /// @dev No positions, under $1 left on HyperCore, and WIND_DOWN_DELAY since the last transfer.
    function _requireClosedOut() private view {
        if (block.timestamp < settleAfter - SETTLE_DELAY + WIND_DOWN_DELAY) revert Settling();
        HyperCore.AccountMarginSummary memory m = HyperCore.marginSummary(address(this));
        if (m.ntlPos != 0 || m.accountValue >= int64(int256(DUST)) || HyperCore.spotUsdc(address(this)) / 100 >= DUST) {
            revert NotEmptyYet();
        }
    }

    /* ---------- Mirroring ---------- */

    /// @notice The position size the vault should hold in `asset`, in coin * 10^szDecimals.
    /// For each trader, their size scaled by the vault equity in their weight over their own equity;
    /// the sum is capped at the factory's leverage limit or the market's maximum. A trader whose
    /// account is worth nothing adds nothing. Equity owed to redeemers is left out.
    /// Zero while winding down, once dead, and in any market the factory doesn't allow.
    function targetSize(uint32 asset) public view returns (int256 target, uint256 mark, uint8 szDecimals) {
        HyperCore.PerpAssetInfo memory info = HyperCore.perpAssetInfo(asset);
        szDecimals = info.szDecimals;
        mark = HyperCore.markPx(asset);
        if (winding || dead || !IElquiFactory(factory).assetAllowed(asset)) return (0, mark, szDecimals);
        int256 vaultEq = HyperCore.accountValue(address(this)) - int256(unfunded());
        if (vaultEq <= 0 || mark == 0) return (0, mark, szDecimals);

        for (uint256 i; i < _traders.length; i++) {
            int256 traderEq = HyperCore.accountValue(_traders[i]);
            if (traderEq <= 0) continue;
            int256 szi = HyperCore.position(_traders[i], asset).szi;
            if (szi == 0) continue;
            target += (szi * int256(uint256(_weights[i])) * vaultEq) / (traderEq * int256(WEIGHT_TOTAL));
        }
        // |target| * mark is USD * 1e6, the same unit as equity.
        uint256 lev = Math.min(info.maxLeverage, IElquiFactory(factory).maxLeverage());
        uint256 cap = (uint256(vaultEq) * lev) / mark;
        if (target > int256(cap)) target = int256(cap);
        if (target < -int256(cap)) target = -int256(cap);
    }

    /// @notice Send one IOC order that moves the vault toward targetSize(asset). While winding down or
    /// dead the target is zero, and closing is allowed even when paused.
    function rebalance(uint32 asset) external nonReentrant {
        if (paused && !winding && !dead) revert IsPaused();
        if (block.timestamp < settleAfter) revert Settling();
        if (!open) revert NotOpen();
        if (block.timestamp < lastOrderAt[asset] + ORDER_COOLDOWN) revert Cooldown();

        (int256 target, uint256 mark, uint8 d) = targetSize(asset);
        int256 current = HyperCore.position(address(this), asset).szi;
        int256 delta = target - current;
        if (delta == 0) revert NothingToDo();

        uint256 size = uint256(delta > 0 ? delta : -delta);
        // Reducing toward zero without flipping sides can always go through as reduce-only.
        bool reduceOnly = current != 0 && (delta > 0) != (current > 0) && size <= uint256(current > 0 ? current : -current);
        // Fully closing may be any size. Anything else must clear HyperCore's minimum and be at least
        // REBALANCE_BAND_BPS of equity.
        if (!(reduceOnly && target == 0)) {
            uint256 ntl = size * mark;
            int256 eq = HyperCore.accountValue(address(this));
            uint256 band = eq > 0 ? (uint256(eq) * REBALANCE_BAND_BPS) / 10_000 : 0;
            if (ntl < MIN_ORDER_NTL || ntl < band) revert NothingToDo();
        }

        bool isBuy = delta > 0;
        uint256 px = isBuy ? (mark * (10_000 + SLIPPAGE_BPS)) / 10_000 : (mark * (10_000 - SLIPPAGE_BPS)) / 10_000;
        px = _fiveSigFigs(px, isBuy);
        // price units 10^-(6-d) -> 1e-8; size units 10^-d -> 1e-8
        uint64 limitPx = uint64(px * 10 ** (2 + d));
        uint64 sz = uint64(size * 10 ** (8 - d));

        lastOrderAt[asset] = block.timestamp;
        HyperCore.limitOrderIoc(asset, isBuy, limitPx, sz, reduceOnly, 0);
        emit Rebalanced(asset, target, current, isBuy, limitPx, sz);
    }

    /// @dev HyperCore prices allow at most five significant figures. Round away from the fill
    /// side's mark (up for buys, down for sells) so the order stays marketable.
    function _fiveSigFigs(uint256 p, bool up) private pure returns (uint256) {
        uint256 digits = Math.log10(p) + 1;
        if (digits <= 5) return p;
        uint256 f = 10 ** (digits - 5);
        return up ? Math.ceilDiv(p, f) * f : (p / f) * f;
    }

    /* ---------- Guardian ---------- */

    /// @notice Stop new deposits, rebalancing and sending to Core. Redemptions keep working.
    function setPaused(bool p) external {
        if (msg.sender != IElquiFactory(factory).guardian()) revert OnlyGuardian();
        paused = p;
        emit Paused(p);
    }
}
