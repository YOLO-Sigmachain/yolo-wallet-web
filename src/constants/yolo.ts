/**
 * Chain and brand configuration for the YOLO build of this wallet, a fork of Nautilus Wallet.
 *
 * Every value that differs from Ergo lives here so that a later change is a one-file edit. This
 * module is imported by `vite.config.ts` and `manifest.ts` under Node, so it must not read
 * `import.meta.env` or import anything that does.
 */

export type BuildNetwork = "mainnet" | "testnet";

/** Product name shown in the wallet and the browser extension listing. */
export const WALLET_NAME = "Yolo Web Wallet";
export const WALLET_SHORT_NAME = "YOLO";
export const UPSTREAM_NAME = "Nautilus Wallet";
export const UPSTREAM_URL = "https://github.com/nautls/nautilus-wallet";
/** Upstream commit this fork started from. */
export const UPSTREAM_BASE_COMMIT = "85473b3d";

export const COIN_TICKER = "YOLO";
export const COIN_NAME = "YOLO";
export const COIN_DECIMALS = 9;

/** Marks endpoint defaults that a release build must replace. */
export const PLACEHOLDER_MARKER = "NOT.SET";

/** Build-time environment variables that override the default endpoints below. */
export const GRAPHQL_URL_ENV = "YOLO_GRAPHQL_URL";
export const EXPLORER_URL_ENV = "YOLO_EXPLORER_URL";
/** Build-time environment variable that overrides the genesis header id below. */
export const GENESIS_HEADER_ID_ENV = "YOLO_GENESIS_HEADER_ID";

/*
 * Server trust. The wallet trusts the configured GraphQL server. The genesis check stops an
 * honest server of another chain. It does not stop a hostile server. YOLO and Ergo share keys,
 * so a hostile server could present Ergo boxes as YOLO boxes, and the wallet would sign them.
 * Only use a server you trust. The testnet build has no genesis id unless
 * `YOLO_GENESIS_HEADER_ID` is set. Without it, only the server's network name is checked, and
 * an Ergo testnet server can report the same name.
 */

/**
 * Mainnet does not exist yet, so its genesis header id is this placeholder. The build guard
 * rejects it for mainnet builds; set `YOLO_GENESIS_HEADER_ID` once the chain is live.
 */
export const GENESIS_HEADER_ID_PLACEHOLDER = `GENESIS.HEADER.ID.${PLACEHOLDER_MARKER}`;

type NetworkConfig = {
  /** Base58 address network prefix: the high nibble of an address's first byte. */
  addressPrefix: number;
  /**
   * Value the GraphQL server should report in `state.network`. An Ergo server can report the
   * same name, so this check is secondary: it is only enforced when `genesisHeaderId` is unset.
   */
  serverNetwork: string;
  /**
   * Id of the block header at height 1. A GraphQL server must report this header to be used.
   * `undefined` skips the check and logs a warning, as devnets each have their own genesis.
   */
  genesisHeaderId: string | undefined;
};

export const NETWORKS: Record<BuildNetwork, NetworkConfig> = {
  mainnet: {
    addressPrefix: 32,
    // the mainnet node's network name is not final
    serverNetwork: "mainnet",
    genesisHeaderId: GENESIS_HEADER_ID_PLACEHOLDER
  },
  testnet: {
    addressPrefix: 16,
    serverNetwork: "testnet",
    genesisHeaderId: undefined
  }
};

export type Endpoints = { graphQlUrl: string; explorerUrl: string };

/**
 * Default endpoints, read by `vite.config.ts` only: the build embeds the resolved pair as
 * `import.meta.env.GRAPHQL_URL` and `import.meta.env.EXPLORER_URL`.
 */
export const DEFAULT_ENDPOINTS: Record<BuildNetwork, Endpoints> = {
  mainnet: {
    graphQlUrl: `https://GRAPHQL.URL.${PLACEHOLDER_MARKER}/`,
    explorerUrl: `https://EXPLORER.URL.${PLACEHOLDER_MARKER}/`
  },
  testnet: {
    graphQlUrl: "http://127.0.0.1:3017/",
    explorerUrl: "http://127.0.0.1:8190"
  }
};

/** Explorer page paths, relative to the explorer URL set in the settings. */
export const EXPLORER_PATHS = {
  transaction: "/tx/{txId}",
  address: "/address/{address}"
} as const;

export const BLOCK_TIME_IN_MINUTES = 0.5;
const MINUTES_IN_A_YEAR = 365 * 24 * 60;
export const BLOCKS_IN_A_YEAR = MINUTES_IN_A_YEAR / BLOCK_TIME_IN_MINUTES;
/** Boxes become subject to storage rent after this many blocks: one year at 30 s blocks. */
export const STORAGE_RENT_PERIOD_IN_BLOCKS = 1_051_200;
/** Boxes older than this are flagged so they can be moved before rent applies. */
export const RENT_WARNING_AGE_IN_BLOCKS = (STORAGE_RENT_PERIOD_IN_BLOCKS * 9) / 12;

/*
 * Ergo-only integrations, all off. They are separate constants, not one object, so that the
 * bundler inlines them and drops the code, and the network requests, behind each one.
 */
/** Ledger hardware wallets: the Ledger Ergo app only knows Ergo's address prefixes. */
export const FEATURE_LEDGER: boolean = false;
/** CoinGecko and Spectrum prices, and every fiat value shown from them. */
export const FEATURE_PRICES: boolean = false;
/** Banxa "Buy" button. */
export const FEATURE_BUY: boolean = false;
/** SigmaUSD dApp. */
export const FEATURE_SIGMA_USD: boolean = false;
/** Paying fees with tokens through Babel fee boxes. */
export const FEATURE_BABEL_FEES: boolean = false;
/** Sigmanauts token blacklists. */
export const FEATURE_TOKEN_BLACKLIST: boolean = false;
/** NFT artwork through the Nautilus sandbox and an IPFS gateway. */
export const FEATURE_NFT_SANDBOX: boolean = false;

