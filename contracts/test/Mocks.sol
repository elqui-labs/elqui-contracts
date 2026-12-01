// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

// Test doubles only. Never deployed outside the local Hardhat network.

/// @notice Stands in for every HyperCore read precompile. Tests put this code at each precompile
/// address with hardhat_setCode; it answers according to the address it runs at, with values the
/// test set on that same address.
contract MockHyperCore {
    mapping(address => mapping(uint32 => int64)) public szi;
    mapping(address => int64) public accountValue;
    mapping(address => uint64) public ntlPos;
    mapping(address => uint64) public withdrawable;
    mapping(address => uint64) public spot;
    mapping(address => bool) public exists;
    mapping(uint32 => uint64) public mark;
    mapping(uint32 => uint8) public szDecimals;
    mapping(uint32 => uint8) public maxLeverage;

    function setPosition(address u, uint32 a, int64 s) external { szi[u][a] = s; }
    function setAccountValue(address u, int64 v) external { accountValue[u] = v; }
    function setNtlPos(address u, uint64 v) external { ntlPos[u] = v; }
    function setWithdrawable(address u, uint64 v) external { withdrawable[u] = v; }
    function setSpot(address u, uint64 v) external { spot[u] = v; }
    function setExists(address u, bool e) external { exists[u] = e; }
    function setMark(uint32 a, uint64 p) external { mark[a] = p; }
    function setAsset(uint32 a, uint8 d, uint8 lev) external { szDecimals[a] = d; maxLeverage[a] = lev; }

    struct PerpAssetInfo { string coin; uint32 marginTableId; uint8 szDecimals; uint8 maxLeverage; bool onlyIsolated; }

    fallback(bytes calldata data) external returns (bytes memory) {
        uint160 me = uint160(address(this));
        if (me == 0x800) {
            (address u, uint32 a) = abi.decode(data, (address, uint32));
            return abi.encode(szi[u][a], uint64(0), int64(0), uint32(0), false);
        }
        if (me == 0x801) {
            (address u,) = abi.decode(data, (address, uint64));
            return abi.encode(spot[u], uint64(0), uint64(0));
        }
        if (me == 0x803) return abi.encode(withdrawable[abi.decode(data, (address))]);
        if (me == 0x806) return abi.encode(mark[abi.decode(data, (uint32))]);
        if (me == 0x80a) {
            uint32 a = abi.decode(data, (uint32));
            return abi.encode(PerpAssetInfo("COIN", 0, szDecimals[a], maxLeverage[a], false));
        }
        if (me == 0x80F) {
            (, address u) = abi.decode(data, (uint32, address));
            return abi.encode(accountValue[u], uint64(0), ntlPos[u], int64(0));
        }
        if (me == 0x810) return abi.encode(exists[abi.decode(data, (address))]);
        revert("unknown precompile");
    }
}

/// @notice Records CoreWriter actions instead of executing them. Lives at 0x3333...3333 in tests.
contract MockCoreWriter {
    event RawAction(address indexed user, bytes data);

    function sendRawAction(bytes calldata data) external {
        emit RawAction(msg.sender, data);
    }
}

contract MockUSDC is ERC20 {
    constructor() ERC20("USD Coin", "USDC") {}

    function decimals() public pure override returns (uint8) { return 6; }
    function mint(address to, uint256 amount) external { _mint(to, amount); }
}

/// @notice Takes USDC the way the CoreDepositWallet does and remembers where it was sent.
contract MockDepositWallet {
    address public immutable token;
    uint256 public lastAmount;
    uint32 public lastDex;
    address public lastFrom;

    constructor(address token_) { token = token_; }

    function deposit(uint256 amount, uint32 destinationDex) external {
        IERC20(token).transferFrom(msg.sender, address(this), amount);
        lastAmount = amount;
        lastDex = destinationDex;
        lastFrom = msg.sender;
    }
}
