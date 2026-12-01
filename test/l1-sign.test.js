const { expect } = require("chai");
const { Wallet } = require("ethers");
const { signL1Action } = require("../scripts/lib/l1-sign.js");

// Test vector from Hyperliquid's official Python SDK (test_l1_action_signing_matches).
describe("HyperCore L1 action signing", () => {
  const wallet = new Wallet("0x0123456789012345678901234567890123456789012345678901234567890123");
  const action = { type: "dummy", num: 100000000000 }; // float_to_int_for_hashing(1000)

  it("matches the SDK on mainnet", async () => {
    const sig = await signL1Action(wallet, action, 0, true);
    expect(BigInt(sig.r)).to.equal(BigInt("0x53749d5b30552aeb2fca34b530185976545bb22d0b3ce6f62e31be961a59298"));
    expect(sig.s).to.equal("0x755c40ba9bf05223521753995abb2f73ab3229be8ec921f350cb447e384d8ed8");
    expect(sig.v).to.equal(27);
  });

  it("matches the SDK on testnet", async () => {
    const sig = await signL1Action(wallet, action, 0, false);
    expect(sig.r).to.equal("0x542af61ef1f429707e3c76c5293c80d01f74ef853e34b76efffcb57e574f9510");
    expect(sig.s).to.equal("0x17b8b32f086e8cdede991f1e2c529f5dd5297cbe8128500e00cbaf766204a613");
    expect(sig.v).to.equal(28);
  });
});
