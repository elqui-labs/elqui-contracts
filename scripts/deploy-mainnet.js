// Deploys ELQUI to HyperEVM mainnet: the MirrorVault implementation and the ElquiFactory.
//
//   npx hardhat run scripts/deploy-mainnet.js --network hyperevm                    # preview, sends nothing
//   node scripts/use-big-blocks.js on mainnet
//   CONFIRM_MAINNET=deploy npx hardhat run scripts/deploy-mainnet.js --network hyperevm
//   node scripts/use-big-blocks.js off mainnet
//
// Without CONFIRM_MAINNET=deploy it only checks everything and prints what it would deploy. It
// refuses to send if any check fails:
//   - the chain is HyperEVM mainnet (999), and the contracts in git match what will be deployed;
//   - deposits go to the real CoreDepositWallet, whose token() is the USDC in config/hyperevm.json
//     (no override: a TestnetBridge can never end up on mainnet);
//   - GUARDIAN is a Safe with at least MIN_SIGNERS (default 2) owners required, not a single key;
//   - the deployer is a fresh wallet: not the guardian, not the testnet deployer, holding HYPE;
//   - every market in ALLOWED_MARKETS exists on mainnet and isn't delisted;
//   - deployments/hyperevm-mainnet.json doesn't exist yet.
//
// Settings (environment), defaults sized for a first canary:
//   DEPLOYER_KEY     the fresh deployer wallet (in .env, never committed)
//   GUARDIAN         the Safe that will be guardian (required)
//   MIN_SIGNERS      smallest Safe threshold accepted (default 2)
//   DEPOSIT_CAP      most USDC each vault may hold (default 100)
//   EXIT_FEE_BPS     default 30 (0.3%), at most 100
//   MAX_LEVERAGE     default 5, 1 to 20
//   SEED_HYPE        HYPE that opens a token (default 1)
//   ALLOWED_MARKETS  default BTC,ETH
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const hre = require("hardhat");
const net = require("../config/hyperevm.json");

const SAFE_ABI = ["function getThreshold() view returns (uint256)", "function getOwners() view returns (address[])", "function VERSION() view returns (string)"];

