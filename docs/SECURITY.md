# Security

## Current state

- Trader tokens are live on HyperEVM mainnet since 2026-12-01 ([record](../deployments/mainnet-2026-12-01.md)), baskets since 2026-12-02 ([record](../deployments/mainnet-baskets-2026-12-02.md)). Both also run on testnet.
- **No independent audit has been done.** The reviews, static analysis, fuzzing and test runs below are all the team's own work and are not a substitute for one.
- The contracts can't be upgraded. A fix means new contracts, and holders move by redeeming.
- A new token holds at most 100 USDC. Deposits go to HyperCore through Circle's CoreDepositWallet.
- The source of all four contracts is verified on [hyperevmscan](https://hyperevmscan.io/address/0x1B4AEE7bDBdAab6eb9f0AE542FcbC7B6Aa02906e#code) and, as an exact match, on [Sourcify](https://repo.sourcify.dev/999/0x1B4AEE7bDBdAab6eb9f0AE542FcbC7B6Aa02906e).
- Not tried on mainnet yet: a second deposit while positions are open, and several holders at once.

## The guardian

The guardian is a Safe that needs two of three signatures, [`0xA1B05b811327fA4a65B9516380B2f26BEEd1b8af`](https://hyperevmscan.io/address/0xA1B05b811327fA4a65B9516380B2f26BEEd1b8af).

| It can | It can't |
|---|---|
| Pause a vault: no deposits, trading or transfers to HyperCore. Redemptions, settling and claims keep working | Move, freeze or take anyone's USDC or shares |
| Set deposit caps | Stop a redemption |
| Set the exit fee, up to 1% | Change the contracts |
| Set the leverage limit, from 1× to 20× | |
| Choose the allowed markets. Vaults close what they hold in a market that is removed | |
| Hand its role to another address | |

## Reviews and checks

| Date | By | Commit | What | Result |
|---|---|---|---|---|
| 2026-11-30 | the team | `9757008` | Internal review | 3 high, 3 medium, 4 low; all high and medium fixed |
| 2026-11-30 | the team | `46fbf70` | Slither, invariant fuzzing (300 runs), coverage | 3 more issues, fixed |
| 2026-11-30 | the team | `ac94280` | Second internal review, fuzzing (1,000 more runs) | 1 medium, 2 low fixed; 3 accepted |

Every finding, its fix and its regression test are in [SECURITY-REVIEW.md](SECURITY-REVIEW.md). The commits are from before this repository was published, so they can't be checked out here.

`BasketVault` and `BasketFactory` came after these reviews and were not part of them. `BasketVault` is `MirrorVault` with a different target size; it has its own tests and invariant fuzzing.

## Checking a deployment yourself

```sh
npm ci
npm test
npm run verify:mainnet     # or verify:testnet
```

`verify:*` needs no key. It checks that the code at each recorded address is exactly what this repository compiles to, that the factories' settings match the record in `deployments/`, and that every token and basket is a plain clone. On mainnet it also checks the deposit route and that the guardian is a Safe needing at least two signatures.

## Reporting a problem

Report a vulnerability privately with **Report a vulnerability** on this repository's [Security tab](https://github.com/elqui-labs/elqui-contracts/security), not in a public issue. If the button isn't there, message [@elquidotio](https://x.com/elquidotio) on X and ask for a private channel, without the details.

Please include what you found, how to reproduce it, and what an attacker could do with it. Test against testnet or a local fork, never against other people's funds on mainnet. There is no paid bug bounty at the moment.

## Keys

- Never commit a private key, seed phrase or `.env` file. `.gitignore` excludes `.env`, and `.env.example` lists the variables without values.
- Deploy from a fresh wallet that holds only what the deployment needs.
- The verify and network check scripts are read-only and need no key.
