<p align="center">
  <a href="https://elqui.io"><img src=".github/assets/banner.png" alt="ELQUI smart contracts: tokens that follow Hyperliquid traders, on HyperEVM" width="100%"></a>
</p>

<p align="center">
  <a href="https://github.com/elqui-labs/elqui-contracts/actions/workflows/test.yml"><img src="https://github.com/elqui-labs/elqui-contracts/actions/workflows/test.yml/badge.svg?branch=main" alt="Tests"></a>
  <a href="https://hyperevmscan.io/address/0x1B4AEE7bDBdAab6eb9f0AE542FcbC7B6Aa02906e#code"><img src="https://img.shields.io/badge/source-verified-0B3D2E" alt="Source verified"></a>
  <img src="https://img.shields.io/badge/HyperEVM-mainnet-0B3D2E" alt="HyperEVM mainnet">
  <img src="https://img.shields.io/badge/Solidity-0.8.28-363636" alt="Solidity 0.8.28">
  <a href="docs/SECURITY.md"><img src="https://img.shields.io/badge/audit-not_yet-B7791F" alt="Not audited yet"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-555555" alt="MIT license"></a>
</p>

<p align="center">
  <a href="https://elqui.io">Website</a> ·
  <a href="https://elqui.io/app/">App</a> ·
  <a href="docs/USER-GUIDE.md">User guide</a> ·
  <a href="docs/CONTRACTS.md">How it works</a> ·
  <a href="docs/SECURITY.md">Security</a> ·
  <a href="https://x.com/elquidotio">X</a>
</p>

ELQUI makes tokens that follow Hyperliquid traders. A **trader token** is a vault on HyperEVM that holds one trader's perp positions at its own size, long or short, at 1×, 2× or 3×. A **basket** holds 2 to 10 traders' books in one token, at weights fixed when it is made. Both are ERC-20s, minted and redeemed at net asset value.

## Status

| Part | State |
|---|---|
| Mainnet | Live on HyperEVM: trader tokens since 1 December 2026, baskets since 2 December 2026 |
| Source | All four contracts verified on hyperevmscan and, as an exact match, on Sourcify |
| Upgrades | None. The contracts can't be changed |
| Guardian | A Safe needing 2 of 3 signatures. It can pause a vault and change limits; it can't touch funds |
| Tests | 58, with invariant fuzzing, run on every push |
| Real-money runs | One trader token and one basket, each twice from deposit to full exit, with at most 100 USDC and one holder |
| Independent audit | Not done |

## How it works

```mermaid
flowchart TB
  U[Holder] -- "deposit / redeem USDC" --> V["Vault (ERC-20)<br/>HyperEVM"]
  V -- "shares / USDC" --> U
  V -- "USDC through Circle's CoreDepositWallet" --> C["Vault's perp account<br/>HyperCore"]
  T["Trader's perp account<br/>HyperCore"] -- "positions, read on chain" --> V
  V -- "orders through CoreWriter" --> C
  K[Keeper, or anyone] -- "settle, rebalance" --> V
```

1. **Create and seed.** Anyone can make a token. It opens once 0.05 HYPE is sent to it, which opens its HyperCore account. The seed isn't paid back.
2. **Request.** Deposits and redemptions wait for the next settle, so nobody buys or sells at a stale price.
3. **Settle and claim.** One net asset value, read from HyperCore at that moment, prices every request. Holders then claim shares or USDC.
4. **Follow.** `rebalance` reads each trader's positions on chain and sends one order toward the target. The caller can't steer it.

Settling, rebalancing and bringing USDC home are open to anyone. A keeper does them, and has no power over funds. More in [How the contracts work](docs/CONTRACTS.md).

## Mainnet addresses

HyperEVM, chain ID 999.

