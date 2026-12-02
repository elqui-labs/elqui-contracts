# User guide

How to use ELQUI at [elqui.io](https://elqui.io/app/). It runs on HyperEVM mainnet with real money, and the contracts have not been audited. Read [the risks](https://elqui.io/risks/) first. The same app with test money is at [testnet.elqui.io](https://testnet.elqui.io/app/).

## 1. What you need

- A browser wallet such as MetaMask or Rabby. On a phone, open the app from the browser inside the wallet.
- A little HYPE on HyperEVM (chain ID 999) for gas.
- USDC on HyperEVM, `0xb88339CB7199b77E23DB6E890353E22632Ba630f`. The smallest deposit is 10 USDC.

Reading the app needs no wallet. Your wallet signs every step; the app never sees a key and asks you to approve only the amount of each deposit.

## 2. Find a trader

Paste any public Hyperliquid address, or pick one from the list. The page shows the wallet's return, account value, leverage, open positions and recent fills, read from Hyperliquid. The trader does not sign up and is not told: their positions are already public.

Vaults trade BTC, ETH, SOL, HYPE and ZEC only. A trader's positions in any other market are not followed.

## 3. Trader tokens

Each trader can have six tokens:

| Token | Follows |
|---|---|
| `$TICKER+1` | the trader's book, dollar for dollar |
| `$TICKER+2` | twice as far |
| `$TICKER+3` | three times as far |
| `$TICKER-1` | the opposite way |
| `$TICKER-2` | twice as far, the opposite way |
| `$TICKER-3` | three times as far, the opposite way |

In any one market a vault holds at most 3 times its value. When the trader's leverage times the token's level asks for more, the token holds less than its level suggests.

**The first to mint makes the token.** If nobody has made it yet, making it costs a 0.05 HYPE seed, which opens the vault's account on HyperCore. The seed isn't paid back.

## 4. Baskets

Put 2 to 10 wallets in one token and set each weight (at least 1%, adding up to 100%). One vault holds them all, so where their positions disagree, they cancel out. Baskets are long, at 1×. Wallets and weights can never change once the basket exists.

## 5. Head to head

Compare two traders, then hold one token long the first and another short the second. Together they gain when the first beats the second, whichever way the market moves.

## 6. Deposit

1. **Request.** Deposit USDC into a token. It waits in the vault.
2. **Settle.** Prices every waiting request at the vault's value. The keeper usually does it within a minute; anyone can.
3. **Claim.** Collect your shares.

A new token holds at most 100 USDC. A deposit that would go past the cap is refused.

## 7. Redeem

1. **Request.** Lock the shares you want to redeem.
2. **Settle.** Your price is set then, not when you ask. 0.3% stays in the vault, to pay for shrinking its positions.
3. **Claim.** Collect your USDC. It can take a while: money held as margin comes back from HyperCore only after the positions shrink.

When everyone leaves, the vault closes every position and the last holders share what actually comes back, after trading fees and price moves. No exit fee is taken then.

## Risks

- Traders lose money. A token loses with them, and leveraged tokens lose faster. You can lose everything you put in, never more.
- The vault trades after the trader, at its own prices, skips small changes and rounds to whole lots. Results will not match the trader exactly.
- Contracts can have bugs, and these can't be patched in place. See [SECURITY.md](SECURITY.md) for what has and has not been reviewed.
