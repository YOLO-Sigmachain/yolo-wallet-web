import { afterEach, describe, expect, it, vi } from "vitest";
import { explorerLink } from "@/common/explorer";
import {
  assertReleaseEndpoints,
  CONNECTOR,
  EXPLORER_URL_ENV,
  GENESIS_HEADER_ID_ENV,
  GENESIS_HEADER_ID_PLACEHOLDER,
  GRAPHQL_URL_ENV,
  DEFAULT_ENDPOINTS,
  isNonPublicHost,
  NETWORKS,
  resolveEndpoints,
  resolveGenesisHeaderId,
  STORAGE_RENT_PERIOD_IN_BLOCKS
} from "@/constants/yolo";

vi.mock("webextension-polyfill", () => ({
  storage: { local: { get: async () => ({}) } }
}));
vi.mock("@/database/utxosDbService", () => ({ utxosDbService: {} }));

// the same public key under each network prefix
const PK = "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
const YOLO_MAINNET = "5tDcyTdyNQGaarUemFUygy9FNFcdEn1qNu9xdJmVc46Y6qrKyXV1"; // prefix 32
const ERGO_MAINNET = "9fSgJ7BmUxBQJ454prQDQ7fQMBkXPLaAmDnimgTtjym6FYPHjAV"; // prefix 0
const TESTNET = "3WwXpssaZwcNzaGMv3AgxBdTPJQBt5gCmqBsg3DykQ39bYdhJBsN"; // prefix 16

/** Loads a module as `vite.config.ts` compiles it for the given `NETWORK` build. */
async function loadFor<T>(
  network: "mainnet" | "testnet",
  path: string,
  env: Record<string, string> = {}
): Promise<T> {
  const endpoints = resolveEndpoints(network, env);
  vi.stubEnv("NETWORK", network);
  vi.stubEnv("GRAPHQL_URL", endpoints.graphQlUrl);
  vi.stubEnv("EXPLORER_URL", endpoints.explorerUrl);
  vi.stubEnv("GENESIS_HEADER_ID", resolveGenesisHeaderId(network, env) ?? "");
  vi.resetModules();
  return (await import(/* @vite-ignore */ path)) as T;
}

type AddressesModule = typeof import("@/chains/ergo/addresses");
type GqlModule = typeof import("@/chains/ergo/services/graphQlService");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("address validation", () => {
  it("accepts only prefix 32 addresses on a mainnet build", async () => {
    const { validateAddress, addressFromPk } = await loadFor<AddressesModule>(
      "mainnet",
      "@/chains/ergo/addresses"
    );

    expect(addressFromPk(PK)).toBe(YOLO_MAINNET);
    expect(YOLO_MAINNET.startsWith("5")).toBe(true);
    expect(validateAddress(YOLO_MAINNET)).toBe(true);
    expect(validateAddress(ERGO_MAINNET)).toBe(false);
    expect(validateAddress(TESTNET)).toBe(false);
  });

  it("accepts only prefix 16 addresses on a testnet build", async () => {
    const { validateAddress, addressFromPk } = await loadFor<AddressesModule>(
      "testnet",
      "@/chains/ergo/addresses"
    );

    expect(addressFromPk(PK)).toBe(TESTNET);
    expect(validateAddress(TESTNET)).toBe(true);
    expect(validateAddress(YOLO_MAINNET)).toBe(false);
    expect(validateAddress(ERGO_MAINNET)).toBe(false);
  });

  it("rejects an address with a broken checksum", async () => {
    const { validateAddress } = await loadFor<AddressesModule>(
      "mainnet",
      "@/chains/ergo/addresses"
    );

    expect(validateAddress(YOLO_MAINNET.slice(0, -1) + "2")).toBe(false);
  });
});

describe("explorer links", () => {
  it("uses the YOLO explorer page paths", () => {
    expect(explorerLink("http://127.0.0.1:8190", "transaction", "ab12")).toBe(
      "http://127.0.0.1:8190/tx/ab12"
    );
    expect(explorerLink("http://127.0.0.1:8190", "address", YOLO_MAINNET)).toBe(
      `http://127.0.0.1:8190/address/${YOLO_MAINNET}`
    );
  });

  it("keeps the explorer's base path and drops trailing slashes", () => {
    expect(explorerLink("https://host.example/yolo/", "transaction", "ab12")).toBe(
      "https://host.example/yolo/tx/ab12"
    );
    expect(explorerLink("https://host.example//", "address", "3abc")).toBe(
      "https://host.example/address/3abc"
    );
  });

  it("encodes the id", () => {
    expect(explorerLink("https://host.example", "address", "a/b?c")).toBe(
      "https://host.example/address/a%2Fb%3Fc"
    );
  });
});

