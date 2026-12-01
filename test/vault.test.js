const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const { time, loadFixture } = require("@nomicfoundation/hardhat-network-helpers");

const { at, CORE_WRITER, HYPE_SYSTEM, USDC_SYSTEM, BTC, usd, SPOT_DEX, actions, deploy } = require("./helpers");

describe("ElquiFactory", () => {
  it("creates one vault per trader and level with a readable symbol", async () => {
    const { factory, trader, vaultFor } = await loadFixture(deploy);
    const up = await vaultFor(2);
    const down = await vaultFor(-3);
    expect(await up.symbol()).to.equal("$KESTREL+2");
    expect(await down.symbol()).to.equal("$KESTREL-3");
    expect(await up.k()).to.equal(2);
    expect(await up.trader()).to.equal(trader);
    expect(await factory.vaultCount()).to.equal(2);
  });

  it("creates tokens cheaply enough for a small HyperEVM block, and they can't be re-initialized", async () => {
    const { factory, impl, trader, usdc, wallet } = await loadFixture(deploy);
    const rc = await (await factory.create(trader, 1, "KESTREL")).wait();
    expect(rc.gasUsed).to.be.lessThan(2_000_000n);
    const v = await ethers.getContractAt("MirrorVault", await factory.vaultOf(trader, 1));
    const args = ["X", "X", await usdc.getAddress(), await wallet.getAddress(), trader, 1, 1];
    await expect(v.initialize(...args)).to.be.revertedWithCustomError(v, "InvalidInitialization");
    await expect(impl.initialize(...args)).to.be.revertedWithCustomError(impl, "InvalidInitialization");
  });

  it("rejects bad levels, duplicates, bad tickers and wallets that don't exist on HyperCore", async () => {
    const { factory, trader } = await loadFixture(deploy);
    await expect(factory.create(trader, 0, "AB")).to.be.revertedWithCustomError(factory, "BadLevel");
    await expect(factory.create(trader, 4, "AB")).to.be.revertedWithCustomError(factory, "BadLevel");
    await expect(factory.create(trader, -4, "AB")).to.be.revertedWithCustomError(factory, "BadLevel");
    await expect(factory.create(trader, 1, "ab")).to.be.revertedWithCustomError(factory, "BadTicker");
    await expect(factory.create(trader, 1, "A")).to.be.revertedWithCustomError(factory, "BadTicker");
    await expect(factory.create(trader, 1, "ABCDEFGHI")).to.be.revertedWithCustomError(factory, "BadTicker");
    await factory.create(trader, 1, "AB");
    await expect(factory.create(trader, 1, "AB")).to.be.revertedWithCustomError(factory, "Exists");
    const nobody = ethers.Wallet.createRandom().address;
    await expect(factory.create(nobody, 1, "AB")).to.be.revertedWithCustomError(factory, "UnknownTrader");
  });
});

describe("MirrorVault seeding", () => {
  it("stays closed until the seed is in, and sends the seed to HyperCore", async () => {
    const { alice, bob, usdc, fund, vaultFor } = await loadFixture(deploy);
    const v = await vaultFor(1);
    await fund(alice, usd(100));
    await usdc.connect(alice).approve(await v.getAddress(), usd(100));
    await expect(v.connect(alice).deposit(usd(100))).to.be.revertedWithCustomError(v, "NotOpen");

    const before = await ethers.provider.getBalance(HYPE_SYSTEM);
    await v.connect(alice).seed({ value: ethers.parseEther("0.4") });
    expect(await v.open()).to.equal(false);
    await expect(v.connect(bob).seed({ value: ethers.parseEther("0.6") })).to.emit(v, "Opened");
    expect(await v.open()).to.equal(true);
    expect(await v.seedOf(alice.address)).to.equal(ethers.parseEther("0.4"));
    expect(await ethers.provider.getBalance(HYPE_SYSTEM)).to.equal(before + ethers.parseEther("1"));
    expect(await ethers.provider.getBalance(await v.getAddress())).to.equal(0);
  });
});

