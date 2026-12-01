# Mainnet canary

The first mainnet deployment is a canary. The operator runs a token through its whole life with their own small funds before anyone else can deposit. The first deposit is also the first real test of a vault depositing through Circle's CoreDepositWallet, which testnet couldn't show (see [CONTRACTS.md](CONTRACTS.md#testnet-deposit-limitation)).

Every step below sends a mainnet transaction only when its confirm variable is set, and each one is approved on its own. If anything differs from what a step says it checks, stop there.

## Before starting

- **Testnet first.** The exact commit to be deployed has been deployed on testnet, scenarios 4 and 5 passed on it, and `npm run verify:testnet` reports "Everything matches".
- **A fresh deployer wallet.** Not the testnet wallet, not a wallet holding other funds. Its key goes in `.env` as `DEPLOYER_KEY` and is never pasted anywhere else. It holds, on HyperEVM mainnet:
  - HYPE for gas and for each token's seed (`SEED_HYPE`, 1 HYPE by default);
  - 11 to 20 USDC for the canary deposit.
- **Safe owners.** The addresses that will own the guardian Safe, and how many must sign (at least 2). Use wallets other than the deployer.

## 1. The guardian Safe

```sh
SAFE_OWNERS=0x...,0x...,0x... SAFE_THRESHOLD=2 npm run safe:create -- --network hyperevm
```

Checks the owners and that Safe v1.4.1 is on the chain, and prints the address the Safe will have. Nothing is sent. Check every owner address character by character, then:

```sh
CONFIRM_SAFE=create SAFE_OWNERS=... SAFE_THRESHOLD=2 npm run safe:create -- --network hyperevm
```

It reads the owners and threshold back from the chain. Running it again with the same owners finds the same Safe and makes no second one.

## 2. Deploy

```sh
GUARDIAN=0x<Safe> npm run deploy:mainnet
```

The preview checks everything listed in [CONTRACTS.md](CONTRACTS.md#deploying-to-mainnet) and sends nothing. Defaults: 100 USDC cap per token, 0.3% exit fee, 5× leverage limit, BTC and ETH. Then:

```sh
node scripts/use-big-blocks.js on mainnet
CONFIRM_MAINNET=deploy GUARDIAN=0x<Safe> npm run deploy:mainnet
node scripts/use-big-blocks.js off mainnet
npm run verify:mainnet
```

`verify:mainnet` must report "Everything matches": the code is what this commit compiles to, deposits go through the CoreDepositWallet, and the guardian is the Safe.

## 3. Canary

Name a trader whose largest position is in BTC or ETH. Each stage resumes where the last one stopped.

```sh
CONFIRM_MAINNET=canary TRADER=0x... STOP_AFTER=open npm run canary:mainnet
```

Creates `$CANARY+1` and seeds it. Checks that the vault's HyperCore account exists and holds the seed.

```sh
CONFIRM_MAINNET=canary TRADER=0x... STOP_AFTER=deposit DEPOSIT_USDC=11 npm run canary:mainnet
```

**The CoreDepositWallet test.** Deposits 11 USDC, settles and claims the shares. Passes only if the USDC shows up in the vault's perp account on HyperCore. If it doesn't arrive within two minutes, stop: the Safe pauses the token (deposits stop, redemptions keep working), and nobody else is let in until it is understood.

```sh
CONFIRM_MAINNET=canary TRADER=0x... npm run canary:mainnet
```

Trades, redeems half (priced at settle, pulled back from HyperCore, claimed), then redeems the rest: the wind-down closes the book, brings everything home and pays it out.

## 4. Keeper

```sh
DRY_RUN=1 ALLOW_MAINNET=1 npm run keeper:mainnet     # logs what it would do
ALLOW_MAINNET=1 npm run keeper:mainnet
```

Use a separate key with a little HYPE (`KEEPER_KEY`). It holds no funds and has no special rights; it only calls what anyone may call.

## 5. The site

`elqui.app` is the mainnet site and never mentions the testnet; `testnet.elqui.app` keeps the test contracts and the faucet. Both come from one build, and the host decides which network a visitor gets (`web/src/app/site.js`).

The main site's Tokens tab reads its factory from `deployments/hyperevm-mainnet.json`, which the deploy in step 2 writes. Until that file exists the tab lists no tokens. After the deploy, rebuild and send the site (`npm run build:web`, or `push.ps1` on the VPS); a running dev server needs a restart to see the new file.

## 6. Open to others

Only after every step above passed:

1. Record every canary transaction in `deployments/` the way the testnet runs are recorded.
2. Update the risks page: on mainnet, the cap, still not audited.
3. Publish the repository, so anyone can run `npm run verify:mainnet`.

Raise the cap slowly, and only after it has run without surprises for a while.
