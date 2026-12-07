import { beforeEach, describe, expect, it, vi } from "vitest";
import { blake2b256, hex } from "@fleet-sdk/crypto";
import { serializeBox } from "@fleet-sdk/serializer";
import type { IDbUtxo } from "@/types/database";

const mocks = vi.hoisted(() => ({
  getBoxes: vi.fn(),
  getStoredByWalletId: vi.fn(),
  getErgAddresses: vi.fn()
}));

vi.mock("@/chains/ergo/services/graphQlService", () => ({
  graphQLService: { getBoxes: mocks.getBoxes }
}));
vi.mock("@/database/assetsDbService", () => ({
  assetsDbService: { getAddressesByTokenId: mocks.getErgAddresses }
}));
vi.mock("@/database/addressesDbService", () => ({
  addressesDbService: {
    getByWalletId: async () => [{ script: ERG_ADDRESS }, { script: OTHER_ADDRESS }]
  }
}));
// the stored rows are the test's; the check of their content is the real one
vi.mock("@/database/utxosDbService", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/database/utxosDbService")>()),
  utxosDbService: { getByWalletId: mocks.getStoredByWalletId }
}));

const ERG_ADDRESS = "addr-with-erg";
const OTHER_ADDRESS = "addr-without-erg";
const OWN_TREE = "0008cd0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
const WALLET_ID = 1;
const PENDING_TX_ID = "c2".repeat(32);

/** An output of a submitted transaction, with its real box id. */
function pendingOutput(index: number, value = "900000000") {
  const box = {
    boxId: "",
    transactionId: PENDING_TX_ID,
    index,
    value,
    ergoTree: OWN_TREE,
    creationHeight: 5,
    assets: [],
    additionalRegisters: {}
  };

  return { ...box, boxId: hex.encode(blake2b256(serializeBox(box).toBytes())) };
}

/** A pending output row as `addFromTx` stores it, under `id`. */
function storedOutput(output: ReturnType<typeof pendingOutput>, id = output.boxId): IDbUtxo {
  return {
    id,
    confirmed: false,
    locked: false,
    spentTxId: PENDING_TX_ID,
    walletId: WALLET_ID,
    content: { ...output, confirmed: false }
  };
}

function chainBox(boxId: string, creationHeight = 1) {
  return { ...pendingOutput(0), boxId, transactionId: "f0".repeat(32), creationHeight };
}

let fetchBoxes: typeof import("./boxFetcher").fetchBoxes;

beforeEach(async () => {
  mocks.getBoxes.mockReset().mockResolvedValue([]);
  mocks.getStoredByWalletId.mockReset().mockResolvedValue([]);
  mocks.getErgAddresses.mockReset().mockResolvedValue([ERG_ADDRESS]);
  vi.stubEnv("NETWORK", "mainnet");
  vi.resetModules();
  ({ fetchBoxes } = await import("./boxFetcher"));
});

describe("fetchBoxes", () => {
  it("offers the stored change of a transaction that isn't mined yet", async () => {
    const change = pendingOutput(1);
    mocks.getStoredByWalletId.mockResolvedValue([storedOutput(change)]);

    const boxes = await fetchBoxes(WALLET_ID);

    expect(boxes.map((b) => b.boxId)).toEqual([change.boxId]);
    expect(mocks.getBoxes).toHaveBeenCalledOnce();
  });

  it("does not offer a stored output whose content does not give back its id", async () => {
    const stored = "b3".repeat(32);
    const output = { ...pendingOutput(1), boxId: stored };
    mocks.getStoredByWalletId.mockResolvedValue([storedOutput(output)]);

    const boxes = await fetchBoxes(WALLET_ID);

    expect(boxes).toEqual([]);
    // with nothing to spend, the wallet's other addresses are looked up as before
    expect(mocks.getBoxes).toHaveBeenCalledTimes(2);
    expect(mocks.getBoxes.mock.calls[1][0]).toMatchObject({
      where: { addresses: [OTHER_ADDRESS] }
    });
  });

  it("offers the boxes on chain beside a valid stored output and leaves out the spent ones", async () => {
    const change = pendingOutput(1);
    const spent = chainBox("a1".repeat(32));
    const unspent = chainBox("a2".repeat(32));
    mocks.getBoxes.mockResolvedValue([spent, unspent]);
    mocks.getStoredByWalletId.mockResolvedValue([
      { id: spent.boxId, confirmed: true, locked: true, spentTxId: PENDING_TX_ID, walletId: 1 },
      storedOutput(change),
      storedOutput({ ...pendingOutput(2), boxId: "b3".repeat(32) })
    ]);

    const boxes = await fetchBoxes(WALLET_ID);

    expect(boxes.map((b) => b.boxId)).toEqual([change.boxId, unspent.boxId]);
  });

  it("asks once, and never with an empty address list, when every address was asked", async () => {
    mocks.getErgAddresses.mockResolvedValue([ERG_ADDRESS, OTHER_ADDRESS]);

    const boxes = await fetchBoxes(WALLET_ID);

    expect(boxes).toEqual([]);
    expect(mocks.getBoxes).toHaveBeenCalledOnce();
    expect(mocks.getBoxes.mock.calls[0][0].where.addresses).toEqual([ERG_ADDRESS, OTHER_ADDRESS]);
  });

  it("asks once when no address holds coins and all of them were asked at first", async () => {
    mocks.getErgAddresses.mockResolvedValue([]);

    const boxes = await fetchBoxes(WALLET_ID);

    expect(boxes).toEqual([]);
    expect(mocks.getBoxes).toHaveBeenCalledOnce();
    expect(mocks.getBoxes.mock.calls[0][0].where.addresses).toEqual([ERG_ADDRESS, OTHER_ADDRESS]);
  });
});