describe("MirrorVault deposits and redemptions", () => {
  it("mints 1:1 in the first epoch and sends the USDC to the perp account", async () => {
    const { alice, usdc, wallet, fund, vaultFor, openVault } = await loadFixture(deploy);
    const v = await vaultFor(1);
    await openVault(v);
    await fund(alice, usd(100));
    await usdc.connect(alice).approve(await v.getAddress(), usd(100));
    await v.connect(alice).deposit(usd(100));
    await expect(v.connect(alice).claimShares(0)).to.be.revertedWithCustomError(v, "NotSettled");

    await v.settle();
    expect(await wallet.lastAmount()).to.equal(usd(100));
    expect(await wallet.lastDex()).to.equal(0); // default perp dex
    expect(await usdc.balanceOf(await v.getAddress())).to.equal(0);
    await v.connect(alice).claimShares(0);
    expect(await v.balanceOf(alice.address)).to.equal(ethers.parseEther("100"));
  });

  it("refuses to price while money is in flight", async () => {
    const { alice, usdc, fund, vaultFor, openVault } = await loadFixture(deploy);
    const v = await vaultFor(1);
    await openVault(v);
    await fund(alice, usd(40));
    await usdc.connect(alice).approve(await v.getAddress(), usd(40));
    await v.connect(alice).deposit(usd(20));
    await v.settle();
    await v.connect(alice).deposit(usd(20));
    await expect(v.settle()).to.be.revertedWithCustomError(v, "Settling");
    await time.increase(11);
    await v.settle();
  });

  it("prices both sides at settle, pays redeemers from deposits first, then from HyperCore", async () => {
    const { alice, bob, hc, usdc, fund, vaultFor, openVault } = await loadFixture(deploy);
    const v = await vaultFor(1);
    const va = await v.getAddress();
    await openVault(v);
    await fund(alice, usd(100));
    await usdc.connect(alice).approve(va, usd(100));
    await v.connect(alice).deposit(usd(100));
    await v.settle();
    await v.connect(alice).claimShares(0);
    await hc.margin.setAccountValue(va, usd(100)); // the deposit landed on Core

    await hc.margin.setAccountValue(va, usd(150)); // the vault made 50%
    expect(await v.nav()).to.equal(usd(150));
    await fund(bob, usd(30));
    await usdc.connect(bob).approve(va, usd(30));
    await v.connect(bob).deposit(usd(30));
    await v.connect(alice).requestRedeem(ethers.parseEther("50"));
    await time.increase(11);
    await v.settle();

    const e = await v.epochs(1);
    expect(e.sharesOut).to.equal(ethers.parseEther("20")); // 30 USDC at 1.5
    expect(e.usdcOut).to.equal(usd(75)); // 50 shares at 1.5
    expect(await v.unfunded()).to.equal(usd(45)); // 30 of the 75 came from Bob's deposit
    await v.connect(bob).claimShares(1);
    expect(await v.balanceOf(bob.address)).to.equal(ethers.parseEther("20"));
    await expect(v.connect(alice).claimUsdc(1)).to.be.revertedWithCustomError(v, "NotFundedYet");

    await hc.wd.setWithdrawable(va, usd(45));
    const acts = await actions(await v.pullFromCore());
    expect(acts.map((a) => a.id)).to.deep.equal([7, 13]);
    expect(acts[0].v[0]).to.equal(usd(45));
    expect(acts[0].v[1]).to.equal(false); // perp -> spot
    expect(acts[1].v[0]).to.equal(USDC_SYSTEM);
    expect(acts[1].v[2]).to.equal(SPOT_DEX);
    expect(acts[1].v[4]).to.equal(0); // token 0 = USDC
    expect(acts[1].v[5]).to.equal(usd(45) * 100n); // Core wei has 8 decimals

    // HyperCore delivers: USDC arrives on HyperEVM and leaves the perp account.
    await usdc.mint(va, usd(45));
    await hc.margin.setAccountValue(va, usd(105));
    await v.connect(alice).claimUsdc(1);
    expect(await usdc.balanceOf(alice.address)).to.equal(usd(75));
    expect(await v.totalOwed()).to.equal(0);
    expect(await v.totalSupply()).to.equal(ethers.parseEther("70"));
    expect(await v.nav()).to.equal(usd(105)); // still 1.5 per share
  });

  it("dies when it owes more than it holds and returns that epoch's deposits", async () => {
    const { alice, bob, hc, usdc, fund, vaultFor, openVault } = await loadFixture(deploy);
    const v = await vaultFor(3);
    const va = await v.getAddress();
    await openVault(v);
    await fund(alice, usd(100));
    await usdc.connect(alice).approve(va, usd(100));
    await v.connect(alice).deposit(usd(100));
    await v.settle();
    await v.connect(alice).claimShares(0);

    await hc.margin.setAccountValue(va, -usd(1)); // liquidated with a loss
    await fund(bob, usd(20));
    await usdc.connect(bob).approve(va, usd(20));
    await v.connect(bob).deposit(usd(20));
    await time.increase(11);
    // USDC could still be on its way from HyperCore: a minute must pass before it is declared dead.
    await expect(v.settle()).to.be.revertedWithCustomError(v, "Settling");
    await time.increase(50);
    await expect(v.settle()).to.emit(v, "Died");
    await v.connect(bob).claimShares(1);
    expect(await usdc.balanceOf(bob.address)).to.equal(usd(20));
    await expect(v.connect(bob).deposit(usd(10))).to.be.revertedWithCustomError(v, "IsDead");
  });
});