describe("server network check", () => {
  const YOLO_GENESIS = "aa".repeat(32);
  const ERGO_GENESIS = "b0244dfc267baca974a4caee06120321562784303a8a688976ae56170e4d175b";
  const YOLO_BUILD = { [GENESIS_HEADER_ID_ENV]: YOLO_GENESIS };

  function stubServer(network: unknown, genesisHeaderId?: string) {
    const blockHeaders = genesisHeaderId ? [{ headerId: genesisHeaderId, mainChain: true }] : [];
    const fetch = vi.fn(async () =>
      Response.json({ data: { info: { version: "0.5.1" }, state: { network }, blockHeaders } })
    );
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  it("rejects a server whose height-1 header id differs, whatever network it reports", async () => {
    const gql = await loadFor<GqlModule>(
      "mainnet",
      "@/chains/ergo/services/graphQlService",
      YOLO_BUILD
    );

    // an Ergo mainnet server reports "mainnet" too
    stubServer("mainnet", ERGO_GENESIS);
    expect(await gql.validateServerNetwork("https://gql.ergo.invalid/")).toBe(false);
    stubServer("mainnet");
    expect(await gql.validateServerNetwork("https://gql.ergo.invalid/")).toBe(false);
  });

  it("accepts a server whose height-1 header id matches", async () => {
    const gql = await loadFor<GqlModule>(
      "mainnet",
      "@/chains/ergo/services/graphQlService",
      YOLO_BUILD
    );

    const fetch = stubServer("mainnet", YOLO_GENESIS);
    expect(await gql.validateServerNetwork("https://gql.yolo.invalid/")).toBe(true);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://gql.yolo.invalid/");
    expect(JSON.parse(init.body as string).query).toContain("blockHeaders(height: 1) { headerId");

    // the network name is secondary once the genesis header matched
    stubServer("yolo", YOLO_GENESIS);
    expect(await gql.validateServerNetwork("https://gql.yolo.invalid/")).toBe(true);
  });

  it("uses the main chain header at height 1", async () => {
    const gql = await loadFor<GqlModule>(
      "mainnet",
      "@/chains/ergo/services/graphQlService",
      YOLO_BUILD
    );
    const blockHeaders = [
      { headerId: ERGO_GENESIS, mainChain: false },
      { headerId: YOLO_GENESIS, mainChain: true }
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          data: { info: { version: "0.5.1" }, state: { network: "x" }, blockHeaders }
        })
      )
    );

    expect(await gql.validateServerNetwork("https://gql.yolo.invalid/")).toBe(true);
  });

  it("rejects every server on a mainnet build that still has the placeholder genesis", async () => {
    const gql = await loadFor<GqlModule>("mainnet", "@/chains/ergo/services/graphQlService");

    stubServer("mainnet", ERGO_GENESIS);
    expect(await gql.validateServerNetwork("https://gql.yolo.invalid/")).toBe(false);
  });

  it("skips the genesis check on a testnet build without a genesis id", async () => {
    expect(NETWORKS.testnet.genesisHeaderId).toBeUndefined();
    const gql = await loadFor<GqlModule>("testnet", "@/chains/ergo/services/graphQlService");
    const { log } = await import("@/common/logger");

    stubServer("testnet", ERGO_GENESIS);
    expect(await gql.validateServerNetwork("http://127.0.0.1:3017/")).toBe(true);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("No genesis header id"));

    // the network name is then the only check
    stubServer("mainnet", ERGO_GENESIS);
    expect(await gql.validateServerNetwork("http://127.0.0.1:3017/")).toBe(false);
  });

  it("checks the genesis on a testnet build that sets one", async () => {
    const gql = await loadFor<GqlModule>(
      "testnet",
      "@/chains/ergo/services/graphQlService",
      YOLO_BUILD
    );

    stubServer("testnet", ERGO_GENESIS);
    expect(await gql.validateServerNetwork("http://127.0.0.1:3017/")).toBe(false);
    stubServer("testnet", YOLO_GENESIS);
    expect(await gql.validateServerNetwork("http://127.0.0.1:3017/")).toBe(true);
  });

  it("fails closed when the server can't be reached", async () => {
    const gql = await loadFor<GqlModule>("testnet", "@/chains/ergo/services/graphQlService");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("network down");
      })
    );

    expect(await gql.validateServerNetwork("http://127.0.0.1:3017/")).toBe(false);
    await expect(gql.assertServerNetwork("http://127.0.0.1:3017/")).rejects.toThrow(
      /can't be reached/
    );
  });

  it("caches results per URL, but not an unreachable server", async () => {
    const gql = await loadFor<GqlModule>(
      "mainnet",
      "@/chains/ergo/services/graphQlService",
      YOLO_BUILD
    );

    const down = vi.fn(async () => {
      throw new TypeError("network down");
    });
    vi.stubGlobal("fetch", down);
    await expect(gql.isServerOnNetwork("https://a.yolo.invalid/")).rejects.toThrow();

    const fetch = stubServer("mainnet", YOLO_GENESIS);
    await expect(gql.assertServerNetwork("https://a.yolo.invalid/")).resolves.toBeUndefined();
    await expect(gql.assertServerNetwork("https://a.yolo.invalid/")).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledOnce();

    stubServer("mainnet", ERGO_GENESIS);
    await expect(gql.assertServerNetwork("https://b.ergo.invalid/")).rejects.toThrow(
      gql.WRONG_SERVER_NETWORK_ERROR
    );
  });

  it("uses the configured default server and no fallbacks", async () => {
    const gql = await loadFor<GqlModule>("testnet", "@/chains/ergo/services/graphQlService");
    expect(gql.DEFAULT_SERVER_URL).toBe(DEFAULT_ENDPOINTS.testnet.graphQlUrl);
  });
});

