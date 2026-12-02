// Checks a deployment against this repository, without any key:
//   - the code at each address is exactly what this checkout compiles to (immutables aside, which
//     are checked separately against the record);
//   - the factory's settings match deployments/<network>.json;
//   - the basket factory, when there is one, takes its settings from that factory;
//   - every token the factories made is a plain clone of its implementation;
//   - on mainnet, deposits go through Circle's CoreDepositWallet and the guardian is a Safe that
//     needs at least two signatures.
//
//   npx hardhat run scripts/verify-deployment.js --network hyperevmTestnet
//   npx hardhat run scripts/verify-deployment.js --network hyperevm
//
// It compares against the contracts in this checkout. To check an older deployment exactly, check
// out the commit its record names first.
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const hre = require("hardhat");
const net = require("../config/hyperevm.json");

const { ethers } = hre;
let failed = 0;
const ok = (msg) => console.log(`  ok    ${msg}`);
const bad = (msg) => { failed++; console.log(`  FAIL  ${msg}`); };
const check = (cond, msg) => (cond ? ok(msg) : bad(msg));
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

// Runtime code with the immutable slots zeroed, so it can be compared with the compiler's output.
async function masked(name, code) {
  const fqn = `contracts/${name}.sol:${name}`;
  const info = await hre.artifacts.getBuildInfo(fqn);
  const out = info.output.contracts[`contracts/${name}.sol`][name].evm.deployedBytecode;
  const blank = (hex) => {
    const b = Buffer.from(hex.replace(/^0x/, ""), "hex");
    for (const refs of Object.values(out.immutableReferences || {})) {
      for (const { start, length } of refs) b.fill(0, start, start + length);
    }
    return b.toString("hex");
  };
  return { deployed: blank(code), expected: blank(out.object) };
}

async function main() {
  const { chainId } = await ethers.provider.getNetwork();
  const mainnet = Number(chainId) === net.mainnet.chainId;
  if (!mainnet && Number(chainId) !== net.testnet.chainId) throw new Error(`Chain ${chainId} is not HyperEVM.`);
  const cfg = mainnet ? net.mainnet : net.testnet;
  const file = path.join(__dirname, "..", "deployments", mainnet ? "hyperevm-mainnet.json" : "hyperevm-testnet.json");
  if (!fs.existsSync(file)) throw new Error(`No deployment record at ${path.relative(process.cwd(), file)}.`);
  const dep = JSON.parse(fs.readFileSync(file, "utf8"));
  const s = dep.settings;
  console.log(`${cfg.name} (chain ${chainId}), record from commit ${dep.commit.slice(0, 7)}`);

  try {
    const recorded = dep.commit.replace(/-dirty$/, "");
    const drift = execSync(`git diff --name-only ${recorded} -- contracts`, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    if (dep.commit.endsWith("-dirty")) console.log("  note  the record says the contracts had uncommitted changes when deployed");
    if (drift) console.log(`  note  contracts changed since ${recorded.slice(0, 7)}; the code check below compares with this checkout\n        (${drift.split("\n").join(", ")})`);
  } catch { console.log("  note  that commit isn't in this repository; the code check below compares with this checkout"); }

  console.log("\ncode");
  const implAddr = dep.contracts.MirrorVaultImplementation;
  const factoryAddr = dep.contracts.ElquiFactory;
  const basketImpl = dep.contracts.BasketVaultImplementation;
  const basketAddr = dep.contracts.BasketFactory;
  const recorded = [["MirrorVault", implAddr], ["ElquiFactory", factoryAddr]];
  if (basketAddr) recorded.push(["BasketVault", basketImpl], ["BasketFactory", basketAddr]);
  for (const [name, addr] of recorded) {
    const code = await ethers.provider.getCode(addr);
    if (code === "0x") { bad(`${name} ${addr} has no code`); continue; }
    const { deployed, expected } = await masked(name, code);
    check(deployed === expected, `${name} ${addr} is ${deployed === expected ? "" : "NOT "}what this checkout compiles to`);
  }

  console.log("\nfactory settings");
  const f = await ethers.getContractAt("ElquiFactory", factoryAddr);
  check(same(await f.implementation(), implAddr), "implementation");
  check(same(await f.usdc(), s.usdc) && same(s.usdc, cfg.usdc), `USDC ${s.usdc}`);
  check(same(await f.depositWallet(), s.coreDepositWallet), `deposit wallet ${s.coreDepositWallet}`);
  if (mainnet) check(same(s.coreDepositWallet, cfg.coreDepositWallet) && !s.testBridge, "mainnet deposits go through Circle's CoreDepositWallet");
  check((await f.seedTarget()).toString() === s.seedTargetWei, `seed ${ethers.formatEther(s.seedTargetWei)} HYPE`);
  check(ethers.formatUnits(await f.defaultDepositCap(), 6) === s.defaultDepositCapUsdc, `default deposit cap ${s.defaultDepositCapUsdc} USDC`);
  check(Number(await f.exitFeeBps()) === s.exitFeeBps, `exit fee ${s.exitFeeBps} bps`);
  check(Number(await f.maxLeverage()) === s.maxLeverage, `leverage limit ${s.maxLeverage}x`);
  for (const [m, i] of Object.entries(s.allowedMarkets)) check(await f.assetAllowed(i), `${m} (${i}) allowed`);

  const guardian = await f.guardian();
  if (same(guardian, s.guardian)) ok(`guardian ${guardian}`);
  else console.log(`  note  guardian is now ${guardian}; the record says ${s.guardian} (handed on since)`);
  if (mainnet) {
    const code = await ethers.provider.getCode(guardian);
    let threshold = 0;
    if (code !== "0x") {
      try { threshold = Number(await new ethers.Contract(guardian, ["function getThreshold() view returns (uint256)"], ethers.provider).getThreshold()); } catch { /* not a Safe */ }
    }
    check(threshold >= 2, `mainnet guardian is a Safe needing ${threshold || "?"} signatures (at least 2)`);
  }

  const checkTokens = async (factory, address, impl, vaultName) => {
    const n = Number(await factory.vaultCount());
    const clone = `0x363d3d373d3d3d363d73${impl.slice(2).toLowerCase()}5af43d82803e903d91602b57fd5bf3`;
    for (let i = 0; i < n; i++) {
      const v = await factory.allVaults(i);
      const vault = await ethers.getContractAt(vaultName, v);
      const isClone = (await ethers.provider.getCode(v)).toLowerCase() === clone;
      const mine = same(await vault.factory(), address);
      check(isClone && mine, `${await vault.symbol()} ${v} ${isClone && mine ? "is a clone of the implementation, made by this factory" : "is NOT a plain clone of this factory's implementation"}`);
    }
    if (n === 0) console.log("  none yet");
  };

  console.log("\ntokens");
  await checkTokens(f, factoryAddr, implAddr, "MirrorVault");

  if (basketAddr) {
    console.log("\nbaskets");
    const b = await ethers.getContractAt("BasketFactory", basketAddr);
    check(same(await b.implementation(), basketImpl), "implementation");
    check(same(await b.parent(), factoryAddr), "settings come from the ElquiFactory above");
    await checkTokens(b, basketAddr, basketImpl, "BasketVault");
  }

  console.log(failed ? `\n${failed} check(s) failed.` : "\nEverything matches.");
  if (failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