describe("MirrorVault full exit", () => {
  // Alice owns the whole vault ($100 on Core) and the vault is long 0.0015 BTC.
  async function allIn(setup) {
    const f = await loadFixture(deploy);
    if (setup) await setup(f);
    const v = await f.vaultFor(1);
    const va = await v.getAddress();
    await f.openVault(v);
    await f.fund(f.alice, usd(100));
    await f.usdc.connect(f.alice).approve(va, usd(100));
    await v.connect(f.alice).deposit(usd(100));
    await v.settle();
    await v.connect(f.alice).claimShares(0);
    await f.hc.margin.setAccountValue(va, usd(100));
    await f.hc.pos.setPosition(f.trader, BTC, 1000);
    await f.hc.pos.setPosition(va, BTC, 150);
    await time.increase(11);
    await v.connect(f.alice).requestRedeem(ethers.parseEther("100"));
    await v.settle();
    return { ...f, v, va };
  }

  // HyperCore closes the position, then sends `back` USDC home and empties the perp account.
  async function closeAndBringHome({ v, va, hc, usdc }, back) {
    const [close] = await actions(await v.rebalance(BTC));
    expect(close.v[4]).to.equal(true); // reduce-only
    expect(close.v[3]).to.equal(150000n); // the whole position, even under the $10 minimum
    await hc.pos.setPosition(va, BTC, 0);
    await hc.margin.setAccountValue(va, back);
    await hc.wd.setWithdrawable(va, back);
    await time.increase(11);
    const pull = await actions(await v.pullFromCore());
    expect(pull[0].v[0]).to.equal(back); // everything withdrawable, not just what was owed
    await usdc.mint(va, back);
    await hc.margin.setAccountValue(va, 0);
    await hc.wd.setWithdrawable(va, 0);
  }

  it("pays the last redeemer what actually came back when closing cost something", async () => {
    const f = await allIn();
    const { v, alice, usdc } = f;
    expect(await v.winding()).to.equal(true);
    expect(await v.totalOwed()).to.equal(usd(100)); // the estimate at settle
    expect((await v.targetSize(BTC))[0]).to.equal(0); // stop mirroring, close everything
    await expect(v.connect(alice).claimUsdc(1)).to.be.revertedWithCustomError(v, "NotFundedYet");

    await closeAndBringHome(f, usd(99.9)); // fees and slippage took $0.10
    await expect(v.finishWindDown()).to.be.revertedWithCustomError(v, "Settling"); // let transfers land
    await time.increase(61);
    await expect(v.finishWindDown()).to.emit(v, "WindDownFinished").withArgs(1, usd(99.9));

    await v.connect(alice).claimUsdc(1);
    expect(await usdc.balanceOf(alice.address)).to.equal(usd(99.9));
    expect(await v.totalOwed()).to.equal(0);
    expect(await v.winding()).to.equal(false);
  });

  it("gives the last redeemer the gain if the price moved their way before the close", async () => {
    const f = await allIn();
    await closeAndBringHome(f, usd(101));
    await time.increase(61);
    await f.v.finishWindDown();
    await f.v.connect(f.alice).claimUsdc(1);
    expect(await f.usdc.balanceOf(f.alice.address)).to.equal(usd(101));
  });

  it("takes no deposits while winding down, won't finish early, and reopens afterwards", async () => {
    const f = await allIn();
    const { v, va, hc, bob, usdc, fund } = f;
    await fund(bob, usd(50));
    await usdc.connect(bob).approve(va, usd(50));
    await expect(v.connect(bob).deposit(usd(50))).to.be.revertedWithCustomError(v, "Winding");
    await time.increase(61);
    await expect(v.finishWindDown()).to.be.revertedWithCustomError(v, "NotEmptyYet"); // $100 still on Core

    await closeAndBringHome(f, usd(100));
    await time.increase(61);
    await v.finishWindDown();
    await v.connect(bob).deposit(usd(50));
    await time.increase(11);
    await v.settle();
    await v.connect(bob).claimShares(2);
    expect(await v.balanceOf(bob.address)).to.equal(ethers.parseEther("50")); // fresh start at 1:1
    expect(await hc.margin.accountValue(va)).to.equal(0);
  });

  it("charges no exit fee in a full exit: the last redeemer gets everything that came back", async () => {
    const f = await allIn(async ({ factory, guardian }) => factory.connect(guardian).setExitFee(100));
    expect(await f.v.totalOwed()).to.equal(usd(99)); // the estimate at settle, fee included
    await closeAndBringHome(f, usd(100));
    await time.increase(61);
    await expect(f.v.finishWindDown()).to.emit(f.v, "WindDownFinished").withArgs(1, usd(100));
    await f.v.connect(f.alice).claimUsdc(1);
    expect(await f.usdc.balanceOf(f.alice.address)).to.equal(usd(100));
  });

  it("still closes the book when the guardian has paused the vault", async () => {
    const f = await allIn();
    await f.v.connect(f.guardian).setPaused(true);
    const [close] = await actions(await f.v.rebalance(BTC));
    expect(close.v[4]).to.equal(true);
  });
});

