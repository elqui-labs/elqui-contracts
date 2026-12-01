// Signs a HyperCore L1 action the way Hyperliquid's official SDKs do:
// keccak256(msgpack(action) ++ nonce as 8 bytes ++ 0x00 for "no vault"), signed as an EIP-712
// "phantom agent" whose source is "a" on mainnet and "b" on testnet.
const { keccak256, concat, toBeHex, Signature } = require("ethers");
const { encode } = require("@msgpack/msgpack");

const DOMAIN = { name: "Exchange", version: "1", chainId: 1337, verifyingContract: "0x0000000000000000000000000000000000000000" };
const TYPES = { Agent: [{ name: "source", type: "string" }, { name: "connectionId", type: "bytes32" }] };

function actionHash(action, nonce) {
  return keccak256(concat([encode(action), toBeHex(nonce, 8), "0x00"]));
}

async function signL1Action(wallet, action, nonce, isMainnet) {
  const sig = await wallet.signTypedData(DOMAIN, TYPES, { source: isMainnet ? "a" : "b", connectionId: actionHash(action, nonce) });
  const { r, s, v } = Signature.from(sig);
  return { r, s, v };
}

module.exports = { actionHash, signL1Action };
