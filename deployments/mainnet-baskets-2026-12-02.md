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

The whole path ran on testnet first, see [testnet-baskets-2026-12-02.md](testnet-baskets-2026-12-02.md). Since then the Safe allowed SOL, HYPE and ZEC and set a leverage limit of 3× per market, see [mainnet-2026-12-01.md](mainnet-2026-12-01.md#guardian-changes). The contracts have not been independently audited.

## Canary: $CANARYB

The first basket on mainnet, made and funded by the operator with 20 USDC through the app on elqui.io. Two traders at 50% each, picked so that 20 USDC would reach the three new markets: `0x5647249079E257329eCb6f46ED41821d3C69E7dE` and `0x96a7923964dbFC5010079619E8AF33cE240F79DF`. Vault `0x54D365470404CAc9826B139d215788721459ef44`. The user's steps were signed by `0x840b…C2F8`; every other step was sent by the mainnet keeper.

| Step | Transaction | Result |
|---|---|---|
| Create | `0xbec452ae50a5176828f3d52b8f7f15ae0eebf6f7f22bb9db9e92e8cf70e43ced` | a clone of the implementation, 459,894 gas |
| Seed 0.05 HYPE | `0x924cf7106e8462ee83f6a08211ff7a3afb889ac2b1bba238e35aad373114b069` | open |
| Deposit 20 USDC | `0xc88a64e57e96b33095daff9a1765ba7fc0fe2ec896516cfd584ba7ab4dc50445` | |
| Settle (keeper) | `0x569aece3e044ab2d0ae3b1276d16f06401924f3526f6d12c940fd4a62695566d` | 20 shares; 20.0 USDC on HyperCore through Circle's CoreDepositWallet |
| HYPE (keeper) | `0x21bc6744b4a70a9f9326de2f71acf11f6f03b09ac47ecb0789868c20d45740a4` | long 0.28 at 66.624, the target |
| SOL (keeper) | `0xa0bbc6db495a223c9068bbc9374e5c0a0ab4e6fe482427f59112503c6bcc313a` | long 0.28 at 72.486, the target |
| Claim 20 shares | `0x590ba47b6467370e332a4c48492f9967f2cca04e3d896b6ba9c53459874f0fcb` | |
| ZEC (keeper) | `0xa421678a0aa563325ad853f18d48709a77ae32458ff231510792cac0f05fba92` | short 0.02 at 809.47, the target |
| Redeem all 20 shares | `0x7ecf3be3c600c18d938fd3e3caad16e1a112adfff3a73c387f2fb819aaadb119` | |
| Settle (keeper) | `0x5406a4913e7f9aa8e6262c225994b50ce473a50756e94bf24eb15c409b00dc6f` | shares burned, winding down |
| Pull (keeper) | `0xd3062661413423e3aa69b62336f4ee628c2b214f83d984bd16526fcc14420e42` | 14.561653 USDC |
| Close SOL (keeper) | `0x9f3550d5010102b91c50d224413577f73845609294fc06c244eb2d4c2f0506f6` | reduce-only, 72.606 |
| Close HYPE (keeper) | `0x826b05c657713d80ad30d41b6258e0401c87b7788369fdde389bb19d2c8a8737` | reduce-only, 66.845 |
| Close ZEC (keeper) | `0x2ab1fc1eadd5c426988ff4ccd49f1e7877b976eb75670f0a6c068f2ea0f28ec0` | reduce-only, 808.83 |
| Pull (keeper) | `0x3aff29b9940902315da656e76d1f459b890a7772be93c6d01b236093a36db509` | 5.496968 USDC |
| Finish the wind-down (keeper) | `0x096f52ec4ef7328d021d57b8ec55df28d4bddd05644d27c14299b83dcd5c1621` | 20.058621 USDC to pay, the sum of the two pulls |
| Claim | `0xd4b5542e80d3bed6fbfdcf9f1b96400eae6b599064c1cc1b6fb3e43fe9f2f7b7` | 20.058621 USDC |

20.058621 USDC came back of the 20 put in, after trading fees; the 0.05 HYPE seed and gas are not counted. The gain is a few minutes of price moves and says nothing about future results. Afterwards there are no shares, nothing is owed, and the HyperCore account holds no USDC and no position. Not tried on mainnet: redeeming part of a basket, a second deposit, and several holders at once.

Two things it showed:

- **Whole lots.** A target is rounded down to whole lots, and one ZEC lot (0.01) was about $8. The ZEC target began just under two lots, so it counted as one, under the $11 minimum. One keeper order (`0x5362e50745f33eb88a7e852c94bc41ec3c26d0b8524e668e290f787aad647c4e`) reverted, probably on that edge, costing only gas. ZEC opened three minutes later, when the target reached two lots. Small vaults follow ZEC in coarse steps.
- **Closing order.** The keeper pulled the free margin before closing, so for about a minute $55 of positions stood on $5.5, 10×. Nothing was lost. The keeper now closes first (commit `836bdb8`, installed on both keepers). A testnet run of `$UJIAPP` with 20 USDC then closed at 4.23×, the leverage it already had, with one pull after the close: close `0x6a7ba8fbcbd040a2eca62d8fbbdb585dee866438d3d5e7a74a45517081209364`, pull `0x1151565493cda97d4977ca87d64d592041e4438e673db633385938a87a896054`, 19.867325 USDC back. `pullFromCore()` is open to everyone, so someone else can still call it first.
