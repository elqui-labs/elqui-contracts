// Deploys ELQUI to HyperEVM testnet: the MirrorVault implementation and the ElquiFactory.
//
//   node scripts/use-big-blocks.js on          # the implementation needs a big block
//   npx hardhat run scripts/deploy-testnet.js --network hyperevmTestnet
//   node scripts/use-big-blocks.js off
//
// Needs DEPLOYER_KEY (a fresh wallet holding a little testnet HYPE for gas). Optional:
// SEED_HYPE (default 1) sets how much HYPE opens a token; GUARDIAN (default: the deployer) can pause
// and change the settings below; DEPOSIT_CAP (default 1000) is the most USDC each vault may hold;
// EXIT_FEE_BPS (default 30 = 0.3%, at most 100) stays in the vault on each redemption to pay for
// shrinking the book; MAX_LEVERAGE (default 5, 1 to 20) is the most leverage any vault takes on;
// ALLOWED_MARKETS (default BTC,ETH) are the perp markets vaults may hold. Vaults close anything else.
// Writes deployments/hyperevm-testnet.json with every address and the commit it was built from.
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const hre = require("hardhat");
const net = require("../config/hyperevm.json");

async function main() {
  const { ethers } = hre;
  const { chainId } = await ethers.provider.getNetwork();
  if (Number(chainId) !== net.testnet.chainId) throw new Error(`Connected to chain ${chainId}, expected ${net.testnet.chainId}. Use --network hyperevmTestnet.`);
  const [deployer] = await ethers.getSigners();
  if (!deployer) throw new Error("DEPLOYER_KEY is not set.");

  const bigBlocks = await ethers.provider.send("eth_usingBigBlocks", [deployer.address]);
  if (!bigBlocks) throw new Error("This wallet isn't using big blocks yet. Run: node scripts/use-big-blocks.js on");

  const balance = await ethers.provider.getBalance(deployer.address);
  console.log(`deployer ${deployer.address}, ${ethers.formatEther(balance)} HYPE`);
  if (balance === 0n) throw new Error("The deployer has no HYPE for gas on HyperEVM testnet.");

  const seedTarget = ethers.parseEther(process.env.SEED_HYPE || "1");
  const guardian = process.env.GUARDIAN || deployer.address;
  const depositCap = ethers.parseUnits(process.env.DEPOSIT_CAP || "1000", 6);
  const exitFeeBps = Number(process.env.EXIT_FEE_BPS || 30);
  const maxLeverage = Number(process.env.MAX_LEVERAGE || 5);
  const markets = (process.env.ALLOWED_MARKETS || "BTC,ETH").split(",").map((m) => m.trim().toUpperCase()).filter(Boolean);
  const meta = await (await fetch(`${net.testnet.api}/info`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "meta" }),
  })).json();
  const allowedAssets = markets.map((m) => {
    const i = meta.universe.findIndex((u) => u.name === m);
    if (i < 0) throw new Error(`No perp market called ${m} on testnet.`);
    return i;
  });
  // Testnet's CoreDepositWallet drops deposits to contracts (see docs/CONTRACTS.md), so end-to-end
  // runs can point the factory at a TestnetBridge instead (scripts/deploy-test-bridge.js).
  const depositWallet = process.env.DEPOSIT_WALLET || net.testnet.coreDepositWallet;
  // Big blocks have their own gas price.
  const gasPrice = BigInt(await ethers.provider.send("eth_bigBlockGasPrice", []));

  let commit = "unknown";
  try {
    commit = execSync("git rev-parse HEAD").toString().trim();
    if (execSync("git status --porcelain contracts").toString().trim()) commit += "-dirty";
  } catch { /* not a git checkout */ }

  console.log("deploying MirrorVault implementation (waits for a big block, about a minute)...");
  const impl = await (await ethers.getContractFactory("MirrorVault")).deploy({ gasPrice });
  await impl.waitForDeployment();
  console.log(`  ${await impl.getAddress()}`);

  console.log("deploying ElquiFactory...");
  const factory = await (await ethers.getContractFactory("ElquiFactory")).deploy(
    await impl.getAddress(), net.testnet.usdc, depositWallet, seedTarget, guardian, depositCap, exitFeeBps, maxLeverage, allowedAssets, { gasPrice },
  );
  await factory.waitForDeployment();
  console.log(`  ${await factory.getAddress()}`);

  const out = {
    network: net.testnet.name,
    chainId: net.testnet.chainId,
    commit,
    deployer: deployer.address,
    deployedAt: new Date().toISOString(),
    contracts: {
      MirrorVaultImplementation: await impl.getAddress(),
      ElquiFactory: await factory.getAddress(),
    },
    settings: {
      usdc: net.testnet.usdc,
      coreDepositWallet: depositWallet,
      testBridge: depositWallet !== net.testnet.coreDepositWallet,
      seedTargetWei: seedTarget.toString(),
      guardian,
      defaultDepositCapUsdc: ethers.formatUnits(depositCap, 6),
      exitFeeBps,
      maxLeverage,
      allowedMarkets: Object.fromEntries(markets.map((m, i) => [m, allowedAssets[i]])),
    },
  };
  const file = path.join(__dirname, "..", "deployments", "hyperevm-testnet.json");
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
  console.log(`\nwrote ${path.relative(process.cwd(), file)}`);
  console.log("Now turn big blocks off again: node scripts/use-big-blocks.js off");
}

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
