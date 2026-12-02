# ELQUI contracts

Tokens that follow a Hyperliquid trader. Each token is a vault on HyperEVM that copies one trader's HyperCore perp positions at its own size, long or short, at 1x, 2x or 3x. Holders mint and redeem at net asset value.

This repository holds the smart contracts, their tests, the deployment records and the keeper.

> **Not audited.** Two internal reviews, a static analyser and invariant fuzzing are done; an independent audit is not. New tokens hold at most 100 USDC by default. Read [docs/SECURITY.md](docs/SECURITY.md) before depositing anything.

## Mainnet (HyperEVM, chain 999)

Deployed 2026-12-01. Full record: [deployments/mainnet-2026-12-01.md](deployments/mainnet-2026-12-01.md).

| | Address |
|---|---|
| ElquiFactory | [`0x1B4AEE7bDBdAab6eb9f0AE542FcbC7B6Aa02906e`](https://hyperevmscan.io/address/0x1B4AEE7bDBdAab6eb9f0AE542FcbC7B6Aa02906e) |
| MirrorVault implementation | [`0xE86E482E0D2176ba23EA00e571740c787A1249eb`](https://hyperevmscan.io/address/0xE86E482E0D2176ba23EA00e571740c787A1249eb) |
| Guardian (Safe, 2 of 3) | [`0xA1B05b811327fA4a65B9516380B2f26BEEd1b8af`](https://hyperevmscan.io/address/0xA1B05b811327fA4a65B9516380B2f26BEEd1b8af) |

Settings: deposits go to HyperCore through Circle's CoreDepositWallet, 0.3% exit fee, at most 3x leverage in any one market, BTC, ETH, SOL, HYPE and ZEC markets, 0.05 HYPE opens a new token. The contracts can't be upgraded.

## Contents

| Path | What it is |
|---|---|
| [`contracts/`](contracts/) | `ElquiFactory`, `MirrorVault`, the HyperCore precompile library, and test doubles |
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
