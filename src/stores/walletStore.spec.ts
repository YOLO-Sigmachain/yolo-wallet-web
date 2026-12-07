import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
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
  loadMetadata: vi.fn(async () => {}),
  getAssetsByWalletId: vi.fn(),
  getAddressesByWalletId: vi.fn(),
  getLastSynced: vi.fn()
}));

vi.mock("webextension-polyfill", () => ({ default: {} }));
vi.mock("vue-router", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./appStore", () => ({ useAppStore: () => mocks.appStore }));
vi.mock("./assetsStore", () => ({
  useAssetsStore: () => ({ metadata: new Map(), blacklist: [], loadMetadata: mocks.loadMetadata })
}));
vi.mock("./chainStore", () => ({ useChainStore: () => ({ height: 1_000_000 }) }));
vi.mock("./poolStore", () => ({ usePoolStore: () => ({ balance: new Map() }) }));
vi.mock("@/chains/ergo/hdKey", () => ({
  default: { fromPublicKey: vi.fn(() => ({ deriveAddresses: vi.fn(() => []) })) }
}));
vi.mock("@/chains/ergo/services/graphQlService", () => ({ graphQLService: {} }));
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
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe("walletStore.load", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mocks.appStore.wallets = [makeWallet(1), makeWallet(2)];
    mocks.appStore.settings.lastOpenedWalletId = 0;
    mocks.loadMetadata.mockReset().mockResolvedValue(undefined);
    mocks.getAssetsByWalletId.mockReset();
    mocks.getAddressesByWalletId.mockReset();
    mocks.getLastSynced.mockReset().mockImplementation(async () => Date.now()); // recent: no sync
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
    expect(store.id).toBe(2);
    expect(store.addresses).toEqual([]);
    expect(store.balance.map((b) => b.tokenId)).toEqual([ERG_TOKEN_ID]);
    expect(store.balance[0].balance.isZero()).toBe(true);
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
