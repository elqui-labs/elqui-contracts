# Baskets on HyperEVM testnet, 2 December 2026

`scripts/deploy-baskets.js` added baskets to the testnet deployment of 1 December, on top of ElquiFactory `0xd2ED616be2c63A240AeCc581df00C409d79dA8FA`. The basket factory reads every setting from that factory: guardian, deposit cap, 0.3% exit fee, 5× leverage limit, BTC and ETH.

- BasketVault implementation: `0xebC5E248C71Fd080F9A1Ac1C86cAd4fB6f6b48c2`
- BasketFactory: `0x675Dc07c36E0fDC8CdAf98B51116c3a982b3b508`
- Built from commit `8a511d2`. Deployed by the testnet-only test wallet `0x3019…23dA`, which gets no role.

## End-to-end run

`scripts/e2e-basket.js` ran one basket from creation to a full exit with 20 test USDC. Every step went through:

1. Created `$BSKE2E` (`0x71510cf8fc5aA34991B43d74572da667c077c813`): two testnet accounts at 50% each, both short BTC.
2. Seeded 0.05 HYPE. The vault opened and its HyperCore account appeared.
3. Deposited 20 USDC, settled and claimed 20 shares. The USDC reached the vault's perp account and `nav()` read 20.00.
4. Blended BTC target −54 units ($32.46); the ETH target ($3.33) was under the $11 minimum and was left alone, as designed. One IOC order filled: the basket held −0.00054 BTC.
5. Redeemed half: the position shrank to −0.00026 BTC, `pullFromCore` brought the USDC home, and 9.96 USDC came back.
6. Redeemed the rest: the basket wound down, closed BTC, emptied its HyperCore account and finished the wind-down. 9.98 USDC came back.

In total 19.94 of 20.00 USDC came back: the 0.3% exit fee plus trading costs. Supply and owed both ended at zero.

## Not done yet

- The testnet keeper on the VPS reads the deployment file it was installed with. It walks baskets only after the server is updated with this file.
- No basket has been minted through the app's Baskets page with a browser wallet yet.
- Mainnet has no BasketFactory.
