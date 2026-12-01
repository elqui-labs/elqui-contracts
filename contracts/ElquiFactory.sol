// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {MirrorVault} from "./MirrorVault.sol";
import {HyperCore, ICoreDepositWallet} from "./hypercore/HyperCore.sol";

/// @title ElquiFactory
/// @notice Creates the ELQUI tokens for a trader: one MirrorVault per (trader, k), with k from
/// -3 to +3 except 0. Anyone can create one; it opens for deposits once its seed is in.
/// Each vault is a minimal clone of `implementation`, so creating one is cheap.
contract ElquiFactory {
    address public immutable implementation;
    address public immutable usdc;
    address public immutable depositWallet;
    uint256 public immutable seedTarget;
    address public guardian;

    /// Largest value, in USDC (6 decimals), a vault may hold including deposits waiting to settle.
    /// Every vault uses the default unless the guardian set its own cap.
    uint256 public defaultDepositCap;
    mapping(address => uint256) public capOverride; // 0 = use the default

    /// Share of each redemption, in basis points, that stays in the vault. Shrinking the book after a
    /// redemption costs fees and spread, and without this the holders who stay would pay for it.
    uint16 public exitFeeBps;
    uint16 public constant MAX_EXIT_FEE_BPS = 100; // 1%

    /// Most leverage any vault takes on, whatever k and the trader's leverage ask for. The market's
    /// own maximum still applies when it is lower.
    uint8 public maxLeverage;
    uint8 public constant MAX_LEVERAGE_LIMIT = 20;

    /// Markets vaults may hold. In a thin market a vault's value and its orders are easy to push
    /// around, so a vault ignores every market off this list and closes what it holds there.
    mapping(uint32 => bool) public assetAllowed;

    mapping(address => mapping(int8 => address)) public vaultOf;
    address[] public allVaults;

    event VaultCreated(address indexed trader, int8 indexed k, address vault, string symbol);
    event GuardianChanged(address indexed guardian);
    event DefaultDepositCapChanged(uint256 cap);
    event DepositCapChanged(address indexed vault, uint256 cap);
    event ExitFeeChanged(uint16 bps);
    event MaxLeverageChanged(uint8 leverage);
    event AssetAllowed(uint32 indexed asset, bool allowed);

    error BadLevel();
    error BadTicker();
    error Exists();
    error UnknownTrader();
    error OnlyGuardian();
    error BadSetting();

    constructor(
        address implementation_,
        address usdc_,
        address depositWallet_,
        uint256 seedTarget_,
        address guardian_,
        uint256 defaultDepositCap_,
        uint16 exitFeeBps_,
        uint8 maxLeverage_,
        uint32[] memory allowedAssets_
    ) {
        if (exitFeeBps_ > MAX_EXIT_FEE_BPS || maxLeverage_ == 0 || maxLeverage_ > MAX_LEVERAGE_LIMIT) revert BadSetting();
        if (guardian_ == address(0) || implementation_ == address(0)) revert BadSetting();
        require(ICoreDepositWallet(depositWallet_).token() == usdc_, "wallet/usdc mismatch");
        implementation = implementation_;
        usdc = usdc_;
        depositWallet = depositWallet_;
        seedTarget = seedTarget_;
        guardian = guardian_;
        defaultDepositCap = defaultDepositCap_;
        exitFeeBps = exitFeeBps_;
        maxLeverage = maxLeverage_;
        for (uint256 i; i < allowedAssets_.length; i++) {
            assetAllowed[allowedAssets_[i]] = true;
            emit AssetAllowed(allowedAssets_[i], true);
        }
    }

    /// @param ticker 2-8 characters, A-Z and 0-9, shown in the symbol: $TICKER+2
    function create(address trader, int8 k, string calldata ticker) external returns (address vault) {
        if (k == 0 || k > 3 || k < -3) revert BadLevel();
        if (vaultOf[trader][k] != address(0)) revert Exists();
        _checkTicker(ticker);
        if (!HyperCore.userExists(trader)) revert UnknownTrader();

        string memory lvl = string.concat(k > 0 ? "+" : "-", _digit(k > 0 ? uint8(k) : uint8(-k)));
        string memory symbol = string.concat("$", ticker, lvl);
        string memory name = string.concat("ELQUI ", ticker, " ", lvl);
        vault = Clones.clone(implementation);
        vaultOf[trader][k] = vault;
        allVaults.push(vault);
        emit VaultCreated(trader, k, vault, symbol);
        MirrorVault(vault).initialize(name, symbol, usdc, depositWallet, trader, k, seedTarget);
    }

    function vaultCount() external view returns (uint256) {
        return allVaults.length;
    }

    /// @notice Hand the role to another address (a Safe on mainnet). The zero address is refused, since
    /// nobody could ever take the role back from it.
    function setGuardian(address g) external {
        if (msg.sender != guardian) revert OnlyGuardian();
        if (g == address(0)) revert BadSetting();
        guardian = g;
        emit GuardianChanged(g);
    }

    /// @notice The cap a vault enforces on deposits, in USDC (6 decimals).
    function depositCap(address vault) external view returns (uint256) {
        uint256 c = capOverride[vault];
        return c == 0 ? defaultDepositCap : c;
    }

    function setDefaultDepositCap(uint256 cap) external {
        if (msg.sender != guardian) revert OnlyGuardian();
        defaultDepositCap = cap;
        emit DefaultDepositCapChanged(cap);
    }

    /// @param cap 0 returns the vault to the default. To stop deposits entirely, pause the vault.
    function setDepositCap(address vault, uint256 cap) external {
        if (msg.sender != guardian) revert OnlyGuardian();
        capOverride[vault] = cap;
        emit DepositCapChanged(vault, cap);
    }

    /// @notice Applies to redemptions settled after the change, in every vault. At most 1%.
    function setExitFee(uint16 bps) external {
        if (msg.sender != guardian) revert OnlyGuardian();
        if (bps > MAX_EXIT_FEE_BPS) revert BadSetting();
        exitFeeBps = bps;
        emit ExitFeeChanged(bps);
    }

    /// @notice Vaults move toward the new limit on their next rebalance. 1 to 20.
    function setMaxLeverage(uint8 leverage) external {
        if (msg.sender != guardian) revert OnlyGuardian();
        if (leverage == 0 || leverage > MAX_LEVERAGE_LIMIT) revert BadSetting();
        maxLeverage = leverage;
        emit MaxLeverageChanged(leverage);
    }

    /// @notice Removing a market makes every vault close what it holds there on its next rebalance.
    function setAssetAllowed(uint32 asset, bool allowed) external {
        if (msg.sender != guardian) revert OnlyGuardian();
        assetAllowed[asset] = allowed;
        emit AssetAllowed(asset, allowed);
    }

    function _checkTicker(string calldata t) private pure {
        bytes calldata b = bytes(t);
        if (b.length < 2 || b.length > 8) revert BadTicker();
        for (uint256 i; i < b.length; i++) {
            bytes1 c = b[i];
            if (!((c >= "A" && c <= "Z") || (c >= "0" && c <= "9"))) revert BadTicker();
        }
    }

    function _digit(uint8 n) private pure returns (string memory) {
        return string(abi.encodePacked(bytes1(uint8(48) + n)));
    }
}
