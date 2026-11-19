/// <reference types="vite/client" />
/// <reference types="vite-svg-loader" />

interface ImportMetaEnv {
  readonly GIT_COMMIT_HASH: string;
  readonly VITE_ENV: "development" | "staging" | "production";
  readonly NETWORK: "mainnet" | "testnet";
  /** Default GraphQL server, resolved at build time from `src/constants/yolo.ts`. */
  readonly GRAPHQL_URL: string;
  /** Default explorer, resolved at build time from `src/constants/yolo.ts`. */
  readonly EXPLORER_URL: string;
  /** Header id at height 1, resolved at build time from `src/constants/yolo.ts`; empty if unset. */
  readonly GENESIS_HEADER_ID: string;
  readonly TARGET: "firefox" | "chrome" | "ios" | "android";
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
