# Baskets on HyperEVM mainnet, 2 December 2026

`scripts/deploy-baskets.js` added baskets to the mainnet deployment of 1 December, on top of ElquiFactory `0x1B4AEE7bDBdAab6eb9f0AE542FcbC7B6Aa02906e`. Built from commit `904c34d`, deployed by `0x840beCA6B4F24F7966e846787E27cb70aB84C2F8` with big blocks on, then off again. The deployer gets no role.

| Contract | Address | Transaction | Gas |
|---|---|---|---|
| BasketVault implementation | `0xD5D8FAbEF277C1aFA88349cdf41DaA52224efea0` | `0xbcfdc0f888bd8ac424171b9e1e2dbc7e1bd4d8efe805acb112d15a5b1de0d4a1` | 4,011,581 |
| BasketFactory | `0xe825a7Cc523Bf6334BA32B9523654B83cFe593b6` | `0xa1ad456b6c3e7d606ed35fff479231a7915cb4fa0896b7a658a9b743b2ba6a81` | 1,231,949 |

Both cost about 0.0005 HYPE.

## Checked on chain

- Both contracts' code equals the local build (the factory's two immutables aside, which are its parent and the implementation above). The implementation is the same code as the testnet one, `0xebC5E248C71Fd080F9A1Ac1C86cAd4fB6f6b48c2`.
- The factory reads its settings from the ElquiFactory: guardian Safe `0xA1B05b811327fA4a65B9516380B2f26BEEd1b8af`, seed 0.05 HYPE, exit fee 0.3%, leverage limit 5×, BTC (0) and ETH (1) allowed, 100 USDC cap per new basket.
- A simulated `create` of two traders at 50% each succeeds (476,659 gas). `npm run verify:mainnet` reports "Everything matches".

No basket has been created on mainnet yet, so no basket has held real funds. The whole path ran on testnet, see [testnet-baskets-2026-12-02.md](testnet-baskets-2026-12-02.md). The contracts have not been independently audited.
