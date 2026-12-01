const { expect } = require("chai");
const hre = require("hardhat");
const net = require("../config/hyperevm.json");

// Placeholder until the vault contracts land: keeps the Hardhat networks in step with config/hyperevm.json.
describe("network config", () => {
  it("HyperEVM mainnet matches config", () => {
    const n = hre.config.networks.hyperevm;
    expect(n.chainId).to.equal(net.mainnet.chainId);
    expect(n.url).to.equal(process.env.HYPEREVM_RPC_URL || net.mainnet.rpc);
  });

  it("HyperEVM testnet matches config", () => {
    const n = hre.config.networks.hyperevmTestnet;
    expect(n.chainId).to.equal(net.testnet.chainId);
    expect(n.url).to.equal(process.env.HYPEREVM_TESTNET_RPC_URL || net.testnet.rpc);
  });
});
