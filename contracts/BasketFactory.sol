// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {BasketVault} from "./BasketVault.sol";
import {ElquiFactory} from "./ElquiFactory.sol";
import {HyperCore} from "./hypercore/HyperCore.sol";

/// @title BasketFactory
/// @notice Creates ELQUI baskets: one BasketVault per set of 2 to 10 traders and weights. Anyone can
/// create one; it opens for deposits once its seed is in. The traders and weights are fixed forever.
///
/// It has no settings of its own. USDC, the deposit wallet, the seed and every guardian setting
/// (guardian, deposit caps, exit fee, leverage limit, allowed markets) are read from `parent`, the
/// ElquiFactory, so the same guardian governs baskets and trader tokens with the same limits. The
/// guardian sets a basket's own cap with parent.setDepositCap(basket, cap), as for any vault.
contract BasketFactory {
    ElquiFactory public immutable parent;
    address public immutable implementation;

    uint256 public constant MIN_TRADERS = 2;
    uint256 public constant MAX_TRADERS = 10;
    uint16 public constant MIN_WEIGHT = 100; // 1%
    uint16 public constant WEIGHT_TOTAL = 10_000;

    /// keccak256(abi.encode(traders, weights)) -> basket. One basket per exact list.
    mapping(bytes32 => address) public basketOf;
    /// keccak256(ticker) -> taken, so two baskets never share a symbol.
    mapping(bytes32 => bool) public tickerTaken;
    address[] public allVaults;

    event BasketCreated(address indexed vault, address indexed creator, string symbol, address[] traders, uint16[] weights);

    error BadList();
    error BadWeights();
    error BadTicker();
    error Exists();
    error UnknownTrader();

    constructor(address parent_, address implementation_) {
        if (parent_ == address(0) || implementation_ == address(0)) revert BadList();
        parent = ElquiFactory(parent_);
        implementation = implementation_;
    }

    /// @param traders 2 to 10 wallets in strictly increasing address order (so each list has one form).
    /// @param weights basis points per trader, each at least 1%, adding up to 100%.
    /// @param ticker 2-8 characters, A-Z and 0-9, not used by another basket. The symbol is $TICKER.
    function create(address[] calldata traders, uint16[] calldata weights, string calldata ticker)
        external
        returns (address vault)
    {
        _checkList(traders, weights);
        _checkTicker(ticker);
        bytes32 key = keccak256(abi.encode(traders, weights));
        if (basketOf[key] != address(0)) revert Exists();
        if (tickerTaken[keccak256(bytes(ticker))]) revert BadTicker();
        tickerTaken[keccak256(bytes(ticker))] = true;

        vault = Clones.clone(implementation);
        basketOf[key] = vault;
        allVaults.push(vault);
        emit BasketCreated(vault, msg.sender, string.concat("$", ticker), traders, weights);
        _init(vault, ticker, traders, weights);
    }

    function _init(address vault, string calldata ticker, address[] calldata traders, uint16[] calldata weights) private {
        BasketVault(vault).initialize(
            string.concat("ELQUI basket ", ticker),
            string.concat("$", ticker),
            parent.usdc(),
            parent.depositWallet(),
            traders,
            weights,
            parent.seedTarget()
        );
    }

    function _checkList(address[] calldata traders, uint16[] calldata weights) private view {
        uint256 n = traders.length;
        if (n < MIN_TRADERS || n > MAX_TRADERS || weights.length != n) revert BadList();
        uint256 total;
        for (uint256 i; i < n; i++) {
            if (i > 0 && traders[i] <= traders[i - 1]) revert BadList();
            if (weights[i] < MIN_WEIGHT) revert BadWeights();
            total += weights[i];
            if (!HyperCore.userExists(traders[i])) revert UnknownTrader();
        }
        if (total != WEIGHT_TOTAL) revert BadWeights();
    }

    /// @notice The basket for this exact list, or the zero address if nobody has created it.
    function basketFor(address[] calldata traders, uint16[] calldata weights) external view returns (address) {
        return basketOf[keccak256(abi.encode(traders, weights))];
    }

    /// @notice Whether a basket can still take this ticker (it must also be 2-8 of A-Z and 0-9).
    function tickerFree(string calldata ticker) external view returns (bool) {
        return !tickerTaken[keccak256(bytes(ticker))];
    }

    function vaultCount() external view returns (uint256) {
        return allVaults.length;
    }

    /* ---------- Settings, all from the ElquiFactory ---------- */

    function guardian() external view returns (address) {
        return parent.guardian();
    }

    function depositCap(address vault) external view returns (uint256) {
        return parent.depositCap(vault);
    }

    function exitFeeBps() external view returns (uint16) {
        return parent.exitFeeBps();
    }

    function maxLeverage() external view returns (uint8) {
        return parent.maxLeverage();
    }

    function assetAllowed(uint32 asset) external view returns (bool) {
        return parent.assetAllowed(asset);
    }

    function seedTarget() external view returns (uint256) {
        return parent.seedTarget();
    }

    function _checkTicker(string calldata t) private pure {
        bytes calldata b = bytes(t);
        if (b.length < 2 || b.length > 8) revert BadTicker();
        for (uint256 i; i < b.length; i++) {
            bytes1 c = b[i];
            if (!((c >= "A" && c <= "Z") || (c >= "0" && c <= "9"))) revert BadTicker();
        }
    }
}
