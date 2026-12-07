import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SignedTransaction } from "@fleet-sdk/common";
import { blake2b256, hex } from "@fleet-sdk/crypto";
import { serializeBox } from "@fleet-sdk/serializer";
import type { IDbUtxo } from "@/types/database";

const { rows } = vi.hoisted(() => ({ rows: new Map<string, unknown>() }));

// an in-memory `utxos` table with the calls the service makes, keyed by `id` as in Dexie
vi.mock("@/database/dbContext", () => {
  const clone = <T>(v: T): T => structuredClone(v);
  const all = () => [...rows.values()].map((r) => clone(r) as IDbUtxo);

  return {
    dbContext: {
      utxos: {
        bulkPut: async (items: IDbUtxo[]) => {
          for (const item of items) rows.set(item.id, clone(item));
        },
        where: (index: string) => ({
          anyOf: (keys: string[]) => ({
            toArray: async () =>
              all().filter((r) => keys.includes(r[index as keyof IDbUtxo] as string))
          })
        })
      }
    }
  };
});
vi.mock("@/database/addressesDbService", () => ({
  addressesDbService: { getByWalletId: async () => [{ script: OWN_ADDRESS, index: 0 }] }
}));

// the same key as a YOLO mainnet (prefix 32) P2PK address, which this build uses by default
const PK = "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
const OWN_TREE = `0008cd${PK}`;
const OWN_ADDRESS = "5tDcyTdyNQGaarUemFUygy9FNFcdEn1qNu9xdJmVc46Y6qrKyXV1";
const FOREIGN_TREE = "0008cd02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";

const TX_ID = "c0".repeat(32);
const INPUT_ID = "a1".repeat(32);
const WALLET_ID = 1;

type Output = SignedTransaction["outputs"][number];

function candidate(ergoTree: string, value: string) {
  return {
    value,
    ergoTree,
    creationHeight: 2,
    assets: [{ tokenId: "a2".repeat(32), amount: "10" }],
    additionalRegisters: { R4: "0e0101" }
  };
}

/** The id of the output at `index` of the transaction, hashed here from its bytes. */
function idOf(output: ReturnType<typeof candidate>, transactionId: string, index: number) {
  return hex.encode(blake2b256(serializeBox({ ...output, transactionId, index }).toBytes()));
}

/** An output as the transaction data carries it, with the given box id, tx id and index. */
function output(
  c: ReturnType<typeof candidate>,
  boxId: string,
  transactionId: string,
  index: number
): Output {
  return { ...c, boxId, transactionId, index };
}

function signedTx(outputs: Output[]): SignedTransaction {
  return {
    id: TX_ID,
    inputs: [{ boxId: INPUT_ID, spendingProof: { proofBytes: "", extension: {} } }],
    dataInputs: [],
    outputs
  };
}

let service: typeof import("./utxosDbService");

beforeEach(async () => {
  rows.clear();
  vi.stubEnv("NETWORK", "mainnet");
  vi.resetModules();
  service = await import("./utxosDbService");
});

describe("computeOutputBoxIds", () => {
  it("computes each id from the transaction id and the output's position", () => {
    const foreign = candidate(FOREIGN_TREE, "1000000");
    const own = candidate(OWN_TREE, "2000000");
    const outputs = [output(foreign, "", "", 0), output(own, "", "", 0)];

    expect(service.computeOutputBoxIds(signedTx(outputs))).toEqual([
      idOf(foreign, TX_ID, 0),
      idOf(own, TX_ID, 1)
    ]);
  });

  it("gives the same ids whatever box id, tx id and index the outputs carry", () => {
    const own = candidate(OWN_TREE, "2000000");
    const given = signedTx([output(own, "e1".repeat(32), "d0".repeat(32), 7)]);
    const left = signedTx([{ ...own } as Output]);

    expect(service.computeOutputBoxIds(given)).toEqual([idOf(own, TX_ID, 0)]);
    expect(service.computeOutputBoxIds(left)).toEqual([idOf(own, TX_ID, 0)]);
  });
});

