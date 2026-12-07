import { reactive } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { log } from "@/common/logger";
import { ERG_TOKEN_ID } from "@/constants/ergo";
import { IDbAddress, IDbAsset, IDbWallet, NotNullId } from "@/types/database";
import { AddressState, AddressType } from "@/types/internal";
import { useWalletStore } from "./walletStore";

const mocks = vi.hoisted(() => ({
  appStore: {
    loading: false,
    wallets: [] as unknown[],
    settings: { lastOpenedWalletId: 0 },
    updateWallet: vi.fn(async () => {})
  },
  chain: { height: 1_000_000 },
  loadMetadata: vi.fn(async () => {}),
  getAssetsByWalletId: vi.fn(),
  getAddressesByWalletId: vi.fn(),
  getLastSynced: vi.fn(),
  getAddressesInfo: vi.fn()
}));

vi.mock("webextension-polyfill", () => ({ default: {} }));
vi.mock("vue-router", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./appStore", () => ({ useAppStore: () => mocks.appStore }));
vi.mock("./assetsStore", () => ({
  useAssetsStore: () => ({ metadata: new Map(), blacklist: [], loadMetadata: mocks.loadMetadata })
}));
vi.mock("./chainStore", () => ({ useChainStore: () => mocks.chain }));
vi.mock("./poolStore", () => ({ usePoolStore: () => ({ balance: new Map() }) }));
vi.mock("@/chains/ergo/hdKey", () => ({
  default: { fromPublicKey: vi.fn(() => ({ deriveAddresses: vi.fn(() => []) })) }
}));
vi.mock("@/chains/ergo/services/graphQlService", () => ({
  graphQLService: {
    getAddressesInfo: mocks.getAddressesInfo,
    checkBoxesOlderThan: vi.fn(async () => false)
  }
}));
vi.mock("@/database/addressesDbService", () => ({
  addressesDbService: { getByWalletId: mocks.getAddressesByWalletId, put: vi.fn(async () => "") }
}));
vi.mock("@/database/assetsDbService", () => ({
  assetsDbService: { getByWalletId: mocks.getAssetsByWalletId }
}));
vi.mock("@/database/walletSyncDbService", () => ({
  walletSyncDbService: {
    getLastSynced: mocks.getLastSynced,
    save: vi.fn(async () => {}),
    clear: vi.fn(async () => {})
  }
}));

function makeWallet(id: number): NotNullId<IDbWallet> {
  return {
    id,
    name: `Wallet ${id}`,
    chain: { id: "ergo", network: "mainnet" },
    type: "standard",
    publicKey: `02${id.toString(16).padStart(64, "0")}`,
    chainCode: id.toString(16).padStart(64, "0"),
    settings: { avoidAddressReuse: false, addressFilter: "all", defaultChangeIndex: 0 },
    needsBackup: false,
    createdAt: 1_700_000_000_000
  };
}

function makeAddress(walletId: number, script: string): IDbAddress {
  return { type: AddressType.P2PK, state: AddressState.Used, script, index: 0, walletId };
}

function makeAsset(walletId: number, address: string, tokenId: string): IDbAsset {
  return { walletId, address, tokenId, confirmedAmount: "1000" };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Whether a promise has settled, after the pending callbacks have run. */
async function settled(promise: Promise<unknown>) {
  let done = false;
  promise.then(
    () => (done = true),
    () => (done = true)
  );
  await new Promise((r) => setTimeout(r));
  return done;
}

/** Collects the rejections nothing handles while it is on. */
function trackUnhandledRejections() {
  const reasons: unknown[] = [];
  const listener = (reason: unknown) => reasons.push(reason);
  process.on("unhandledRejection", listener);
  return { reasons, stop: () => process.off("unhandledRejection", listener) };
}

const plainAppStore = mocks.appStore;
const plainChain = mocks.chain;

describe("walletStore.load", () => {
  afterEach(() => {
    mocks.appStore = plainAppStore;
    mocks.chain = plainChain;
  });

  beforeEach(() => {
    setActivePinia(createPinia());
    mocks.appStore.loading = false;
    mocks.appStore.wallets = [makeWallet(1), makeWallet(2)];
    mocks.appStore.settings.lastOpenedWalletId = 0;
    vi.mocked(log.error).mockClear();
    mocks.loadMetadata.mockReset().mockResolvedValue(undefined);
    mocks.getAssetsByWalletId.mockReset();
    mocks.getAddressesByWalletId.mockReset();
    mocks.getLastSynced.mockReset().mockImplementation(async () => Date.now()); // recent: no sync
    mocks.getAddressesInfo.mockReset().mockResolvedValue([]);
  });

  it("ends with the later wallet's state, and loading only after the later load finishes", async () => {
    const assets1 = deferred<IDbAsset[]>();
    const assets2 = deferred<IDbAsset[]>();
    mocks.getAssetsByWalletId.mockImplementation((id: number) =>
      id === 1 ? assets1.promise : assets2.promise
    );
    mocks.getAddressesByWalletId.mockImplementation(async (id: number) => [
      makeAddress(id, `addr-wallet-${id}`)
    ]);

    const store = useWalletStore();
    const first = store.load(1);
    const second = store.load(2);

    assets1.resolve([]);
    await first;

    expect(store.loading).toBe(true); // the first load finishing must not clear it
    expect(store.id).toBe(2);
    expect(store.addresses).toEqual([]);
    expect(mocks.appStore.settings.lastOpenedWalletId).toBe(0);

    assets2.resolve([]);
    await second;

    expect(store.loading).toBe(false);
    expect(store.id).toBe(2);
    expect(store.addresses.map((a) => a.script)).toEqual(["addr-wallet-2"]);
    expect(mocks.appStore.settings.lastOpenedWalletId).toBe(2);
  });

  it("does not let a superseded load overwrite the newer wallet's state", async () => {
    const addresses1 = deferred<IDbAddress[]>();
    mocks.getAssetsByWalletId.mockImplementation(async (id: number) => [
      makeAsset(id, `addr-wallet-${id}`, `token-${id}`)
    ]);
    mocks.getAddressesByWalletId.mockImplementation((id: number) =>
      id === 1 ? addresses1.promise : Promise.resolve([makeAddress(2, "addr-wallet-2")])
    );

    const store = useWalletStore();
    const first = store.load(1);
    await new Promise((r) => setTimeout(r)); // first load waits on its address lookup

    await store.load(2);
    expect(store.loading).toBe(false);
    expect(store.addresses.map((a) => a.script)).toEqual(["addr-wallet-2"]);

    addresses1.resolve([makeAddress(1, "addr-wallet-1")]);
    await first;

    expect(store.loading).toBe(false);
    expect(store.id).toBe(2);
    expect(store.addresses.map((a) => a.script)).toEqual(["addr-wallet-2"]);
    expect(store.balance.some((b) => b.tokenId === "token-1")).toBe(false);
    expect(mocks.appStore.settings.lastOpenedWalletId).toBe(2);
  });

  it("keeps no other wallet's data when the current load fails", async () => {
    mocks.getAssetsByWalletId.mockImplementation(async (id: number) => [
      makeAsset(id, `addr-wallet-${id}`, `token-${id}`)
    ]);
    mocks.getAddressesByWalletId.mockImplementation(async (id: number) => {
      if (id === 2) throw new Error("address read failed");
      return [makeAddress(id, `addr-wallet-${id}`)];
    });

    const store = useWalletStore();
    await store.load(1);
    expect(store.addresses.map((a) => a.script)).toEqual(["addr-wallet-1"]);

    await expect(store.load(2)).rejects.toThrow("address read failed");

    expect(store.loading).toBe(false);
    expect(store.id).toBe(0); // no wallet is left loaded
    expect(store.addresses).toEqual([]);
    expect(store.balance.map((b) => b.tokenId)).toEqual([ERG_TOKEN_ID]);
    expect(store.balance[0].balance.isZero()).toBe(true);
  });

  it("does not reject a superseded load that fails, nor change the newer wallet's state", async () => {
    const addresses1 = deferred<IDbAddress[]>();
    mocks.getAssetsByWalletId.mockImplementation(async (id: number) => [
      makeAsset(id, `addr-wallet-${id}`, `token-${id}`)
    ]);
    mocks.getAddressesByWalletId.mockImplementation((id: number) =>
      id === 1 ? addresses1.promise : Promise.resolve([makeAddress(2, "addr-wallet-2")])
    );

    const store = useWalletStore();
    const first = store.load(1);
    await new Promise((r) => setTimeout(r)); // first load waits on its address lookup

    await store.load(2);
    addresses1.reject(new Error("address read failed"));

    await expect(first).resolves.toBeUndefined();
    expect(store.loading).toBe(false);
    expect(store.id).toBe(2);
    expect(store.addresses.map((a) => a.script)).toEqual(["addr-wallet-2"]);
    expect(store.balance.some((b) => b.tokenId === "token-2")).toBe(true);
    expect(mocks.appStore.settings.lastOpenedWalletId).toBe(2);
  });

  it("gives a second load of the wallet that is loading the same outcome when it succeeds", async () => {
    const assets1 = deferred<IDbAsset[]>();
    mocks.getAssetsByWalletId.mockReturnValue(assets1.promise);
    mocks.getAddressesByWalletId.mockResolvedValue([makeAddress(1, "addr-wallet-1")]);

    const store = useWalletStore();
    const first = store.load(1);
    const second = store.load(1);

    expect(await settled(second)).toBe(false); // not before the wallet is loaded
    assets1.resolve([]);

    await expect(first).resolves.toBeUndefined();
    await expect(second).resolves.toBeUndefined();
    expect(mocks.getAssetsByWalletId).toHaveBeenCalledOnce();
    expect(store.id).toBe(1);
    expect(store.addresses.map((a) => a.script)).toEqual(["addr-wallet-1"]);
  });

  it("gives a second load of the wallet that is loading the same outcome when it fails", async () => {
    const assets1 = deferred<IDbAsset[]>();
    mocks.getAssetsByWalletId.mockReturnValue(assets1.promise);

    const store = useWalletStore();
    const first = store.load(1);
    const second = store.load(1);
    first.catch(() => {});
    second.catch(() => {});

    expect(await settled(second)).toBe(false);
    assets1.reject(new Error("asset read failed"));

    await expect(first).rejects.toThrow("asset read failed");
    await expect(second).rejects.toThrow("asset read failed");
    expect(mocks.getAssetsByWalletId).toHaveBeenCalledOnce();
    expect(store.id).toBe(0);
  });

  it("loads a wallet again after its load failed", async () => {
    mocks.getAssetsByWalletId.mockResolvedValue([]);
    mocks.getAddressesByWalletId
      .mockRejectedValueOnce(new Error("address read failed"))
      .mockResolvedValue([makeAddress(1, "addr-wallet-1")]);

    const store = useWalletStore();
    await expect(store.load(1)).rejects.toThrow("address read failed");
    await store.load(1);

    expect(mocks.getAddressesByWalletId).toHaveBeenCalledTimes(2);
    expect(store.loading).toBe(false);
    expect(store.id).toBe(1);
    expect(store.addresses.map((a) => a.script)).toEqual(["addr-wallet-1"]);
  });

  it("still loads another wallet while one is loading, and that load wins", async () => {
    const assets1 = deferred<IDbAsset[]>();
    mocks.getAssetsByWalletId.mockImplementation((id: number) =>
      id === 1 ? assets1.promise : Promise.resolve([])
    );
    mocks.getAddressesByWalletId.mockImplementation(async (id: number) => [
      makeAddress(id, `addr-wallet-${id}`)
    ]);

    const store = useWalletStore();
    const first = store.load(1);
    await store.load(2);
    assets1.resolve([]);
    await first;

    expect(store.id).toBe(2);
    expect(store.addresses.map((a) => a.script)).toEqual(["addr-wallet-2"]);
  });

  it("leaves no unhandled rejection when its own first load fails", async () => {
    const app = reactive({ ...plainAppStore, loading: true, wallets: [makeWallet(1)] });
    mocks.appStore = app;
    mocks.getAssetsByWalletId.mockRejectedValue(new Error("asset read failed"));
    const unhandled = trackUnhandledRejections();

    try {
      const store = useWalletStore();
      app.loading = false;

      await vi.waitFor(() => expect(log.error).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r));

      expect(unhandled.reasons).toEqual([]);
      expect(store.loading).toBe(false);
      expect(store.id).toBe(0);
    } finally {
      unhandled.stop();
    }
  });

  it("gives a view that loads the same wallet the failure of the store's own load", async () => {
    const app = reactive({ ...plainAppStore, loading: true, wallets: [makeWallet(1)] });
    app.settings = { lastOpenedWalletId: 1 };
    mocks.appStore = app;
    const assets1 = deferred<IDbAsset[]>();
    mocks.getAssetsByWalletId.mockReturnValue(assets1.promise);

    const store = useWalletStore();
    app.loading = false;
    await vi.waitFor(() => expect(mocks.getAssetsByWalletId).toHaveBeenCalledOnce());

    // as the sign views do once the app has loaded
    const viewLoad = store.load(1);
    viewLoad.catch(() => {});
    assets1.reject(new Error("asset read failed"));

    await expect(viewLoad).rejects.toThrow("asset read failed");
    expect(mocks.getAssetsByWalletId).toHaveBeenCalledOnce();
  });

  it("syncs nothing on a new block after the current load failed", async () => {
    const chain = reactive({ height: 1_000_000 });
    mocks.chain = chain;
    mocks.getAssetsByWalletId.mockResolvedValue([]);
    mocks.getAddressesByWalletId.mockImplementation(async (id: number) => {
      if (id === 2) throw new Error("address read failed");
      return [makeAddress(id, `addr-wallet-${id}`)];
    });
    const unhandled = trackUnhandledRejections();

    try {
      const store = useWalletStore();
      await store.load(1);
      await expect(store.load(2)).rejects.toThrow("address read failed");
      mocks.getLastSynced.mockClear();

      chain.height++;
      await new Promise((r) => setTimeout(r));

      expect(unhandled.reasons).toEqual([]);
      expect(store.syncing).toBe(false);
      expect(store.id).toBe(0);
    } finally {
      unhandled.stop();
    }
  });

  it("keeps the wallet that is loading when an unknown wallet is asked for meanwhile", async () => {
    const assets1 = deferred<IDbAsset[]>();
    mocks.getAssetsByWalletId.mockReturnValue(assets1.promise);
    mocks.getAddressesByWalletId.mockResolvedValue([makeAddress(1, "addr-wallet-1")]);

    const store = useWalletStore();
    const first = store.load(1);
    await expect(store.load(99)).rejects.toThrow("Wallet 'id:99' not found");

    const again = store.load(1);
    expect(await settled(again)).toBe(false); // not before the wallet is loaded
    expect(store.loading).toBe(true);

    assets1.resolve([]);
    await Promise.all([first, again]);

    expect(mocks.getAssetsByWalletId).toHaveBeenCalledOnce();
    expect(store.loading).toBe(false);
    expect(store.id).toBe(1);
    expect(store.addresses.map((a) => a.script)).toEqual(["addr-wallet-1"]);
  });

  it("keeps the wallet loaded when the sync after its load fails", async () => {
    mocks.getAssetsByWalletId.mockResolvedValue([makeAsset(1, "addr-wallet-1", "token-1")]);
    mocks.getAddressesByWalletId.mockResolvedValue([makeAddress(1, "addr-wallet-1")]);
    mocks.getLastSynced.mockResolvedValue(0); // never synced: the load syncs
    mocks.getAddressesInfo.mockRejectedValueOnce(new Error("offline"));

    const store = useWalletStore();
    await expect(store.load(1, { syncInBackground: false })).rejects.toThrow("offline");

    expect(store.loading).toBe(false);
    expect(store.id).toBe(1);
    expect(store.addresses.map((a) => a.script)).toEqual(["addr-wallet-1"]);
    expect(store.balance.some((b) => b.tokenId === "token-1")).toBe(true);
    expect(mocks.appStore.settings.lastOpenedWalletId).toBe(1);
  });

  it("resyncs after a resync that failed", async () => {
    mocks.getAssetsByWalletId.mockResolvedValue([]);
    mocks.getAddressesByWalletId.mockResolvedValue([makeAddress(1, "addr-wallet-1")]);

    const store = useWalletStore();
    await store.load(1);

    mocks.getLastSynced.mockResolvedValue(0); // as after the stored data is wiped
    mocks.getAddressesInfo.mockRejectedValueOnce(new Error("offline"));
    await expect(store.resync()).rejects.toThrow("offline");

    expect(store.loading).toBe(false);
    expect(store.id).toBe(1); // still the wallet to resync

    mocks.getAddressesInfo.mockResolvedValue([]);
    await store.resync();

    expect(store.loading).toBe(false);
    expect(store.id).toBe(1);
    expect(mocks.getAddressesInfo).toHaveBeenCalledTimes(2);
  });

  it("refuses a resync when no wallet is loaded, and is not left loading", async () => {
    mocks.getAssetsByWalletId.mockResolvedValue([]);
    mocks.getAddressesByWalletId.mockRejectedValue(new Error("address read failed"));

    const store = useWalletStore();
    await expect(store.load(1)).rejects.toThrow("address read failed");
    expect(store.id).toBe(0);
    expect(store.loading).toBe(false);

    await expect(store.resync()).rejects.toThrow("No wallet is loaded");

    expect(store.loading).toBe(false);
    expect(store.id).toBe(0);
    expect(mocks.getAddressesInfo).not.toHaveBeenCalled();
  });

  it("loads a single wallet normally", async () => {
    mocks.getAssetsByWalletId.mockResolvedValue([]);
    mocks.getAddressesByWalletId.mockResolvedValue([makeAddress(1, "addr-wallet-1")]);

    const store = useWalletStore();
    await store.load(1);

    expect(store.loading).toBe(false);
    expect(store.id).toBe(1);
    expect(store.addresses.map((a) => a.script)).toEqual(["addr-wallet-1"]);
    expect(mocks.appStore.settings.lastOpenedWalletId).toBe(1);
  });
});
