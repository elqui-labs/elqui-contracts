// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {HyperCore} from "../hypercore/HyperCore.sol";

/// Testnet only. Stands in for Circle's CoreDepositWallet, which on HyperEVM testnet silently drops
/// deposits to recipients that have never signed a HyperCore transaction (every contract, including
/// a vault). It works the same way the real wallet does: it takes the USDC on HyperEVM and sends the
/// same amount to the caller on HyperCore out of a USDC float it holds there. The float is topped up
/// by sending USDC to this address on HyperCore. Never deploy this on mainnet.
contract TestnetBridge {
    using SafeERC20 for IERC20;

    address public immutable token;
    address public immutable owner;

    event SendAsset(address indexed coreRecipient, uint64 coreAmount, uint32 destinationDex);

    constructor(address token_) {
        token = token_;
        owner = msg.sender;
    }

    /// Sends a little HYPE to this contract's HyperCore account so it exists and can act.
    function activate() external payable {
        (bool ok, ) = payable(HyperCore.HYPE_SYSTEM).call{value: msg.value}("");
        require(ok, "hype transfer failed");
    }

    function deposit(uint256 amount, uint32 destinationDex) external {
        require(amount > 0, "zero amount");
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        uint64 coreAmount = uint64(amount * 100); // 6-decimal EVM USDC -> 8-decimal Core USDC
        HyperCore.sendAsset(msg.sender, HyperCore.SPOT_DEX, destinationDex, HyperCore.USDC_TOKEN, coreAmount);
        emit SendAsset(msg.sender, coreAmount, destinationDex);
    }

    /// Returns the USDC that deposits left on HyperEVM.
    function sweep(address to) external {
        require(msg.sender == owner, "not owner");
        IERC20(token).safeTransfer(to, IERC20(token).balanceOf(address(this)));
    }
}
