# ELQUI contracts

Tokens that follow a Hyperliquid trader. A trader token is a vault on HyperEVM that copies one trader's HyperCore perp positions at its own size, long or short, at 1x, 2x or 3x. A basket is a vault that holds 2 to 10 traders' books in one token, at weights fixed when it is made. Holders mint and redeem at net asset value.

This repository holds the smart contracts, their tests, the deployment records and the keeper.

> **Not audited.** Two internal reviews, a static analyser and invariant fuzzing are done; an independent audit is not. New tokens hold at most 100 USDC by default. Read [docs/SECURITY.md](docs/SECURITY.md) before depositing anything.

## Mainnet (HyperEVM, chain 999)

Trader tokens deployed 2026-12-01 ([record](deployments/mainnet-2026-12-01.md)), baskets 2026-12-02 ([record](deployments/mainnet-baskets-2026-12-02.md)). Every contract ELQUI runs on mainnet is in this table, with its source. The source of all four ELQUI contracts is verified on [hyperevmscan](https://hyperevmscan.io/address/0x1B4AEE7bDBdAab6eb9f0AE542FcbC7B6Aa02906e#code) and, as an exact match, on [Sourcify](https://repo.sourcify.dev/999/0x1B4AEE7bDBdAab6eb9f0AE542FcbC7B6Aa02906e).

| Contract | Source | Address |
|---|---|---|
| ElquiFactory, makes trader tokens | [ElquiFactory.sol](contracts/ElquiFactory.sol) | [`0x1B4AEE7bDBdAab6eb9f0AE542FcbC7B6Aa02906e`](https://hyperevmscan.io/address/0x1B4AEE7bDBdAab6eb9f0AE542FcbC7B6Aa02906e) |
| MirrorVault implementation, the trader token | [MirrorVault.sol](contracts/MirrorVault.sol) | [`0xE86E482E0D2176ba23EA00e571740c787A1249eb`](https://hyperevmscan.io/address/0xE86E482E0D2176ba23EA00e571740c787A1249eb) |
| BasketFactory, makes baskets | [BasketFactory.sol](contracts/BasketFactory.sol) | [`0xe825a7Cc523Bf6334BA32B9523654B83cFe593b6`](https://hyperevmscan.io/address/0xe825a7Cc523Bf6334BA32B9523654B83cFe593b6) |
| BasketVault implementation, the basket token | [BasketVault.sol](contracts/BasketVault.sol) | [`0xD5D8FAbEF277C1aFA88349cdf41DaA52224efea0`](https://hyperevmscan.io/address/0xD5D8FAbEF277C1aFA88349cdf41DaA52224efea0) |
| Guardian, a Safe needing 2 of 3 signatures | Safe's own contract | [`0xA1B05b811327fA4a65B9516380B2f26BEEd1b8af`](https://hyperevmscan.io/address/0xA1B05b811327fA4a65B9516380B2f26BEEd1b8af) |

Every token is a minimal clone (EIP-1167) of one of the two implementations, so it runs the same code. Anyone can make one; the factories list them all in `allVaults`. Made by ELQUI for the real-money tests:

| Token | Clone of | Address |
|---|---|---|
| $CANARY+1, trader token | MirrorVault | [`0x11eFc363bD5Fbe6DdC8a8Fc62761cfF2C555Dd44`](https://hyperevmscan.io/address/0x11eFc363bD5Fbe6DdC8a8Fc62761cfF2C555Dd44) |
| $CANARYB, basket | BasketVault | [`0x54D365470404CAc9826B139d215788721459ef44`](https://hyperevmscan.io/address/0x54D365470404CAc9826B139d215788721459ef44) |

[HyperCore.sol](contracts/hypercore/HyperCore.sol), which reads HyperCore and sends its orders, is compiled into both vaults and has no address of its own.

Settings: deposits go to HyperCore through Circle's CoreDepositWallet, 0.3% exit fee, at most 3x leverage in any one market, BTC, ETH, SOL, HYPE and ZEC markets, 0.05 HYPE opens a new token. The contracts can't be upgraded.

## Contents

| Path | What it is |
|---|---|
| [`contracts/`](contracts/) | `ElquiFactory`, `MirrorVault`, `BasketFactory`, `BasketVault`, the HyperCore precompile library, and test doubles |
| [`test/`](test/) | Unit tests, security regression tests and invariant fuzzing |
| [`deployments/`](deployments/) | Addresses and every transaction of each deployment |
| [`scripts/`](scripts/) | Deploy, verify and the keeper |
| [`docs/`](docs/) | How the contracts work, the security review and the user guide |

## Build and test

Requires Node.js 20+.

```sh
npm install
npm run compile
npm test
```

## Check a deployment yourself

No key needed:

```sh
npm run verify:mainnet     # or verify:testnet
```

It checks that the code at each recorded address is exactly what this repository compiles to, that the factory's settings match the record, and that the guardian is a Safe needing at least two signatures.

## Run a keeper

Settling, bringing USDC back from HyperCore and mirroring the trader are open to anyone. The keeper only pays gas; it has no power over anyone's funds.

```sh
echo "KEEPER_KEY=0x..." > .env   # a fresh wallet's key, holding a little HYPE for gas
ALLOW_MAINNET=1 npm run keeper:mainnet
```

## Docs

- [How the contracts work](docs/CONTRACTS.md)
- [Security](docs/SECURITY.md) and the [full review](docs/SECURITY-REVIEW.md)
- [User guide](docs/USER-GUIDE.md)

## License

[MIT](LICENSE)
