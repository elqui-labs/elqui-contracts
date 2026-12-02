const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time, loadFixture } = require("@nomicfoundation/hardhat-network-helpers");

const { BTC, usd, actions, deploy } = require("./helpers");

// Baskets: a BasketFactory on top of the ElquiFactory, and BasketVaults that hold several traders'
// books at fixed weights. Everything but the target size is MirrorVault's code, tested in vault.test.js.
async function deployBaskets() {
  const base = await deploy();
  const { hc, factory } = base;
  const impl = await (await ethers.getContractFactory("BasketVault")).deploy();
  const baskets = await (await ethers.getContractFactory("BasketFactory")).deploy(await factory.getAddress(), await impl.getAddress());

  // Three more traders on HyperCore, sorted so lists can be passed in order.
  const ws = [base.trader, ...Array.from({ length: 11 }, () => ethers.Wallet.createRandom().address)];
  for (const w of ws) await hc.exists.setExists(w, true);
  const sorted = ws.sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
  const [a, b, c] = sorted;
  await hc.margin.setAccountValue(a, usd(1000));
  await hc.margin.setAccountValue(b, usd(500));
  await hc.margin.setAccountValue(c, usd(2000));

  async function basket(traders, weights, ticker = "DUO") {
    await baskets.create(traders, weights, ticker);
    return ethers.getContractAt("BasketVault", await baskets.allVaults((await baskets.vaultCount()) - 1n));
  }
  return { ...base, bimpl: impl, baskets, sorted, a, b, c, basket };
}

describe("BasketFactory", () => {
  it("creates a basket with its traders and weights fixed, and a readable symbol", async () => {
    const { baskets, a, b, basket } = await loadFixture(deployBaskets);
    const v = await basket([a, b], [6000, 4000], "DUO");
    expect(await v.symbol()).to.equal("$DUO");
    expect(await v.name()).to.equal("ELQUI basket DUO");
    const [traders, weights] = await v.members();
    expect(traders).to.deep.equal([a, b]);
    expect(weights.map(Number)).to.deep.equal([6000, 4000]);
    expect(await v.traderCount()).to.equal(2);
    expect(await baskets.vaultCount()).to.equal(1);
    const key = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["address[]", "uint16[]"], [[a, b], [6000, 4000]]));
    expect(await baskets.basketOf(key)).to.equal(await v.getAddress());
    expect(await baskets.basketFor([a, b], [6000, 4000])).to.equal(await v.getAddress());
    expect(await baskets.basketFor([a, b], [5000, 5000])).to.equal(ethers.ZeroAddress);
    expect(await baskets.tickerFree("DUO")).to.equal(false);
    expect(await baskets.tickerFree("TRIO")).to.equal(true);
  });

  it("creates cheaply enough for a small HyperEVM block, even with ten traders", async () => {
    const { baskets, sorted } = await loadFixture(deployBaskets);
    const ten = sorted.slice(0, 10);
    const rc = await (await baskets.create(ten, Array(10).fill(1000), "TEN")).wait();
    expect(rc.gasUsed).to.be.lessThan(2_000_000n);
  });

  it("rejects short, long, unsorted and repeated lists, bad weights, unknown wallets and taken names", async () => {
    const { baskets, sorted, a, b, c } = await loadFixture(deployBaskets);
    await expect(baskets.create([a], [10000], "ONE")).to.be.revertedWithCustomError(baskets, "BadList");
    await expect(baskets.create(sorted.slice(0, 11), Array(11).fill(909), "ELEVEN")).to.be.revertedWithCustomError(baskets, "BadList");
    await expect(baskets.create([b, a], [5000, 5000], "BA")).to.be.revertedWithCustomError(baskets, "BadList");
    await expect(baskets.create([a, a], [5000, 5000], "AA")).to.be.revertedWithCustomError(baskets, "BadList");
    await expect(baskets.create([a, b], [5000], "AB")).to.be.revertedWithCustomError(baskets, "BadList");
    await expect(baskets.create([a, b], [5000, 4000], "AB")).to.be.revertedWithCustomError(baskets, "BadWeights");
    await expect(baskets.create([a, b, c], [9950, 50, 0], "AB")).to.be.revertedWithCustomError(baskets, "BadWeights");
    await expect(baskets.create([a, b], [5000, 5000], "ab")).to.be.revertedWithCustomError(baskets, "BadTicker");
    const nobody = "0x" + "f".repeat(40);
    await expect(baskets.create([a, nobody], [5000, 5000], "AB")).to.be.revertedWithCustomError(baskets, "UnknownTrader");

    await baskets.create([a, b], [5000, 5000], "AB");
    await expect(baskets.create([a, b], [5000, 5000], "AB2")).to.be.revertedWithCustomError(baskets, "Exists");
    await expect(baskets.create([a, c], [5000, 5000], "AB")).to.be.revertedWithCustomError(baskets, "BadTicker");
    await baskets.create([a, b], [4000, 6000], "AB3"); // other weights are another basket
  });

  it("can't be re-initialized, as a clone or as the implementation", async () => {
    const { bimpl, usdc, wallet, a, b, basket } = await loadFixture(deployBaskets);
    const v = await basket([a, b], [5000, 5000]);
    const args = ["X", "X", await usdc.getAddress(), await wallet.getAddress(), [a, b], [5000, 5000], 1];
    await expect(v.initialize(...args)).to.be.revertedWithCustomError(v, "InvalidInitialization");
    await expect(bimpl.initialize(...args)).to.be.revertedWithCustomError(bimpl, "InvalidInitialization");
  });

  it("takes every setting from the ElquiFactory, so the same guardian governs baskets", async () => {
    const { guardian, stranger, factory, baskets, a, b, basket } = await loadFixture(deployBaskets);
    const v = await basket([a, b], [5000, 5000]);
    const va = await v.getAddress();
    expect(await baskets.guardian()).to.equal(guardian.address);
    expect(await v.seedTarget()).to.equal(await factory.seedTarget());
    expect(await baskets.depositCap(va)).to.equal(await factory.defaultDepositCap());
    await factory.setDepositCap(va, usd(50));
    expect(await baskets.depositCap(va)).to.equal(usd(50));
    await factory.setExitFee(30);
    expect(await baskets.exitFeeBps()).to.equal(30);
    expect(await baskets.assetAllowed(BTC)).to.equal(true);
    await expect(v.connect(stranger).setPaused(true)).to.be.revertedWithCustomError(v, "OnlyGuardian");
    await v.connect(guardian).setPaused(true);
    expect(await v.paused()).to.equal(true);
  });
});

