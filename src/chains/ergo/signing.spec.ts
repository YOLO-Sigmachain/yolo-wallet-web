import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  EIP12UnsignedInput,
  EIP12UnsignedTransaction,
  SignedTransaction
} from "@fleet-sdk/common";
import { ErgoMessage } from "@fleet-sdk/core";
import { blake2b256, hex } from "@fleet-sdk/crypto";
import { serializeBox } from "@fleet-sdk/serializer";

const SERVER_URL = "https://gql.example.org/";
const SERVER_CHANGED =
  "The GraphQL server was changed while the transaction was being handled, so it was stopped. Try again.";

const mocks = vi.hoisted(() => {
  let serverUrl = "";
  let urlChanges = 0;

  return {
    /** The server in use; setting another one counts as a change, as the service does. */
    get serverUrl() {
      return serverUrl;
    },
    set serverUrl(url: string) {
      if (url !== serverUrl) urlChanges++;
      serverUrl = url;
    },
    get urlChanges() {
      return urlChanges;
    },
    wallet: { id: 1, type: "standard", publicKey: "", settings: { defaultChangeIndex: 0 } },
    isBoxUnspent: vi.fn(),
    assertServerNetwork: vi.fn(),
    getPrivateDeriver: vi.fn(),
    getAddressesByWalletId: vi.fn(),
    getHdKey: vi.fn(),
    getByIds: vi.fn(),
    signTransaction: vi.fn(),
    signInputs: vi.fn(),
    signMessage: vi.fn()
  };
});

// only the constants of the trees below are read, by the address extraction
vi.mock("ergo-lib-wasm-browser", () => ({
  ErgoTree: {
    from_base16_bytes: (tree: string) => {
      const constants = tree === COLL_BYTE_TREE ? [`0e21${PK}`] : [];
      return {
        constants_len: () => constants.length,
        get_constant: (i: number) => ({ encode_to_base16: () => constants[i] })
      };
    }
  }
}));
// the store holds the wallet in `mocks.wallet`, which a test may change
vi.mock("@/stores/walletStore", () => ({ useWalletStore: () => mocks.wallet }));
vi.mock("@/stores/appStore", () => ({
  useAppStore: () => ({ settings: { ledger: { transport: "webusb" } } })
}));
vi.mock("@/common/objectPool", () => ({ hdKeyPool: { get: mocks.getHdKey } }));
vi.mock("@/database/addressesDbService", () => ({
  addressesDbService: {
    getByWalletId: mocks.getAddressesByWalletId,
    getByWalletIdAndScripts: async () => [{ script: OWN_ADDRESS, index: 0 }]
  }
}));
// the box id computation is the real one
vi.mock("@/database/utxosDbService", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/database/utxosDbService")>()),
  utxosDbService: { getByIds: mocks.getByIds }
}));
vi.mock("webextension-polyfill", () => ({ storage: { local: { get: async () => ({}) } } }));
// the box check runs the real service against the server below, unless a test replaces it
vi.mock("./services/graphQlService", () => ({
  SERVER_CHANGED_ERROR: SERVER_CHANGED,
  graphQLService: {
    get url() {
      return mocks.serverUrl;
    },
    get urlChanges() {
      return mocks.urlChanges;
    },
    isBoxUnspent: mocks.isBoxUnspent,
    assertServerNetwork: mocks.assertServerNetwork,
    getHeaders: async () => []
  }
}));
vi.mock("./transaction/prover", () => {
  class Prover {
    from = () => this;
    useLedger = () => this;
    withTransport = () => this;
    changeIndex = () => this;
    setHeaders = () => this;
    setCallback = () => this;
    signTransaction = mocks.signTransaction;
    signInputs = mocks.signInputs;
    signMessage = mocks.signMessage;
  }

  return { Prover, getPrivateDeriver: mocks.getPrivateDeriver };
});

// the same key as a YOLO mainnet (prefix 32) P2PK address, which this build uses by default
const PK = "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
const OWN_TREE = `0008cd${PK}`;
const OWN_ADDRESS = "5tDcyTdyNQGaarUemFUygy9FNFcdEn1qNu9xdJmVc46Y6qrKyXV1";
const FOREIGN_TREE = "0008cd02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";
/**
 * `proveDlog(decodePoint(key))` with the same key held as a `Coll[Byte]` constant, which the
 * address extraction doesn't recognise, so the wallet signs it with its default key.
 */