describe("stored GraphQL server", () => {
  async function loadWithSettings(stored: Record<string, unknown>) {
    vi.doMock("webextension-polyfill", () => ({
      storage: { local: { get: async () => stored } }
    }));
    const gql = await loadFor<GqlModule>("testnet", "@/chains/ergo/services/graphQlService");
    await new Promise((resolve) => setTimeout(resolve, 0));
    vi.doUnmock("webextension-polyfill");
    return gql.graphQLService;
  }

  it("reads the server from the serialized settings", async () => {
    const settings = JSON.stringify({ graphQLServer: "https://gql.yolo.invalid/" });
    expect((await loadWithSettings({ settings })).url).toBe("https://gql.yolo.invalid/");
  });

  it("falls back to the default server", async () => {
    const fallback = DEFAULT_ENDPOINTS.testnet.graphQlUrl;
    expect((await loadWithSettings({})).url).toBe(fallback);
    expect((await loadWithSettings({ settings: "{not json" })).url).toBe(fallback);
    expect((await loadWithSettings({ settings: "{}" })).url).toBe(fallback);
  });
});

describe("mainnet build guard", () => {
  // the guard refuses .example and .invalid hosts, so these use example.com (reserved, RFC 2606)
  const RELEASE = {
    graphQlUrl: "https://graphql.example.com/",
    explorerUrl: "https://explorer.example.com"
  };
  const GENESIS = "aa".repeat(32);

  it("stops a mainnet build that still has placeholder endpoints", () => {
    const endpoints = resolveEndpoints("mainnet", {});
    const genesis = resolveGenesisHeaderId("mainnet", {});
    expect(genesis).toBe(GENESIS_HEADER_ID_PLACEHOLDER);
    expect(() => assertReleaseEndpoints("mainnet", endpoints, genesis)).toThrow(GRAPHQL_URL_ENV);
    expect(() => assertReleaseEndpoints("mainnet", endpoints, genesis)).toThrow(EXPLORER_URL_ENV);
    expect(() => assertReleaseEndpoints("mainnet", endpoints, genesis)).toThrow(
      GENESIS_HEADER_ID_ENV
    );
  });

  it("stops a mainnet build when only one endpoint is set", () => {
    const endpoints = resolveEndpoints("mainnet", { [GRAPHQL_URL_ENV]: RELEASE.graphQlUrl });
    expect(endpoints.graphQlUrl).toBe(RELEASE.graphQlUrl);
    expect(() => assertReleaseEndpoints("mainnet", endpoints, GENESIS)).toThrow(EXPLORER_URL_ENV);
  });

  it("stops a mainnet build without a genesis header id, or with the placeholder", () => {
    expect(() => assertReleaseEndpoints("mainnet", RELEASE)).toThrow(GENESIS_HEADER_ID_ENV);
    expect(() => assertReleaseEndpoints("mainnet", RELEASE, "")).toThrow(GENESIS_HEADER_ID_ENV);
    expect(() => assertReleaseEndpoints("mainnet", RELEASE, GENESIS_HEADER_ID_PLACEHOLDER)).toThrow(
      GENESIS_HEADER_ID_ENV
    );
  });

  it("lets a mainnet build through with public https endpoints and a genesis id", () => {
    const env = {
      [GRAPHQL_URL_ENV]: RELEASE.graphQlUrl,
      [EXPLORER_URL_ENV]: RELEASE.explorerUrl,
      [GENESIS_HEADER_ID_ENV]: GENESIS
    };
    const endpoints = resolveEndpoints("mainnet", env);
    expect(endpoints).toEqual(RELEASE);
    expect(resolveGenesisHeaderId("mainnet", env)).toBe(GENESIS);
    expect(() =>
      assertReleaseEndpoints("mainnet", endpoints, resolveGenesisHeaderId("mainnet", env))
    ).not.toThrow();
  });

  it("stops a mainnet build with endpoints on reserved test domains", () => {
    const endpoints = {
      graphQlUrl: "https://gql.example/",
      explorerUrl: "https://explorer.example"
    };
    expect(() => assertReleaseEndpoints("mainnet", endpoints, GENESIS)).toThrow(GRAPHQL_URL_ENV);
    expect(() => assertReleaseEndpoints("mainnet", endpoints, GENESIS)).toThrow(EXPLORER_URL_ENV);
  });

  it("requires https on mainnet", () => {
    const endpoints = { ...RELEASE, graphQlUrl: "http://graphql.example.com/" };
    expect(() => assertReleaseEndpoints("mainnet", endpoints, GENESIS)).toThrow(/must use https/);
  });

  it.each([
    "https://127.0.0.1:3017/",
    "https://127.1.2.3/",
    "https://2130706433/", // 127.0.0.1
    "https://0.0.0.0/",
    "https://10.0.0.5/",
    "https://172.16.0.1/",
    "https://172.31.255.255/",
    "https://192.168.1.10/",
    "https://169.254.169.254/",
    "https://[::1]/",
    "https://[fe80::1]/",
    "https://[fd00::1]/",
    "https://[::ffff:127.0.0.1]/",
    "https://localhost/",
    "https://LocalHost./",
    "https://gql.localhost/",
    "https://gql.example/",
    "https://gql.test/",
    "https://gql.invalid/",
    "https://yolo-node.local/",
    "https://GRAPHQL.URL.NOT.SET/",
    "https://graphql.url.not.set/"
  ])("rejects %s on mainnet", (graphQlUrl) => {
    expect(() => assertReleaseEndpoints("mainnet", { ...RELEASE, graphQlUrl }, GENESIS)).toThrow(
      GRAPHQL_URL_ENV
    );
  });

  it.each(["172.15.0.1", "172.32.0.1", "11.0.0.1", "192.169.0.1", "[2001:db8::1]", "example.com"])(
    "treats %s as public",
    (host) => {
      expect(isNonPublicHost(new URL(`https://${host}/`).hostname)).toBe(false);
    }
  );

  it("lets the testnet defaults through", () => {
    expect(resolveGenesisHeaderId("testnet", {})).toBeUndefined();
    expect(() => assertReleaseEndpoints("testnet", resolveEndpoints("testnet", {}))).not.toThrow();
  });

  it("rejects endpoints that are not http(s) URLs", () => {
    const endpoints = { graphQlUrl: "gql.example", explorerUrl: "ftp://explorer.example" };
    expect(() => assertReleaseEndpoints("testnet", endpoints)).toThrow(/not an http\(s\) URL/);
  });
});

describe("chain constants", () => {
  it("warns about box age before storage rent applies", async () => {
    const ergo = await loadFor<typeof import("@/constants/ergo")>("mainnet", "@/constants/ergo");

    expect(ergo.BLOCKS_IN_A_YEAR).toBe(STORAGE_RENT_PERIOD_IN_BLOCKS);
    expect(ergo.HEALTHY_BLOCKS_AGE).toBe(788_400);
    expect(ergo.HEALTHY_BLOCKS_AGE).toBeLessThan(STORAGE_RENT_PERIOD_IN_BLOCKS);
    expect(ergo.ERG_DECIMALS).toBe(9);
  });

  it("keeps the connector apart from Nautilus's", () => {
    expect(CONNECTOR.key).toBe("yolo");
    expect(CONNECTOR.injectedEvent).toBe("yolo-wallet:injected");
    expect(CONNECTOR.rpcNamespace).not.toBe("0e689455-8013-478d-827e-13e96888576a");
  });
});
