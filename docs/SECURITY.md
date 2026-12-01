# Security

## Current state

- The contracts are deployed on HyperEVM mainnet since 2026-12-01 ([record](../deployments/mainnet-2026-12-01.md)) and on testnet.
- They have not been audited. Two internal reviews, a static analyser, invariant fuzzing and testnet runs are all done by the team and are not a substitute for an audit.
- The contracts can't be upgraded. A fix means new contracts, and holders move by redeeming.
- The mainnet deployment has a small deposit cap (100 USDC per token by default), a guardian that is a Safe needing two of three signatures, and deposits through Circle's CoreDepositWallet. `scripts/deploy-mainnet.js` refuses to deploy otherwise.
- The website in `web/` never sees a key. The app reads public Hyperliquid data, and its Testnet tab sends HyperEVM testnet transactions through the visitor's own browser wallet, which signs them. It refuses to send on any chain but HyperEVM testnet (998), checks each call against the chain before asking for a signature, and approves only the exact USDC amount of each deposit.

## Reviews and checks

| Date | By | Commit | What | Result |
|---|---|---|---|---|
| 2026-11-30 | the team | `9757008` | Internal review | 3 high, 3 medium, 4 low; all high and medium fixed |
| 2026-11-30 | the team | `46fbf70` | Slither, invariant fuzzing (300 runs), coverage | 3 more issues, fixed |
| 2026-11-30 | the team | `ac94280` | Second internal review, fuzzing (1,000 more runs) | 1 medium, 2 low fixed; 3 accepted |

Every finding, its fix and its regression test are in [SECURITY-REVIEW.md](SECURITY-REVIEW.md). Every testnet transaction is in [deployments/](../deployments/).

## Checking a deployment yourself

```sh
npm install
npx hardhat test
npm run verify:testnet     # or verify:mainnet
```

`verify:*` needs no key. It checks that the code at each recorded address is exactly what this repository compiles to, that the factory's settings match the record in `deployments/`, and that every token is a plain clone of the implementation. On mainnet it also checks the deposit route and that the guardian is a Safe needing at least two signatures. To check an older deployment, check out the commit its record names first.

## Reporting a problem

Once this repository is public, report vulnerabilities through a private GitHub security advisory on the repository, not a public issue. Until then, contact the maintainers directly.

Please include what you found, how to reproduce it, and what an attacker could do with it. Test against testnet or a local fork, never against other people's funds on mainnet.

## Rules for contributors

- Never commit a private key, seed phrase or `.env` file. `.gitignore` excludes `.env`, and `.env.example` lists the variables without values.
- Deploy from a fresh wallet that holds only what the deployment needs.
- Scripts in `scripts/` that read chains must stay read-only and must not need a key.
