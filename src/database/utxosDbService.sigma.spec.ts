import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SignedTransaction } from "@fleet-sdk/common";
import * as wasm from "ergo-lib-wasm-browser";
import { InternalRequest } from "@/extension/connector/rpc/protocol";
import type { IDbUtxo } from "@/types/database";

// A transaction built and serialized by sigma-rust, the library the wallet signs with, so the
// output ids are checked against something other than the Fleet code that computes them.

type Handler = (msg: { data?: unknown; sender: { tabId: number } }) => Promise<unknown>;

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  submitTransaction: vi.fn(),
  assertServerNetwork: vi.fn()
}));

vi.mock("ergo-lib-wasm-browser", async () =>
  (await import("../../tests/unit/ergoLibWasm")).loadErgoLib()
);
vi.mock("@/database/addressesDbService", () => ({ addressesDbService: {} }));

// the background script, for its signed transaction check on submission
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
vi.mock("@/database/migrations", () => ({ runMigrations: async () => {} }));
vi.mock("@/database/unlockSession", () => ({
  clearStaleMask: async () => {},
  EXPIRY_ALARM: "unlockSession:expiry"
}));
vi.mock("@/database/walletsDbService", () => ({ walletsDbService: {} }));
vi.mock("@/database/connectedDAppsDbService", () => ({
  connectedDAppsDbService: { getByOrigin: async () => ({ origin: ORIGIN, walletId: WALLET_ID }) }
}));
vi.mock("@/extension/background/ergoHandlers", () => ({ checkConnection: vi.fn() }));

const ORIGIN = "dapp.example";
const WALLET_ID = 1;

const OWN_TREE = "0008cd0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
const FOREIGN_TREE = "0008cd02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";

function unsignedJson() {
  return {
    inputs: [
      { boxId: "a1".repeat(32), extension: {} },
      { boxId: "b1".repeat(32), extension: { "0": "0e0101" } }
    ],
    dataInputs: [],
    outputs: [
      {
        value: "1000000",
        ergoTree: FOREIGN_TREE,
        creationHeight: 7,
        assets: [{ tokenId: "a2".repeat(32), amount: "10" }],
        additionalRegisters: { R5: "0e0102", R4: "0e0101", R6: "05c801" }
      },
      {
        value: "2000000",
        ergoTree: OWN_TREE,
        creationHeight: 7,
        assets: [
          { tokenId: "a3".repeat(32), amount: "1" },
          { tokenId: "a2".repeat(32), amount: "5" }
        ],
        additionalRegisters: {}
      }
    ]
  };
}

/** The transaction signed by sigma-rust, and its EIP-12 form as a page receives it. */
function sigmaRustTx() {
  const unsigned = wasm.UnsignedTransaction.from_json(JSON.stringify(unsignedJson()));
  const signed = wasm.Transaction.from_unsigned_tx(unsigned, [new Uint8Array(), new Uint8Array()]);
  const eip12 = JSON.parse(JSON.stringify(signed.to_js_eip12())) as SignedTransaction;

  return { signed, eip12 };
}

let service: typeof import("./utxosDbService");

beforeEach(async () => {
  vi.resetModules();
  mocks.handlers.clear();
  mocks.assertServerNetwork.mockReset().mockResolvedValue(undefined);
  mocks.submitTransaction
    .mockReset()
    .mockImplementation(async (tx: SignedTransaction) => ({ success: true, transactionId: tx.id }));

  service = await import("./utxosDbService");
});

describe("output ids of a transaction signed by sigma-rust", () => {
  it("are the computed ones, after a JSON round trip", () => {
    const { signed, eip12 } = sigmaRustTx();
    const ids = service.computeOutputBoxIds(eip12);

    expect(eip12.outputs).toHaveLength(2);
    eip12.outputs.forEach((output, i) => {
      expect(output.boxId).toBe(ids[i]);
      expect(output.transactionId).toBe(eip12.id);
      expect(output.index).toBe(i);
      expect(signed.outputs().get(i).box_id().to_str()).toBe(ids[i]);
    });
  });

  it("are the ids stored outputs are checked against", () => {
    const { signed, eip12 } = sigmaRustTx();

    eip12.outputs.forEach((output, i) => {
      const id = signed.outputs().get(i).box_id().to_str();
      const row: IDbUtxo = {
        id,
        confirmed: false,
        locked: false,
        spentTxId: eip12.id,
        walletId: WALLET_ID,
        content: { ...output, confirmed: false } as IDbUtxo["content"]
      };

      expect(service.hasVerifiedContent(row)).toBe(true);
      expect(service.hasVerifiedContent({ ...row, id: "e1".repeat(32) })).toBe(false);
    });
  });

  it("pass the signed transaction check on submission", async () => {
    const { eip12 } = sigmaRustTx();
    await import("@/extension/background/background");
    const submit = mocks.handlers.get(InternalRequest.SubmitTransaction)!;

    await expect(
      submit({ data: { transaction: eip12, payload: { origin: ORIGIN } }, sender: { tabId: 1 } })
    ).resolves.toEqual({ success: true, data: eip12.id });
    expect(mocks.submitTransaction).toHaveBeenCalledExactlyOnceWith(eip12, WALLET_ID);
  });
});
