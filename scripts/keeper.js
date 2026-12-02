// Keeper: keeps every ELQUI token working without anyone calling it by hand.
//
//   npx hardhat run scripts/keeper.js --network hyperevmTestnet
//
// Every tick it walks the factory's vaults, and the basket factory's if there is one, and for each open one:
//   1. settles the current epoch if it has requests;
//   2. moves USDC stranded on the Core spot account back to perp;
//   3. rebalances every market the trader (every trader, in a basket) or the vault holds;
//   4. brings USDC back from HyperCore when redeemers are owed more than the vault holds, or
//      everything, once its positions are closed, while it winds down or is dead, and warns when the
//      vault's HYPE seed, which pays HyperCore's fee for each of these transfers, is running low;
//   5. finishes a wind-down, or a dead vault's payout, once the HyperCore account is empty.
// Each call is simulated first and only sent if it would go through, so a call the vault refuses
// (nothing to do, money in flight, order cooldown) costs no gas. When the RPC rate-limits it, the
// keeper waits twice as long before each next pass, up to 10 minutes.
//
// HyperCore silently rejects orders priced too far from the oracle, so the keeper skips markets
// whose mark is more than MAX_ORACLE_GAP from the oracle, and backs off a market whose order didn't
// change the position.
//
// Every call is permissionless; the keeper wallet only pays gas. Settings (environment):
//   KEEPER_KEY      key of the keeper wallet (default: DEPLOYER_KEY from .env)
//   DRY_RUN=1       simulate and log, send nothing
//   ONCE=1          one pass, then exit
//   TICK_S          seconds between passes (default 20)
//   VAULTS          comma-separated vault addresses (default: every vault of both factories)
//   MAX_ORACLE_GAP  largest mark/oracle gap to trade at (default 0.005 = 0.5%)
//   MIN_SEED_HYPE   warn when a vault holds less HYPE than this on HyperCore (default 0.005)
//   ALLOW_MAINNET=1 required to run on HyperEVM mainnet
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const net = require("../config/hyperevm.json");

const { ethers } = hre;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().replace("T", " ").slice(0, 19);
const log = (...a) => console.log(`[${stamp()}]`, ...a);

const DRY = process.env.DRY_RUN === "1";
const ONCE = process.env.ONCE === "1";
const TICK_MS = Number(process.env.TICK_S || 20) * 1000;
const MAX_GAP = Number(process.env.MAX_ORACLE_GAP || 0.005);
const HOLD_PULL_MS = 10 * 60_000; // how long a closing vault's open positions hold back its USDC
const MIN_SEED = Number(process.env.MIN_SEED_HYPE || 0.005);
// Refusals that only mean "not now": the keeper tries again on a later pass.
const NOT_NOW = new Set(["NothingToDo", "Settling", "Cooldown", "IsPaused", "NotOpen", "NotEmptyYet", "IsDead"]);

let API;
let VAULT_IFACE;

async function info(body) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (r.ok) return r.json();
      if (i > 4) throw new Error(`info ${body.type}: HTTP ${r.status}`);
    } catch (e) {
      if (i > 4) throw e;
    }
    await sleep(2000);
  }
}

function revertName(e) {
  if (e.revert?.name) return e.revert.name;
  const data = e.data || e.error?.data || e.info?.error?.data;
  if (typeof data === "string" && data.startsWith("0x")) {
    try {
      return VAULT_IFACE.parseError(data).name;
    } catch { /* not a vault error */ }
  }
  return null;
}

// Simulates the call; sends it if it would go through. Returns the receipt, or null if skipped.
async function tryCall(label, fn, ...args) {
  try {
    await fn.staticCall(...args);
  } catch (e) {
    const name = revertName(e);
    if (name && NOT_NOW.has(name)) return null;
    log(`  ${label}: simulation failed (${name || e.shortMessage || e.message}), skipped`);
    return null;
  }
  if (DRY) {
    log(`  ${label}: would send (dry run)`);
    return null;
  }
  try {
    const tx = await fn(...args);
    const rc = await tx.wait();
    log(`  ${label}: ${rc.hash}${rc.status === 1 ? "" : " REVERTED"}`);
    return rc.status === 1 ? rc : null;
  } catch (e) {
    log(`  ${label}: failed to send (${revertName(e) || e.shortMessage || e.message})`);
    return null;
  }
}