describe("addFromTx", () => {
  it("stores the wallet's outputs under computed ids, not the ones in the data", async () => {
    const foreign = candidate(FOREIGN_TREE, "1000000");
    const ownA = candidate(OWN_TREE, "2000000");
    const ownB = candidate(OWN_TREE, "3000000");
    const givenIds = ["e1".repeat(32), "e2".repeat(32), "e3".repeat(32)];
    // ids, tx ids and indexes that don't belong to this transaction; the wallet's first
    // output is numbered as if the other output weren't there
    const tx = signedTx([
      output(foreign, givenIds[0], "d0".repeat(32), 5),
      output(ownA, givenIds[1], "d0".repeat(32), 0),
      output(ownB, givenIds[2], "d0".repeat(32), 1)
    ]);

    await service.utxosDbService.addFromTx(tx, WALLET_ID);

    const idA = idOf(ownA, TX_ID, 1);
    const idB = idOf(ownB, TX_ID, 2);
    expect([...rows.keys()].sort()).toEqual([INPUT_ID, idA, idB].sort());
    expect(await service.utxosDbService.getByIds(givenIds)).toEqual([]);

    const [a, b] = await service.utxosDbService.getByIds([idA, idB]);
    expect(a).toMatchObject({
      id: idA,
      confirmed: false,
      locked: false,
      spentTxId: TX_ID,
      address: OWN_ADDRESS,
      walletId: WALLET_ID,
      content: { ...ownA, boxId: idA, transactionId: TX_ID, index: 1, confirmed: false }
    });
    expect(b).toMatchObject({
      id: idB,
      content: { ...ownB, boxId: idB, transactionId: TX_ID, index: 2, confirmed: false }
    });
  });

  it("stores outputs that carry their own ids unchanged", async () => {
    const own = candidate(OWN_TREE, "2000000");
    const foreign = candidate(FOREIGN_TREE, "1000000");
    const tx = signedTx([
      output(foreign, idOf(foreign, TX_ID, 0), TX_ID, 0),
      output(own, idOf(own, TX_ID, 1), TX_ID, 1)
    ]);

    await service.utxosDbService.addFromTx(tx, WALLET_ID);

    const [stored] = await service.utxosDbService.getByIds([idOf(own, TX_ID, 1)]);
    expect(stored.content).toEqual({ ...tx.outputs[1], confirmed: false });
  });

  it("stores only the fields of a box for an output", async () => {
    const own = candidate(OWN_TREE, "2000000");
    const id = idOf(own, TX_ID, 0);
    const extra = { extension: { "0": "0e0101" }, spentTxId: "d0".repeat(32) };
    const tx = signedTx([{ ...output(own, id, TX_ID, 0), ...extra } as Output]);

    await service.utxosDbService.addFromTx(tx, WALLET_ID);

    const [stored] = await service.utxosDbService.getByIds([id]);
    expect(stored.content).toEqual({
      ...own,
      boxId: id,
      transactionId: TX_ID,
      index: 0,
      confirmed: false
    });
    expect(stored.content).not.toHaveProperty("extension");
    expect(stored.content).not.toHaveProperty("spentTxId");
  });

  it("stores the inputs as spent, without content", async () => {
    await service.utxosDbService.addFromTx(signedTx([]), WALLET_ID);

    const [input] = await service.utxosDbService.getByIds([INPUT_ID]);
    expect(input).toMatchObject({ id: INPUT_ID, locked: true, spentTxId: TX_ID });
    expect(input.content).toBeUndefined();
  });
});

describe("hasVerifiedContent", () => {
  /** A pending output row as an older build stored it: id and content taken from the data. */
  function rowAsGiven(id: string, content: Output): IDbUtxo {
    return {
      id,
      confirmed: false,
      locked: false,
      spentTxId: TX_ID,
      walletId: WALLET_ID,
      content: { ...content, confirmed: false } as IDbUtxo["content"]
    };
  }

  it("accepts the rows addFromTx stores", async () => {
    const own = candidate(OWN_TREE, "2000000");
    const foreign = candidate(FOREIGN_TREE, "1000000");
    const tx = signedTx([output(foreign, "", "", 0), output(own, "", "", 0)]);
    await service.utxosDbService.addFromTx(tx, WALLET_ID);

    const [stored] = await service.utxosDbService.getByIds([idOf(own, TX_ID, 1)]);
    expect(service.hasVerifiedContent(stored)).toBe(true);
  });

  it("does not accept a row whose id is not the one its content gives", () => {
    const own = candidate(OWN_TREE, "2000000");
    const givenId = "e1".repeat(32);

    expect(service.hasVerifiedContent(rowAsGiven(givenId, output(own, givenId, TX_ID, 0)))).toBe(
      false
    );
  });

  it("does not accept a row whose content carries another box id than the row", () => {
    const own = candidate(OWN_TREE, "2000000");
    const id = idOf(own, TX_ID, 0);

    expect(service.hasVerifiedContent(rowAsGiven(id, output(own, "e1".repeat(32), TX_ID, 0)))).toBe(
      false
    );
  });

  it("does not accept a row whose content names another index or transaction", () => {
    const own = candidate(OWN_TREE, "2000000");
    const id = idOf(own, TX_ID, 0);

    expect(service.hasVerifiedContent(rowAsGiven(id, output(own, id, TX_ID, 1)))).toBe(false);
    expect(service.hasVerifiedContent(rowAsGiven(id, output(own, id, "d0".repeat(32), 0)))).toBe(
      false
    );
  });

  it("does not accept a row whose content is not a box", () => {
    const broken = { ...candidate(OWN_TREE, "2000000"), ergoTree: "zz" };
    const id = "e1".repeat(32);

    expect(service.hasVerifiedContent(rowAsGiven(id, output(broken, id, TX_ID, 0)))).toBe(false);
  });

  it("does not accept a row without content", () => {
    expect(
      service.hasVerifiedContent({
        id: INPUT_ID,
        confirmed: true,
        locked: true,
        spentTxId: TX_ID,
        walletId: WALLET_ID
      })
    ).toBe(false);
  });
});
