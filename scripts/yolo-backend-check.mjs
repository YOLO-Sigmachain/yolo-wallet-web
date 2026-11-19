#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Runs the wallet's GraphQL operations against a GraphQL server and checks the answers against a
 * node's unauthenticated GET routes. Read only: nothing is submitted.
 *
 * The query documents are read from `src/chains/ergo/services/graphQlService.ts`, so the check
 * uses the same text the wallet sends; the box, header and transaction calls go through the same
 * `@fleet-sdk/blockchain-providers` methods, with the same options. Headers and boxes are also
 * fed to ergo-lib the way the prover does before signing.
 *
 * Usage (from the repository root, Node 22+):
 *   node --experimental-wasm-modules scripts/yolo-backend-check.mjs \
 *     --gql http://127.0.0.1:3017/ --node http://127.0.0.1:9062 \
 *     --addresses <address>,<address>,... [--out results.json]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { ErgoGraphQLProvider } from "@fleet-sdk/blockchain-providers";

const { values: args } = parseArgs({
  options: {
    gql: { type: "string", default: "http://127.0.0.1:3017/" },
    node: { type: "string", default: "http://127.0.0.1:9062" },
    addresses: { type: "string" },
    out: { type: "string" }
  }
});
if (!args.addresses) throw new Error("--addresses is required");
const ADDRESSES = args.addresses.split(",").map((a) => a.trim());
const NODE = args.node.replace(/\/+$/, "");

