# Contracts

> **Live on HyperEVM mainnet and testnet; not audited.** The contracts are tested against simulated HyperCore precompiles, end to end on testnet (see [Confirmed on testnet](#confirmed-on-testnet-with-a-funded-vault)) and with small amounts on mainnet (see [Confirmed on mainnet](#confirmed-on-mainnet)). What is still open is under [Not yet confirmed](#not-yet-confirmed), and the internal review is [SECURITY-REVIEW.md](SECURITY-REVIEW.md). Addresses are in [deployments/](../deployments/).

## What exists

| Contract | Role |
|---|---|
| [`ElquiFactory`](../contracts/ElquiFactory.sol) | Creates one token per trader and level (`k` from −3 to +3, not 0). Each token is a cheap clone of one `MirrorVault` implementation. Keeps the trader-and-level index. |
| [`MirrorVault`](../contracts/MirrorVault.sol) | One token. An ERC-20 whose shares are claims on a HyperCore perp account that holds the trader's book at `k` times the trader's exposure per dollar. |
| [`BasketFactory`](../contracts/BasketFactory.sol) | Creates baskets: 2 to 10 traders, each at a weight of at least 1%, fixed forever. One basket per exact list, and no two share a ticker. Every setting (guardian, caps, fee, leverage limit, markets) comes from `ElquiFactory`. |
| [`BasketVault`](../contracts/BasketVault.sol) | One basket. Works like `MirrorVault` in everything but the target size, which is the weighted sum of the traders' exposures per dollar, long at 1x. Where the traders disagree, their positions cancel out. |
| [`HyperCore`](../contracts/hypercore/HyperCore.sol) | Library: reads HyperCore through HyperEVM precompiles and sends HyperCore actions through CoreWriter. |

A head-to-head pair is two tokens, one long and one short; there is no contract of its own for it. Points are not counted yet beyond the per-seeder record.

## How a token works

1. **Create.** Anyone calls `factory.create(trader, k, "TICKER")`. It checks the wallet exists on HyperCore and makes the token `$TICKER+2`, `$TICKER-1`, and so on. One token per trader and level.
2. **Seed.** The token stays closed until `seedTarget` HYPE (0.05 on mainnet) is sent with `seed()`. The HYPE goes to the vault's HyperCore account, where it creates the account and pays HyperCore's fee for sending USDC back to HyperEVM. **The seed is not collateral and is not paid back.** Each seeder's amount is recorded for points.
3. **Deposit and redeem are requests.** `deposit(usdc)` and `requestRedeem(shares)` queue into the current epoch. Nothing is priced yet.
4. **Settle.** Anyone calls `settle()`. It reads the vault's value from HyperCore at that moment and prices every request in the epoch at the same net asset value. Nobody can buy or sell at a stale price. Then:
   - redemptions are paid from the same epoch's deposits first;
   - leftover USDC moves to the vault's HyperCore perp account;
   - if redemptions need more, `pullFromCore()` brings it back once the margin is free.
5. **Claim.** `claimShares(epoch)` and `claimUsdc(epoch)` pay out what was settled.
   - **Full exit.** If a settle burns every share (or leaves less than one share, or shares worth under $1), nobody is left to absorb the cost of closing the book after that price was fixed. The vault winds down instead:
     - it stops mirroring and closes every position (reduce-only, allowed under $10 and while paused);
     - `pullFromCore()` brings back everything withdrawable;
     - once the HyperCore account holds no position and under $1, and 60 seconds have passed, anyone calls `finishWindDown()`.

     The last redeemers then share exactly what came back, after fees and any price move. Any sliver of shares left behind gets nothing. If what came back doesn't even cover earlier redemptions still owed, the vault ends as a dead one (below) and every earlier redeemer gets the same share. No deposits are taken while winding down. Afterwards the vault reopens at 1:1.
6. **Mirror.** Anyone calls `rebalance(asset)`. The vault reads the trader's position and account value, computes its own target (trader size × `k` × vault equity ÷ trader equity, capped at the factory's leverage limit or the market's maximum, whichever is lower), and sends one IOC order 1% through the mark price. It only trades when the gap is at least 1% of the vault's equity, except to close a position. Markets off the factory's allowed list have a target of zero. The target comes from on-chain reads, so the caller can't steer it. Equity owed to redeemers is left out, so rebalancing shrinks the book before `pullFromCore()`.

Net asset value = Core perp account value + Core spot USDC + USDC on the contract that isn't waiting to be minted − USDC owed to settled redemptions.

## Design choices

| Question | Answer |
|---|---|
| Reading the trader's book | On-chain, from the position and account-margin precompiles. No operator report. |
| Placing orders | CoreWriter limit orders, IOC. HyperCore runs them a few seconds after the EVM transaction. |
| Net asset value | The vault's own HyperCore account value, read when `settle()` runs. Requests are priced forward, at the next settle. |
| Leveraged and short tokens | Each level is its own vault, sized at `k` times the trader's exposure per dollar of equity. Short tokens hold the opposite side. Rebalancing is per market, whenever anyone calls it. |
| Liquidation | If a settle finds the vault owes more than it holds (`nav() < 0`) with shares outstanding, and a minute has passed since the last transfer (so money still on its way isn't mistaken for a loss), it is marked dead: that epoch's deposits are set aside and returned in full, shares are worth nothing, and no new deposits are taken. Like a wind-down it closes every position and brings everything back. Then `finishDeath()` sets one ratio, what came back over what is owed, and every earlier redeemer is paid that share of their claim. At a value of exactly zero it stays alive and prices new deposits at $0.000001 a share. |
| Governance | A guardian can pause a vault: no deposits, rebalancing or moves to HyperCore. Redemption requests, settling, claims and `pullFromCore()` keep working. Nothing is upgradeable. On mainnet the guardian is a Safe that needs two of three signatures. `setGuardian` hands the role over; that was rehearsed on testnet. |
| Exit fee | Each redemption leaves `exitFeeBps` of its value in the vault (0.3% by default, at most 1%, set by the guardian). Shrinking the book after a redemption costs fees and spread, and the fee is there so the holders who stay don't pay for someone else's exit. A full exit charges no fee: the last redeemers get everything that came back. |
| Leverage limit | In any one market a vault holds at most `maxLeverage` times its value (3× on mainnet, 1× to 20×, set by the guardian), even if `k` times the trader's leverage is higher. Above the limit a token stops tracking `k` exactly. The market's own maximum still applies when it is lower. The limit counts each market on its own: positions in several markets can add up to more, as far as HyperCore's margin allows. |
| Allowed markets | The factory holds a list of perp markets vaults may hold, set at deploy and changed by the guardian with `setAssetAllowed`. Mainnet allows BTC, ETH, SOL, HYPE and ZEC. In a thin market a vault's value and orders are easy to push around, so a vault ignores every other market and closes what it holds there. |
| Deposit cap | Each vault refuses a deposit that would take its value plus queued deposits past its cap (`room()` shows what is left; the revert is `CapReached(room)`). The factory holds one default cap, set at deploy (100 USDC on mainnet), and the guardian can change it or give one vault its own cap. A cap never forces anyone out: if the book gains past the cap, deposits stop and redemptions carry on. |

## Timing guards

HyperCore applies actions a few seconds after the EVM transaction, and precompiles show HyperCore state as of the block.

- After money moves between HyperEVM and HyperCore, the vault refuses to settle, rebalance or move money for `SETTLE_DELAY` (10 s), so it never counts funds twice or not at all.
- Orders in the same market wait `ORDER_COOLDOWN` (15 s), so a second call can't stack an order on one that hasn't filled yet.
- Orders under $11 are skipped (HyperCore's minimum is $10), except a reduce-only order that closes the position.
- Orders under 1% of the vault's equity are skipped too (`REBALANCE_BAND_BPS`), so nobody can make a large vault pay fees on every small drift. Closing is exempt.
- Under $1 (`DUST`) counts as nothing: `sweepSpot()` and `pullFromCore()` won't move it (unless it is exactly what is still owed), and it doesn't stop a wind-down from finishing. Nobody can keep resetting `SETTLE_DELAY` with dust.

## Units (checked on testnet)

Compared with Hyperliquid's info API for a live account:

| Value | Unit |
|---|---|
| Account value, withdrawable, entry notional | USD × 10⁶ |
| Position size `szi` | coin × 10^szDecimals |
| Mark price | USD × 10^(6 − szDecimals) |
| Core spot USDC | USDC × 10⁸ |
| HyperEVM USDC (`0x2B33…D8Ab`) | 6 decimals |
| An address with no HyperCore account | All reads return 0, no revert |

USDC enters HyperCore through its linked contract, the CoreDepositWallet (`0x0B80…C206` on testnet), with `deposit(amount, 0)` to land in the perp account.

## Confirmed on testnet with a funded vault

This sequence ran on 2026-11-30, and every step passed ([transactions](../deployments/testnet-e2e-2026-11-30.md)):

1. create → seed → deposit → settle → claim;
2. rebalance;
3. redeem half → rebalance down → `pullFromCore()` → claim;
4. redeem the rest → wind-down → `finishWindDown()` → claim.

What it confirmed:

- Order price and size are sent as value × 10⁸ (a BTC short filled at the vault's target size).
- Reduce-only orders shrink the position and close it completely.
- A full exit completes, with or without open positions. The last redeemer is paid what actually came back.
- `usdClassTransfer` takes USD × 10⁶.
- `sendAsset` of USDC to `0x2000…0000` delivers it back to the vault on HyperEVM. It cost about 0.00002 HYPE from the seed.
- Activating a vault's HyperCore account with the seed costs about 0.006 HYPE, so a 0.1 HYPE seed is enough on testnet.
- New vault accounts trade at HyperCore's default 20× cross leverage.

Five more scenarios followed, and each passed (same page):

1. A short token (`k = -1`) held the opposite side and a 2x token (`k = +2`) held 1.99× the exposure per dollar.
2. A deposit and a redemption in one epoch were priced at the same net asset value, and the deposit paid the redemption without a trip to HyperCore.
3. While paused, deposits and rebalancing were refused; redemptions, the wind-down and claims still worked, and the last redeemers were paid pro rata.
4. A reduce-only close of $6.59, under HyperCore's $10 minimum, went through. The keeper ran this wind-down by itself.
5. The guardian lowered one vault's cap, a larger deposit was refused with `CapReached`, and a non-guardian couldn't change it.

## Keeper

Every vault call is permissionless, but somebody has to make them. [`scripts/keeper.js`](../scripts/keeper.js) (`npm run keeper`) walks every trader token and basket on a loop. For each open one it:

1. settles the current epoch if it has requests;
2. moves $1 or more stranded on the Core spot account back to perp (a wind-down can't finish while it is there);
3. rebalances every market the trader or the vault holds;
4. brings USDC back when redeemers are owed more than the vault holds, or everything while winding down or dead, and warns when the vault's HYPE seed, which pays for each transfer home, runs low. A vault that is closing gets its positions closed first, so they are never carried on only part of its money; if one can't be closed, the USDC is brought back after 10 minutes anyway. `pullFromCore()` stays open to everyone, so someone else can still call it earlier;
5. finishes a wind-down, or a dead vault's payout (`finishDeath()`), once the HyperCore account is empty.

Each call is simulated first and only sent if it would go through. HyperCore silently rejects orders priced too far from the oracle, so the keeper skips a market whose mark is more than 0.5% from its oracle, and backs off a market whose last order didn't change the position. `DRY_RUN=1` logs without sending; mainnet needs `ALLOW_MAINNET=1`. The keeper wallet only pays gas and can't move anyone's funds.

## Who pays for closing after a redemption

A redemption is priced at the settle, then the book is shrunk. The trading cost of that reduction (fees and the spread on an IOC order) falls on the holders who stay, not on the one who left. It is small per trade: in scenario 4 it came to 0.22 USDC, about 0.12% of the $187.51 closed after the settle, including any price move in between. But it scales with leverage and with the share of the vault leaving. In scenario 4 the token ran at about 15.6× (a 7.7× trader at `k = +2`), and 96% of the shares left at once. The remaining holder got 0.50 USDC a share against the first redeemer's 0.99, and 0.43 USDC of the first redemption stayed unpaid. The remaining position held that margin, and shrinking it further would have been an order under $11. The wind-down paid it in full.

Two settings now limit this. The exit fee (0.3%) stays in the vault, so the redeemer pays roughly what shrinking the book costs. The leverage limit (3× per market on mainnet) keeps that cost and the stranded margin small. At 3×, a reduction costing 0.07% of its size (HyperCore's base taker fee plus a tight spread) is 0.21% of the equity redeemed, under the fee. The limit counts each market on its own, so a vault in several markets can be above that.

## Testnet deposit limitation

On testnet, Circle's CoreDepositWallet only credits recipients that have signed a HyperCore transaction themselves. Circle's docs describe it as a testnet-only recipient restriction where transfers "fail silently". A contract can never sign, so every vault deposit is dropped and the USDC stays with the deposit wallet. HyperCore sends from one contract to another work, so testnet runs use [`TestnetBridge`](../contracts/test/TestnetBridge.sol). It has the same `deposit(amount, dex)` interface and pays out of a USDC float the bridge holds on HyperCore (`scripts/deploy-test-bridge.js`, then deploy with `DEPOSIT_WALLET=<bridge>`). Mainnet has no such filter: vault deposits through the real CoreDepositWallet have been credited in every mainnet run so far.

## Confirmed on mainnet

One trader token and one basket have each gone from deposit to full exit twice, with at most 100 USDC and one holder: [trader token](../deployments/mainnet-2026-12-01.md), [basket](../deployments/mainnet-baskets-2026-12-02.md). Deposits reached the vaults' perp accounts through Circle's CoreDepositWallet, the vaults traded BTC, SOL, HYPE and ZEC (ETH not yet), and every full exit paid out what came back.

## Not yet confirmed

- On mainnet, a second deposit while positions are open, and several holders at once.
- The keeper over weeks, with many vaults.

## Deploying to mainnet

[`scripts/deploy-mainnet.js`](../scripts/deploy-mainnet.js) previews by default and sends nothing. It deploys only with `CONFIRM_MAINNET=deploy`, and only if every check passes:

- the contracts are committed, and their commit is recorded;
- deposits go to the real CoreDepositWallet (`0x6B9E…0A24`, HyperCore's linked contract for USDC), whose `token()` is USDC `0xb883…630f`. There is no override, so a TestnetBridge can't reach mainnet;
- `GUARDIAN` is a Safe that needs at least `MIN_SIGNERS` (2) signatures;
- the deployer is a fresh wallet: not the guardian, not the testnet deployer, holding HYPE for gas;
- each market in `ALLOWED_MARKETS` exists and isn't delisted. Indices differ from testnet (mainnet BTC 0, ETH 1);
- `deployments/hyperevm-mainnet.json` doesn't exist yet.

After deploying it reads every setting back from the factory before writing the record. Deploying an implementation needs a HyperEVM big block (30M gas), so the deployer wallet turns big blocks on first and off again afterwards. What mainnet has now is in [`hyperevm-mainnet.json`](../deployments/hyperevm-mainnet.json).

Then anyone can check the deployment against this repository, without a key: `npm run verify:mainnet` (or `verify:testnet`). It compares the code at each address with what this checkout compiles to, the factories' settings with the record, and every token and basket with a plain clone of its implementation, and on mainnet checks the deposit route and the Safe.

## Deploying to testnet

You need a fresh wallet that holds a little testnet HYPE on HyperEVM, has held funds on HyperCore and has big blocks turned on. Put its key in `.env` (git-ignored) as `DEPLOYER_KEY`, then:

```sh
npm run deploy:testnet           # writes deployments/hyperevm-testnet.json
```

Creating tokens, seeding, depositing and rebalancing all fit in small blocks.
