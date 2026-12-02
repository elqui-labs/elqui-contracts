# Security review: MirrorVault and ElquiFactory

Internal review, 2026-11-30, of the contracts at commit `9757008` (deposit cap, exit fee, leverage limit). It is not an audit. No independent audit has been done. `BasketVault` and `BasketFactory` came later and are not covered here.

Scope: [`MirrorVault.sol`](../contracts/MirrorVault.sol), [`ElquiFactory.sol`](../contracts/ElquiFactory.sol), [`HyperCore.sol`](../contracts/hypercore/HyperCore.sol). [`TestnetBridge`](../contracts/test/TestnetBridge.sol) is test-only and out of scope; it must never be the deposit wallet on mainnet.

Automated analysis, invariant fuzzing and coverage were added afterwards; see [Automated analysis and fuzzing](#automated-analysis-and-fuzzing). A second pass followed; see [Second review](#second-review). The three high findings were reproduced with tests against this commit (simulated HyperCore). The high and medium findings are fixed; each fix is described under its finding, and the attacks are now regression tests in [`test/vault.test.js`](../test/vault.test.js) ("Security fixes").

## Summary

| ID | Severity | Finding | Status |
|---|---|---|---|
| H1 | High | A holder left with one wei of shares can donate and take the next depositors' money | Fixed |
| H2 | High | Anyone can block settling, rebalancing and the wind-down with dust | Fixed |
| H3 | High | A dead vault can't close its positions, so owed USDC stays locked | Fixed |
| M1 | Medium | Anyone can make the vault trade on every small drift | Fixed |
| M2 | Medium | One wei of shares, or rounding dust, stops a full exit from winding down | Fixed |
| M3 | Medium | Thin markets: the trader's choice of market exposes the vault to price manipulation and 1% slippage | Fixed |
| L1 | Low | Exit fee changes apply to requests already queued | Open |
| L2 | Low | Small deposits can keep pushing `settleAfter` forward | Open |
| L3 | Low | The seed slowly pays HyperCore fees and can run out | Fixed (keeper warns) |
| L4 | Low | The guardian is a single key | Rehearsed on testnet; mainnet guardian must be a Safe |
| F1 | Medium | A dead vault that got nothing back never let anyone claim (found by fuzzing) | Fixed |
| F2 | Low | USDC of $1 or more left on the Core spot account held up a wind-down until someone swept it | Fixed (keeper sweeps) |
| F3 | Low | The guardian role could be handed to the zero address and lost | Fixed |
| I1 | Info | Each claim rounds down, so up to 1 wei per claim stays in `totalOwed` | Accepted |
| I2 | Info | A finished wind-down or death can leave under $1 on the perp account and under $1 on spot | Accepted (by design, H2) |
| R1 | Medium | A wind-down that lost more than the last redeemers' part paid earlier redeemers first come, first served, and left the rest stuck | Fixed |
| R2 | Low | USDC slow to arrive from HyperCore could make a settle declare a healthy vault dead | Fixed |
| R3 | Low | Anyone holding a request can delay settling, 10 seconds and $1 at a time, and pick the moment | Accepted |
| R4 | Info | The trader can trade ahead of the vaults that follow it | Accepted (stated on the risks page) |
| R5 | Info | A sliver of shares kept through a wind-down gets the dust left behind, under $2 | Accepted |
| R6 | Low | An empty vault whose HyperCore account ended in debt charged the next depositors for it (found by fuzzing) | Fixed |

## High

### H1. Share inflation when the supply is tiny

`settle()` prices new shares as `deposits × supply ÷ nav`. Only an empty vault (`supply == 0`) restarts at 1:1. A vault with one wei of shares left can be inflated:

1. The only holder redeems all but one wei. The settle leaves `totalSupply() == 1`, so no wind-down starts.
2. A victim requests a deposit of 100 USDC.
3. Before the settle, the holder sends 200 USDC straight to the vault. `nav()` counts it.
4. The settle mints `100 × 1 ÷ 200 = 0` shares for the victim. The holder's one wei now owns the victim's deposit, and redeeming it takes everything.

The test reproduced it: the victim got 0 shares for 100 USDC. The deposit cap limits the size but does not prevent it.

**Proposed:** price with a virtual offset, the standard ERC-4626 defence.

**Fixed differently.** A virtual offset changes every price slightly and, with a supply this small, moves value between real depositors. Instead:

- A redemption that leaves less than one share outstanding starts a wind-down (see M2). The sliver gets nothing from it, so a supply under one share only exists after a wind-down, when those shares are worth nothing.
- With less than one share outstanding, `settle()` prices deposits at 1:1. A donation then belongs to the new depositors, and the sliver's part of each deposit is under $1.
- With one share or more and a value of zero, it prices at $0.000001 a share instead of dividing by zero, so worthless shares get under a millionth of new money.

Tests: the attack above now gives the victim 100 shares for 100 USDC.

### H2. Dust blocks settling, rebalancing and the wind-down

`sweepSpot()` and `pullFromCore()` are permissionless and each sets `settleAfter = now + 10 s`. `settle()`, `rebalance()` and `pullFromCore()` all wait for `settleAfter`. Anyone can send 0.000001 USDC to the vault's HyperCore spot account (HyperCore charges nothing for it) and call `sweepSpot()` every 10 seconds. That blocks settlement and mirroring indefinitely. The same works during a wind-down: dust in the perp account keeps `pullFromCore()` callable and pushes `finishWindDown()` back, and any dust left on HyperCore fails its emptiness check (`NotEmptyYet`).

The test reproduced the loop three times in a row.

**Fix:** a $1 floor. `sweepSpot()` and a wind-down `pullFromCore()` only move $1 or more. Outside a wind-down, `pullFromCore()` also accepts the exact amount owed. `finishWindDown()` treats less than $1 left on HyperCore as empty. Each block then costs the attacker at least $1, which goes to the vault's holders.

**Fixed as proposed.** `sweepSpot()` and `pullFromCore()` refuse anything under $1 unless it is exactly what is still owed. `finishWindDown()` (and the new `finishDeath()`) accept under $1 left on HyperCore, and read the open notional from the margin summary so a position still open blocks them.

### H3. A dead vault strands its positions and what it owes

When a settle finds `nav() <= 0` with shares outstanding, the vault is marked dead and `rebalance()` reverts `IsDead`. Positions still open stay open. USDC already owed to earlier redeemers can only come back through `pullFromCore()`, and the margin those positions hold never becomes withdrawable. `nav()` goes negative whenever the market falls far enough between a redemption's settle and the book being shrunk.

The test reproduced it: after a fall, 50 USDC owed to a redeemer was locked behind a position the vault could no longer close.

**Fix:** a dead vault behaves like a wind-down. Its target is zero, `rebalance()` closes positions (reduce-only, also when paused), and `pullFromCore()` brings back everything withdrawable. Earlier redeemers are paid first; whatever is left over goes to them pro rata as well, since the remaining shares are worth nothing.

**Fixed.** A vault now dies only when it owes more than it holds (`nav() < 0`); at exactly zero it keeps running at the H1 price. Once dead:

- its target is zero, and `rebalance()` closes positions reduce-only, also when paused;
- `pullFromCore()` brings back everything withdrawable;
- deposits returned from the epoch it died in are kept apart (`refundsOwed`) and paid in full;
- nobody else is paid until `finishDeath()`. When HyperCore is empty it sets one ratio, what came back over what is owed, and every earlier redeemer gets that share of their claim.

If more comes back than is owed, the surplus stays in the vault: the shares were already worth nothing when it died. Tests: after a fall, 30 USDC came back against 50 owed and the redeemer got 30.

## Medium

### M1. Rebalance churn

`rebalance()` is permissionless and trades whenever the gap to the target is $11 or more, once per market every 15 seconds. The target moves with every price change, because the vault and the trader have different leverage. On a large vault an $11 drift is constant, so anyone can make it pay fees and spread every 15 seconds for the cost of gas. At $100,000 with a $50 trade each time, that is about 0.2% of the vault a day.

**Fix:** a band. Only trade when the gap is at least $11 *and* at least 1% of the vault's equity in notional. Closing to zero stays exempt.

**Fixed as proposed** (`REBALANCE_BAND_BPS = 100`). The cost of an attack is now at most one trade per 1% move per market.

### M2. Dust stops a full exit from winding down

The wind-down starts only when a settle burns every share. Two things leave shares behind:

- **Rounding.** `claimShares()` rounds each depositor down, so a few wei of an epoch's shares can stay on the contract forever.
- **Griefing.** Anyone can keep one wei of shares.

The last real redeemers are then paid at a price fixed at the settle. Shrinking the book costs fees, and if the leftover equity can't cover that, the last claim fails `NotFundedYet`.

**Fix:** start the wind-down when the shares left are worth less than $1, not only at zero. A vault that reopens with dust shares still prices new deposits fairly once H1's virtual offset is in place.

**Fixed.** A settle with redemptions and no deposits starts the wind-down when the shares left are under one share or worth under $1. The vault then reopens at the H1 price.

### M3. Thin markets

The vault mirrors whatever market the trader holds. In a thin market:

- someone can move the mark price for a few seconds and call `settle()` at that moment, so deposits or redemptions are priced at a value that doesn't hold;
- the vault's IOC orders go up to 1% through the mark, and a resting order just inside that band collects the difference;
- `targetSize()` uses the trader's equity, which their own thin-market positions can move. The leverage limit bounds this.

**Fix:** a guardian-set list of allowed markets. A vault holds nothing outside it and closes anything it holds in a market that is removed.

**Fixed as proposed.** The factory takes the list at deployment (`assetAllowed`) and the guardian can change it (`setAssetAllowed`). `targetSize()` is zero for any other market, so `rebalance()` closes it. The testnet deployment allows BTC and ETH.

## Low

- **L1. Fee changes reach queued requests.** The exit fee is read at the settle, not when the redemption was requested. It is capped at 1%. Announcing changes ahead of time is enough.
- **L2. Settle spam.** A 10 USDC deposit followed by a settle moves money to HyperCore and pushes `settleAfter` 10 seconds forward. Repeating it costs the 0.3% exit fee on the way out and keeps capital locked. A keeper that rebalances in the same block still gets through. Watch for it, no change needed now.
- **L3. Seed fees.** Each `pullFromCore()` pays about 0.00002 HYPE from the seed. The testnet seed of 0.1 HYPE lasts about 5,000 pulls. Anyone can top it up with `seed()`. The keeper now warns before a transfer home when a vault holds less than 0.005 HYPE on HyperCore (`MIN_SEED_HYPE`). On testnet a 0.1 HYPE seed showed 0.0954 left after the account was created and two transfers home.
- **L4. Single-key guardian.** The guardian can pause any vault and change caps, the fee (up to 1%) and the leverage limit (1× to 20×). It can't move funds. Use a multisig on mainnet. Handing the role to a 2-of-2 Safe, using it and handing it back was rehearsed on testnet (`scripts/safe-guardian-testnet.js`, [proof](../deployments/testnet-e2e-2026-11-30.md#guardian-on-a-2-of-2-safe)).

## Automated analysis and fuzzing

Run after the fixes above. None of it replaces an independent audit.

### Slither

[Slither](https://github.com/crytic/slither) 0.11.6 on the three contracts (dependencies and test contracts excluded) reported 21 results, none High. Three led to changes in `ElquiFactory` (F3): the guardian can't be the zero address, `create()` records the vault before calling into it, and `GuardianChanged` indexes the address. After that, 14 remain, all reviewed:

| Detector | Where | Why it stays |
|---|---|---|
| divide-before-multiply | `_fiveSigFigs` | Deliberate: it rounds a price to five significant figures. |
| incorrect-equality (×3) | `rebalance`, `pullFromCore` | Exact comparisons of computed amounts (`delta == 0`, `target == 0`, the amount still owed), not of balances anyone can nudge. |
| reentrancy-no-eth (×2), reentrancy-benign (×2) | `pullFromCore`, `sweepSpot`, `_toCore`, `seed` | The calls go to fixed system addresses (CoreWriter, the HYPE system address) or the CoreDepositWallet, and every entry point is `nonReentrant`. |
| missing-zero-check | `initialize(trader_)` | The factory only creates vaults for wallets that exist on HyperCore, which the zero address doesn't. |
| timestamp (×2) | delays of 10 to 60 seconds | By design; a few seconds of timestamp drift doesn't matter at that scale. |
| low-level-calls (×2), cyclomatic-complexity | precompile reads, `seed`, `rebalance` | Precompiles and the HYPE system address can only be reached this way. |

[Aderyn](https://github.com/Cyfrin/aderyn) has no Windows build (release v0.6.8 ships for macOS and Linux only) and was not run.

### Invariant fuzzing

[`test/invariants.test.js`](../test/invariants.test.js) runs random sequences against the vault and a model of its HyperCore account. Four users act at random: deposits, redemptions (including all but one wei), settles, claims and pulls. The market moves, sometimes far enough to wipe the vault out, and one user donates USDC and drops dust on the Core spot account. Transfers land late, and HyperCore drops a transfer the account can't cover, as it does for real. After every step:

- queued deposits and returned deposits are always held on the contract;
- every unclaimed claim, priced as the vault prices it, adds up to `totalOwed`, within a wei per claim;
- nothing is created or lost: what came in equals what went out plus what is still held;
- at each settle, redeemers get no more than their shares were worth, depositors get shares worth what they paid less at most $1, and holders who stay lose at most $1 to rounding;
- no call fails in a way it shouldn't (an arithmetic panic, a transfer the vault can't cover).

At the end everyone leaves, and every claim has to be paid. A live vault has to end empty, apart from rounding on the contract and under $1 on HyperCore.

Result: 300 runs of 100 steps, 4,690 claims, 170 runs in which the vault died, all passing. It found F1 and F2 on the way, plus I1 and I2.

- **F1.** When a vault died and nothing came back, `finishDeath()` set the payout ratio to 0, which also meant "not finished". Claims stayed refused for good and `totalOwed` was never cleared. Every claim was worth 0, so no money was at stake, but the vault could never close. Fixed with a separate `deathFinished` flag; regression test "a dead vault that got nothing back still closes its books".
- **F2.** A wind-down treats under $1 as empty, but $1 or more on the spot account holds it up until someone calls `sweepSpot()`. Anyone can, and the keeper now does on every pass.

`FUZZ_RUNS` and `FUZZ_STEPS` set the size, `FUZZ_BASE` the first seed, and `FUZZ_SEED` replays one run. The normal test run does 12 short runs.

### Coverage

`npx hardhat coverage`: `MirrorVault` 99.5% of lines and 80% of branches, `ElquiFactory` 96% of lines (the guardian handover, now tested too), `HyperCore` 100% of lines (the uncovered branch is a precompile failing, which the simulation can't do).

## Second review

2026-11-30, of the contracts at commit `ac94280`, read again from the side of someone trying to take money or lock it. Like the first, it was done by the team and is not an audit. Each finding was reproduced with a test before it was fixed.

### R1. A losing wind-down paid earlier redeemers first come, first served

A wind-down pays the last redeemers what comes back, after anything still owed to earlier redemptions. `finishWindDown()` handled a shortfall in the last redeemers' part but not in the earlier ones: if closing out lost more than the last redeemers' whole part, it left `totalOwed` above what the vault held and reopened as if nothing had happened. The first earlier redeemer to claim was paid in full, and the others were refused `NotFundedYet` for good, since HyperCore was already empty.

The test: Alice and Carol are owed 30 and 20 USDC, still on HyperCore, when Bob, the last holder, leaves. The market falls while the book closes and 30 comes back. Before the fix, Alice claimed all 30 and Carol could never claim.

**Fixed.** When what came back doesn't cover the earlier redemptions, `finishWindDown()` ends the vault the way a death does: it is marked dead and every earlier redeemer gets the same share of their claim. In the test, Alice gets 18 and Carol 12, 60% each, and Bob nothing. Redemptions requested during the wind-down settle as worthless, as in a death; the first version of this fix left them unsettled, and the fuzzing below caught it. It needs the market to wipe out the last redeemers' part in the minute or so a wind-down takes, so it is unlikely, but when it happens it decides who gets paid.

### R2. A slow transfer could look like a loss

USDC sent home from HyperCore leaves the account value before it reaches the contract. `settle()` waits 10 seconds (`SETTLE_DELAY`) after every transfer so it doesn't price that gap. If HyperCore were slower than that, a settle could see the money in transit as missing. In a vault that mostly paid out, that is enough to make `nav()` negative: the vault would be declared dead and the holders who stay would lose what their shares were worth.

**Fixed.** A settle that would declare the vault dead now waits 60 seconds (`WIND_DOWN_DELAY`) after the last transfer instead of 10. A transfer would have to take over a minute to cause it. The ordinary pricing still relies on 10 seconds being enough; how long transfers really take on mainnet should be measured during the first small deployment.

### R6. An empty vault in debt charged its next depositors

Found by the longer fuzzing. A wind-down counts the HyperCore account as empty when it holds under $1, and a negative balance is under $1. If the account ended in debt with no position open, the wind-down finished, every share was gone, and the vault reopened. A vault with no shares can't die, so the next deposit was priced 1:1 and went to HyperCore, where it paid the debt: in the failing run a depositor paid 360 USDC for shares worth 171.

HyperCore normally clears an account's debt when it liquidates it, so this needs an account left in debt with nothing open. The depositor shouldn't carry that risk either way.

**Fixed.** A settle now also declares the vault dead when it has no shares out and owes $1 or more. That epoch's deposits are returned in full, as in any death.

### Low and info

- **R3. Settle timing.** Whoever has a request in the current epoch can keep a settle from happening by dropping $1 on the vault's Core spot account and calling `sweepSpot()` every 10 seconds, then let it through when the price suits them. Anyone else can settle in between, each $1 goes to the holders, and the price can't be known in advance, so it costs more than it can make at the planned deposit caps. Watch for it.
- **R4. The trader can trade against its followers.** The trader sees each vault that follows it and its size. It can open a position, let the vaults follow, then close into their orders. The allowed markets (BTC and ETH, where these orders are tiny next to the book) and the deposit caps keep this small. It is stated on the risks page. Since 2 December 2026 mainnet also allows SOL, HYPE and ZEC, whose order books are thinner, with a leverage limit of 3× per market.
- **R5. A sliver kept through a wind-down gets the dust.** Under $1 on the perp account and under $1 on spot can stay behind after a wind-down (I2). Whoever kept a sliver of shares through it can redeem that dust later.

### Fuzzing again

1,000 runs of 150 steps (seeds 20000 to 20999, `FUZZ_BASE=20000`), 21,389 claims, 658 runs in which the vault died, all passing after the fixes above. These seeds found the first version of the R1 fix (seed 20138: requests made during a wind-down that ended dead were never settled) and R6 (seed 20972); both seeds pass now. 320 finished vaults left something on HyperCore, at most 1.60 USDC, under $1 on each of the perp and spot accounts as R5 describes. The run took 47 minutes.

## Checked, no issue found

- Re-entrancy: every state-changing function is `nonReentrant`, and USDC is the only token transferred.
- Initialisation: the implementation disables initialisers, and the factory initialises each clone in the same transaction it creates it.
- Unit conversions and `uint64` casts are within range for any realistic vault size.
- Pricing deposits and redemptions together at one value per epoch, and paying redemptions from the same epoch's deposits first, behaved as designed in the tests and on testnet.
- The guardian can't take funds: pause, caps, fee and leverage limit only.
