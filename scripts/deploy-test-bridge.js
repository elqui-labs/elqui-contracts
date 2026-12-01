// Testnet only: deploys a TestnetBridge (a stand-in for Circle's CoreDepositWallet) and activates its
// HyperCore account with a little HYPE.
//
//   npx hardhat run scripts/deploy-test-bridge.js --network hyperevmTestnet
//
// Then send USDC to the printed address on HyperCore (its float), and deploy the factory against it:
//   DEPOSIT_WALLET=0x... npx hardhat run scripts/deploy-testnet.js --network hyperevmTestnet
const hre = require("hardhat");
const net = require("../config/hyperevm.json");

async function main() {
  const { ethers } = hre;
  const { chainId } = await ethers.provider.getNetwork();
  if (Number(chainId) !== net.testnet.chainId) throw new Error("TestnetBridge is for HyperEVM testnet only.");
  const bridge = await (await ethers.getContractFactory("TestnetBridge")).deploy(net.testnet.usdc);
  await bridge.waitForDeployment();
  await (await bridge.activate({ value: ethers.parseEther("0.02") })).wait();
  console.log(`TestnetBridge ${await bridge.getAddress()}`);
  console.log("Send its USDC float to this address on HyperCore (spot).");
}

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