const COLL_BYTE_TREE = `10010e21${PK}cdee7300`;

const ERGO_BOX = "e1".repeat(32); // exists on Ergo, not on YOLO
const YOLO_BOX = "a1".repeat(32);

function input(boxId: string, ergoTree = OWN_TREE, transactionId = "f0".repeat(32)) {
  return {
    boxId,
    transactionId,
    index: 0,
    value: "1000000000",
    ergoTree,
    creationHeight: 1,
    assets: [],
    additionalRegisters: {},
    extension: {}
  } as EIP12UnsignedInput;
}

function tx(...inputs: EIP12UnsignedInput[]): EIP12UnsignedTransaction {
  return { inputs, dataInputs: [], outputs: [] };
}

const SIGNED_TX_ID = "c0".repeat(32);

function signed(id: string, ...outputs: SignedTransaction["outputs"]): SignedTransaction {
  return { id, inputs: [], dataInputs: [], outputs };
}

/** An output box of a signed transaction, with its real box id. */
function outputOf(transactionId: string, index: number): SignedTransaction["outputs"][number] {
  const box = {
    boxId: "",
    transactionId,
    index,
    value: "900000000",
    ergoTree: OWN_TREE,
    creationHeight: 2,
    assets: [{ tokenId: "a2".repeat(32), amount: "10" }],
    additionalRegisters: { R4: "0e0101" }
  };

  return { ...box, boxId: hex.encode(blake2b256(serializeBox(box).toBytes())) };
}

type ChainBox = { boxId: string; spent?: boolean; beingSpent?: boolean };
type MempoolBox = { boxId: string; beingSpent?: boolean };
type GqlRequest = { operationName?: string; query: string; variables?: Record<string, unknown> };

let requests: GqlRequest[] = [];

/**
 * A GraphQL server that answers box queries as ergo-graphql does. The top-level `boxes` list
 * holds the boxes on chain, filtered by `spent` when the query gives it, and `mempool.boxes`
 * holds the outputs of waiting transactions. `beingSpent` is reported but filters nothing.
 */
