import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SignedTransaction } from "@fleet-sdk/common";

const mocks = vi.hoisted(() => ({
  containsAtLeastOneOf: vi.fn(),
  addFromTx: vi.fn()
}));

// the stored settings never load, so the address the test sets is the one in use
vi.mock("webextension-polyfill", () => ({
  storage: { local: { get: () => new Promise(() => {}) } }
}));
vi.mock("@/database/utxosDbService", () => ({
  utxosDbService: {
    containsAtLeastOneOf: mocks.containsAtLeastOneOf,
    addFromTx: mocks.addFromTx
  }
}));

const DEFAULT_URL = "https://default.example.org/";
const SERVER_URL = "https://gql.example.org/";
const OTHER_URL = "https://other.example.org/";
const GENESIS = "11".repeat(32);
const TX_ID = "c0".repeat(32);
const WALLET_ID = 1;

const transaction: SignedTransaction = {
  id: TX_ID,
  inputs: [{ boxId: "a1".repeat(32), spendingProof: { proofBytes: "", extension: {} } }],
  dataInputs: [],
  outputs: []
};

type GqlRequest = { operationName?: string; query: string; url?: string };
let requests: GqlRequest[] = [];

/**
 * A GraphQL server that reports `network` and `genesis` for the network check and accepts
 * every transaction. `undefined` for `genesis` stands for a server that can't be reached.
 */
function serve(network: string, genesis: string | undefined, onCheck?: () => void) {
  requests = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as GqlRequest;
      requests.push({ ...body, url: String(url) });
      if (body.operationName === "info") {
        onCheck?.();
        if (!genesis) throw new TypeError("Failed to fetch");
        return Response.json({
          data: {
            info: { version: "0.4.4" },
            state: { network },
            blockHeaders: [{ headerId: genesis, mainChain: true }]
          }
        });
      }

      return Response.json({ data: { submitTransaction: TX_ID } });
    })
  );
}

const submitted = () => requests.filter((r) => r.operationName === "submitTransaction");

let service: typeof import("./graphQlService");

beforeEach(async () => {
  mocks.containsAtLeastOneOf.mockReset().mockResolvedValue(false);
  mocks.addFromTx.mockReset().mockResolvedValue(undefined);
  vi.stubEnv("NETWORK", "mainnet");
  vi.stubEnv("GRAPHQL_URL", DEFAULT_URL);
  vi.stubEnv("GENESIS_HEADER_ID", GENESIS);
  vi.resetModules();

  service = await import("./graphQlService");
  service.graphQLService.setUrl(SERVER_URL);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("server network check before submitting", () => {
  it("submits to a server of this chain and stores the outputs", async () => {
    serve("mainnet", GENESIS);

    await expect(service.graphQLService.submitTransaction(transaction, WALLET_ID)).resolves.toEqual(
      { success: true, transactionId: TX_ID }
    );
    expect(submitted()).toHaveLength(1);
    expect(mocks.addFromTx).toHaveBeenCalledExactlyOnceWith(transaction, WALLET_ID);
  });

  it("checks and submits to the server that is set", async () => {
    serve("mainnet", GENESIS);

    await service.graphQLService.submitTransaction(transaction, WALLET_ID);
    expect(requests.map((r) => `${r.operationName}@${r.url}`)).toEqual([
      `info@${SERVER_URL}`,
      `submitTransaction@${SERVER_URL}`
    ]);
  });

  it("doesn't submit when the server is changed while it is being checked", async () => {
    serve("mainnet", GENESIS, () => service.graphQLService.setUrl(OTHER_URL));

    await expect(service.graphQLService.submitTransaction(transaction, WALLET_ID)).rejects.toThrow(
      service.SERVER_CHANGED_ERROR
    );
    expect(requests.map((r) => `${r.operationName}@${r.url}`)).toEqual([`info@${SERVER_URL}`]);
    expect(submitted()).toEqual([]);
    expect(mocks.addFromTx).not.toHaveBeenCalled();
  });

  it("doesn't submit a retried transaction when the server is changed while it is being checked", async () => {
    mocks.containsAtLeastOneOf.mockResolvedValue(true);
    serve("mainnet", GENESIS, () => service.graphQLService.setUrl(OTHER_URL));

    await expect(service.graphQLService.submitTransaction(transaction, WALLET_ID)).rejects.toThrow(
      service.SERVER_CHANGED_ERROR
    );
    expect(submitted()).toEqual([]);
    expect(mocks.addFromTx).not.toHaveBeenCalled();
  });

  it("doesn't submit when the server is changed and set back while it is being checked", async () => {
    serve("mainnet", GENESIS, () => {
      service.graphQLService.setUrl(OTHER_URL);
      service.graphQLService.setUrl(SERVER_URL);
    });

    await expect(service.graphQLService.submitTransaction(transaction, WALLET_ID)).rejects.toThrow(
      service.SERVER_CHANGED_ERROR
    );
    expect(submitted()).toEqual([]);
    expect(mocks.addFromTx).not.toHaveBeenCalled();
  });

  it("doesn't submit a retried transaction when the server is changed and set back", async () => {
    mocks.containsAtLeastOneOf.mockResolvedValue(true);
    serve("mainnet", GENESIS, () => {
      service.graphQLService.setUrl(OTHER_URL);
      service.graphQLService.setUrl(SERVER_URL);
    });

    await expect(service.graphQLService.submitTransaction(transaction, WALLET_ID)).rejects.toThrow(
      service.SERVER_CHANGED_ERROR
    );
    expect(submitted()).toEqual([]);
    expect(mocks.addFromTx).not.toHaveBeenCalled();
  });

  it("submits when the server is set again to the same address", async () => {
    serve("mainnet", GENESIS, () => service.graphQLService.setUrl(SERVER_URL));

    await expect(service.graphQLService.submitTransaction(transaction, WALLET_ID)).resolves.toEqual(
      { success: true, transactionId: TX_ID }
    );
    expect(submitted()).toHaveLength(1);
  });

  it("counts each change of the server", () => {
    const before = service.graphQLService.urlChanges;

    service.graphQLService.setUrl(SERVER_URL);
    expect(service.graphQLService.urlChanges).toBe(before);
    service.graphQLService.setUrl(OTHER_URL);
    service.graphQLService.setUrl(SERVER_URL);
    expect(service.graphQLService.urlChanges).toBe(before + 2);
    expect(service.graphQLService.url).toBe(SERVER_URL);
  });

  it("checks the server once per server, not once per transaction", async () => {
    serve("mainnet", GENESIS);

    await service.graphQLService.submitTransaction(transaction, WALLET_ID);
    await service.graphQLService.submitTransaction(transaction, WALLET_ID);
    expect(requests.filter((r) => r.operationName === "info")).toHaveLength(1);
    expect(submitted()).toHaveLength(2);
  });

  it("doesn't submit to a server of another chain", async () => {
    serve("mainnet", "22".repeat(32));

    await expect(service.graphQLService.submitTransaction(transaction, WALLET_ID)).rejects.toThrow(
      service.WRONG_SERVER_NETWORK_ERROR
    );
    expect(submitted()).toEqual([]);
    expect(mocks.addFromTx).not.toHaveBeenCalled();
  });

  it("doesn't submit when the server can't be reached to check its network", async () => {
    serve("mainnet", undefined);

    await expect(service.graphQLService.submitTransaction(transaction, WALLET_ID)).rejects.toThrow(
      "The GraphQL server can't be reached to check its network: Failed to fetch"
    );
    expect(submitted()).toEqual([]);
    expect(mocks.addFromTx).not.toHaveBeenCalled();
  });
});