describe("MirrorVault rebalancing", () => {
  async function funded(k) {
    const f = await loadFixture(deploy);
    const v = await f.vaultFor(k);
    await f.openVault(v);
    await f.hc.margin.setAccountValue(await v.getAddress(), usd(100));
    return { ...f, v, va: await v.getAddress() };
  }

  it("follows the trader at k times its exposure per dollar, as an IOC order in 1e8 units", async () => {
    const { v, hc, trader } = await funded(2);
    await hc.pos.setPosition(trader, BTC, 1000); // 0.01 BTC on $1,000 of equity
    const [target] = await v.targetSize(BTC);
    expect(target).to.equal(200); // 0.01 * 2 * 100 / 1000 = 0.002 BTC

    const [a] = await actions(await v.rebalance(BTC));
    expect(a.id).to.equal(1);
    const [asset, isBuy, limitPx, sz, reduceOnly, tif, cloid] = a.v;
    expect(asset).to.equal(BTC);
    expect(isBuy).to.equal(true);
    expect(limitPx).to.equal(60600n * 10n ** 8n); // mark + 1%, five significant figures
    expect(sz).to.equal(200000n); // 0.002 * 1e8
    expect(reduceOnly).to.equal(false);
    expect(tif).to.equal(3); // IOC
    expect(cloid).to.equal(0);
  });

  it("takes the other side for short tokens", async () => {
    const { v, hc, trader } = await funded(-1);
    await hc.pos.setPosition(trader, BTC, 1000);
    const [a] = await actions(await v.rebalance(BTC));
    expect(a.v[1]).to.equal(false); // sell
    expect(a.v[2]).to.equal(59400n * 10n ** 8n); // mark - 1%
    expect(a.v[3]).to.equal(100000n); // 0.001 BTC
  });

  it("caps exposure at the factory's leverage limit, or the market's if that is lower", async () => {
    const { v, hc, trader, factory, guardian } = await funded(3);
    await hc.pos.setPosition(trader, BTC, 100000); // 1 BTC on $1,000: 60x, times 3
    expect((await v.targetSize(BTC))[0]).to.equal(3333); // $100 * 20x / $60,000 = 0.03333 BTC
    await factory.connect(guardian).setMaxLeverage(5);
    expect((await v.targetSize(BTC))[0]).to.equal(833); // 5x
    await factory.connect(guardian).setMaxLeverage(20);
    await hc.info.setAsset(BTC, 5, 10); // the market allows only 10x
    expect((await v.targetSize(BTC))[0]).to.equal(1666);
  });

  it("closes with a reduce-only order when the trader closes", async () => {
    const { v, va, hc } = await funded(1);
    await hc.pos.setPosition(va, BTC, 150); // vault still long 0.0015 BTC, about $90
    const [a] = await actions(await v.rebalance(BTC));
    expect(a.v[1]).to.equal(false);
    expect(a.v[3]).to.equal(150000n);
    expect(a.v[4]).to.equal(true);
  });

  it("skips orders under HyperCore's minimum and waits between orders in a market", async () => {
    const { v, va, hc, trader } = await funded(1);
    await hc.pos.setPosition(trader, BTC, 10); // target 1 unit = $0.60
    await expect(v.rebalance(BTC)).to.be.revertedWithCustomError(v, "NothingToDo");

    await hc.pos.setPosition(trader, BTC, 1000);
    await v.rebalance(BTC);
    await expect(v.rebalance(BTC)).to.be.revertedWithCustomError(v, "Cooldown");
    await hc.pos.setPosition(va, BTC, 100);
    await time.increase(16);
    await expect(v.rebalance(BTC)).to.be.revertedWithCustomError(v, "NothingToDo"); // already there
  });

  it("leaves equity owed to redeemers out of the target", async () => {
    const { v, va, hc, usdc, alice, fund, trader } = await funded(1);
    await fund(alice, usd(100));
    await usdc.connect(alice).approve(va, usd(100));
    await v.connect(alice).deposit(usd(100));
    await v.settle();
    await v.connect(alice).claimShares(0);
    await v.connect(alice).requestRedeem(ethers.parseEther("50"));
    await time.increase(11);
    await v.settle(); // 50 owed, none on HyperEVM
    expect(await v.unfunded()).to.equal(usd(50));
    await hc.pos.setPosition(trader, BTC, 1000);
    const [target] = await v.targetSize(BTC);
    expect(target).to.equal(50); // sized on $50, not $100
  });
});

describe("MirrorVault guardian", () => {
  it("only the guardian pauses; a pause stops deposits but not redemption requests", async () => {
    const { guardian, alice, stranger, usdc, fund, vaultFor, openVault } = await loadFixture(deploy);
    const v = await vaultFor(1);
    const va = await v.getAddress();
    await openVault(v);
    await fund(alice, usd(100));
    await usdc.connect(alice).approve(va, usd(100));
    await v.connect(alice).deposit(usd(50));
    await v.settle();
    await v.connect(alice).claimShares(0);

    await expect(v.connect(stranger).setPaused(true)).to.be.revertedWithCustomError(v, "OnlyGuardian");
    await v.connect(guardian).setPaused(true);
    await expect(v.connect(alice).deposit(usd(50))).to.be.revertedWithCustomError(v, "IsPaused");
    await expect(v.rebalance(BTC)).to.be.revertedWithCustomError(v, "IsPaused");
    await v.connect(alice).requestRedeem(ethers.parseEther("10"));
  });
});

