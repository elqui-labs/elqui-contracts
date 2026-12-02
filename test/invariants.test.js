// Invariant fuzzing: random sequences of deposits, redemptions, settles, claims, gains and losses,
// donations and dust, against a small model of HyperCore. After every step the vault's books are
// checked; at the end every holder leaves and everyone must be paid.
//
//   npx hardhat test test/invariants.test.js
//   FUZZ_RUNS=200 FUZZ_STEPS=120 npx hardhat test test/invariants.test.js
//   FUZZ_SEED=1234 ...   replays one failing run
//   FUZZ_BASE=5000 ...   starts the seeds at 5000 instead of 1000, to try runs not tried before
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time, loadFixture } = require("@nomicfoundation/hardhat-network-helpers");
const { BTC, usd, actions, deploy, deployBaskets } = require("./helpers");

const RUNS = Number(process.env.FUZZ_RUNS || 12);
const STEPS = Number(process.env.FUZZ_STEPS || 60);
const DUST = 1_000_000n; // $1
const ONE_SHARE = 10n ** 18n;
const leftOnCore = []; // dust a finished vault left on HyperCore, for the summary

// Small deterministic PRNG, so a failing seed can be replayed.
function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)), pick: (xs) => xs[Math.floor(next() * xs.length)] };
}

// Reverts the vault is allowed to give. Anything else (an arithmetic panic, a USDC transfer it
// can't cover) is a bug.
const EXPECTED = ["NothingToDo", "Settling", "Cooldown", "NotFundedYet", "NotSettled", "NotEmptyYet", "Winding", "IsDead",
  "IsPaused", "TooSmall", "CapReached", "NotOpen"];

async function tryCall(fn) {
  try {
    const tx = await fn();
    return await tx.wait();
  } catch (e) {
    const name = e.revert?.name || e.errorName || "";
    const msg = e.message || "";
    if (EXPECTED.includes(name) || EXPECTED.some((x) => msg.includes(`'${x}'`) || msg.includes(`${x}()`))) return null;
    throw e;
  }
}

