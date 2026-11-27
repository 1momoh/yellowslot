// Read-only live check: the hosted API and the mainnet contract over public RPC. No keys, no wallet.
const SITE = process.env.YS_SITE || "https://yellowslot.pages.dev";
const RPCS = process.env.BSC_RPC ? [process.env.BSC_RPC]
  : ["https://bsc-dataseed.bnbchain.org", "https://bsc-dataseed1.defibit.io", "https://bsc-rpc.publicnode.com"];
const CONTRACT = "0xd0196daa5c4bc2fca8c3acf3f72d0b509567f6af";
const REGISTRY = "0x60b9262456de011f7d15a54cdd8c48baaa8b022f";
const DEPLOY_TX = "0x5cb62d51a7b3fcee4418a6ca9801645edc109fd1211051ca64076612583c604a";

let ok = 0, total = 0;
function check(name, cond, detail = "") {
  total++;
  if (cond) ok++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
async function rpc(method, params) {
  let last;
  for (const url of RPCS) {
    try {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(10000) });
      const j = await r.json();
      if (j.error) throw new Error(j.error.message);
      if (j.result == null) throw new Error(`${method} returned null`);
      return j.result;
    } catch (e) { last = e; }
  }
  throw last;
}
const call = (data) => rpc("eth_call", [{ to: CONTRACT, data }, "latest"]);
const word = (hex) => "0x" + hex.slice(-40);

try {
  const r = await fetch(`${SITE}/api/drops`);
  const d = await r.json();
  check("GET /api/drops returns 200", r.status === 200);
  check("API reports BSC mainnet (chainId 56)", d.chainId === 56, `chainId ${d.chainId}`);
  check("API reports the mainnet contract", String(d.contract).toLowerCase() === CONTRACT, d.contract);

  const chain = await rpc("eth_chainId", []);
  check("public RPC is BSC mainnet", parseInt(chain, 16) === 56);
  const code = await rpc("eth_getCode", [CONTRACT, "latest"]);
  check("contract has bytecode", code.length > 2, `${(code.length - 2) / 2} bytes`);
  check("registry() is the Agent ID registry", word(await call("0x7b103999")) === REGISTRY);
  check("MAX_DURATION() is 30 days", BigInt(await call("0xb1724b46")) === 2592000n);
  const receipt = await rpc("eth_getTransactionReceipt", [DEPLOY_TX]);
  check("deploy tx succeeded at block 135312612", receipt && receipt.status === "0x1" && parseInt(receipt.blockNumber, 16) === 135312612);
  check("deploy tx created this contract", receipt && String(receipt.contractAddress).toLowerCase() === CONTRACT);
} catch (e) {
  check("live checks ran", false, e.message);
}
console.log(`${ok}/${total} live checks passed`);
process.exit(ok === total ? 0 : 1);