/** Info pages linked from the UI. `undefined` hides the link. */
export const INFO_LINKS = {
  storageRent: undefined as string | undefined,
  sourceCode: UPSTREAM_URL,
  // Upstream's legal texts describe Nautilus, not this wallet: hidden until YOLO's are published.
  termsOfUse: undefined as string | undefined,
  privacyPolicy: undefined as string | undefined
};

/**
 * dApp connector names. They differ from Nautilus's so that both extensions can be installed
 * side by side: the page-to-content-script channel is keyed by the RPC namespace, so a shared
 * namespace would let both extensions answer the same request.
 */
export const CONNECTOR = {
  /** Key under `window.ergoConnector`. */
  key: "yolo",
  injectedEvent: "yolo-wallet:injected",
  rpcNamespace: "25dd8400-04cf-4f21-b0d6-9884637b3612",
  consolePrefix: "[Yolo Web Wallet]"
} as const;

export const FIREFOX_EXTENSION_ID = "{06ae297d-a417-4a70-9378-69cd5245d0f9}";
/** The testnet build has its own add-on id so that it can be installed next to the mainnet one. */
export const FIREFOX_EXTENSION_ID_TESTNET = "{3922b1bb-dd97-4ace-bab8-a197fb627933}";

/** Default endpoints for a build, with the build-time environment overrides applied. */
export function resolveEndpoints(
  network: BuildNetwork,
  env: Record<string, string | undefined>
): Endpoints {
  return {
    graphQlUrl: env[GRAPHQL_URL_ENV] || DEFAULT_ENDPOINTS[network].graphQlUrl,
    explorerUrl: env[EXPLORER_URL_ENV] || DEFAULT_ENDPOINTS[network].explorerUrl
  };
}

/** Genesis header id for a build, with the build-time environment override applied. */
export function resolveGenesisHeaderId(
  network: BuildNetwork,
  env: Record<string, string | undefined>
): string | undefined {
  return env[GENESIS_HEADER_ID_ENV] || NETWORKS[network].genesisHeaderId;
}

/**
 * Throws when a mainnet build would ship with a placeholder, malformed or non-public endpoint,
 * or without the genesis header id that GraphQL servers are checked against.
 */
export function assertReleaseEndpoints(
  network: BuildNetwork,
  endpoints: Endpoints,
  genesisHeaderId?: string
): void {
  const checks = [
    { name: "GraphQL server URL", value: endpoints.graphQlUrl, env: GRAPHQL_URL_ENV },
    { name: "explorer URL", value: endpoints.explorerUrl, env: EXPLORER_URL_ENV }
  ];

  const problems: string[] = [];
  for (const { name, value, env } of checks) {
    if (!isHttpUrl(value)) {
      problems.push(`the ${name} "${value}" is not an http(s) URL; set ${env}`);
    } else if (network === "mainnet") {
      const url = new URL(value);
      if (value.includes(PLACEHOLDER_MARKER) || isNonPublicHost(url.hostname)) {
        problems.push(
          `the ${name} "${value}" is a placeholder, local, private or reserved host; set ${env}`
        );
      } else if (url.protocol !== "https:") {
        problems.push(`the ${name} "${value}" must use https; set ${env}`);
      }
    }
  }

  if (network === "mainnet" && (!genesisHeaderId || genesisHeaderId.includes(PLACEHOLDER_MARKER))) {
    problems.push(`the genesis header id is not set; set ${GENESIS_HEADER_ID_ENV}`);
  }

  if (problems.length) {
    throw new Error(`${WALLET_NAME} ${network} build stopped: ${problems.join("; ")}.`);
  }
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/** Top-level domains that never resolve on the public internet (RFC 2606, RFC 6762). */
const RESERVED_TLDS = ["example", "test", "invalid", "localhost", "local"];

/**
 * Whether a URL hostname is a loopback, private or link-local address, `localhost`, a reserved
 * top-level domain or the placeholder marker. `URL` has already normalized the hostname, e.g.
 * `http://2130706433/` to `127.0.0.1` and IPv6 addresses to their bracketed short form.
 */
export function isNonPublicHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host.includes(PLACEHOLDER_MARKER.toLowerCase())) return true;

  if (host.startsWith("[")) return isNonPublicIPv6(host.slice(1, -1));
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return isNonPublicIPv4(host.split(".").map(Number));

  const labels = host.split(".");
  return host === "localhost" || RESERVED_TLDS.includes(labels[labels.length - 1]);
}

function isNonPublicIPv4([a, b]: number[]): boolean {
  return (
    a === 0 || // "this network", reaches the local host
    a === 127 || // loopback
    a === 10 || // private
    (a === 172 && b >= 16 && b <= 31) || // private
    (a === 192 && b === 168) || // private
    (a === 169 && b === 254) // link-local
  );
}

function isNonPublicIPv6(host: string): boolean {
  if (host === "::" || host === "::1") return true; // unspecified, loopback
  if (/^fe[89ab]/.test(host)) return true; // link-local fe80::/10
  if (/^f[cd]/.test(host)) return true; // unique local fc00::/7

  // IPv4-mapped, e.g. ::ffff:7f00:1 for 127.0.0.1
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (mapped) {
    const [high, low] = [parseInt(mapped[1], 16), parseInt(mapped[2], 16)];
    return isNonPublicIPv4([high >> 8, high & 0xff, low >> 8, low & 0xff]);
  }

  return false;
}
