require("@nomicfoundation/hardhat-toolbox");
const net = require("./config/hyperevm.json");

// Keys come from the environment only. See .env.example; never commit a real key.
// A local .env (git-ignored) is read if present.
try { process.loadEnvFile(); } catch { /* no .env */ }
const accounts = process.env.DEPLOYER_KEY ? [process.env.DEPLOYER_KEY] : [];

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.28",
    settings: { optimizer: { enabled: true, runs: 200 } },
  },
  networks: {
    hyperevm: {
      url: process.env.HYPEREVM_RPC_URL || net.mainnet.rpc,
      chainId: net.mainnet.chainId,
      accounts,
    },
    hyperevmTestnet: {
      url: process.env.HYPEREVM_TESTNET_RPC_URL || net.testnet.rpc,
      chainId: net.testnet.chainId,
      accounts,
    },
  },
  paths: {
    sources: "./contracts",
    tests: "./test",
    cache: "./cache",
    artifacts: "./artifacts",
  },
};
