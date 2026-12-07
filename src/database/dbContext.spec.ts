import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Transaction } from "dexie";

/** A stand-in for an upgrade transaction, holding a few tables with rows. */
function upgradeTransaction(utxos: Record<string, unknown> = { "utxos-row": {} }) {
  const tables = new Map(
    ["utxos", "addresses", "connectedDApps"].map((name) => {
      const rows = new Map<string, unknown>(
        name === "utxos" ? Object.entries(utxos) : [[`${name}-row`, {}]]
      );
      const clear = vi.fn(async () => rows.clear());
      // as a Dexie table: the rows the filter picks, which `delete` then removes
      const filter = vi.fn((picked: (row: unknown) => boolean) => ({
        delete: async () => {
          const keys = [...rows].filter(([, row]) => picked(row)).map(([key]) => key);
          keys.forEach((key) => rows.delete(key));
          return keys.length;
        }
      }));

      return [name, { rows, clear, filter }];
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
  it("removes the rows of the utxos table and leaves the other tables as they are", async () => {
    const { tx, tables } = upgradeTransaction();

    await db.clearUtxosKeepingLocks(tx);

    expect(tables.get("utxos")!.rows.size).toBe(0);
    expect(tables.get("addresses")!.rows.size).toBe(1);
    expect(tables.get("connectedDApps")!.rows.size).toBe(1);
    expect(tables.get("addresses")!.clear).not.toHaveBeenCalled();
    expect(tables.get("addresses")!.filter).not.toHaveBeenCalled();
  });

  it("keeps a locked row without content and removes every other row", async () => {
    const content = { boxId: "b1".repeat(32) };
    const { tx, tables } = upgradeTransaction({
      "locked-no-content": { id: "a1".repeat(32), locked: true },
      "locked-with-content": { id: "a2".repeat(32), locked: true, content },
      "unlocked-with-content": { id: "a3".repeat(32), locked: false, content },
      "unlocked-no-content": { id: "a4".repeat(32), locked: false }
    });

    await expect(db.clearUtxosKeepingLocks(tx)).resolves.toBeUndefined();

    expect([...tables.get("utxos")!.rows.keys()]).toEqual(["locked-no-content"]);
  });

  it("is registered as the upgrade of version 10, the latest, without a schema change", () => {
    const versions = (db.dbContext as unknown as { _versions: DexieVersion[] })._versions;
    const v10 = versions.find((v) => v._cfg.version === 10);

    expect(db.dbContext.verno).toBe(10);
    expect(v10?._cfg.contentUpgrade).toBe(db.clearUtxosKeepingLocks);
    expect(v10?._cfg.storesSource).toEqual({}); // no table added or changed
    expect(db.dbContext.utxos.schema.primKey.name).toBe("id");
    expect(db.dbContext.utxos.schema.indexes.map((i) => i.name)).toEqual([
      "spentTxId",
      "address",
      "walletId"
    ]);
  });
});
