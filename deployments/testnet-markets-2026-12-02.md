# Testnet: adding and removing a market, 2 December 2026

Mainnet vaults trade BTC and ETH. Before any market is added there, `setAssetAllowed` was used on HyperEVM testnet with real testnet orders.

HYPE, SOL and ZEC can't be rehearsed on testnet as they are on mainnet: HYPE is isolated-only and its mark was 49% from the oracle, SOL's was 4% away, ZEC is delisted. AVAX (perp 7) was used instead. Like those three it has `szDecimals` 2, so prices and sizes are scaled the same way.

A throwaway ElquiFactory `0x789061C4E812FD945FAC8BE94945f2C4b5deFcd3` (guardian: the test wallet; BTC and ETH allowed; same vault implementation as the testnet deployment), one token `$MKTS+1` `0x30d1183a0a9FF6FD8B3c3ab326BA5323C84c8Ae5` following the test wallet, which held 2.2 AVAX long on HyperCore. The app doesn't list this factory and the keeper doesn't serve it.

| Step | Transaction | Result |
|---|---|---|
| AVAX not allowed | | target 0, `rebalance` refused (`NothingToDo`) |
| Allow AVAX | `0x2c060208943c985256c58b34ca6d9b4b49edee0ef3a5620ec817469d5a3cad5b` | target 2.37 AVAX |
| Rebalance | `0xb1535d4c0192f72fe29f12766c7b361d2238ee3708d19e23557a5a3041e380ea` | vault holds 2.37 AVAX |
| Remove AVAX | `0x561a135dff4dc11b33bd50e3e6190e5ee24f46016cb3d7da640d97beb05cae12` | target 0 |
| Rebalance | `0xfc5aaeaff12dba5099376057a1c21691c83e0896b8b521e9e3384eb0de76c985` | vault holds nothing |
| Allow again | `0x1bfd6361ef8ec34caa7f9d1c374c8c8fdf22573e1a40afd8e44e8d7adacae0f4` | |
| Rebalance | `0xd2febc31ce93c49524cf593fb5086f84e1de16b2ae6028ac01e57dc630594b77` | vault holds 2.36 AVAX |
| Redeem all, settle | `0x2a1a7a467f9cde26c6ba91cc41a869474c5653b3e7e405357cd35f9eb596b866` | winding down |
| Close | `0x2d23f4a4b3cf3a97a10c485eaf3287430d65b279530710685af85cbbb8fb4876` | no position |
| Claim | `0xed963f78eaa97f6650d68d44c8828ee12e0cd3b288c16c4f11d5ed08d3911dd3` | 13.95 of 14 USDC back; no shares, nothing owed |

`test/markets.test.js` checks the order price and size in BTC, ETH, SOL, HYPE and ZEC with their mainnet decimals, leverage and marks, both ways and over a wide price range, and that removing one market closes only that one.
