// Read-only check: every network in config/hyperevm.json answers and reports the chain ID we expect.
// Sends eth_chainId and eth_blockNumber only. No keys, no transactions.
const net = require("../config/hyperevm.json");

async function rpc(url, method) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return parseInt(body.result, 16);
}

(async () => {
  let failed = 0;
  for (const [key, n] of Object.entries(net)) {
    try {
      const chainId = await rpc(n.rpc, "eth_chainId");
      const block = await rpc(n.rpc, "eth_blockNumber");
      const ok = chainId === n.chainId;
      if (!ok) failed++;
      console.log(`${ok ? "ok  " : "FAIL"} ${key.padEnd(8)} ${n.name}: chain ${chainId} (expected ${n.chainId}), block ${block}`);
    } catch (e) {
      failed++;
      console.log(`FAIL ${key.padEnd(8)} ${n.name}: ${e.message}`);
    }
  }
  process.exitCode = failed ? 1 : 0;
})();
