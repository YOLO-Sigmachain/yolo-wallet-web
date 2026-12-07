import { omit } from "es-toolkit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SignedTransaction } from "@fleet-sdk/common";
import { blake2b256, hex } from "@fleet-sdk/crypto";
import { serializeBox, serializeTransaction } from "@fleet-sdk/serializer";
import { InternalRequest } from "../connector/rpc/protocol";

// Submission checks with the real serializer, so transaction and box ids are the real ones.
// The window queueing and the other requests are covered in background.spec.ts.

type Handler = (msg: { data?: unknown; sender: { tabId: number } }) => Promise<unknown>;

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  submitTransaction: vi.fn(),
  assertServerNetwork: vi.fn()
}));

vi.mock("webext-bridge", () => ({ isInternalEndpoint: () => true }));
vi.mock("webext-bridge/background", () => ({
  onMessage: (id: string, handler: Handler) => mocks.handlers.set(id, handler),
  sendMessage: vi.fn()
}));
vi.mock("@/common/browser", () => ({
  browser: {
    runtime: { onInstalled: { addListener: () => {} }, onStartup: { addListener: () => {} } },
    storage: { local: { setAccessLevel: async () => {} } }
  }
}));
vi.mock("@/common/uiHelpers", () => ({ createWindow: vi.fn() }));
vi.mock("@/chains/ergo/services/graphQlService", () => ({
  graphQLService: {
    assertServerNetwork: mocks.assertServerNetwork,
    submitTransaction: mocks.submitTransaction
  }
}));
vi.mock("@/database/addressesDbService", () => ({ addressesDbService: {} }));
vi.mock("@/database/migrations", () => ({ runMigrations: async () => {} }));
vi.mock("@/database/unlockSession", () => ({
  clearStaleMask: async () => {},
  EXPIRY_ALARM: "unlockSession:expiry"
}));
vi.mock("@/database/walletsDbService", () => ({ walletsDbService: {} }));
vi.mock("@/database/connectedDAppsDbService", () => ({
  connectedDAppsDbService: { getByOrigin: async () => ({ origin: ORIGIN, walletId: WALLET_ID }) }
}));
vi.mock("./ergoHandlers", () => ({ checkConnection: vi.fn() }));

const ORIGIN = "dapp.example";
const WALLET_ID = 1;
const INVALID = { success: false, error: { code: -1, info: "Invalid signed transaction." } };

const OWN_TREE = "0008cd0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
const FOREIGN_TREE = "0008cd02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";

function candidate(ergoTree: string, value: string) {
  return {
    value,
    ergoTree,
    creationHeight: 2,
    assets: [{ tokenId: "a2".repeat(32), amount: "10" }],
    additionalRegisters: { R4: "0e0101" }
  };
}

/**
 * A signed transaction as the wallet returns it to a page: the id is the hash of the
 * transaction without proofs, and each output carries its box id, tx id and index.
 */
function honestTx(): SignedTransaction {
  const inputs = [{ boxId: "a1".repeat(32), extension: {} }];
  const candidates = [candidate(FOREIGN_TREE, "1000000"), candidate(OWN_TREE, "2000000")];
  const id = hex.encode(
    blake2b256(serializeTransaction({ inputs, dataInputs: [], outputs: candidates }).toBytes())
  );

  return {
    id,
    inputs: inputs.map(({ boxId }) => ({
      boxId,
      spendingProof: { proofBytes: "", extension: {} }
    })),
    dataInputs: [],
    outputs: candidates.map((c, index) => {
      const box = { ...c, transactionId: id, index };
      return { ...box, boxId: hex.encode(blake2b256(serializeBox(box).toBytes())) };
    })
  };
}

function submit(transaction: unknown) {
  const handler = mocks.handlers.get(InternalRequest.SubmitTransaction)!;
  return handler({ data: { transaction, payload: { origin: ORIGIN } }, sender: { tabId: 1 } });
}

beforeEach(async () => {
  vi.resetModules();
  mocks.handlers.clear();
  mocks.assertServerNetwork.mockReset().mockResolvedValue(undefined);
  mocks.submitTransaction
    .mockReset()
    .mockImplementation(async (tx: SignedTransaction) => ({ success: true, transactionId: tx.id }));

  await import("./background");
});

describe("signed transaction validation on submission", () => {
  it("submits a transaction signed by the wallet and handed back unchanged", async () => {
    const tx = honestTx();

    await expect(submit(tx)).resolves.toEqual({ success: true, data: tx.id });
    expect(mocks.submitTransaction).toHaveBeenCalledExactlyOnceWith(tx, WALLET_ID);
  });

  it("submits a transaction whose outputs leave out their box id, tx id and index", async () => {
    const tx = honestTx();
    const stripped = {
      ...tx,
      outputs: tx.outputs.map((o) => omit(o, ["boxId", "transactionId", "index"]))
    };

    await expect(submit(stripped)).resolves.toEqual({ success: true, data: tx.id });
    expect(mocks.submitTransaction).toHaveBeenCalledOnce();
  });

  it.each([
    ["box id", { boxId: "e1".repeat(32) }],
    ["tx id", { transactionId: "d0".repeat(32) }],
    ["index", { index: 0 }],
    ["index given as text", { index: "1" }]
  ])("refuses an output whose %s isn't the computed one", async (_, change) => {
    const tx = honestTx();
    tx.outputs[1] = { ...tx.outputs[1], ...change } as SignedTransaction["outputs"][number];

    await expect(submit(tx)).resolves.toEqual(INVALID);
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
  });

  it("refuses outputs whose box ids are swapped", async () => {
    const honest = honestTx();
    const [first, second] = honest.outputs;
    const tx = {
      ...honest,
      outputs: [
        { ...first, boxId: second.boxId },
        { ...second, boxId: first.boxId }
      ]
    };

    await expect(submit(tx)).resolves.toEqual(INVALID);
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
  });

  it.each([
    ["isn't the computed one", "d1".repeat(32)],
    ["is left out", undefined]
  ])("refuses a transaction whose id %s", async (_, id) => {
    const tx = { ...honestTx(), id };

    await expect(submit(tx)).resolves.toEqual(INVALID);
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
  });

  it("refuses a transaction whose output was changed after signing", async () => {
    const tx = honestTx();
    tx.outputs[1] = { ...tx.outputs[1], value: "2000001" };

    await expect(submit(tx)).resolves.toEqual(INVALID);
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
  });
});

describe("background submission handler's own server network check", () => {
  it("refuses to submit when the server is on another network", async () => {
    const message =
      "The GraphQL server is not on this wallet's network. Change it in the settings.";
    mocks.assertServerNetwork.mockRejectedValue(new Error(message));

    await expect(submit(honestTx())).resolves.toEqual({
      success: false,
      error: { code: 1, info: message }
    });
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
  });
});