// kind: "token" fuzzes a MirrorVault, "basket" a BasketVault holding 2 to 10 traders. Everything below
// applies to both.
async function run(seed, kind) {
  const R = rng(seed);
  const f = await loadFixture(kind === "basket" ? deployBaskets : deploy);
  const { hc, usdc, wallet, alice, bob, stranger: mallory } = f;
  const carol = (await ethers.getSigners())[4];
  const users = [alice, bob, carol, mallory];
  let v;
  if (kind === "basket") {
    const n = R.int(2, 10);
    const weights = Array(n).fill(100);
    for (let left = 10_000 - 100 * n; left > 0;) {
      const add = Math.min(left, R.int(1, 2000));
      weights[R.int(0, n - 1)] += add;
      left -= add;
    }
    v = await f.basket(f.sorted.slice(0, n), weights);
  } else {
    v = await f.vaultFor(R.pick([1, 2, -1, 3]));
  }
  const va = await v.getAddress();
  await f.openVault(v);
  for (const u of users) {
    await f.fund(u, usd(100_000));
    await usdc.connect(u).approve(va, ethers.MaxUint256);
  }

  // The model of the vault's HyperCore account.
  const core = { av: 0n, spot: 0n /* 1e8 */, pos: false, pending: [] };
  let walletSeen = 0n;
  const withdrawable = () => (core.av <= 0n ? 0n : core.pos ? (core.av * 7n) / 10n : core.av);
  async function sync() {
    await hc.margin.setAccountValue(va, core.av);
    await hc.margin.setNtlPos(va, core.pos ? 60_000_000n : 0n);
    await hc.wd.setWithdrawable(va, withdrawable());
    await hc.spot.setSpot(va, core.spot);
    await hc.pos.setPosition(va, BTC, core.pos ? 100 : 0);
  }
  // Record what a transaction asked HyperCore to do; it lands on the next deliver().
  async function record(rc) {
    if (!rc) return;
    const inWallet = await usdc.balanceOf(await wallet.getAddress());
    if (inWallet > walletSeen) core.pending.push({ kind: "in", amount: inWallet - walletSeen });
    walletSeen = inWallet;
    for (const a of await actions({ wait: async () => rc })) {
      if (a.id === 7 && a.v[1] === true) core.pending.push({ kind: "sweep", amount: BigInt(a.v[0]) });
      if (a.id === 13) core.pending.push({ kind: "out", amount: BigInt(a.v[5]) / 100n });
      if (a.id === 1 && a.v[4] === true) core.pending.push({ kind: "close" });
    }
  }
  const outsideIn = { users: 0n, gifts: 0n, pnl: 0n };
  let paidOut = 0n;
  async function deliver() {
    for (const p of core.pending) {
      if (p.kind === "in") core.av += p.amount;
      // Like HyperCore, a transfer the account can't cover when it runs is dropped.
      if (p.kind === "sweep" && p.amount * 100n <= core.spot) { core.spot -= p.amount * 100n; core.av += p.amount; }
      if (p.kind === "out" && p.amount <= withdrawable()) { core.av -= p.amount; await usdc.mint(va, p.amount); }
      if (p.kind === "close") core.pos = false;
    }
    core.pending = [];
    await sync();
  }

  // What we asked for, to check claims against.
  const asked = []; // { epoch, user, kind: "dep"|"red" }, one per user, epoch and kind
  const ask = (epoch, user, kind) => {
    if (!asked.some((a) => a.epoch === epoch && a.user === user && a.kind === kind)) asked.push({ epoch, user, kind });
  };
  const claimed = new Set();
  const usdcOf = async (u) => usdc.balanceOf(u.address);

  const trace = [];
  async function act(user, label, fn) {
    const before = await usdcOf(user);
    const rc = await tryCall(fn);
    trace.push(`${label}${rc ? "" : " (refused)"}`);
    await record(rc);
    const after = await usdcOf(user);
    if (after > before) paidOut += after - before;
    if (before > after) outsideIn.users += before - after;
    return rc;
  }

  async function settle() {
    const e = await v.epoch();
    const ep = await v.epochs(e);
    const supply = await v.totalSupply();
    const rc = await act(alice, "settle", () => v.settle());
    if (!rc) return;
    const ev = rc.logs.map((l) => { try { return v.interface.parseLog(l); } catch { return null; } }).find((x) => x?.name === "Settled").args;
    if (await v.dead()) return;
    const nav = BigInt(ev.nav);
    const S = supply;
    const D = ep.deposits;
    const Rs = ep.redeemShares;
    const out = BigInt(ev.usdcOut);
    const minted = BigInt(ev.sharesOut);
    // Redeemers never get more than their shares were worth at the settle.
    if (S > 0n) expect(out * S <= Rs * nav, `seed ${seed}: redeemers overpaid`).to.equal(true);
    // Depositors get shares worth what they paid, less at most $1.
    const S2 = S - Rs + minted;
    const V2 = nav - out + D;
    if (D > 0n && S2 > 0n) {
      const got = (minted * V2) / S2;
      expect(minted * V2 + DUST * S2 >= D * S2, `seed ${seed}: depositors short-changed: paid ${D}, shares worth ${got}; nav ${nav}, supply ${S}, redeemed ${Rs}, minted ${minted}, owed ${out}; last: ${trace.slice(-10).join(", ")}`).to.equal(true);
    }
    // The holders who stay lose at most $1 to rounding (they gain the exit fee).
    if (S - Rs > 0n && S > 0n && D > 0n) {
      expect((S - Rs) * V2 * S + DUST * S2 * S >= (S - Rs) * nav * S2, `seed ${seed}: holders who stayed diluted`).to.equal(true);
    }
  }

  async function invariants(where) {
    const bal = await usdc.balanceOf(va);
    const open = await v.openDeposits();
    const owed = await v.totalOwed();
    const refunds = await v.refundsOwed();
    const tag = `seed ${seed}, ${where}`;
    expect(bal >= open, `${tag}: queued deposits not held`).to.equal(true);
    expect(bal - open >= refunds, `${tag}: returned deposits not held`).to.equal(true);
    expect(owed >= refunds, `${tag}: refunds exceed what is owed`).to.equal(true);
    // Every unclaimed claim, priced the way the vault prices it, adds up to what it says it owes,
    // give or take a wei per claim.
    let sum = 0n;
    for (const a of asked) {
      const key = `${a.epoch}:${a.user.address}:${a.kind}`;
      if (claimed.has(key)) continue;
      const e = await v.epochs(a.epoch);
      if (!e.settled) continue;
      if (a.kind === "dep" && e.refund) { sum += await v.depositOf(a.epoch, a.user.address); }
      if (a.kind === "red" && !e.refund) {
        const sh = await v.redeemOf(a.epoch, a.user.address);
        if (sh > 0n) sum += (sh * e.usdcOut) / e.redeemShares;
      }
    }
    expect(sum <= owed, `${tag}: claims ${sum} exceed totalOwed ${owed}`).to.equal(true);
    // Each claim rounds down, so up to a wei per claim ever made stays in totalOwed for good.
    expect(owed - sum <= BigInt(asked.length) + 1n, `${tag}: totalOwed ${owed} has ${owed - sum} nobody can claim`).to.equal(true);
    // Nothing is created or lost: what came in is what went out plus what is still held.
    // A deposit on its way has left this contract but isn't in the account value yet. A pull on its
    // way is still in the account value, so it isn't counted twice.
    const inflight = core.pending.reduce((s, p) => s + (p.kind === "in" ? p.amount : 0n), 0n);
    const held = bal + core.av + core.spot / 100n + inflight;
    expect(held + paidOut, `${tag}: books don't balance; ${JSON.stringify({ bal, core, inflight, paidOut, outsideIn }, (k, x) => (typeof x === "bigint" ? x.toString() : x))}; last: ${trace.slice(-8).join(", ")}`).to.equal(outsideIn.users + outsideIn.gifts + outsideIn.pnl);
  }

  // Claim everything that can be claimed.
  async function claimAll() {
    for (const a of asked) {
      const key = `${a.epoch}:${a.user.address}:${a.kind}`;
      if (claimed.has(key)) continue;
      const rc = await act(a.user, "claim", () => (a.kind === "dep" ? v.connect(a.user).claimShares(a.epoch) : v.connect(a.user).claimUsdc(a.epoch)));
      if (rc) claimed.add(key);
    }
  }

  for (let step = 0; step < STEPS; step++) {
    const u = R.pick(users);
    const roll = R.next();
    const state = (await v.dead()) ? "dead" : (await v.winding()) ? "winding" : "live";
    if (roll < 0.18) {
      const amt = usd(R.int(10, 400));
      const e = await v.epoch();
      if (await act(u, "deposit", () => v.connect(u).deposit(amt))) ask(e, u, "dep");
    } else if (roll < 0.32) {
      const bal = await v.balanceOf(u.address);
      if (bal > 0n) {
        const sh = R.pick([bal, bal - 1n, bal / 2n, (bal * BigInt(R.int(1, 99))) / 100n, bal - ONE_SHARE / 2n]);
        const e = await v.epoch();
        if (sh > 0n && sh <= bal && (await act(u, "redeem", () => v.connect(u).requestRedeem(sh)))) ask(e, u, "red");
      }
    } else if (roll < 0.44) {
      await settle();
    } else if (roll < 0.52) {
      await claimAll();
    } else if (roll < 0.62) {
      await deliver();
      await time.increase(R.pick([11, 11, 61]));
    } else if (roll < 0.70) {
      await act(u, "pull", () => v.connect(u).pullFromCore());
    } else if (roll < 0.78) {
      // The market moves. Rarely, far enough to wipe the vault out.
      if (core.av !== 0n) {
        const pct = R.next() < 0.2 ? -R.int(100, 150) : R.int(-40, 30);
        const d = (core.av * BigInt(pct)) / 100n;
        core.av += d;
        outsideIn.pnl += d;
        await sync();
      }
    } else if (roll < 0.82) {
      if (state === "live" && core.av > 0n && !core.pos) { core.pos = true; await sync(); }
      else if (core.pos && state === "live") { core.pos = false; await sync(); }
    } else if (roll < 0.86) {
      // Mallory donates to the vault, or drops dust on its Core spot account and sweeps it.
      if (R.next() < 0.5) {
        const g = usd(R.int(1, 300));
        await usdc.connect(mallory).transfer(va, g);
        outsideIn.users += 0n;
        outsideIn.gifts += g;
        paidOut -= 0n;
      } else {
        const dust = BigInt(R.int(1, 150_000_000));
        core.spot += dust;
        outsideIn.gifts += dust / 100n;
        // Dust below a USDC micro-unit can't be counted; keep the model in whole units.
        core.spot -= dust % 100n;
        await sync();
        await act(mallory, "sweep", () => v.connect(mallory).sweepSpot());
      }
    } else if (roll < 0.92) {
      if (state !== "live" && core.pos) await act(u, "close", () => v.connect(u).rebalance(BTC));
    } else if (roll < 0.96) {
      if (state === "winding") await act(u, "finishWindDown", () => v.connect(u).finishWindDown());
      if (state === "dead") await act(u, "finishDeath", () => v.connect(u).finishDeath());
    } else {
      await time.increase(R.int(1, 30));
    }
    await invariants(`step ${step}`);
  }

  // Everyone leaves. The vault must be able to pay everyone back and end empty.
  for (let i = 0; i < 40; i++) {
    await deliver();
    await time.increase(61);
    await claimAll();
    const dead = await v.dead();
    const winding = await v.winding();
    if (!dead && !winding) {
      for (const u of users) {
        const bal = await v.balanceOf(u.address);
        const e = await v.epoch();
        if (bal > 0n && (await act(u, "redeem", () => v.connect(u).requestRedeem(bal)))) ask(e, u, "red");
      }
      const e = await v.epochs(await v.epoch());
      if (e.deposits > 0n || e.redeemShares > 0n) await settle();
    }
    if (core.pos) await act(alice, "close", () => v.rebalance(BTC));
    await deliver();
    await time.increase(11);
    await act(alice, "sweep", () => v.sweepSpot()); // $1 or more stranded on spot
    await deliver();
    await time.increase(11);
    await act(alice, "pull", () => v.pullFromCore());
    await deliver();
    await time.increase(61);
    if (await v.winding()) await act(alice, "finishWindDown", () => v.finishWindDown());
    if ((await v.dead()) && !(await v.deathFinished())) await act(alice, "finishDeath", () => v.finishDeath());
    await claimAll();
    await invariants(`exit ${i}`);
    const done = asked.every((a) => claimed.has(`${a.epoch}:${a.user.address}:${a.kind}`));
    const shares = (await Promise.all(users.map((u) => v.balanceOf(u.address)))).reduce((s, x) => s + x, 0n);
    if (done && (shares === 0n || (await v.dead())) && (await v.openDeposits()) === 0n) {
      expect(await v.totalOwed(), `seed ${seed}: still owes after everyone claimed`).to.be.lte(BigInt(asked.length));
      // A live vault ends empty: rounding on this contract, and under $1 on HyperCore, which a
      // wind-down treats as empty so dust can't hold it up. The next depositor gets that dust.
      // A dead vault keeps whatever came back beyond what was owed.
      const evm = await usdc.balanceOf(va);
      const onCore = core.av + core.spot / 100n;
      if (!(await v.dead())) {
        expect(evm, `seed ${seed}: ${evm} left on the contract of an empty vault`).to.be.lte(BigInt(asked.length) + 1n);
        expect(onCore, `seed ${seed}: ${onCore} left on HyperCore`).to.be.lt(DUST);
      }
      if (onCore > 0n) leftOnCore.push(onCore);
      return { steps: STEPS, dead: await v.dead(), claims: asked.length };
    }
  }
  const open = [];
  for (const a of asked) {
    if (claimed.has(`${a.epoch}:${a.user.address}:${a.kind}`)) continue;
    const e = await v.epochs(a.epoch);
    open.push(`${a.kind} epoch ${a.epoch} settled ${e.settled} refund ${e.refund} usdcOut ${e.usdcOut}`);
  }
  const st = { dead: await v.dead(), winding: await v.winding(), ratio: await v.deadPayRatio(), supply: await v.totalSupply(), owed: await v.totalOwed(),
    refunds: await v.refundsOwed(), open: await v.openDeposits(), bal: await usdc.balanceOf(va), unfunded: await v.unfunded(), core, epoch: await v.epoch() };
  const dump = JSON.stringify(st, (k, x) => (typeof x === "bigint" ? x.toString() : x));
  throw new Error([`seed ${seed}: the vault never let everyone out`, dump, ...open].join("\n"));
}

