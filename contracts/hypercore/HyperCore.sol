// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface ICoreWriter {
    function sendRawAction(bytes calldata data) external;
}

/// @notice USDC's linked HyperEVM contract. Moves EVM USDC into a HyperCore account.
interface ICoreDepositWallet {
    function token() external view returns (address);
    function deposit(uint256 amount, uint32 destinationDex) external;
}

/// @title HyperCore
/// @notice Reads HyperCore state through HyperEVM precompiles and sends actions through CoreWriter.
/// Units, checked on testnet with scripts/probe-precompiles.js against the info API:
///   account value, withdrawable, entry notional: USD * 1e6
///   position size (szi): coin * 10^szDecimals
///   mark price: USD * 10^(6 - szDecimals)
///   spot USDC balance: USDC * 1e8 (Core wei)
/// Order price and size (x 1e8) and usdClassTransfer (USD x 1e6) were confirmed on testnet with a
/// funded vault (deployments/testnet-e2e-2026-11-30.md).
library HyperCore {
    address internal constant POSITION = 0x0000000000000000000000000000000000000800;
    address internal constant SPOT_BALANCE = 0x0000000000000000000000000000000000000801;
    address internal constant WITHDRAWABLE = 0x0000000000000000000000000000000000000803;
    address internal constant MARK_PX = 0x0000000000000000000000000000000000000806;
    address internal constant PERP_ASSET_INFO = 0x000000000000000000000000000000000000080a;
    address internal constant ACCOUNT_MARGIN_SUMMARY = 0x000000000000000000000000000000000000080F;
    address internal constant CORE_USER_EXISTS = 0x0000000000000000000000000000000000000810;

    address internal constant CORE_WRITER = 0x3333333333333333333333333333333333333333;
    /// @dev Native HYPE sent here lands in the sender's HyperCore spot account.
    address internal constant HYPE_SYSTEM = 0x2222222222222222222222222222222222222222;
    /// @dev Token 0 (USDC) system address: sendAsset here moves Core USDC back to HyperEVM.
    address internal constant USDC_SYSTEM = 0x2000000000000000000000000000000000000000;

    uint64 internal constant USDC_TOKEN = 0;
    uint32 internal constant PERP_DEX = 0;
    uint32 internal constant SPOT_DEX = type(uint32).max;
    uint8 internal constant TIF_IOC = 3;

    struct Position {
        int64 szi;
        uint64 entryNtl;
        int64 isolatedRawUsd;
        uint32 leverage;
        bool isIsolated;
    }

    struct AccountMarginSummary {
        int64 accountValue;
        uint64 marginUsed;
        uint64 ntlPos;
        int64 rawUsd;
    }

    struct PerpAssetInfo {
        string coin;
        uint32 marginTableId;
        uint8 szDecimals;
        uint8 maxLeverage;
        bool onlyIsolated;
    }

    struct SpotBalance {
        uint64 total;
        uint64 hold;
        uint64 entryNtl;
    }

    error PrecompileFailed(address precompile);

    /* ---------- Reads ---------- */

    function _read(address precompile, bytes memory input) private view returns (bytes memory out) {
        bool ok;
        (ok, out) = precompile.staticcall(input);
        if (!ok) revert PrecompileFailed(precompile);
    }

    function position(address user, uint32 asset) internal view returns (Position memory) {
        return abi.decode(_read(POSITION, abi.encode(user, asset)), (Position));
    }

    /// @return Account value, margin used and total position notional (USD * 1e6) on the default perp dex.
    function marginSummary(address user) internal view returns (AccountMarginSummary memory) {
        return abi.decode(_read(ACCOUNT_MARGIN_SUMMARY, abi.encode(PERP_DEX, user)), (AccountMarginSummary));
    }

    /// @return USD * 1e6 on the default perp dex. Can be negative in theory.
    function accountValue(address user) internal view returns (int256) {
        return marginSummary(user).accountValue;
    }

    /// @return USD * 1e6 that can leave the perp account now.
    function withdrawable(address user) internal view returns (uint256) {
        return abi.decode(_read(WITHDRAWABLE, abi.encode(user)), (uint64));
    }

    /// @return USD * 10^(6 - szDecimals)
    function markPx(uint32 asset) internal view returns (uint256) {
        return abi.decode(_read(MARK_PX, abi.encode(asset)), (uint64));
    }

    function perpAssetInfo(uint32 asset) internal view returns (PerpAssetInfo memory) {
        return abi.decode(_read(PERP_ASSET_INFO, abi.encode(asset)), (PerpAssetInfo));
    }

    /// @return USDC * 1e8 held in the user's Core spot account.
    function spotUsdc(address user) internal view returns (uint256) {
        SpotBalance memory b = abi.decode(_read(SPOT_BALANCE, abi.encode(user, USDC_TOKEN)), (SpotBalance));
        return b.total;
    }

    function userExists(address user) internal view returns (bool) {
        return abi.decode(_read(CORE_USER_EXISTS, abi.encode(user)), (bool));
    }

    /* ---------- Actions (executed by HyperCore a few seconds later, no return value) ---------- */

    function _send(uint24 actionId, bytes memory params) private {
        ICoreWriter(CORE_WRITER).sendRawAction(abi.encodePacked(uint8(1), actionId, params));
    }

    /// @param limitPx price * 1e8   @param sz size * 1e8
    function limitOrderIoc(uint32 asset, bool isBuy, uint64 limitPx, uint64 sz, bool reduceOnly, uint128 cloid)
        internal
    {
        _send(1, abi.encode(asset, isBuy, limitPx, sz, reduceOnly, TIF_IOC, cloid));
    }

    /// @param ntl USD * 1e6
    function usdClassTransfer(uint64 ntl, bool toPerp) internal {
        _send(7, abi.encode(ntl, toPerp));
    }

    /// @param amountWei token amount in Core wei (USDC: 1e8)
    function sendAsset(address destination, uint32 sourceDex, uint32 destinationDex, uint64 token, uint64 amountWei)
        internal
    {
        _send(13, abi.encode(destination, address(0), sourceDex, destinationDex, token, amountWei));
    }
}