// --- the wallet's query documents, taken from its source -----------------------------------------
const source = readFileSync(
  new URL("../src/chains/ergo/services/graphQlService.ts", import.meta.url),
  "utf8"
);
const Q = Object.fromEntries(
  [...source.matchAll(/const (\w+_QUERY) = `([^`]+)`;/g)].map((m) => [m[1], m[2]])
);
Q.SERVER_INFO_QUERY = /createGqlOperation<[\s\S]*?>\(\s*"([^"]+)"/.exec(source)[1];
const MIN_SERVER_VERSION = /MIN_SERVER_VERSION = \[(\d+), (\d+), (\d+)\]/
  .exec(source)
  .slice(1)
  .map(Number);

// same provider setup as the wallet's GraphQLService
const gql = new ErgoGraphQLProvider({ url: args.gql, retry: { attempts: 5, delay: 500 } });
gql.setBigIntMapper((value) => value);
const op = (name) => gql.createOperation(Q[name]);

/** GET on the node; integers beyond 2^53 are kept as their source text. */
async function node(path) {
  const response = await fetch(`${NODE}${path}`, { method: "GET" });
  if (!response.ok) throw new Error(`GET ${path}: HTTP ${response.status}`);
  const text = await response.text();
  return JSON.parse(text, (_key, value, ctx) =>
    typeof value === "number" && !Number.isSafeInteger(value) ? ctx.source : value
  );
}

const big = (v) => BigInt(v ?? 0).toString();
const results = [];
function record(check, ok, evidence) {
  results.push({ check, ok, evidence });
  console.log(`${ok ? "RIGHT" : "WRONG"}  ${check}\n       ${evidence}`);
}
async function run(check, fn) {
  try {
    await fn();
  } catch (e) {
    record(check, false, `threw: ${e?.message ?? e}`);
  }
}

const nodeInfo = await node("/info");
const nodeUnspent = new Map();
async function unspentOnNode(address) {
  if (!nodeUnspent.has(address)) {
    const boxes = [];
    for (let offset = 0; ; offset += 100) {
      const page = await node(
        `/blockchain/box/unspent/byAddress/${address}?offset=${offset}&limit=100&sortDirection=asc&includeUnconfirmed=false`
      );
      boxes.push(...page);
      if (page.length < 100) break;
    }
    nodeUnspent.set(address, boxes);
  }
  return nodeUnspent.get(address);
}

// --- wallet queries ------------------------------------------------------------------------------
await run("info/state: server check (version, network)", async () => {
  const { data } = await op("SERVER_INFO_QUERY")();
  const [major, minor] = data.info.version.split(".").map(Number);
  const versionOk = major === MIN_SERVER_VERSION[0] && minor >= MIN_SERVER_VERSION[1];
  const networkOk = data.state.network === nodeInfo.network;
  record(
    "info/state: server check (version, network)",
    versionOk && networkOk,
    `gql version=${data.info.version} (wallet needs ${MIN_SERVER_VERSION[0]}.>=${MIN_SERVER_VERSION[1]}), state.network=${data.state.network}, node /info network=${nodeInfo.network}`
  );
});

await run("currentHeight", async () => {
  const { data } = await op("CURRENT_HEIGHT_QUERY")();
  const height = data.blockHeaders[0]?.height;
  record(
    "currentHeight",
    height === nodeInfo.fullHeight,
    `gql blockHeaders(take:1).height=${height}, node fullHeight=${nodeInfo.fullHeight}`
  );
});

await run("chainParams (minValuePerByte)", async () => {
  const { data } = await op("CHAIN_PARAMS_QUERY")();
  const v = data.state.params?.minValuePerByte;
  record(
    "chainParams (minValuePerByte)",
    v === nodeInfo.parameters.minValuePerByte,
    `gql=${v}, node /info parameters.minValuePerByte=${nodeInfo.parameters.minValuePerByte}`
  );
});

const heldTokens = new Set();
await run("addresses (balances, used)", async () => {
  const { data } = await op("ADDRESS_INFO_QUERY")({ addresses: ADDRESSES });
  const diffs = [];
  for (const address of ADDRESSES) {
    const g = data.addresses.find((a) => a.address === address);
    const n = await node(`/blockchain/balanceForAddress/${address}`);
    const txs = await node(`/blockchain/transaction/byAddress/${address}?offset=0&limit=1`);
    const gTokens = (g?.balance.assets ?? []).map((t) => `${t.tokenId}:${big(t.amount)}`).sort();
    const nTokens = n.confirmed.tokens.map((t) => `${t.tokenId}:${big(t.amount)}`).sort();
    gTokens.forEach((t) => heldTokens.add(t.split(":")[0]));
    const same =
      g &&
      big(g.balance.nanoErgs) === big(n.confirmed.nanoErgs) &&
      JSON.stringify(gTokens) === JSON.stringify(nTokens) &&
      g.used === txs.total > 0;
    if (!same)
      diffs.push(
        `${address.slice(0, 10)} gql=${big(g?.balance.nanoErgs)}/${gTokens}/${g?.used} node=${big(n.confirmed.nanoErgs)}/${nTokens}/${txs.total > 0}`
      );
  }
  record(
    "addresses (balances, used)",
    diffs.length === 0,
    `${ADDRESSES.length} addresses in one call; nanoErgs, tokens and 'used' equal node balanceForAddress and transaction/byAddress${diffs.length ? `; DIFF ${diffs.join("; ")}` : ""}`
  );
});

await run("oldBoxesCheck (storage rent alert)", async () => {
  const address = ADDRESSES.find((a) => a.startsWith("3") || a.startsWith("5")) ?? ADDRESSES[0];
  const boxes = await unspentOnNode(address);
  const oldest = Math.min(...boxes.map((b) => b.creationHeight));
  const at = await op("OLD_BOXES_CHECK_QUERY")({ maxHeight: oldest, addresses: [address] });
  const before = await op("OLD_BOXES_CHECK_QUERY")({
    maxHeight: oldest - 1,
    addresses: [address]
  });
  record(
    "oldBoxesCheck (storage rent alert)",
    at.data.boxes.length === 1 && before.data.boxes.length === 0,
    `${address.slice(0, 10)}: node oldest unspent creationHeight=${oldest}; gql maxHeight=${oldest} -> ${at.data.boxes.length} box, maxHeight=${oldest - 1} -> ${before.data.boxes.length}`
  );
});

await run("Tokens (metadata)", async () => {
  const tokenIds = [...heldTokens];
  const { data } = await op("TOKEN_METADATA_QUERY")({ tokenIds });
  const diffs = [];
  for (const id of tokenIds) {
    const g = data.tokens.find((t) => t.tokenId === id);
    const n = await node(`/blockchain/token/byId/${id}`);
    const nBox = await node(`/blockchain/box/byId/${n.boxId}`).catch(() => undefined);
    const regsSame =
      !nBox ||
      JSON.stringify(g?.box?.additionalRegisters ?? {}) ===
        JSON.stringify(nBox.additionalRegisters ?? {});
    const same =
      g &&
      g.boxId === n.boxId &&
      big(g.emissionAmount) === big(n.emissionAmount) &&
      (g.name ?? null) === (n.name || null) &&
      (g.decimals ?? 0) === (n.decimals ?? 0) &&
      regsSame &&
      (!nBox || g.box.transactionId === nBox.transactionId);
    if (!same)
      diffs.push(
        `${id.slice(0, 8)} gql=${JSON.stringify(g)?.slice(0, 160)} node=${JSON.stringify(n)}`
      );
  }
  record(
    "Tokens (metadata)",
    tokenIds.length > 0 && diffs.length === 0,
    `${tokenIds.length} tokens (${tokenIds.map((t) => t.slice(0, 8)).join(", ")}): boxId, emissionAmount, name, decimals, minting box tx id and registers equal node token/byId and box/byId${diffs.length ? `; DIFF ${diffs.join("; ")}` : ""}`
  );
});

await run("mempoolTxCheck", async () => {
  const txs = await node(`/blockchain/transaction/byAddress/${ADDRESSES[0]}?offset=0&limit=1`);
  const ids = txs.items.map((t) => t.id);
  const { data } = await op("MEMPOOL_TXS_QUERY")({ transactionIds: ids });
  const pool = await node("/transactions/unconfirmed?offset=0&limit=100");
  const inPool = ids.filter((id) => pool.some((t) => t.id === id));
  record(
    "mempoolTxCheck",
    data.mempool.transactions.length === inPool.length,
    `asked for ${ids.length} confirmed tx; gql mempool returned ${data.mempool.transactions.length}, node /transactions/unconfirmed holds ${pool.length} tx (${inPool.length} of them). Empty mempool on both sides, so only the negative case is covered`
  );
});

// --- @fleet-sdk/blockchain-providers methods the wallet calls -------------------------------------
const wasm = await import("ergo-lib-wasm-browser");

for (const from of ["blockchain+mempool", "blockchain"]) {
  const check = `getBoxes from "${from}"`;
  await run(check, async () => {
    const boxes = await gql.getBoxes({ where: { addresses: ADDRESSES }, from });
    const diffs = [];
    let nodeCount = 0;
    for (const address of ADDRESSES) {
      for (const nb of await unspentOnNode(address)) {
        nodeCount++;
        const gb = boxes.find((b) => b.boxId === nb.boxId);
        const same =
          gb &&
          big(gb.value) === big(nb.value) &&
          gb.ergoTree === nb.ergoTree &&
          gb.creationHeight === nb.creationHeight &&
          gb.transactionId === nb.transactionId &&
          gb.index === nb.index &&
          JSON.stringify(gb.assets.map((a) => [a.tokenId, big(a.amount)])) ===
            JSON.stringify(nb.assets.map((a) => [a.tokenId, big(a.amount)])) &&
          JSON.stringify(gb.additionalRegisters) === JSON.stringify(nb.additionalRegisters);
        if (!same) diffs.push(nb.boxId.slice(0, 8));
      }
    }
    // the prover parses inputs this way before signing
    const parsed = wasm.ErgoBoxes.from_boxes_json(boxes).len();
    record(
      check,
      diffs.length === 0 && boxes.length === nodeCount && parsed === boxes.length,
      `gql ${boxes.length} boxes, node unspent byAddress ${nodeCount}; value, ergoTree, creationHeight, txId, index, assets, registers equal; ergo-lib ErgoBoxes.from_boxes_json parsed ${parsed}${diffs.length ? `; DIFF ${diffs.join(",")}` : ""}`
    );
  });
}

await run("getHeaders take 10 (signing context)", async () => {
  const headers = await gql.getHeaders({ take: 10 });
  const nodeHeaders = await node("/blocks/lastHeaders/10");
  const fields = [
    "height",
    "timestamp",
    "nBits",
    "votes",
    "parentId",
    "stateRoot",
    "adProofsRoot",
    "transactionsRoot",
    "extensionHash",
    "version"
  ];
  const diffs = [];
  for (const h of headers) {
    const n = nodeHeaders.find((x) => x.id === h.id);
    if (!n) {
      diffs.push(`${h.id.slice(0, 8)} missing on node`);
      continue;
    }
    for (const f of fields) if (String(h[f]) !== String(n[f])) diffs.push(`${h.height}.${f}`);
    for (const f of ["pk", "w", "n", "d"])
      if (String(h.powSolutions[f]) !== String(n.powSolutions[f]))
        diffs.push(`${h.height}.pow.${f}`);
    if (big(h.difficulty) !== big(n.difficulty)) diffs.push(`${h.height}.difficulty`);
  }
  // Prover.setHeaders + #buildContext
  const blockHeaders = wasm.BlockHeaders.from_json(headers.map((h) => ({ ...h, votes: h.votes })));
  const parsedHeaders = blockHeaders.len();
  const pre = wasm.PreHeader.from_block_header(blockHeaders.get(0));
  // takes ownership of blockHeaders
  new wasm.ErgoStateContext(pre, blockHeaders, wasm.Parameters.default_parameters());
  record(
    "getHeaders take 10 (signing context)",
    headers.length === 10 && diffs.length === 0,
    `heights ${headers[0]?.height}..${headers.at(-1)?.height}; ids and ${fields.length + 2} fields equal node /blocks/lastHeaders/10; ergo-lib built BlockHeaders (${parsedHeaders}), PreHeader and ErgoStateContext${diffs.length ? `; DIFF ${diffs.join(",")}` : ""}`
  );
});

await run("getUnconfirmedTransactions", async () => {
  const txs = await gql.getUnconfirmedTransactions({ where: { addresses: ADDRESSES } });
  const pool = await node("/transactions/unconfirmed?offset=0&limit=100");
  record(
    "getUnconfirmedTransactions",
    txs.length === 0 && pool.length === 0,
    `gql ${txs.length}, node /transactions/unconfirmed ${pool.length}. Empty mempool, so only the empty case is covered`
  );
});

await run("streamConfirmedTransactions (history)", async () => {
  const small = [];
  for (const address of ADDRESSES) {
    const first = await node(`/blockchain/transaction/byAddress/${address}?offset=0&limit=1`);
    if (first.total <= 500) small.push(address);
  }
  const seen = new Map();
  let chunks = 0;
  for await (const chunk of gql.streamConfirmedTransactions({
    where: { addresses: small, onlyRelevantOutputs: true }
  })) {
    chunks++;
    for (const tx of chunk) seen.set(tx.transactionId, tx);
  }
  const expected = new Map();
  for (const address of small) {
    const page = await node(`/blockchain/transaction/byAddress/${address}?offset=0&limit=500`);
    for (const tx of page.items) expected.set(tx.id, tx);
  }
  const missing = [...expected.keys()].filter((id) => !seen.has(id));
  const extra = [...seen.keys()].filter((id) => !expected.has(id));
  // the provider maps inclusionHeight to `height`, which the history view reads
  const heightDiffs = [...expected.values()].filter((n) => {
    const g = seen.get(n.id);
    return (
      g &&
      (g.height !== n.inclusionHeight || g.headerId !== n.blockId || g.timestamp !== n.timestamp)
    );
  });
  record(
    "streamConfirmedTransactions (history)",
    missing.length === 0 && extra.length === 0 && heightDiffs.length === 0 && expected.size > 0,
    `${small.length} addresses with <=500 tx; gql ${seen.size} tx in ${chunks} chunks, node transaction/byAddress ${expected.size}; missing ${missing.length}, extra ${extra.length}, height/headerId/timestamp diffs ${heightDiffs.length}`
  );
});

const right = results.filter((r) => r.ok).length;
console.log(`\n${right}/${results.length} right`);
if (args.out)
  writeFileSync(args.out, JSON.stringify({ gql: args.gql, node: NODE, results }, null, 2));
process.exitCode = right === results.length ? 0 : 1;