async function main() {
  const { ethers } = hre;
  const send = process.env.CONFIRM_MAINNET === "deploy";
  const problems = [];
  const check = (ok, msg) => { if (!ok) problems.push(msg); };
  const m = net.mainnet;

  const { chainId } = await ethers.provider.getNetwork();
  if (Number(chainId) !== m.chainId) throw new Error(`Connected to chain ${chainId}, expected ${m.chainId}. Use --network hyperevm.`);
  console.log(send ? "MAINNET DEPLOY" : "Preview only. Nothing is sent. Set CONFIRM_MAINNET=deploy to deploy.");

  // Code
  let commit = "unknown";
  try {
    commit = execSync("git rev-parse HEAD").toString().trim();
    check(!execSync("git status --porcelain contracts").toString().trim(), "contracts/ has uncommitted changes; deploy only committed code");
  } catch { problems.push("not a git checkout, so the deployed code can't be traced to a commit"); }

  // Deposit wallet and USDC
  check(!process.env.DEPOSIT_WALLET, "DEPOSIT_WALLET is set; mainnet always uses the real CoreDepositWallet");
  const depositWallet = m.coreDepositWallet;
  const code = await ethers.provider.getCode(depositWallet);
  check(code !== "0x", `no contract at the CoreDepositWallet ${depositWallet}`);
  if (code !== "0x") {
    const token = await (await ethers.getContractAt(["function token() view returns (address)"], depositWallet)).token();
    check(token === m.usdc, `CoreDepositWallet.token() is ${token}, config says USDC is ${m.usdc}`);
  }
  console.log(`USDC ${m.usdc}, CoreDepositWallet ${depositWallet}`);

  // Guardian
  const guardian = process.env.GUARDIAN;
  const minSigners = Number(process.env.MIN_SIGNERS || 2);
  if (!guardian || !ethers.isAddress(guardian)) {
    problems.push("GUARDIAN is not set to the Safe's address");
  } else if ((await ethers.provider.getCode(guardian)) === "0x") {
    problems.push(`GUARDIAN ${guardian} is a plain wallet; it must be a Safe`);
  } else {
    try {
      const safe = await ethers.getContractAt(SAFE_ABI, guardian);
      const [threshold, owners, version] = await Promise.all([safe.getThreshold(), safe.getOwners(), safe.VERSION()]);
      console.log(`guardian: Safe ${version} ${guardian}, ${threshold} of ${owners.length}: ${owners.join(", ")}`);
      check(Number(threshold) >= minSigners, `the Safe needs only ${threshold} signature(s); at least ${minSigners} required`);
    } catch {
      problems.push(`GUARDIAN ${guardian} doesn't answer like a Safe`);
    }
  }

  // Deployer
  const [deployer] = await ethers.getSigners();
  if (!deployer) {
    problems.push("DEPLOYER_KEY is not set");
  } else {
    const balance = await ethers.provider.getBalance(deployer.address);
    console.log(`deployer ${deployer.address}, ${ethers.formatEther(balance)} HYPE`);
    check(balance > 0n, "the deployer has no HYPE for gas");
    check(!guardian || deployer.address.toLowerCase() !== guardian.toLowerCase(), "the deployer is the guardian");
    try {
      const t = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "deployments", "hyperevm-testnet.json"), "utf8"));
      check(t.deployer.toLowerCase() !== deployer.address.toLowerCase(), "the deployer is the testnet deployer; use a fresh wallet for mainnet");
    } catch { /* no testnet record */ }
    const big = await ethers.provider.send("eth_usingBigBlocks", [deployer.address]);
    console.log(`big blocks: ${big ? "on" : "off"}`);
    if (send) check(big, "big blocks are off; run: node scripts/use-big-blocks.js on mainnet");
  }

  // Settings
  const seedTarget = ethers.parseEther(process.env.SEED_HYPE || "1");
  const depositCap = ethers.parseUnits(process.env.DEPOSIT_CAP || "100", 6);
  const exitFeeBps = Number(process.env.EXIT_FEE_BPS || 30);
  const maxLeverage = Number(process.env.MAX_LEVERAGE || 5);
  check(Number.isInteger(exitFeeBps) && exitFeeBps >= 0 && exitFeeBps <= 100, "EXIT_FEE_BPS must be 0 to 100");
  check(Number.isInteger(maxLeverage) && maxLeverage >= 1 && maxLeverage <= 20, "MAX_LEVERAGE must be 1 to 20");
  const markets = (process.env.ALLOWED_MARKETS || "BTC,ETH").split(",").map((x) => x.trim().toUpperCase()).filter(Boolean);
  const meta = await (await fetch(`${m.api}/info`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "meta" }) })).json();
  const allowedAssets = [];
  for (const name of markets) {
    const i = meta.universe.findIndex((u) => u.name === name);
    if (i < 0) problems.push(`no perp market called ${name} on mainnet`);
    else if (meta.universe[i].isDelisted) problems.push(`${name} is delisted on mainnet`);
    else allowedAssets.push(i);
  }
  console.log(`settings: seed ${ethers.formatEther(seedTarget)} HYPE, cap ${ethers.formatUnits(depositCap, 6)} USDC per vault, exit fee ${exitFeeBps / 100}%, leverage limit ${maxLeverage}x`);
  console.log(`allowed markets: ${markets.map((x, j) => `${x} (${allowedAssets[j]})`).join(", ")}`);
  console.log(`code: commit ${commit}`);

  const file = path.join(__dirname, "..", "deployments", "hyperevm-mainnet.json");
  check(!fs.existsSync(file), `${path.relative(process.cwd(), file)} already exists; move it aside first`);

  if (problems.length) {
    console.log(`\n${problems.length} problem(s):`);
    for (const p of problems) console.log(`  - ${p}`);
    if (send) throw new Error("Nothing was sent.");
    process.exitCode = 1;
    return;
  }
  if (!send) {
    console.log("\nAll checks passed. Set CONFIRM_MAINNET=deploy to deploy with these settings.");
    return;
  }

  const gasPrice = BigInt(await ethers.provider.send("eth_bigBlockGasPrice", []));
  console.log("\ndeploying MirrorVault implementation (waits for a big block)...");
  const impl = await (await ethers.getContractFactory("MirrorVault")).deploy({ gasPrice });
  await impl.waitForDeployment();
  console.log(`  ${await impl.getAddress()}`);
  console.log("deploying ElquiFactory...");
  const factory = await (await ethers.getContractFactory("ElquiFactory")).deploy(
    await impl.getAddress(), m.usdc, depositWallet, seedTarget, guardian, depositCap, exitFeeBps, maxLeverage, allowedAssets, { gasPrice },
  );
  await factory.waitForDeployment();
  console.log(`  ${await factory.getAddress()}`);

  // Read everything back before recording it.
  const got = {
    implementation: await factory.implementation(),
    usdc: await factory.usdc(),
    depositWallet: await factory.depositWallet(),
    guardian: await factory.guardian(),
    cap: await factory.defaultDepositCap(),
    fee: Number(await factory.exitFeeBps()),
    lev: Number(await factory.maxLeverage()),
  };
  if (got.implementation !== (await impl.getAddress()) || got.usdc !== m.usdc || got.depositWallet !== depositWallet
    || got.guardian.toLowerCase() !== guardian.toLowerCase() || got.cap !== depositCap || got.fee !== exitFeeBps || got.lev !== maxLeverage) {
    throw new Error(`The factory doesn't read back as deployed: ${JSON.stringify(got, (k, v) => (typeof v === "bigint" ? v.toString() : v))}`);
  }
  for (const i of allowedAssets) if (!(await factory.assetAllowed(i))) throw new Error(`Market ${i} isn't allowed on the new factory.`);

  const out = {
    network: m.name,
    chainId: m.chainId,
    commit,
    deployer: deployer.address,
    deployedAt: new Date().toISOString(),
    contracts: { MirrorVaultImplementation: await impl.getAddress(), ElquiFactory: await factory.getAddress() },
    settings: {
      usdc: m.usdc,
      coreDepositWallet: depositWallet,
      testBridge: false,
      seedTargetWei: seedTarget.toString(),
      guardian,
      defaultDepositCapUsdc: ethers.formatUnits(depositCap, 6),
      exitFeeBps,
      maxLeverage,
      allowedMarkets: Object.fromEntries(markets.map((x, j) => [x, allowedAssets[j]])),
    },
  };
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
  console.log(`\nwrote ${path.relative(process.cwd(), file)}`);
  console.log("Now turn big blocks off again: node scripts/use-big-blocks.js off mainnet");
}

main().catch((e) => {
  console.error(e.shortMessage || e.message);
  process.exitCode = 1;
});
