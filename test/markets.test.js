// More markets than BTC and ETH: HYPE, SOL and ZEC as they are on mainnet (index, szDecimals, maximum
// leverage and raw mark read from the precompiles on 2026-12-02).
const { expect } = require("chai");
const { time, loadFixture } = require("@nomicfoundation/hardhat-network-helpers");
const { actions, deploy, deployBaskets, usd } = require("./helpers");

const MARKETS = [
  { coin: "BTC", asset: 0, d: 5, lev: 40, mark: 596320n },
  { coin: "ETH", asset: 1, d: 4, lev: 25, mark: 166560n },
  { coin: "SOL", asset: 5, d: 2, lev: 20, mark: 722490n },
  { coin: "HYPE", asset: 159, d: 2, lev: 10, mark: 662251n },
  { coin: "ZEC", asset: 214, d: 2, lev: 10, mark: 7962800n },
];

async function setUp(f) {
  for (const m of MARKETS) {
    await f.hc.info.setAsset(m.asset, m.d, m.lev);
    await f.hc.mark.setMark(m.asset, m.mark);
    await f.factory.connect(f.guardian).setAssetAllowed(m.asset, true);
  }
  await f.factory.connect(f.guardian).setMaxLeverage(5);
}

// Signed size (coin * 10^szDecimals) worth `dollars`.
const sizeFor = (m, dollars) => (usd(dollars) / m.mark);

// HyperCore takes a price of at most five significant figures and 6 - szDecimals decimals, and a size
// in whole lots. Both are sent times 1e8.
function checkOrder(m, v) {
  const [asset, isBuy, px, sz] = v;
  expect(asset).to.equal(BigInt(m.asset));
  expect(px % 10n ** BigInt(8 - (6 - m.d)), `${m.coin} price decimals`).to.equal(0n);
  expect(px.toString().replace(/0+$/, "").length, `${m.coin} significant figures`).to.be.at.most(5);
  expect(sz % 10n ** BigInt(8 - m.d), `${m.coin} lot size`).to.equal(0n);
  const mark = m.mark * 10n ** BigInt(2 + m.d); // times 1e8
  const gap = Number(((px - mark) * 10_000n) / mark);
  if (isBuy) expect(gap).to.be.within(99, 102);
  else expect(gap).to.be.within(-102, -99);
}

describe("More markets", () => {
  it("sizes and prices orders HyperCore accepts in every market, both ways", async () => {
    const f = await loadFixture(deploy);
    await setUp(f);
    const v = await f.vaultFor(1);
    const va = await v.getAddress();
    await f.openVault(v);
    await f.hc.margin.setAccountValue(va, usd(100));
    for (const side of [1n, -1n]) {
      for (const m of MARKETS) {
        await f.hc.pos.setPosition(f.trader, m.asset, side * sizeFor(m, 1200)); // 1.2 times the trader's $1000
        const [target] = await v.targetSize(m.asset);
        const [o] = await actions(await v.rebalance(m.asset));
        checkOrder(m, o.v);
        expect(o.v[1]).to.equal(side > 0n);
        expect(o.v[3]).to.equal((target < 0n ? -target : target) * 10n ** BigInt(8 - m.d));
        const ntl = Number((target < 0n ? -target : target) * m.mark) / 1e6;
        expect(ntl, m.coin).to.be.closeTo(120, Number(m.mark) / 1e6 + 0.01); // within one lot
      }
      await time.increase(16);
    }
  });

  it("prices stay valid across a wide range of marks", async () => {
    const f = await loadFixture(deploy);
    await setUp(f);
    const v = await f.vaultFor(-1);
    await f.openVault(v);
    await f.hc.margin.setAccountValue(await v.getAddress(), usd(5000));
    for (const m of MARKETS) {
      for (const pct of [7n, 33n, 99n, 101n, 178n, 420n, 999n]) {
        const at = { ...m, mark: (m.mark * pct) / 100n };
        await f.hc.mark.setMark(m.asset, at.mark);
        await f.hc.pos.setPosition(f.trader, m.asset, sizeFor(at, 900));
        const [o] = await actions(await v.rebalance(m.asset));
        checkOrder(at, o.v);
        expect(o.v[1]).to.equal(false); // the trader is long, this token is short
        await time.increase(16);
      }
      await f.hc.pos.setPosition(f.trader, m.asset, 0);
    }
  });

  it("the leverage limit is per market, so the total can pass it", async () => {
    const f = await loadFixture(deploy);
    await setUp(f);
    const v = await f.vaultFor(3);
    await f.openVault(v);
    await f.hc.margin.setAccountValue(await v.getAddress(), usd(100));
    let gross = 0;
    for (const m of MARKETS) {
      await f.hc.pos.setPosition(f.trader, m.asset, sizeFor(m, 3000)); // 3 times equity; 9 times at k = 3
      const [target] = await v.targetSize(m.asset);
      const ntl = Number(target * m.mark) / 1e6;
      expect(ntl, m.coin).to.be.at.most(500);
      gross += ntl;
    }
    expect(gross).to.be.within(2490, 2500); // five markets at 5 times each
  });

  it("removing one market closes only that one", async () => {
    const f = await loadFixture(deploy);
    await setUp(f);
    const v = await f.vaultFor(1);
    const va = await v.getAddress();
    await f.openVault(v);
    await f.hc.margin.setAccountValue(va, usd(100));
    for (const m of MARKETS) {
      await f.hc.pos.setPosition(f.trader, m.asset, sizeFor(m, 1000));
      await f.hc.pos.setPosition(va, m.asset, (await v.targetSize(m.asset))[0]);
    }
    const zec = MARKETS[4];
    await f.factory.connect(f.guardian).setAssetAllowed(zec.asset, false);
    for (const m of MARKETS.slice(0, 4)) await expect(v.rebalance(m.asset)).to.be.revertedWithCustomError(v, "NothingToDo");
    const [o] = await actions(await v.rebalance(zec.asset));
    expect(o.v[4]).to.equal(true); // reduce-only
    expect(o.v[1]).to.equal(false);
    checkOrder(zec, o.v);
  });

  it("a basket follows every market the list allows, as soon as it is allowed", async () => {
    const f = await loadFixture(deployBaskets);
    await setUp(f);
    const v = await f.basket([f.a, f.b], [5000, 5000]);
    await f.openVault(v);
    await f.hc.margin.setAccountValue(await v.getAddress(), usd(100));
    const hype = MARKETS[3];
    await f.hc.pos.setPosition(f.a, hype.asset, sizeFor(hype, 1500)); // 1.5 times a's $1000
    await f.hc.pos.setPosition(f.b, hype.asset, -sizeFor(hype, 250)); // 0.5 times b's $500, short
    const [target] = await v.targetSize(hype.asset);
    expect(Number(target * hype.mark) / 1e6).to.be.closeTo(50, 0.67); // half of 1.5 less half of 0.5
    const [o] = await actions(await v.rebalance(hype.asset));
    checkOrder(hype, o.v);
    await f.factory.connect(f.guardian).setAssetAllowed(hype.asset, false);
    expect((await v.targetSize(hype.asset))[0]).to.equal(0);
  });
});