describe("Deposit cap", () => {
  it("stops deposits that would take the vault past its cap, counting value and queued deposits", async () => {
    const { guardian, alice, hc, usdc, factory, fund, vaultFor, openVault } = await loadFixture(deploy);
    await factory.connect(guardian).setDefaultDepositCap(usd(100));
    const v = await vaultFor(1);
    const va = await v.getAddress();
    await openVault(v);
    await fund(alice, usd(500));
    await usdc.connect(alice).approve(va, usd(500));

    expect(await v.room()).to.equal(usd(100));
    await v.connect(alice).deposit(usd(60));
    expect(await v.room()).to.equal(usd(40));
    await expect(v.connect(alice).deposit(usd(50))).to.be.revertedWithCustomError(v, "CapReached").withArgs(usd(40));

    await v.settle();
    await hc.margin.setAccountValue(va, usd(60));
    await time.increase(11);
    expect(await v.room()).to.equal(usd(40));

    await hc.margin.setAccountValue(va, usd(90)); // the book gained 30
    expect(await v.room()).to.equal(usd(10));
    await expect(v.connect(alice).deposit(usd(11))).to.be.revertedWithCustomError(v, "CapReached").withArgs(usd(10));
    await v.connect(alice).deposit(usd(10));
    expect(await v.room()).to.equal(0);
  });

  it("lets only the guardian change caps, per vault or for all", async () => {
    const { guardian, stranger, factory, vaultFor } = await loadFixture(deploy);
    const a = await (await vaultFor(1)).getAddress();
    const b = await (await vaultFor(2)).getAddress();
    await expect(factory.connect(stranger).setDefaultDepositCap(1)).to.be.revertedWithCustomError(factory, "OnlyGuardian");
    await expect(factory.connect(stranger).setDepositCap(a, 1)).to.be.revertedWithCustomError(factory, "OnlyGuardian");

    await expect(factory.connect(guardian).setDepositCap(a, usd(500))).to.emit(factory, "DepositCapChanged").withArgs(a, usd(500));
    expect(await factory.depositCap(a)).to.equal(usd(500));
    expect(await factory.depositCap(b)).to.equal(usd(1_000_000));
    await factory.connect(guardian).setDefaultDepositCap(usd(250));
    expect(await factory.depositCap(a)).to.equal(usd(500));
    expect(await factory.depositCap(b)).to.equal(usd(250));
    await factory.connect(guardian).setDepositCap(a, 0);
    expect(await factory.depositCap(a)).to.equal(usd(250));
  });
});

describe("Exit fee", () => {
  it("keeps the fee in the vault for the holders who stay", async () => {
    const { guardian, alice, hc, usdc, factory, fund, vaultFor, openVault } = await loadFixture(deploy);
    const v = await vaultFor(1);
    const va = await v.getAddress();
    await openVault(v);
    await fund(alice, usd(100));
    await usdc.connect(alice).approve(va, usd(100));
    await v.connect(alice).deposit(usd(100));
    await v.settle();
    await v.connect(alice).claimShares(0);
    await hc.margin.setAccountValue(va, usd(100));
    await time.increase(11);

    await factory.connect(guardian).setExitFee(30); // 0.3%
    await v.connect(alice).requestRedeem(ethers.parseEther("50"));
    await v.settle();
    expect((await v.epochs(1)).usdcOut).to.equal(usd(49.85)); // 50 USDC less 0.3%
    expect(await v.nav()).to.equal(usd(50.15)); // the 0.15 stays with the other 50 shares
  });

  it("is set by the guardian only, at most 1%; the leverage limit is 1x to 20x; the role can be handed on, never to zero", async () => {
    const { guardian, stranger, factory, impl, usdc, wallet } = await loadFixture(deploy);
    await expect(factory.connect(stranger).setExitFee(10)).to.be.revertedWithCustomError(factory, "OnlyGuardian");
    await expect(factory.connect(stranger).setMaxLeverage(5)).to.be.revertedWithCustomError(factory, "OnlyGuardian");
    await expect(factory.connect(guardian).setExitFee(101)).to.be.revertedWithCustomError(factory, "BadSetting");
    await expect(factory.connect(guardian).setMaxLeverage(0)).to.be.revertedWithCustomError(factory, "BadSetting");
    await expect(factory.connect(guardian).setMaxLeverage(21)).to.be.revertedWithCustomError(factory, "BadSetting");
    await expect(factory.connect(guardian).setExitFee(100)).to.emit(factory, "ExitFeeChanged").withArgs(100);
    await expect(factory.connect(guardian).setMaxLeverage(1)).to.emit(factory, "MaxLeverageChanged").withArgs(1);

    const F = await ethers.getContractFactory("ElquiFactory");
    const base = [await impl.getAddress(), await usdc.getAddress(), await wallet.getAddress(), 1n, guardian.address, usd(1000)];
    await expect(F.deploy(...base, 101, 5, [])).to.be.revertedWithCustomError(factory, "BadSetting");
    await expect(F.deploy(...base, 30, 0, [])).to.be.revertedWithCustomError(factory, "BadSetting");
    await expect(F.deploy(...base, 30, 21, [])).to.be.revertedWithCustomError(factory, "BadSetting");
    const noGuardian = [...base]; noGuardian[4] = ethers.ZeroAddress;
    await expect(F.deploy(...noGuardian, 30, 5, [])).to.be.revertedWithCustomError(factory, "BadSetting");
    await expect(factory.connect(guardian).setGuardian(ethers.ZeroAddress)).to.be.revertedWithCustomError(factory, "BadSetting");
    await expect(factory.connect(guardian).setGuardian(stranger.address)).to.emit(factory, "GuardianChanged").withArgs(stranger.address);
    await expect(factory.connect(guardian).setExitFee(10)).to.be.revertedWithCustomError(factory, "OnlyGuardian");
  });
});

