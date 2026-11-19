import { DEFAULT_SERVER_URL } from "@/chains/ergo/services/graphQlService";
import { DEFAULT_EXPLORER_URL, MAINNET } from "./ergo";
import { FEATURE_TOKEN_BLACKLIST } from "./yolo";

export const DEFAULT_SETTINGS = {
  lastOpenedWalletId: 0,
  conversionCurrency: "usd",
  devMode: !MAINNET,
  graphQLServer: DEFAULT_SERVER_URL,
  explorerUrl: DEFAULT_EXPLORER_URL,
  ipfsGateway: "https://ipfs.io/ipfs/",
  hideBalances: false,
  blacklistedTokensLists: FEATURE_TOKEN_BLACKLIST ? ["nsfw", "scam"] : [],
  zeroConf: false,
  locale: "auto" as const,
  colorMode: "auto" as const,
  extension: { viewMode: "popup" as const },
  ledger: { transport: "webhid" as const },
  masterPasswordAlertDismissed: false
};