function serve(chain: ChainBox[], mempool: MempoolBox[] = []) {
  requests = [];
  const fetch = async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as GqlRequest;
    requests.push(body);

    const ids = body.variables?.boxIds as string[] | undefined;
    const byId = (box: { boxId: string }) => !ids || ids.includes(box.boxId);
    const [onChain, pool = ""] = body.query.split(/mempool\s*\{/);
    const spentArg = /\bboxes\(([^)]*)\)/.exec(onChain)?.[1].match(/spent:\s*(\$\w+|true|false)/);
    const spentValue = spentArg?.[1].startsWith("$")
      ? body.variables?.[spentArg[1].slice(1)]
      : spentArg && spentArg[1] === "true";
    const spentFilter = (box: ChainBox) =>
      typeof spentValue !== "boolean" || !!box.spent === spentValue;
    const reported = ({ boxId, beingSpent }: MempoolBox) => ({ boxId, beingSpent: !!beingSpent });

    const data: Record<string, unknown> = {};
    if (/\bboxes\(/.test(onChain)) {
      data.boxes = chain.filter(byId).filter(spentFilter).map(reported);
    }
    if (/\bboxes\(/.test(pool)) data.mempool = { boxes: mempool.filter(byId).map(reported) };

    return Response.json({ data });
  };

  vi.stubGlobal("fetch", vi.fn(fetch));
}

/** A backend that knows only the given boxes, unspent on chain. */
function backendWith(...boxIds: string[]) {
  serve(boxIds.map((boxId) => ({ boxId })));
}

type Signing = typeof import("./signing");
type SigningParams = Parameters<Signing["signTransaction"]>[0];

/** The module, whose `signTransaction` signs for the open wallet unless a test names one. */
let signing: Omit<Signing, "signTransaction"> & {
  signTransaction: (
    params: Omit<SigningParams, "walletId"> & Partial<Pick<SigningParams, "walletId">>
  ) => ReturnType<Signing["signTransaction"]>;
};

const WALLET_ID = 1;

beforeEach(async () => {
  mocks.serverUrl = SERVER_URL;
  mocks.wallet.id = WALLET_ID;
  mocks.wallet.type = "standard";
  mocks.wallet.publicKey = "";
  mocks.getAddressesByWalletId
    .mockReset()
    .mockImplementation(async () => [{ script: OWN_ADDRESS, index: 0 }]);
  mocks.getHdKey.mockReset();
  mocks.getByIds.mockReset().mockResolvedValue([]);
  mocks.assertServerNetwork.mockReset().mockResolvedValue(undefined);
  mocks.getPrivateDeriver.mockReset().mockResolvedValue({});
  mocks.signTransaction.mockReset().mockImplementation(async () => signed(SIGNED_TX_ID));
  mocks.signInputs.mockReset().mockResolvedValue([]);
  mocks.signMessage.mockReset().mockReturnValue(new Uint8Array([1]));

  vi.stubEnv("NETWORK", "mainnet");
  vi.stubEnv("GRAPHQL_URL", SERVER_URL);
  vi.resetModules();

  const { graphQLService } = await vi.importActual<typeof import("./services/graphQlService")>(
    "./services/graphQlService"
  );
  mocks.isBoxUnspent
    .mockReset()
    .mockImplementation((boxId: string) => graphQLService.isBoxUnspent(boxId));
  serve([]);

  const module = await import("./signing");
  signing = {
    ...module,
    signTransaction: (params) => module.signTransaction({ walletId: WALLET_ID, ...params })
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("input check before signing", () => {
  it("refuses a page-supplied box the backend doesn't know", async () => {
    backendWith(YOLO_BOX);

    await expect(signing.signTransaction({ transaction: tx(input(ERGO_BOX)) })).rejects.toThrow(
      `Input ${ERGO_BOX} is not an unspent box on this network`
    );
    expect(mocks.signTransaction).not.toHaveBeenCalled();
  });

  it("signs a box the backend knows as unspent", async () => {
    backendWith(YOLO_BOX);

    await expect(signing.signTransaction({ transaction: tx(input(YOLO_BOX)) })).resolves.toEqual(
      signed(SIGNED_TX_ID)
    );
    expect(mocks.isBoxUnspent).toHaveBeenCalledExactlyOnceWith(YOLO_BOX);
    expect(requests).toEqual([
      expect.objectContaining({
        operationName: "unspentBoxCheck",
        variables: { boxIds: [YOLO_BOX] }
      })
    ]);
  });

  it("signs a box that is unspent on chain and being spent by a waiting transaction", async () => {
    // a cancel spends again the inputs of the waiting transaction, which the wallet's store
    // holds without content
    mocks.getByIds.mockResolvedValue([{ id: YOLO_BOX, locked: true }]);
    serve([{ boxId: YOLO_BOX, beingSpent: true }]);

    await expect(signing.signTransaction({ transaction: tx(input(YOLO_BOX)) })).resolves.toEqual(
      signed(SIGNED_TX_ID)
    );
    expect(mocks.isBoxUnspent).toHaveBeenCalledExactlyOnceWith(YOLO_BOX);
    expect(mocks.signTransaction).toHaveBeenCalledOnce();
  });

  it("signs a mempool output that another waiting transaction spends", async () => {
    const pendingOutput = "b4".repeat(32);
    serve([], [{ boxId: pendingOutput, beingSpent: true }]);

    await expect(
      signing.signTransaction({ transaction: tx(input(pendingOutput)) })
    ).resolves.toEqual(signed(SIGNED_TX_ID));
    expect(mocks.isBoxUnspent).toHaveBeenCalledExactlyOnceWith(pendingOutput);
    expect(mocks.signTransaction).toHaveBeenCalledOnce();
  });

  it("refuses a box the backend reports as spent on chain", async () => {
    serve([{ boxId: YOLO_BOX, spent: true }]);

    await expect(signing.signTransaction({ transaction: tx(input(YOLO_BOX)) })).rejects.toThrow(
      `Input ${YOLO_BOX} is not an unspent box on this network`
    );
    expect(requests).toHaveLength(1);
    expect(requests[0].query).toMatch(/\{ boxes\(spent: false, boxIds: \$boxIds\)/);
    expect(mocks.signTransaction).not.toHaveBeenCalled();
  });

  it("refuses a box when the backend answers with other boxes", async () => {
    const data = {
      boxes: [{ boxId: "ff".repeat(32) }],
      mempool: { boxes: [{ boxId: "ee".repeat(32) }] }
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ data }))
    );

    await expect(signing.signTransaction({ transaction: tx(input(YOLO_BOX)) })).rejects.toThrow(
      `Input ${YOLO_BOX} is not an unspent box on this network`
    );
    expect(mocks.signTransaction).not.toHaveBeenCalled();
  });

  it("signs an input chained from a transaction signed earlier in the session", async () => {
    backendWith(YOLO_BOX);
    const txId = "c1".repeat(32);
    const output = outputOf(txId, 1);
    mocks.signTransaction.mockResolvedValueOnce(signed(txId, outputOf(txId, 0), output));
    await signing.signTransaction({ transaction: tx(input(YOLO_BOX)) });
    mocks.isBoxUnspent.mockClear();

    const chained = input(output.boxId, OWN_TREE, txId);
    await expect(signing.signTransaction({ transaction: tx(chained) })).resolves.toBeDefined();
    expect(mocks.isBoxUnspent).not.toHaveBeenCalled();
  });

  it("checks an input that names a signed transaction but isn't one of its outputs", async () => {
    backendWith(YOLO_BOX);
    const txId = "c1".repeat(32);
    mocks.signTransaction.mockResolvedValueOnce(signed(txId, outputOf(txId, 0)));
    await signing.signTransaction({ transaction: tx(input(YOLO_BOX)) });
    mocks.isBoxUnspent.mockClear();
    mocks.signTransaction.mockClear();

    const unknown = "b2".repeat(32);
    await expect(
      signing.signTransaction({ transaction: tx(input(unknown, OWN_TREE, txId)) })
    ).rejects.toThrow(`Input ${unknown} is not an unspent box on this network`);
    expect(mocks.isBoxUnspent).toHaveBeenCalledExactlyOnceWith(unknown);
    expect(mocks.signTransaction).not.toHaveBeenCalled();
  });

  it("does not accept chained inputs from transactions it didn't sign", async () => {
    backendWith();

    const chained = input("b2".repeat(32), OWN_TREE, "d0".repeat(32));
    await expect(signing.signTransaction({ transaction: tx(chained) })).rejects.toThrow(
      "is not an unspent box on this network"
    );
  });

  it("refuses to sign when the backend can't be reached", async () => {
    mocks.isBoxUnspent.mockRejectedValue(new TypeError("Failed to fetch"));

    await expect(signing.signTransaction({ transaction: tx(input(YOLO_BOX)) })).rejects.toThrow(
      /can't be reached.*Failed to fetch/
    );
    expect(mocks.signTransaction).not.toHaveBeenCalled();
  });

  /** A pending output row as `addFromTx` stores it. */
  function storedOutput(output: SignedTransaction["outputs"][number], id = output.boxId) {
    return {
      id,
      confirmed: false,
      locked: false,
      spentTxId: output.transactionId,
      walletId: WALLET_ID,
      content: { ...output, confirmed: false }
    };
  }

  it("accepts a pending output the wallet stored, without the backend", async () => {
    // the change of a submitted transaction that isn't mined yet, spent by the next one
    const change = outputOf("c2".repeat(32), 1);
    mocks.getByIds.mockResolvedValue([storedOutput(change)]);
    backendWith();

    await expect(
      signing.signTransaction({ transaction: tx(input(change.boxId)) })
    ).resolves.toBeDefined();
    expect(mocks.isBoxUnspent).not.toHaveBeenCalled();
  });

  it("checks on the server a stored output whose content does not give back its id", async () => {
    const stored = "b3".repeat(32);
    const output = { ...outputOf("c2".repeat(32), 1), boxId: stored };
    mocks.getByIds.mockResolvedValue([storedOutput(output)]);
    backendWith();

    await expect(signing.signTransaction({ transaction: tx(input(stored)) })).rejects.toThrow(
      `Input ${stored} is not an unspent box on this network`
    );
    expect(mocks.isBoxUnspent).toHaveBeenCalledExactlyOnceWith(stored);
    expect(mocks.signTransaction).not.toHaveBeenCalled();
  });

  it("signs a stored output whose content does not give back its id once the server knows it", async () => {
    const stored = "b3".repeat(32);
    const output = { ...outputOf("c2".repeat(32), 1), boxId: stored };
    mocks.getByIds.mockResolvedValue([storedOutput(output)]);
    backendWith(stored);

    await expect(
      signing.signTransaction({ transaction: tx(input(stored)) })
    ).resolves.toBeDefined();
    expect(mocks.isBoxUnspent).toHaveBeenCalledExactlyOnceWith(stored);
  });

  it("doesn't accept a stored box without content that the backend doesn't know", async () => {
    mocks.getByIds.mockResolvedValue([{ id: YOLO_BOX, locked: true }]);
    backendWith();

    await expect(signing.signTransaction({ transaction: tx(input(YOLO_BOX)) })).rejects.toThrow(
      "is not an unspent box on this network"
    );
  });

  it("checks every input, not only the wallet's own", async () => {
    const foreign = "f1".repeat(32);
    backendWith(YOLO_BOX);
    const transaction = tx(input(YOLO_BOX), input(foreign, FOREIGN_TREE));

    await expect(signing.signTransaction({ transaction })).rejects.toThrow(
      `Input ${foreign} is not an unspent box on this network`
    );
    expect(mocks.isBoxUnspent).toHaveBeenCalledTimes(2);
    expect(mocks.signTransaction).not.toHaveBeenCalled();
  });

  it("checks an input whose script holds the key in a form it doesn't extract", async () => {
    backendWith(YOLO_BOX);

    await expect(
      signing.signTransaction({ transaction: tx(input(ERGO_BOX, COLL_BYTE_TREE)) })
    ).rejects.toThrow(`Input ${ERGO_BOX} is not an unspent box on this network`);
    expect(mocks.signTransaction).not.toHaveBeenCalled();
  });

  it("refuses to sign more inputs than it checks", async () => {
    const ids = Array.from({ length: 257 }, (_, i) => i.toString(16).padStart(64, "0"));
    backendWith(...ids);

    await expect(
      signing.signTransaction({ transaction: tx(...ids.map((id) => input(id))) })
    ).rejects.toThrow("257 inputs to sign, more than the 256 that can be checked");
    expect(mocks.isBoxUnspent).not.toHaveBeenCalled();
    expect(mocks.signTransaction).not.toHaveBeenCalled();

    await expect(
      signing.signTransaction({ transaction: tx(...ids.slice(1).map((id) => input(id))) })
    ).resolves.toBeDefined();
  });

  it("refuses to sign when the backend checks take longer than 30 s", async () => {
    vi.useFakeTimers();
    mocks.isBoxUnspent.mockReturnValue(new Promise(() => {}));

    let settled = false;
    const signing$ = signing.signTransaction({ transaction: tx(input(YOLO_BOX)) });
    signing$.catch(() => {}).finally(() => (settled = true));
    const result = expect(signing$).rejects.toThrow("The inputs could not be checked within 30 s");

    await vi.advanceTimersByTimeAsync(29_999);
    expect(mocks.isBoxUnspent).toHaveBeenCalledOnce();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await result;
    expect(mocks.signTransaction).not.toHaveBeenCalled();
  });

  describe("sign_tx_input", () => {
    it("refuses a selected input the backend doesn't know", async () => {
      backendWith(YOLO_BOX);
      const transaction = tx(input(YOLO_BOX), input(ERGO_BOX));

      await expect(signing.signTransaction({ transaction, inputsToSign: [1] })).rejects.toThrow(
        `Input ${ERGO_BOX} is not an unspent box on this network`
      );
      expect(mocks.signInputs).not.toHaveBeenCalled();
    });

    it("checks only the selected inputs", async () => {
      backendWith(YOLO_BOX);
      const transaction = tx(input(YOLO_BOX), input(ERGO_BOX));

      await expect(
        signing.signTransaction({ transaction, inputsToSign: [0] })
      ).resolves.toBeDefined();
      expect(mocks.signInputs).toHaveBeenCalledOnce();
    });
  });
});

describe("server network check before signing", () => {
  const WRONG_NETWORK =
    "The GraphQL server is not on this wallet's network. Change it in the settings.";
  const UNREACHABLE = "The GraphQL server can't be reached to check its network: Failed to fetch";

  it.each([
    ["is on another network", WRONG_NETWORK],
    ["can't be reached", UNREACHABLE]
  ])("refuses to sign a transaction when the server %s", async (_, message) => {
    backendWith(YOLO_BOX);
    mocks.assertServerNetwork.mockRejectedValue(new Error(message));

    await expect(signing.signTransaction({ transaction: tx(input(YOLO_BOX)) })).rejects.toThrow(
      message
    );
    expect(mocks.getPrivateDeriver).not.toHaveBeenCalled();
    expect(mocks.isBoxUnspent).not.toHaveBeenCalled();
    expect(mocks.signTransaction).not.toHaveBeenCalled();
  });

  it("refuses to sign selected inputs when the server is on another network", async () => {
    backendWith(YOLO_BOX);
    mocks.assertServerNetwork.mockRejectedValue(new Error(WRONG_NETWORK));

    await expect(
      signing.signTransaction({ transaction: tx(input(YOLO_BOX)), inputsToSign: [0] })
    ).rejects.toThrow(WRONG_NETWORK);
    expect(mocks.getPrivateDeriver).not.toHaveBeenCalled();
    expect(mocks.signInputs).not.toHaveBeenCalled();
  });

  it("refuses to sign when the server is changed while it is being checked", async () => {
    backendWith(YOLO_BOX);
    mocks.assertServerNetwork.mockImplementation(async () => {
      mocks.serverUrl = "https://other.example.org/";
    });

    await expect(signing.signTransaction({ transaction: tx(input(YOLO_BOX)) })).rejects.toThrow(
      SERVER_CHANGED
    );
    expect(mocks.signTransaction).not.toHaveBeenCalled();
  });

  it("refuses to sign selected inputs when the server is changed while it is being checked", async () => {
    backendWith(YOLO_BOX);
    mocks.assertServerNetwork.mockImplementation(async () => {
      mocks.serverUrl = "https://other.example.org/";
    });

    await expect(
      signing.signTransaction({ transaction: tx(input(YOLO_BOX)), inputsToSign: [0] })
    ).rejects.toThrow(SERVER_CHANGED);
    expect(mocks.signInputs).not.toHaveBeenCalled();
  });

  it("refuses to sign when the server is changed and set back while the inputs are checked", async () => {
    backendWith(YOLO_BOX);
    mocks.isBoxUnspent.mockImplementation(async () => {
      mocks.serverUrl = "https://other.example.org/";
      mocks.serverUrl = SERVER_URL;
      return true;
    });

    await expect(signing.signTransaction({ transaction: tx(input(YOLO_BOX)) })).rejects.toThrow(
      SERVER_CHANGED
    );
    expect(mocks.signTransaction).not.toHaveBeenCalled();
  });

  it("signs when the server is set again to the same address", async () => {
    backendWith(YOLO_BOX);
    mocks.assertServerNetwork.mockImplementation(async () => {
      mocks.serverUrl = SERVER_URL;
    });

    await expect(signing.signTransaction({ transaction: tx(input(YOLO_BOX)) })).resolves.toEqual(
      signed(SIGNED_TX_ID)
    );
  });

  it("checks the server once for each transaction it signs", async () => {
    backendWith(YOLO_BOX);

    await expect(signing.signTransaction({ transaction: tx(input(YOLO_BOX)) })).resolves.toEqual(
      signed(SIGNED_TX_ID)
    );
    expect(mocks.assertServerNetwork).toHaveBeenCalledOnce();
    expect(mocks.signTransaction).toHaveBeenCalledOnce();
  });
});

describe("wallet a transaction is signed for", () => {
  const WALLET_CHANGED =
    "The wallet was changed while the transaction was being handled, so it was not signed. Try again.";

  it("signs with the keys and addresses of the wallet it is given", async () => {
    backendWith(YOLO_BOX);

    await expect(
      signing.signTransaction({ transaction: tx(input(YOLO_BOX)), walletId: 1, password: "pw" })
    ).resolves.toEqual(signed(SIGNED_TX_ID));
    expect(mocks.getAddressesByWalletId).toHaveBeenCalledExactlyOnceWith(1);
    expect(mocks.getPrivateDeriver).toHaveBeenCalledExactlyOnceWith(1, "pw");
  });

  it("refuses to sign for a wallet that is not the open one", async () => {
    backendWith(YOLO_BOX);
    mocks.wallet.id = 2;

    await expect(
      signing.signTransaction({ transaction: tx(input(YOLO_BOX)), walletId: 1 })
    ).rejects.toThrow(WALLET_CHANGED);
    expect(mocks.getAddressesByWalletId).not.toHaveBeenCalled();
    expect(mocks.getPrivateDeriver).not.toHaveBeenCalled();
    expect(mocks.signTransaction).not.toHaveBeenCalled();
  });

  it("refuses to sign when no wallet is open", async () => {
    backendWith(YOLO_BOX);
    mocks.wallet.id = 0;

    await expect(
      signing.signTransaction({ transaction: tx(input(YOLO_BOX)), walletId: 0 })
    ).rejects.toThrow(WALLET_CHANGED);
    expect(mocks.getPrivateDeriver).not.toHaveBeenCalled();
  });

  it("refuses to sign when the wallet is changed while the server is checked", async () => {
    backendWith(YOLO_BOX);
    mocks.assertServerNetwork.mockImplementation(async () => {
      mocks.wallet.id = 2;
    });

    await expect(signing.signTransaction({ transaction: tx(input(YOLO_BOX)) })).rejects.toThrow(
      WALLET_CHANGED
    );
    expect(mocks.getAddressesByWalletId).not.toHaveBeenCalled();
    expect(mocks.getPrivateDeriver).not.toHaveBeenCalled();
    expect(mocks.signTransaction).not.toHaveBeenCalled();
  });

  it("refuses to sign when the wallet is changed while its addresses are read", async () => {
    backendWith(YOLO_BOX);
    mocks.getAddressesByWalletId.mockImplementation(async () => {
      mocks.wallet.id = 2;
      mocks.wallet.type = "ledger";
      return [{ script: OWN_ADDRESS, index: 0 }];
    });

    await expect(signing.signTransaction({ transaction: tx(input(YOLO_BOX)) })).rejects.toThrow(
      WALLET_CHANGED
    );
    expect(mocks.getHdKey).not.toHaveBeenCalled();
    expect(mocks.getPrivateDeriver).not.toHaveBeenCalled();
    expect(mocks.signTransaction).not.toHaveBeenCalled();
  });

  it("signs with the Ledger key of the wallet it is given", async () => {
    backendWith(YOLO_BOX);
    mocks.wallet.type = "ledger";
    mocks.wallet.publicKey = "ledger-key-1";

    await expect(
      signing.signTransaction({ transaction: tx(input(YOLO_BOX)), walletId: 1 })
    ).resolves.toEqual(signed(SIGNED_TX_ID));
    expect(mocks.getHdKey).toHaveBeenCalledExactlyOnceWith("ledger-key-1");
    expect(mocks.getPrivateDeriver).not.toHaveBeenCalled();
  });

  it("is given the reviewed wallet by the signing screen", () => {
    const component = readFileSync(
      new URL("../../components/transaction/TransactionSign.vue", import.meta.url),
      "utf8"
    );

    expect(component).toContain("const walletId = targetWalletId.value;");
    expect(component).toMatch(/signTransaction\(\{\s*transaction: props\.transaction,\s*walletId,/);
    expect(component).toContain("broadcastTransaction(signed, walletId)");
  });
});

describe("data signing (sign_data)", () => {
  it("signs messages that carry the YOLO network byte on a mainnet build", async () => {
    const { NETWORK } = await import("@/constants/ergo");
    expect(NETWORK).toBe(32);

    // as DataSignView.vue builds it
    const message = ErgoMessage.fromData("login-challenge-123", NETWORK);
    await signing.signMessage(message, [OWN_ADDRESS], 1);

    const signed = mocks.signMessage.mock.calls[0][0] as Uint8Array;
    expect([signed[0], signed[1]]).toEqual([0x00, 0x20]);

    const ergo = ErgoMessage.fromData("login-challenge-123").serialize().toBytes();
    expect(ergo[1]).toBe(0x00);
    expect(Buffer.from(signed).equals(Buffer.from(ergo))).toBe(false);
  });

  it("is what the data signing screen builds and shows", () => {
    const view = readFileSync(
      new URL("../../extension/connector/views/DataSignView.vue", import.meta.url),
      "utf8"
    );

    expect(view).toContain('import { NETWORK } from "@/constants/ergo";');
    expect(view).toContain("ErgoMessage.fromData(req.data.message, NETWORK)");
    // the encoded message shown is the one signed
    expect(view).toContain("encodedMessage.value = ergoMessage.encode()");
  });
});