// HYPE the vault holds on HyperCore. It pays the fee for each transfer back to HyperEVM, and only
// seed() tops it up.
async function seedLeft(user) {
  const s = await info({ type: "spotClearinghouseState", user });
  return Number((s.balances.find((b) => b.coin === "HYPE") || { total: 0 }).total);
}

async function positions(user) {
  const s = await info({ type: "clearinghouseState", user });
  return new Map(s.assetPositions.map(({ position: p }) => [p.coin, Number(p.szi)]));
}

// The public RPC now and then answers "latest" from a node that is a block behind: "invalid block
// height". Reading the block again works. Only this read is retried, never a send: a transaction
// can't go out twice. Sends are covered too, since ethers reads the latest block to price their gas.
function retryLatestBlock(provider) {
  const getBlock = provider.getBlock.bind(provider);
  provider.getBlock = async (...args) => {
    for (let i = 0; ; i++) {
      try {
        return await getBlock(...args);
      } catch (e) {
        if (i >= 4 || !/invalid block height/i.test(e.message)) throw e;
        await sleep(500);
      }
    }
  };
}

async function main() {
  const { chainId } = await ethers.provider.getNetwork();
  const mainnet = Number(chainId) === net.mainnet.chainId;
  if (!mainnet && Number(chainId) !== net.testnet.chainId) throw new Error(`Unknown chain ${chainId}.`);
  if (mainnet && process.env.ALLOW_MAINNET !== "1") throw new Error("This is mainnet. Set ALLOW_MAINNET=1 to run the keeper here.");
  retryLatestBlock(ethers.provider);
  API = `${mainnet ? net.mainnet.api : net.testnet.api}/info`;

  const file = path.join(__dirname, "..", "deployments", mainnet ? "hyperevm-mainnet.json" : "hyperevm-testnet.json");
  const dep = JSON.parse(fs.readFileSync(file, "utf8"));
  const signer = process.env.KEEPER_KEY ? new ethers.Wallet(process.env.KEEPER_KEY, ethers.provider) : (await ethers.getSigners())[0];
  if (!signer) throw new Error("Set KEEPER_KEY or DEPLOYER_KEY.");
  const factory = await ethers.getContractAt("ElquiFactory", dep.contracts.ElquiFactory, signer);
  const basketFactory = dep.contracts.BasketFactory
    ? await ethers.getContractAt("BasketFactory", dep.contracts.BasketFactory, signer)
    : null;
  VAULT_IFACE = (await ethers.getContractFactory("MirrorVault")).interface;

  log(`keeper ${signer.address} on ${mainnet ? "mainnet" : "testnet"}, factory ${dep.contracts.ElquiFactory}${basketFactory ? `, baskets ${dep.contracts.BasketFactory}` : ""}${DRY ? ", DRY RUN" : ""}`);
  const all = async (f) => Promise.all(Array.from({ length: Number(await f.vaultCount()) }, (_, i) => f.allVaults(i)));

  const backoff = new Map(); // "vault:asset" -> { until, misses }
  const pending = new Map(); // "vault:asset" -> szi before the order we sent
  const closingSince = new Map(); // vault -> when a closing vault was first seen holding positions

  let pause = TICK_MS;
  for (;;) {
    try {
      const gas = await ethers.provider.getBalance(signer.address);
      if (gas < ethers.parseEther("0.01")) log(`warning: keeper has only ${ethers.formatEther(gas)} HYPE for gas`);

      const [meta, ctxs] = await info({ type: "metaAndAssetCtxs" });
      const index = new Map(meta.universe.map((u, i) => [u.name, i]));
      const gap = new Map(meta.universe.map((u, i) => [u.name, Number(ctxs[i].markPx) / Number(ctxs[i].oraclePx) - 1]));

      const basketSet = new Set(basketFactory ? (await all(basketFactory)).map((a) => a.toLowerCase()) : []);
      const list = process.env.VAULTS
        ? process.env.VAULTS.split(",").map((a) => a.trim())
        : [...(await all(factory)), ...basketSet];

      for (const va of list) {
        const basket = basketSet.has(va.toLowerCase());
        const v = await ethers.getContractAt(basket ? "BasketVault" : "MirrorVault", va, signer);
        if (!(await v.open())) continue;
        const dead = await v.dead();
        // A dead vault that has already shared out what came back needs nothing more.
        if (dead && (await v.deathFinished())) continue;
        const sym = `${await v.symbol()} (${va.slice(0, 6)}…${va.slice(-4)})`; // two tokens can share a symbol
        const now = BigInt((await ethers.provider.getBlock("latest")).timestamp);

        // 1. settle
        const e = await v.epochs(await v.epoch());
        if (!dead && (e.deposits > 0n || e.redeemShares > 0n) && now >= (await v.settleAfter())) {
          await tryCall(`${sym} settle`, v.settle);
        }
        // 2. move $1 or more stranded on the Core spot account back to perp (a wind-down can't finish
        //    while it is there)
        await tryCall(`${sym} sweepSpot`, v.sweepSpot);
        const winding = await v.winding();
        const closing = winding || dead;

        // 3. rebalance every market the trader (or any of a basket's traders) or the vault holds. This
        //    comes before bringing USDC home: a transfer makes the vault refuse orders for a while, and
        //    taking the margin first would leave the same positions on less money.
        const traders = basket ? [...(await v.members())[0]] : [await v.trader()];
        const books = await Promise.all([va, ...traders].map(positions));
        const mine = books[0];
        for (const coin of new Set(books.flatMap((b) => [...b.keys()]))) {
          const asset = index.get(coin);
          if (asset === undefined) continue;
          const key = `${va}:${asset}`;
          const szi = mine.get(coin) || 0;

          // Did our last order in this market change the position?
          if (pending.has(key)) {
            const before = pending.get(key);
            pending.delete(key);
            if (szi === before) {
              const b = backoff.get(key) || { misses: 0 };
              b.misses += 1;
              b.until = Date.now() + Math.min(30 * 60_000, 60_000 * 2 ** (b.misses - 1));
              backoff.set(key, b);
              log(`  ${sym} ${coin}: last order didn't fill (HyperCore may have rejected its price); retrying after ${Math.round((b.until - Date.now()) / 60_000)} min`);
            } else {
              backoff.delete(key);
            }
          }
          if ((backoff.get(key)?.until || 0) > Date.now()) continue;
          if (Math.abs(gap.get(coin)) > MAX_GAP) {
            log(`  ${sym} ${coin}: mark is ${(gap.get(coin) * 100).toFixed(2)}% from the oracle, waiting`);
            continue;
          }
          const rc = await tryCall(`${sym} rebalance ${coin}`, v.rebalance, asset);
          if (rc) pending.set(key, szi);
        }

        // 4. bring USDC home: what redemptions are owed, or everything while winding down or dead. A vault
        //    that is closing first gets its positions closed, unless one stays open for HOLD_PULL_MS.
        const held = closing && mine.size > 0;
        if (!held) closingSince.delete(va);
        else if (!closingSince.has(va)) closingSince.set(va, Date.now());
        const wait = held && Date.now() - closingSince.get(va) < HOLD_PULL_MS;
        if (!wait && (closing || (await v.unfunded()) > 0n)) {
          const hype = await seedLeft(va);
          if (hype < MIN_SEED) log(`  warning: ${sym} has ${hype} HYPE left on HyperCore to pay for transfers home; anyone can top it up with seed()`);
          await tryCall(`${sym} pullFromCore`, v.pullFromCore);
        }
        // 5. finish a wind-down, or share out what a dead vault brought back
        if (winding) await tryCall(`${sym} finishWindDown`, v.finishWindDown);
        if (dead) await tryCall(`${sym} finishDeath`, v.finishDeath);
      }
      pause = TICK_MS;
    } catch (e) {
      // A rate-limited RPC stays limited while we keep asking, so wait longer each time.
      pause = /rate limit/i.test(e.message) ? Math.min(pause * 2, 10 * 60_000) : TICK_MS;
      log(`pass failed: ${e.shortMessage || e.message}; next pass in ${Math.round(pause / 1000)} s`);
    }
    if (ONCE) break;
    await sleep(pause);
  }
}

main().catch((e) => {
  console.error(`keeper stopped: ${e.shortMessage || e.message}`);
  process.exitCode = 1;
});
