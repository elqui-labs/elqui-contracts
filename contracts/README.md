# contracts/

| File | What it is |
|---|---|
| `ElquiFactory.sol` | Creates one token per trader and level as a clone of the vault implementation. |
| `MirrorVault.sol` | One token: an ERC-20 vault that mirrors a trader's HyperCore perp book at k times its exposure. |
| `BasketFactory.sol` | Creates baskets: 2 to 10 traders at weights fixed forever, each a clone of the basket implementation. Every setting comes from `ElquiFactory`. |
| `BasketVault.sol` | One basket: an ERC-20 vault that holds the traders' books together, each at its weight. |
| `hypercore/HyperCore.sol` | Reads HyperCore precompiles and sends CoreWriter actions. |
| `test/Mocks.sol` | Test doubles for the precompiles, CoreWriter, USDC and the deposit wallet. Local tests only. |
| `test/TestnetBridge.sol` | Stands in for Circle's deposit wallet on testnet. Not on mainnet. |

How they work, the units they assume and what is still unconfirmed: [docs/CONTRACTS.md](../docs/CONTRACTS.md).

`npm run compile` builds them with Solidity 0.8.28; `npm test` runs the tests in `test/`.
