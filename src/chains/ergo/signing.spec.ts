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

const mocks = vi.hoisted(() => ({
  getBoxes: vi.fn(),
  getByIds: vi.fn(),
  signTransaction: vi.fn(),
  signInputs: vi.fn(),
  signMessage: vi.fn()
}));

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
vi.mock("@/stores/walletStore", () => ({
  useWalletStore: () => ({ id: 1, type: "standard", settings: { defaultChangeIndex: 0 } })
}));
vi.mock("@/stores/appStore", () => ({
  useAppStore: () => ({ settings: { ledger: { transport: "webusb" } } })
}));
vi.mock("@/common/objectPool", () => ({ hdKeyPool: { get: vi.fn() } }));
vi.mock("@/database/addressesDbService", () => ({
  addressesDbService: {
    getByWalletId: async () => [{ script: OWN_ADDRESS, index: 0 }],
    getByWalletIdAndScripts: async () => [{ script: OWN_ADDRESS, index: 0 }]
  }
}));
vi.mock("@/database/utxosDbService", () => ({ utxosDbService: { getByIds: mocks.getByIds } }));
vi.mock("./services/graphQlService", () => ({
  graphQLService: { getBoxes: mocks.getBoxes, getHeaders: async () => [] }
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

  return { Prover, getPrivateDeriver: async () => ({}) };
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

/** A backend that knows only the given unspent boxes. */
function backendWith(...boxIds: string[]) {
  mocks.getBoxes.mockImplementation(async ({ where }: { where: { boxId: string } }) =>
    boxIds.includes(where.boxId) ? [{ boxId: where.boxId }] : []
  );
}

let signing: typeof import("./signing");

beforeEach(async () => {
  mocks.getBoxes.mockReset();
  mocks.getByIds.mockReset().mockResolvedValue([]);
  mocks.signTransaction.mockReset().mockImplementation(async () => signed(SIGNED_TX_ID));
  mocks.signInputs.mockReset().mockResolvedValue([]);
  mocks.signMessage.mockReset().mockReturnValue(new Uint8Array([1]));

  vi.stubEnv("NETWORK", "mainnet");
  vi.resetModules();
  signing = await import("./signing");
});

afterEach(() => {
  vi.useRealTimers();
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
    expect(mocks.getBoxes).toHaveBeenCalledExactlyOnceWith({
      where: { boxId: YOLO_BOX },
      from: "blockchain+mempool"
    });
  });

  it("signs an input chained from a transaction signed earlier in the session", async () => {
    backendWith(YOLO_BOX);
    const txId = "c1".repeat(32);
    const output = outputOf(txId, 1);
    mocks.signTransaction.mockResolvedValueOnce(signed(txId, outputOf(txId, 0), output));
    await signing.signTransaction({ transaction: tx(input(YOLO_BOX)) });
    mocks.getBoxes.mockClear();

    const chained = input(output.boxId, OWN_TREE, txId);
    await expect(signing.signTransaction({ transaction: tx(chained) })).resolves.toBeDefined();
    expect(mocks.getBoxes).not.toHaveBeenCalled();
  });

  it("checks an input that names a signed transaction but isn't one of its outputs", async () => {
    backendWith(YOLO_BOX);
    const txId = "c1".repeat(32);
    mocks.signTransaction.mockResolvedValueOnce(signed(txId, outputOf(txId, 0)));
    await signing.signTransaction({ transaction: tx(input(YOLO_BOX)) });
    mocks.getBoxes.mockClear();
    mocks.signTransaction.mockClear();

    const unknown = "b2".repeat(32);
    await expect(
      signing.signTransaction({ transaction: tx(input(unknown, OWN_TREE, txId)) })
    ).rejects.toThrow(`Input ${unknown} is not an unspent box on this network`);
    expect(mocks.getBoxes).toHaveBeenCalledExactlyOnceWith({
      where: { boxId: unknown },
      from: "blockchain+mempool"
    });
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
    mocks.getBoxes.mockRejectedValue(new TypeError("Failed to fetch"));

    await expect(signing.signTransaction({ transaction: tx(input(YOLO_BOX)) })).rejects.toThrow(
      /can't be reached.*Failed to fetch/
    );
    expect(mocks.signTransaction).not.toHaveBeenCalled();
  });

  it("accepts a pending output the wallet stored, without the backend", async () => {
    const pending = "b3".repeat(32);
    mocks.getByIds.mockResolvedValue([{ id: pending, content: { boxId: pending } }]);
    backendWith();

    await expect(
      signing.signTransaction({ transaction: tx(input(pending)) })
    ).resolves.toBeDefined();
    expect(mocks.getBoxes).not.toHaveBeenCalled();
  });

  it("doesn't accept a stored box without content, which a pending transaction spent", async () => {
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
    expect(mocks.getBoxes).toHaveBeenCalledTimes(2);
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
    expect(mocks.getBoxes).not.toHaveBeenCalled();
    expect(mocks.signTransaction).not.toHaveBeenCalled();

    await expect(
      signing.signTransaction({ transaction: tx(...ids.slice(1).map((id) => input(id))) })
    ).resolves.toBeDefined();
  });

  it("refuses to sign when the backend checks take longer than 30 s", async () => {
    vi.useFakeTimers();
    mocks.getBoxes.mockReturnValue(new Promise(() => {}));

    let settled = false;
    const signing$ = signing.signTransaction({ transaction: tx(input(YOLO_BOX)) });
    signing$.catch(() => {}).finally(() => (settled = true));
    const result = expect(signing$).rejects.toThrow("The inputs could not be checked within 30 s");

    await vi.advanceTimersByTimeAsync(29_999);
    expect(mocks.getBoxes).toHaveBeenCalledOnce();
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