| Contract | Source | Address |
|---|---|---|
| ElquiFactory, makes trader tokens | [ElquiFactory.sol](contracts/ElquiFactory.sol) | [`0x1B4AEE7bDBdAab6eb9f0AE542FcbC7B6Aa02906e`](https://hyperevmscan.io/address/0x1B4AEE7bDBdAab6eb9f0AE542FcbC7B6Aa02906e#code) |
| MirrorVault, the trader token | [MirrorVault.sol](contracts/MirrorVault.sol) | [`0xE86E482E0D2176ba23EA00e571740c787A1249eb`](https://hyperevmscan.io/address/0xE86E482E0D2176ba23EA00e571740c787A1249eb#code) |
| BasketFactory, makes baskets | [BasketFactory.sol](contracts/BasketFactory.sol) | [`0xe825a7Cc523Bf6334BA32B9523654B83cFe593b6`](https://hyperevmscan.io/address/0xe825a7Cc523Bf6334BA32B9523654B83cFe593b6#code) |
| BasketVault, the basket token | [BasketVault.sol](contracts/BasketVault.sol) | [`0xD5D8FAbEF277C1aFA88349cdf41DaA52224efea0`](https://hyperevmscan.io/address/0xD5D8FAbEF277C1aFA88349cdf41DaA52224efea0#code) |
| Guardian, a Safe (2 of 3) | Safe's own contract | [`0xA1B05b811327fA4a65B9516380B2f26BEEd1b8af`](https://hyperevmscan.io/address/0xA1B05b811327fA4a65B9516380B2f26BEEd1b8af) |

Every token is a minimal clone (EIP-1167) of MirrorVault or BasketVault, so it runs the same code; each factory lists its tokens in `allVaults`. [HyperCore.sol](contracts/hypercore/HyperCore.sol) is compiled into both vaults and has no address of its own.

<details>
<summary>Tokens from the real-money runs</summary>

| Token | Clone of | Address |
|---|---|---|
| $CANARY+1, trader token | MirrorVault | [`0x11eFc363bD5Fbe6DdC8a8Fc62761cfF2C555Dd44`](https://hyperevmscan.io/address/0x11eFc363bD5Fbe6DdC8a8Fc62761cfF2C555Dd44#code) |
| $CANARYB, basket | BasketVault | [`0x54D365470404CAc9826B139d215788721459ef44`](https://hyperevmscan.io/address/0x54D365470404CAc9826B139d215788721459ef44#code) |

</details>

### Settings

| Setting | Value |
|---|---|
| Markets | BTC, ETH, SOL, HYPE and ZEC |
| Leverage limit | 3× of the vault's value in any one market |
| Deposit cap | 100 USDC for a new token ($CANARY+1: 1,000 USDC) |
| Exit fee | 0.3%, kept by the vault; at most 1% |
| Smallest deposit | 10 USDC |
| Seed | 0.05 HYPE |

Every mainnet transaction, the real-money runs and the Safe's changes included, is recorded for [trader tokens](deployments/mainnet-2026-12-01.md) and [baskets](deployments/mainnet-baskets-2026-12-02.md).

## Check it yourself

Requires Node.js 20 or newer. No key needed.

```sh
git clone https://github.com/elqui-labs/elqui-contracts.git
cd elqui-contracts
npm ci
npm test
npm run verify:mainnet
```

`verify:mainnet` checks that the code at every address above is exactly what this repository compiles to, that the settings match the record, that every token is a plain clone, and that the guardian is a Safe needing at least two signatures.

## ELQ, the project token

| Detail | Value |
|---|---|
| Ticker | ELQ |
| Launch venue | Montra, on Elysium, a separate network from HyperEVM |
| Contract address | [`0x370f120973aee2c13bff7a5863adc0bbef8300b8`](https://montramarkets.xyz/token/0x370f120973aee2c13bff7a5863adc0bbef8300b8) |

The contracts in this repository don't use ELQ, and it is not a trader token. Its official address is posted in three places, and they must match: here, at [elqui.io/token](https://elqui.io/token/) and in the footer of [elqui.io](https://elqui.io). Any other token called ELQ is not ours, whatever network it is on.

## Repository

| Path | What it is |
|---|---|
| [`contracts/`](contracts/) | Factories, vaults, the HyperCore library and test doubles |
| [`test/`](test/) | Unit tests, security regression tests and invariant fuzzing |
| [`deployments/`](deployments/) | Addresses and the transactions of each deployment |
| [`scripts/`](scripts/) | Deploy, verify and the keeper |
| [`docs/`](docs/) | [User guide](docs/USER-GUIDE.md), [contracts](docs/CONTRACTS.md), [security](docs/SECURITY.md), [internal review](docs/SECURITY-REVIEW.md) |

<details>
<summary>Run a keeper</summary>

The keeper only pays gas; it has no power over anyone's funds.

```sh
echo "KEEPER_KEY=0x..." > .env   # a fresh wallet's key, holding a little HYPE for gas
DRY_RUN=1 ALLOW_MAINNET=1 npm run keeper:mainnet   # logs what it would do
ALLOW_MAINNET=1 npm run keeper:mainnet
```

</details>

## Security

Report vulnerabilities privately, never in a public issue: see [Reporting a problem](docs/SECURITY.md#reporting-a-problem). Anything else is welcome as an [issue](https://github.com/elqui-labs/elqui-contracts/issues).

## License

[MIT](LICENSE)