describe("Invariant fuzzing", function () {
  this.timeout(0);
  const seeds = process.env.FUZZ_SEED ? [Number(process.env.FUZZ_SEED)] : Array.from({ length: RUNS }, (_, i) => Number(process.env.FUZZ_BASE || 1000) + i);
  for (const kind of ["token", "basket"]) {
    it(`${kind}: keeps its books and lets everyone out (${seeds.length} runs of ${STEPS} steps)`, async () => {
      leftOnCore.length = 0;
      let dead = 0;
      let claims = 0;
      for (const s of seeds) {
        const r = await run(s, kind);
        if (r.dead) dead++;
        claims += r.claims;
      }
      console.log(`      ${seeds.length} runs, ${claims} claims, ${dead} ended with the vault dead`);
      if (leftOnCore.length) console.log(`      ${leftOnCore.length} left dust on HyperCore, at most ${Number(leftOnCore.reduce((m, x) => (x > m ? x : m), 0n)) / 1e6} USDC`);
    });
  }

  // The basket's own arithmetic: random traders, weights, books and vault values against the same sum
  // done here in exact integers. Wiped-out traders, huge positions and a tiny leverage limit included.
  it(`basket: targetSize is the weighted sum, inside the leverage limit (${seeds.length * 20} random books)`, async () => {
    for (const s of seeds) {
      const R = rng(s);
      const f = await loadFixture(deployBaskets);
      const n = R.int(2, 10);
      const weights = Array(n).fill(100);
      weights[R.int(0, n - 1)] += 10_000 - 100 * n;
      const traders = f.sorted.slice(0, n);
      const v = await f.basket(traders, weights);
      const va = await v.getAddress();
      await f.openVault(v);
      for (let i = 0; i < 20; i++) {
        const lev = R.int(1, 20);
        await f.factory.setMaxLeverage(lev);
        const mark = R.int(1, 2_000_000);
        await f.hc.mark.setMark(BTC, mark);
        const eq = R.next() < 0.1 ? 0n : BigInt(R.int(1, 1_000_000)) * BigInt(R.pick([1, 1000, 1_000_000]));
        await f.hc.margin.setAccountValue(va, eq);
        let sum = 0n;
        for (const [j, t] of traders.entries()) {
          const av = R.next() < 0.15 ? -BigInt(R.int(0, 1_000_000)) : BigInt(R.int(1, 1_000_000)) * BigInt(R.pick([1, 1000, 1_000_000]));
          const szi = R.next() < 0.2 ? 0n : BigInt(R.int(-1_000_000, 1_000_000)) * BigInt(R.pick([1, 1000, 1_000_000_000_000]));
          await f.hc.margin.setAccountValue(t, av);
          await f.hc.pos.setPosition(t, BTC, szi);
          if (av > 0n) sum += (szi * BigInt(weights[j]) * eq) / (av * 10_000n); // BigInt and Solidity both round toward zero
        }
        const cap = (eq * BigInt(lev)) / BigInt(mark); // the market allows 40x, above every limit here
        const want = eq === 0n ? 0n : sum > cap ? cap : sum < -cap ? -cap : sum;
        expect((await v.targetSize(BTC)).target, `seed ${s}, book ${i}`).to.equal(want);
      }
    }
  });
});