describe("BasketVault mirroring", () => {
  async function funded(weights, traders) {
    const f = await loadFixture(deployBaskets);
    const v = await f.basket(traders ? traders(f) : [f.a, f.b], weights);
    const va = await v.getAddress();
    await f.openVault(v);
    await f.fund(f.alice, usd(100));
    await f.usdc.connect(f.alice).approve(va, usd(100));
    await v.connect(f.alice).deposit(usd(100));
    await v.settle();
    await v.connect(f.alice).claimShares(0);
    await f.hc.margin.setAccountValue(va, usd(100)); // the deposit landed on Core
    await time.increase(11);
    return { ...f, v, va };
  }

  it("targets the weighted sum of each trader's exposure per dollar", async () => {
    const { v, hc, a, b } = await funded([6000, 4000]);
    // a: $1000, long 0.01 BTC. b: $500, short 0.01 BTC. Vault: $100, 60% in a, 40% in b.
    await hc.pos.setPosition(a, BTC, 1000);
    await hc.pos.setPosition(b, BTC, -1000);
    // 0.01 * 60/1000 - 0.01 * 40/500 = 0.0006 - 0.0008 = -0.0002 BTC
    expect((await v.targetSize(BTC)).target).to.equal(-20);
    await hc.pos.setPosition(b, BTC, 0);
    expect((await v.targetSize(BTC)).target).to.equal(60);
  });

  it("leaves out a trader whose account is worth nothing", async () => {
    const { v, hc, a, b } = await funded([5000, 5000]);
    await hc.pos.setPosition(a, BTC, 1000);
    await hc.pos.setPosition(b, BTC, 1000);
    await hc.margin.setAccountValue(b, 0);
    expect((await v.targetSize(BTC)).target).to.equal(50); // only a's half: 0.01 * 50/1000
  });

  it("caps the sum at the factory's leverage limit", async () => {
    const { v, hc, factory, a, b } = await funded([5000, 5000]);
    await factory.setMaxLeverage(1);
    await hc.pos.setPosition(a, BTC, 100000); // 1 BTC on $1000: 60x
    await hc.pos.setPosition(b, BTC, 100000);
    // $100 at 1x is 166 units of 0.00001 BTC at $60,000.
    expect((await v.targetSize(BTC)).target).to.equal(166);
  });

  it("targets nothing in a market the factory doesn't allow", async () => {
    const { v, hc, factory, a, b } = await funded([5000, 5000]);
    await hc.pos.setPosition(a, BTC, 1000);
    await hc.pos.setPosition(b, BTC, 1000);
    await factory.setAssetAllowed(BTC, false);
    expect((await v.targetSize(BTC)).target).to.equal(0);
  });

  it("sends one IOC order toward the target, from anyone", async () => {
    const { v, hc, stranger, a, b } = await funded([5000, 5000]);
    // Big enough to clear HyperCore's $10 minimum: 0.02 BTC each on $1000 -> 0.002 BTC ($120).
    await hc.pos.setPosition(a, BTC, 2000);
    await hc.pos.setPosition(b, BTC, 1000);
    // 0.02 * 50/1000 + 0.01 * 50/500 = 0.001 + 0.001 = 0.002 BTC
    expect((await v.targetSize(BTC)).target).to.equal(200);
    const acts = await actions(await v.connect(stranger).rebalance(BTC));
    expect(acts).to.have.length(1);
    expect(acts[0].id).to.equal(1);
    expect(acts[0].v[0]).to.equal(BTC);
    expect(acts[0].v[1]).to.equal(true); // buy
    expect(acts[0].v[3]).to.equal(200n * 1000n); // 0.002 BTC in 1e-8 units
  });

  it("redeems at its value less the exit fee, like any token", async () => {
    const { v, va, hc, usdc, factory, alice } = await funded([5000, 5000]);
    await factory.setExitFee(30);
    await hc.margin.setAccountValue(va, usd(120)); // made 20%
    await v.connect(alice).requestRedeem(ethers.parseEther("50"));
    await v.settle();
    expect((await v.epochs(1)).usdcOut).to.equal(usd(59.82)); // 50 shares at 1.2, less 0.3%
    await usdc.mint(va, usd(59.82));
    await hc.margin.setAccountValue(va, usd(60.18));
    await v.connect(alice).claimUsdc(1);
    expect(await usdc.balanceOf(alice.address)).to.equal(usd(59.82));
  });
});
