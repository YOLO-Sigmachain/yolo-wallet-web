import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Transaction } from "dexie";

/** A stand-in for an upgrade transaction, holding a few tables with rows. */
function upgradeTransaction() {
  const tables = new Map(
    ["utxos", "addresses", "connectedDApps"].map((name) => {
      const rows = new Map<string, unknown>([[`${name}-row`, {}]]);
      return [name, { rows, clear: vi.fn(async () => rows.clear()) }];
    })
  );

  const tx = { table: (name: string) => tables.get(name) } as unknown as Transaction;
  return { tx, tables };
}

type DexieVersion = {
  _cfg: { version: number; storesSource: unknown; contentUpgrade: unknown };
};

let db: typeof import("./dbContext");

beforeEach(async () => {
  vi.stubEnv("NETWORK", "mainnet");
  vi.resetModules();
  // no IndexedDB here: the database is declared but never opened
  db = await import("./dbContext");
});

describe("database version 10", () => {
  it("empties the utxos table and leaves the others as they are", async () => {
    const { tx, tables } = upgradeTransaction();

    await db.clearStoredUtxos(tx);

    expect(tables.get("utxos")!.rows.size).toBe(0);
    expect(tables.get("addresses")!.rows.size).toBe(1);
    expect(tables.get("connectedDApps")!.rows.size).toBe(1);
    expect(tables.get("addresses")!.clear).not.toHaveBeenCalled();
  });

  it("is the latest version and runs that upgrade, without a schema change", () => {
    const versions = (db.dbContext as unknown as { _versions: DexieVersion[] })._versions;
    const v10 = versions.find((v) => v._cfg.version === 10);

    expect(db.dbContext.verno).toBe(10);
    expect(v10?._cfg.contentUpgrade).toBe(db.clearStoredUtxos);
    expect(v10?._cfg.storesSource).toEqual({}); // no table added or changed
    expect(db.dbContext.utxos.schema.primKey.name).toBe("id");
    expect(db.dbContext.utxos.schema.indexes.map((i) => i.name)).toEqual([
      "spentTxId",
      "address",
      "walletId"
    ]);
  });
});
