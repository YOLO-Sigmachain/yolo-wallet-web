import { Network } from "@fleet-sdk/common";
import {
  BLOCK_TIME_IN_MINUTES as CHAIN_BLOCK_TIME_IN_MINUTES,
  BLOCKS_IN_A_YEAR as CHAIN_BLOCKS_IN_A_YEAR,
  COIN_DECIMALS,
  NETWORKS,
  RENT_WARNING_AGE_IN_BLOCKS
} from "./yolo";

export const MAINNET = import.meta.env.NETWORK !== "testnet";
const CHAIN = MAINNET ? NETWORKS.mainnet : NETWORKS.testnet;

/**
 * Address network prefix of this build. Fleet's `Network` enum only names Ergo's prefixes, but
 * its address encoding and validation take any prefix.
 */
export const NETWORK = CHAIN.addressPrefix as Network;
/** Value the GraphQL server should report in `state.network`; secondary to the genesis check. */
export const SERVER_NETWORK = CHAIN.serverNetwork;
/** Header id at height 1 the GraphQL server must report. `undefined` skips the check. */
export const GENESIS_HEADER_ID: string | undefined = import.meta.env.GENESIS_HEADER_ID || undefined;
export const DEFAULT_GRAPHQL_URL = import.meta.env.GRAPHQL_URL;
export const DEFAULT_EXPLORER_URL = import.meta.env.EXPLORER_URL;

export const ERG_TOKEN_ID = "0000000000000000000000000000000000000000000000000000000000000000";
export const DEFAULT_WALLET_STRENGTH = 160;
export const DERIVATION_PATH = "m/44'/429'/0'/0";
export const ERG_DECIMALS = COIN_DECIMALS;
export const SAFE_MIN_FEE_VALUE = 1100000;
export const MIN_BOX_VALUE = 1000000;
export const CHUNK_DERIVE_LENGTH = 20;
export const MAINNET_MINER_FEE_TREE =
  "1005040004000e36100204a00b08cd0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798ea02d192a39a8cc7a701730073011001020402d19683030193a38cc7b2a57300000193c2b2a57301007473027303830108cdeeac93b1a57304";
export const SIGMA_CONSTANT_PK_MATCHER = new RegExp(/08cd([0-9a-fA-F]{66})|^07([0-9a-fA-F]{66})$/);
export const P2PK_TREE_PREFIX = "0008cd";
export const PK_HEX_LENGTH = 66;
export const TOKEN_ID_LENGTH = 64;

export const BLOCK_TIME_IN_MINUTES = CHAIN_BLOCK_TIME_IN_MINUTES;
export const BLOCKS_IN_A_YEAR = CHAIN_BLOCKS_IN_A_YEAR;
export const HEALTHY_BLOCKS_AGE = RENT_WARNING_AGE_IN_BLOCKS;
export const HEALTHY_UTXO_COUNT = 100;
