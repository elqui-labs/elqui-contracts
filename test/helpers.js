const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const { time, loadFixture } = require("@nomicfoundation/hardhat-network-helpers");

const PRE = { pos: 0x800, spot: 0x801, wd: 0x803, mark: 0x806, info: 0x80a, margin: 0x80f, exists: 0x810 };
const at = (n) => ethers.getAddress("0x" + n.toString(16).padStart(40, "0"));
const CORE_WRITER = "0x3333333333333333333333333333333333333333";
const HYPE_SYSTEM = "0x2222222222222222222222222222222222222222";
const USDC_SYSTEM = "0x2000000000000000000000000000000000000000";
const BTC = 3;
const usd = (n) => BigInt(Math.round(n * 1e6));
const SPOT_DEX = 2n ** 32n - 1n;

// Shared by the test files: the simulated HyperCore, the contracts, and small helpers.

// HyperCore actions the vault sent, decoded from the mock CoreWriter's logs.
async function actions(tx) {
  const rc = await tx.wait();
  const iface = new ethers.Interface(["event RawAction(address indexed user, bytes data)"]);
  const coder = ethers.AbiCoder.defaultAbiCoder();
  return rc.logs
    .filter((l) => l.address.toLowerCase() === CORE_WRITER.toLowerCase())
    .map((l) => {
      const data = iface.parseLog(l).args.data;
      const bytes = ethers.getBytes(data);
      const id = (bytes[1] << 16) | (bytes[2] << 8) | bytes[3];
      const params = ethers.hexlify(bytes.slice(4));
      expect(bytes[0]).to.equal(1);
      if (id === 1) return { id, v: coder.decode(["uint32", "bool", "uint64", "uint64", "bool", "uint8", "uint128"], params) };
      if (id === 7) return { id, v: coder.decode(["uint64", "bool"], params) };
      if (id === 13) return { id, v: coder.decode(["address", "address", "uint32", "uint32", "uint64", "uint64"], params) };
      return { id, v: params };
    });
}

async function deploy() {
  const [guardian, alice, bob, stranger] = await ethers.getSigners();
  const mock = await (await ethers.getContractFactory("MockHyperCore")).deploy();
  const code = await ethers.provider.getCode(await mock.getAddress());
  const hc = {};
  for (const [k, n] of Object.entries(PRE)) {
    await network.provider.send("hardhat_setCode", [at(n), code]);
    hc[k] = await ethers.getContractAt("MockHyperCore", at(n));
  }
  const writer = await (await ethers.getContractFactory("MockCoreWriter")).deploy();
  await network.provider.send("hardhat_setCode", [CORE_WRITER, await ethers.provider.getCode(await writer.getAddress())]);

  const usdc = await (await ethers.getContractFactory("MockUSDC")).deploy();
  const wallet = await (await ethers.getContractFactory("MockDepositWallet")).deploy(await usdc.getAddress());
  const impl = await (await ethers.getContractFactory("MirrorVault")).deploy();
  const factory = await (await ethers.getContractFactory("ElquiFactory")).deploy(
    await impl.getAddress(), await usdc.getAddress(), await wallet.getAddress(), ethers.parseEther("1"), guardian.address, usd(1_000_000), 0, 20, [BTC],
  );

  const trader = ethers.Wallet.createRandom().address;
  await hc.exists.setExists(trader, true);
  await hc.info.setAsset(BTC, 5, 40);
  await hc.mark.setMark(BTC, 600000); // $60,000.0 (one decimal at szDecimals 5)
  await hc.margin.setAccountValue(trader, usd(1000));

  async function vaultFor(k, ticker = "KESTREL") {
    await factory.create(trader, k, ticker);
    return ethers.getContractAt("MirrorVault", await factory.vaultOf(trader, k));
  }
  async function fund(who, amount) {
    await usdc.mint(who.address, amount);
  }
  async function openVault(v) {
    await v.connect(stranger).seed({ value: ethers.parseEther("1") });
    await time.increase(11);
  }
  return { guardian, alice, bob, stranger, hc, usdc, wallet, factory, impl, trader, vaultFor, fund, openVault };
}

// Baskets: a BasketFactory on top of the ElquiFactory, and BasketVaults that hold several traders'
// books at fixed weights. Everything but the target size is MirrorVault's code, tested in vault.test.js.
async function deployBaskets() {
  const base = await deploy();
  const { hc, factory } = base;
  const impl = await (await ethers.getContractFactory("BasketVault")).deploy();
  const baskets = await (await ethers.getContractFactory("BasketFactory")).deploy(await factory.getAddress(), await impl.getAddress());

  // Eleven more traders on HyperCore, sorted so lists can be passed in order.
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

module.exports = { PRE, at, CORE_WRITER, HYPE_SYSTEM, USDC_SYSTEM, BTC, usd, SPOT_DEX, actions, deploy, deployBaskets };
