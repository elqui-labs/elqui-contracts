# User guide

> Nothing in this guide works yet. It describes how ELQUI is meant to work so the contracts and the app can be built against it. Each section will gain real steps and screenshots when the feature ships.

## 1. Connect a wallet

Planned. You connect an EVM wallet on HyperEVM (chain ID 999). Connecting only signs a message and costs nothing.

## 2. Find a trader

Planned. Paste any public Hyperliquid address, or pick one from the list. The page shows the wallet's 30-day return and PnL, leverage, green days, account value and open positions, all read from Hyperliquid.

The trader does not sign up and is not told. Their positions are already public on Hyperliquid.

## 3. Seed a new trader token

Planned. If no one has tracked the wallet yet, its token starts in seeding. It opens once 1 HYPE is deposited in total. Anyone can add to the seed, and early seeders collect points.

## 4. Buy a trader token

Planned. Each trader has six tokens:

| Token | Moves |
|---|---|
| `$TICKER+1` | with the trader's book |
| `$TICKER+2` | twice as far as the trader |
| `$TICKER+3` | three times as far |
| `$TICKER-1` | the opposite way |
| `$TICKER-2` | twice as far the opposite way |
| `$TICKER-3` | three times as far the opposite way |

You mint at net asset value. There is no margin to manage, and the most you can lose is what you put in.

## 5. Sell (redeem)

Planned. Redeem at net asset value at any time.

## 6. Head to head

Planned. Pick two traders. You go long the first and short the second in one position, so you gain when the first beats the second and lose when it trails.

## 7. Baskets

Planned. Put several wallets in one token and set each weight. Publish the basket so others can buy it, or keep it as a private vault.

## Risks

- Traders lose money. A trader token loses with them, and leveraged tokens lose faster.
- The mirror vault opens positions after the trader does, at different prices. Results will not match the source wallet exactly.
- Contracts can have bugs. See [SECURITY.md](SECURITY.md) for what has and has not been reviewed.