// Fixes for docs/SECURITY-REVIEW.md. Each of the first three reproduces the attack from the review.
describe("Security fixes", () => {
  // Alice deposits `amount`, claims her shares, and the vault's Core account holds it.
  async function aliceIn(amount, k = 1) {
    const f = await loadFixture(deploy);
    const v = await f.vaultFor(k);
    const va = await v.getAddress();
    await f.openVault(v);
    await f.fund(f.alice, usd(1000));
    await f.usdc.connect(f.alice).approve(va, usd(1000));
    await v.connect(f.alice).deposit(usd(amount));
    await v.settle();
    await v.connect(f.alice).claimShares(0);
    await f.hc.margin.setAccountValue(va, usd(amount));
    await time.increase(11);
    return { ...f, v, va };
  }

  // The vault has no positions; HyperCore sends `back` home and the Core account is empty.
  async function bringHome({ v, va, hc, usdc }, back) {
    await hc.wd.setWithdrawable(va, back);
    await time.increase(11);
    await v.pullFromCore();
    await usdc.mint(va, back);
    await hc.margin.setAccountValue(va, 0);
    await hc.wd.setWithdrawable(va, 0);
    await time.increase(61);
  }

  it("H1: a sliver of shares plus a donation can't take the next depositor's money", async () => {
    const f = await aliceIn(10);
    const { v, va, alice, bob, usdc, fund } = f;
    await v.connect(alice).requestRedeem(ethers.parseEther("10") - 1n); // keep 1 wei
    await v.settle();
    expect(await v.winding()).to.equal(true); // under one share left: the vault winds down
    await bringHome(f, usd(10));
    await v.finishWindDown();
    expect(await v.totalSupply()).to.equal(1n);

    await fund(bob, usd(100));
    await usdc.connect(bob).approve(va, usd(100));
    await v.connect(bob).deposit(usd(100));
    await usdc.connect(alice).transfer(va, usd(200)); // the donation
    await time.increase(11);
    await v.settle();
    await v.connect(bob).claimShares(2);
    expect(await v.balanceOf(bob.address)).to.equal(ethers.parseEther("100")); // priced 1:1, not rounded to 0
  });

  it("H1: a vault worth nothing gives its old shares almost none of the new money", async () => {
    const f = await aliceIn(100);
    const { v, va, alice, bob, usdc, hc, fund } = f;
    await hc.margin.setAccountValue(va, 0); // liquidated, nothing owed
    await fund(bob, usd(20));
    await usdc.connect(bob).approve(va, usd(20));
    await v.connect(bob).deposit(usd(20));
    await time.increase(11);
    await v.settle();
    expect(await v.dead()).to.equal(false);
    await v.connect(bob).claimShares(1);
    const bobShares = await v.balanceOf(bob.address);
    const aliceShares = await v.balanceOf(alice.address);
    expect(bobShares).to.equal(usd(20) * ethers.parseEther("100")); // $0.000001 a share
    expect((aliceShares * 1_000_000n) / (aliceShares + bobShares)).to.equal(0n); // under a millionth
  });

  it("H2: dust can't be used to keep resetting the settle delay", async () => {
    const f = await aliceIn(10);
    const { v, va, hc, stranger } = f;
    await hc.spot.setSpot(va, 100); // $0.000001 on the Core spot account
    await expect(v.connect(stranger).sweepSpot()).to.be.revertedWithCustomError(v, "NothingToDo");
    await hc.spot.setSpot(va, 99_999_999); // just under $1
    await expect(v.connect(stranger).sweepSpot()).to.be.revertedWithCustomError(v, "NothingToDo");
    await hc.spot.setSpot(va, 100_000_000); // $1 is worth moving
    await v.connect(stranger).sweepSpot();
  });

  it("H2: under $1 left on HyperCore doesn't hold up the end of a wind-down", async () => {
    const f = await aliceIn(100);
    const { v, va, alice, hc, usdc } = f;
    await v.connect(alice).requestRedeem(ethers.parseEther("100"));
    await v.settle();
    await bringHome(f, usd(99.5));
    await hc.margin.setAccountValue(va, usd(0.4));
    await hc.wd.setWithdrawable(va, usd(0.4)); // $0.40, not the $0.50 still owed
    await hc.spot.setSpot(va, 50_000_000); // $0.50 on spot too
    await expect(v.pullFromCore()).to.be.revertedWithCustomError(v, "NothingToDo"); // dust stays
    await hc.margin.setNtlPos(va, 1); // a position still open
    await expect(v.finishWindDown()).to.be.revertedWithCustomError(v, "NotEmptyYet");
    await hc.margin.setNtlPos(va, 0);
    await expect(v.finishWindDown()).to.emit(v, "WindDownFinished").withArgs(1, usd(99.5));
    await v.connect(alice).claimUsdc(1);
    expect(await usdc.balanceOf(alice.address)).to.equal(usd(900) + usd(99.5));
  });

  it("H3: a dead vault closes its book and pays everyone owed the same share of what came back", async () => {
    const f = await aliceIn(100);
    const { v, va, alice, bob, hc, usdc, fund, trader } = f;
    await hc.pos.setPosition(trader, BTC, 1000);
    await hc.pos.setPosition(va, BTC, 500); // long 0.005 BTC
    await v.connect(alice).requestRedeem(ethers.parseEther("50"));
    await v.settle(); // 50 USDC owed
    await hc.margin.setAccountValue(va, usd(40)); // the market falls before the book is shrunk
    await fund(bob, usd(10));
    await usdc.connect(bob).approve(va, usd(10));
    await v.connect(bob).deposit(usd(10));
    await time.increase(61);
    await v.settle(); // 40 - 50 < 0
    expect(await v.dead()).to.equal(true);
    expect(await v.refundsOwed()).to.equal(usd(10));

    const [close] = await actions(await v.rebalance(BTC));
    expect(close.v[4]).to.equal(true); // reduce-only
    expect(close.v[3]).to.equal(500000n); // the whole position
    await hc.pos.setPosition(va, BTC, 0);
    await hc.margin.setAccountValue(va, usd(30)); // sold lower
    await expect(v.connect(alice).claimUsdc(1)).to.be.revertedWithCustomError(v, "NotFundedYet");
    await bringHome(f, usd(30));

    await expect(v.finishDeath()).to.emit(v, "DeathFinished").withArgs(ethers.parseEther("0.6"));
    await expect(v.finishDeath()).to.be.revertedWithCustomError(v, "NothingToDo");
    await v.connect(alice).claimUsdc(1);
    expect(await usdc.balanceOf(alice.address)).to.equal(usd(900) + usd(30)); // 60% of the 50 owed
    await v.connect(bob).claimShares(2);
    expect(await usdc.balanceOf(bob.address)).to.equal(usd(10)); // the returned deposit is whole
    expect(await v.totalOwed()).to.equal(0);
  });

  it("H3: a dead vault that got nothing back still closes its books (found by fuzzing)", async () => {
    const f = await aliceIn(100);
    const { v, va, alice, hc } = f;
    await v.connect(alice).requestRedeem(ethers.parseEther("50"));
    await v.settle(); // 50 owed
    await hc.margin.setAccountValue(va, -usd(10)); // wiped out and then some
    await v.connect(alice).requestRedeem(ethers.parseEther("10"));
    await time.increase(61);
    await v.settle();
    expect(await v.dead()).to.equal(true);
    await expect(v.finishDeath()).to.emit(v, "DeathFinished").withArgs(0);
    expect(await v.deathFinished()).to.equal(true);
    await expect(v.finishDeath()).to.be.revertedWithCustomError(v, "NothingToDo");
    await expect(v.connect(alice).claimUsdc(1)).to.emit(v, "Claimed").withArgs(1, alice.address, 0, 0);
    await v.connect(alice).claimUsdc(2); // the shares locked when it died are worth nothing
    expect(await v.totalOwed()).to.equal(0);
  });

  it("R1: a wind-down that lost more than the last redeemers' part shares what came back among everyone still owed", async () => {
    const f = await loadFixture(deploy);
    const { alice, bob, stranger: carol, hc, usdc, fund } = f;
    const v = await f.vaultFor(1);
    const va = await v.getAddress();
    await f.openVault(v);
    for (const [who, amount] of [[alice, 30], [carol, 20], [bob, 50]]) {
      await fund(who, usd(amount));
      await usdc.connect(who).approve(va, usd(amount));
      await v.connect(who).deposit(usd(amount));
    }
    await v.settle();
    for (const who of [alice, carol, bob]) await v.connect(who).claimShares(0);
    await hc.margin.setAccountValue(va, usd(100));
    await time.increase(11);

    await v.connect(alice).requestRedeem(ethers.parseEther("30"));
    await v.connect(carol).requestRedeem(ethers.parseEther("20"));
    await v.settle(); // 50 owed, still on HyperCore
    await time.increase(11);
    await v.connect(bob).requestRedeem(ethers.parseEther("49.5"));
    await v.settle(); // the last holder leaves, all but half a share: wind-down
    expect(await v.winding()).to.equal(true);
    await v.connect(bob).requestRedeem(ethers.parseEther("0.5")); // asked during the wind-down (found by fuzzing)

    // The market falls while the book is closed: 30 comes back of the 100.
    await hc.wd.setWithdrawable(va, usd(30));
    await time.increase(11);
    await v.pullFromCore();
    await usdc.mint(va, usd(30));
    await hc.margin.setAccountValue(va, 0);
    await hc.wd.setWithdrawable(va, 0);
    await time.increase(61);

    await expect(v.finishWindDown()).to.emit(v, "DeathFinished").withArgs(ethers.parseEther("0.6"));
    expect(await v.dead()).to.equal(true);
    expect(await v.winding()).to.equal(false);
    await v.connect(alice).claimUsdc(1);
    await v.connect(carol).claimUsdc(1);
    await v.connect(bob).claimUsdc(2);
    await expect(v.connect(bob).claimUsdc(3)).to.emit(v, "Claimed").withArgs(3, bob.address, 0, 0); // settled, worth nothing
    expect(await usdc.balanceOf(alice.address)).to.equal(usd(18)); // 60% of 30, not first come first served
    expect(await usdc.balanceOf(carol.address)).to.equal(usd(12)); // 60% of 20
    expect(await usdc.balanceOf(bob.address)).to.equal(0); // the last redeemer's part was lost
    expect(await v.totalOwed()).to.equal(0);
  });

  it("R6: an empty vault that still owes HyperCore returns deposits instead of charging them for it (found by fuzzing)", async () => {
    const f = await aliceIn(100);
    const { v, va, alice, bob, hc, usdc, fund } = f;
    await v.connect(alice).requestRedeem(ethers.parseEther("100"));
    await v.settle(); // full exit
    await hc.margin.setAccountValue(va, -usd(50)); // the account ended in debt, no position open
    await time.increase(61);
    await v.finishWindDown(); // nothing came back
    expect(await v.totalSupply()).to.equal(0);
    expect(await v.nav()).to.equal(-usd(50));

    await fund(bob, usd(20));
    await usdc.connect(bob).approve(va, usd(20));
    await v.connect(bob).deposit(usd(20));
    await time.increase(61);
    await expect(v.settle()).to.emit(v, "Died");
    await v.connect(bob).claimShares(2);
    expect(await usdc.balanceOf(bob.address)).to.equal(usd(20)); // returned whole, not used to pay the debt
  });

  it("M1: skips trades smaller than 1% of equity, but always closes", async () => {
    const f = await loadFixture(deploy);
    const v = await f.vaultFor(1);
    const va = await v.getAddress();
    await f.openVault(v);
    await f.hc.margin.setAccountValue(va, usd(10_000));
    await f.hc.pos.setPosition(f.trader, BTC, 1000); // target 0.1 BTC, $6,000
    await f.hc.pos.setPosition(va, BTC, 9900); // $60 short of it: over $10, under 1% ($100)
    await expect(v.rebalance(BTC)).to.be.revertedWithCustomError(v, "NothingToDo");
    await f.hc.pos.setPosition(va, BTC, 9800); // $120 short
    const [a] = await actions(await v.rebalance(BTC));
    expect(a.v[3]).to.equal(200n * 1000n); // 0.002 BTC in 1e8 units

    await time.increase(16);
    await f.hc.pos.setPosition(f.trader, BTC, 0);
    await f.hc.pos.setPosition(va, BTC, 100); // $60 left open, under the band
    const [c] = await actions(await v.rebalance(BTC));
    expect(c.v[4]).to.equal(true);
  });

  it("M2: keeping a sliver of shares, or rounding dust, still winds the vault down", async () => {
    const a = await aliceIn(100);
    await a.v.connect(a.alice).requestRedeem(ethers.parseEther("99.5")); // keep half a share
    await a.v.settle();
    expect(await a.v.winding()).to.equal(true);

    const b = await aliceIn(100);
    await b.hc.margin.setAccountValue(b.va, usd(0.5)); // the vault lost 99.5%
    await b.v.connect(b.alice).requestRedeem(ethers.parseEther("50")); // 50 shares stay, worth $0.25
    await b.v.settle();
    expect(await b.v.winding()).to.equal(true);

    const c = await aliceIn(100);
    await c.v.connect(c.alice).requestRedeem(ethers.parseEther("50")); // $50 stays
    await c.v.settle();
    expect(await c.v.winding()).to.equal(false);
  });

  it("M3: a vault ignores markets off the factory's list and closes what it holds there", async () => {
    const f = await loadFixture(deploy);
    const { hc, factory, guardian, stranger, trader } = f;
    const ETH = 4;
    await hc.info.setAsset(ETH, 4, 25);
    await hc.mark.setMark(ETH, 30000); // $3,000.0
    const v = await f.vaultFor(1);
    const va = await v.getAddress();
    await f.openVault(v);
    await hc.margin.setAccountValue(va, usd(100));
    await hc.pos.setPosition(trader, ETH, 1000); // 0.1 ETH
    await hc.pos.setPosition(va, ETH, 50);
    expect((await v.targetSize(ETH))[0]).to.equal(0);
    const [close] = await actions(await v.rebalance(ETH));
    expect(close.v[0]).to.equal(BigInt(ETH));
    expect(close.v[4]).to.equal(true); // reduce-only

    await hc.pos.setPosition(trader, BTC, 1000);
    expect((await v.targetSize(BTC))[0]).to.equal(100);
    await expect(factory.connect(stranger).setAssetAllowed(BTC, false)).to.be.revertedWithCustomError(factory, "OnlyGuardian");
    await expect(factory.connect(guardian).setAssetAllowed(BTC, false)).to.emit(factory, "AssetAllowed").withArgs(BTC, false);
    expect((await v.targetSize(BTC))[0]).to.equal(0);
  });
});
