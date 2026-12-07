import { Address, Header, Info, State, Token } from "@ergo-graphql/types";
import {
  createGqlOperation,
  ErgoGraphQLProvider,
  TransactionEvaluationResult,
  TransactionEvaluationSuccess
} from "@fleet-sdk/blockchain-providers";
import { chunk, isEmpty, SignedTransaction, some } from "@fleet-sdk/common";
import { hex, utf8 } from "@fleet-sdk/crypto";
import { SConstant } from "@fleet-sdk/serializer";
import { storage } from "webextension-polyfill";
import { safeSigmaDecode } from "@/chains/ergo/serialization";
import { bn } from "@/common/bigNumber";
import { log } from "@/common/logger";
import {
  DEFAULT_GRAPHQL_URL,
  ERG_TOKEN_ID,
  GENESIS_HEADER_ID,
  SERVER_NETWORK
} from "@/constants/ergo";
import { utxosDbService } from "@/database/utxosDbService";
import { Registers } from "@/types/connector";
import { IAssetInfo } from "@/types/database";
import { AssetStandard, AssetSubtype, AssetType } from "@/types/internal";

type AssetInfo = {
  tokenId: string;
  confirmedAmount: string;
  unconfirmedAmount?: string;
};

export type AddressInfo = {
  used: boolean;
  address: string;
  assets: AssetInfo[];
};

export type UnspentBoxesInfo = {
  oldest: number | undefined;
  count: number;
};

export const MIN_SERVER_VERSION = [0, 4, 4];
const MAX_PARAMS_PER_REQUEST = 20;

export const DEFAULT_SERVER_URL = DEFAULT_GRAPHQL_URL;

const checkServerInfo = createGqlOperation<{
  info: Info;
  state: State;
  blockHeaders: Pick<Header, "headerId" | "mainChain">[];
}>(
  "query info { info { version } state { network } blockHeaders(height: 1) { headerId mainChain } }"
);

export type ServerInfo = {
  network: string;
  version: string;
  /** Id of the main chain header at height 1. */
  genesisHeaderId: string | undefined;
};

export async function getServerInfo(url: string): Promise<ServerInfo> {
  const response = await checkServerInfo(undefined, url);
  if (!response.data) throw new Error(`No data returned from ${url}.`);

  const headers = response.data.blockHeaders ?? [];
  const genesis = headers.find((h) => h.mainChain !== false) ?? headers[0];

  return {
    network: response.data.state.network,
    version: response.data.info.version,
    genesisHeaderId: genesis?.headerId
  };
}

export async function validateServerVersion(url: string): Promise<boolean> {
  try {
    const response = await getServerInfo(url);
    const [major, minor] = response.version.split(".");

    return (
      Number.parseInt(major, 10) === MIN_SERVER_VERSION[0] &&
      Number.parseInt(minor, 10) >= MIN_SERVER_VERSION[1]
    );
  } catch {
    return false;
  }
}

/** Whether the server at `url` serves this build's chain. `false` when it can't be reached. */
export async function validateServerNetwork(url: string): Promise<boolean> {
  try {
    return isExpectedServer(await getServerInfo(url));
  } catch {
    return false;
  }
}

export type ExpectedServer = { network: string; genesisHeaderId: string | undefined };

/**
 * Whether a server serves the chain this build was made for. The header at height 1 decides:
 * an Ergo server reports the same `state.network` names. The network name is only enforced
 * when the build has no genesis header id, as on devnets.
 */
export function isExpectedServer(
  info: Pick<ServerInfo, "network" | "genesisHeaderId">,
  expected: ExpectedServer = { network: SERVER_NETWORK, genesisHeaderId: GENESIS_HEADER_ID }
): boolean {
  if (expected.genesisHeaderId) {
    if (info.genesisHeaderId !== expected.genesisHeaderId) return false;
    if (!isExpectedServerNetwork(info.network, expected.network)) {
      log.warn(`Server reports network "${info.network}", expected "${expected.network}".`);
    }

    return true;
  }

  log.warn("No genesis header id is set for this build; checking the server's network name only.");
  return isExpectedServerNetwork(info.network, expected.network);
}

/** Whether a server's `state.network` is the one this build was made for. */
export function isExpectedServerNetwork(network: unknown, expected = SERVER_NETWORK): boolean {
  return typeof network === "string" && network === expected;
}

export const WRONG_SERVER_NETWORK_ERROR =
  "The GraphQL server is not on this wallet's network. Change it in the settings.";

export const SERVER_CHANGED_ERROR =
  "The GraphQL server was changed while the transaction was being handled, so it was stopped. Try again.";

// definitive results only: a server that can't be reached is checked again next time
const serverNetworkChecks = new Map<string, Promise<boolean>>();

/**
 * Whether the server at `url` serves this build's chain, cached per URL for the session.
 * Rejects when the server can't be reached; that outcome is not cached.
 */
export function isServerOnNetwork(url: string): Promise<boolean> {
  let check = serverNetworkChecks.get(url);
  if (!check) {
    check = getServerInfo(url).then((info) => isExpectedServer(info));
    serverNetworkChecks.set(url, check);
    check.catch(() => serverNetworkChecks.delete(url));
  }

  return check;
}

/** Throws unless the server at `url` serves this build's chain, failing closed when unreachable. */
export async function assertServerNetwork(url: string): Promise<void> {
  let matches: boolean;
  try {
    matches = await isServerOnNetwork(url);
  } catch (e) {
    throw new Error(`The GraphQL server can't be reached to check its network: ${errorText(e)}`, {
      cause: e
    });
  }

  if (!matches) throw new Error(WRONG_SERVER_NETWORK_ERROR);
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

const ADDRESS_INFO_QUERY = `query addresses($addresses: [String!]!) { addresses(addresses: $addresses) { address used balance { nanoErgs assets { amount tokenId } } } }`;
const CURRENT_HEIGHT_QUERY = `query currentHeight { blockHeaders(take: 1) { height } }`;
const CHAIN_PARAMS_QUERY = `query chainParams { state { params { minValuePerByte } } }`;
const OLD_BOXES_CHECK_QUERY = `query oldBoxesCheck($maxHeight: Int, $addresses: [String!]) { boxes( maxHeight: $maxHeight addresses: $addresses heightType: creation spent: false take: 1 ) { creationHeight } }`;
const TOKEN_METADATA_QUERY = `query Tokens($tokenIds: [String!]) { tokens(tokenIds: $tokenIds) { tokenId type emissionAmount name description decimals boxId box { transactionId additionalRegisters } } }`;
const MEMPOOL_TXS_QUERY = `query mempoolTxCheck($transactionIds: [String!]) { mempool { transactions(transactionIds: $transactionIds) { transactionId } } }`;
const UNSPENT_BOX_CHECK_QUERY = `query unspentBoxCheck($boxIds: [String!]) { boxes(spent: false, boxIds: $boxIds) { boxId } mempool { boxes(boxIds: $boxIds) { boxId } } }`;

type AddressInfoResponse = { addresses: Address[] };
type CurrentHeightResponse = { blockHeaders: { height: number }[] };
type ChainParamsResponse = { state: { params?: { minValuePerByte?: number } } };
type OldBoxesCheckResponse = { boxes: { creationHeight: number }[] };
type TokensResponse = { tokens: Token[] };
type MempoolTransactionsResponse = { mempool: { transactions: { transactionId: string }[] } };
type UnspentBoxCheckResponse = {
  boxes?: { boxId: string }[];
  mempool?: { boxes?: { boxId: string }[] };
};

class GraphQLService extends ErgoGraphQLProvider<string> {
  #url: string = DEFAULT_SERVER_URL;
  #urlChanges = 0;
  #getAddressInfo;
  #getCurrentHeight;
  #getChainParams;
  #checkOldBoxes;
  #getTokenMetadata;
  #checkMempoolTxs;
  #checkUnspentBox;

  constructor() {
    super({
      url: DEFAULT_SERVER_URL,
      retry: { attempts: 5, delay: 500 }
    });

    this.setBigIntMapper((value) => value);
    this.#loadServerUrl();

    this.#getAddressInfo = this.createOperation<AddressInfoResponse>(ADDRESS_INFO_QUERY);
    this.#getCurrentHeight = this.createOperation<CurrentHeightResponse>(CURRENT_HEIGHT_QUERY);
    this.#getChainParams = this.createOperation<ChainParamsResponse>(CHAIN_PARAMS_QUERY);
    this.#checkOldBoxes = this.createOperation<OldBoxesCheckResponse>(OLD_BOXES_CHECK_QUERY);
    this.#getTokenMetadata = this.createOperation<TokensResponse>(TOKEN_METADATA_QUERY);
    this.#checkMempoolTxs = this.createOperation<MempoolTransactionsResponse>(MEMPOOL_TXS_QUERY);
    this.#checkUnspentBox = this.createOperation<UnspentBoxCheckResponse>(UNSPENT_BOX_CHECK_QUERY);
  }

  /** The server requests are sent to. */
  get url(): string {
    return this.#url;
  }

  /**
   * Goes up on every change of the server, so a change that is later set back is still seen by
   * work that compares it before and after.
   */
  get urlChanges(): number {
    return this.#urlChanges;
  }

  override setUrl(url: string): this {
    if (url !== this.#url) this.#urlChanges++;
    this.#url = url;
    super.setUrl(url);
    return this;
  }

  /** Throws unless the current server serves this build's chain. */
  assertServerNetwork(): Promise<void> {
    return assertServerNetwork(this.#url);
  }

  #loadServerUrl() {
    // settings are stored serialized under the "settings" key
    storage.local.get("settings").then((s) => {
      let url: string | undefined;
      try {
        const raw = s.settings as string | undefined;
        url = raw ? JSON.parse(raw).graphQLServer : undefined;
      } catch (e) {
        log.error("Failed to read the GraphQL server from the settings", e);
      }

      this.setUrl(url || DEFAULT_SERVER_URL);
    });
  }

  async getAddressesInfo(addresses: string[]): Promise<AddressInfo[]> {
    const response = await this.#getAddressInfo({ addresses });
    return response.data.addresses.map(addressInfoMapper);
  }

  async getHeight(): Promise<number | undefined> {
    try {
      const response = await this.#getCurrentHeight();
      return response.data.blockHeaders[0]?.height;
    } catch (e) {
      log.error("Failed to fetch current height", e);
    }
  }

  /** Returns `undefined` when it fails, e.g. on servers that predate `state.params`. */
  async getMinValuePerByte(): Promise<number | undefined> {
    try {
      const response = await this.#getChainParams();
      return response.data.state.params?.minValuePerByte;
    } catch (e) {
      log.error("Failed to fetch chain parameters", e);
    }
  }

  async checkBoxesOlderThan(height: number, addresses: string[]): Promise<boolean> {
    if (isEmpty(addresses)) return false;

    const chunks = chunk(addresses, MAX_PARAMS_PER_REQUEST);
    for (const addresses of chunks) {
      const response = await this.#checkOldBoxes({ maxHeight: height, addresses });
      if (response.data.boxes.length) return true;
    }

    return false;
  }

  async getAssetsMetadata(tokenIds: string[]): Promise<IAssetInfo[] | undefined> {
    const metadataChunks: Token[][] = [];
    const chunks = chunk(tokenIds, MAX_PARAMS_PER_REQUEST);

    try {
      for (const tokenIds of chunks) {
        const chunkMetadata = await this.#getTokenMetadata({ tokenIds });
        if (isEmpty(chunkMetadata.data.tokens)) return;

        metadataChunks.push(chunkMetadata.data.tokens);
      }
    } catch (e) {
      log.error("Failed to fetch metadata", tokenIds, e);
      return;
    }

    return metadataChunks
      .flat()
      .map(parseEIP4Asset)
      .filter((assetInfo) => assetInfo) as IAssetInfo[];
  }

  override async submitTransaction(
    signedTransaction: SignedTransaction,
    walletId?: number
  ): Promise<TransactionEvaluationSuccess> {
    // every sender goes through here, so no transaction is posted to a server of another chain
    const checkedUrl = this.#url;
    const serverChanges = this.#urlChanges;
    await assertServerNetwork(checkedUrl);

    let result!: TransactionEvaluationResult;
    const shouldRetry = await utxosDbService.containsAtLeastOneOf(
      signedTransaction.inputs.map((i) => i.boxId)
    );

    if (shouldRetry) {
      let attempts = 5;
      let delay = 500;
      while (attempts > 0) {
        await new Promise((resolve) => setTimeout(resolve, delay));
        // only posted to the server that was checked, even if it was changed and then set back
        if (this.#urlChanges !== serverChanges) throw new Error(SERVER_CHANGED_ERROR);
        result = await super.submitTransaction(signedTransaction);

        if (
          result.success ||
          (!result.success &&
            !result.message.startsWith(
              "Malformed transaction: Every input of the transaction should be in UTXO."
            ))
        ) {
          break;
        }

        attempts--;
        delay *= 2;
      }
    } else {
      if (this.#urlChanges !== serverChanges) throw new Error(SERVER_CHANGED_ERROR);
      result = await super.submitTransaction(signedTransaction);
    }

    if (!result.success) throw new Error(result.message);
    else if (walletId) utxosDbService.addFromTx(signedTransaction, walletId);

    return result;
  }

  async mempoolTransactionsLookup(txIds: string[]): Promise<Set<string>> {
    const set = new Set<string>();
    const chunks = chunk(txIds, MAX_PARAMS_PER_REQUEST);

    for (const txIds of chunks) {
      const { data } = await this.#checkMempoolTxs({ transactionIds: txIds });
      if (data?.mempool?.transactions?.length === 0) continue;
      for (const tx of data.mempool.transactions) set.add(tx.transactionId);
    }

    return set;
  }

  /**
   * Whether the server reports the box as unspent on chain or as an output of a waiting
   * transaction. A box that a waiting transaction spends still counts, so a transaction that
   * replaces a waiting one can be checked.
   */
  async isBoxUnspent(boxId: string): Promise<boolean> {
    const { data } = await this.#checkUnspentBox({ boxIds: [boxId] });
    const boxes = [...(data?.boxes ?? []), ...(data?.mempool?.boxes ?? [])];
    return boxes.some((box) => box.boxId === boxId);
  }
}

export const graphQLService = new GraphQLService();

function addressInfoMapper(gqlAddressInfo: Address): AddressInfo {
  const mapped: AddressInfo = {
    address: gqlAddressInfo.address,
    used: gqlAddressInfo.used,
    assets: gqlAddressInfo.balance.assets.map((t) => ({
      tokenId: t.tokenId,
      confirmedAmount: t.amount
    }))
  };

  if (bn(gqlAddressInfo.balance.nanoErgs).gt(0)) {
    mapped.assets.push({
      tokenId: ERG_TOKEN_ID,
      confirmedAmount: gqlAddressInfo.balance.nanoErgs?.toString() || "0"
    });
  }

  return mapped;
}

function parseEIP4Asset(tokenInfo: Token): IAssetInfo {
  if (!tokenInfo.box) throw new Error("Asset box info is missing");

  const registers = tokenInfo.box.additionalRegisters as Registers;
  const type = safeSigmaDecode<Uint8Array>(registers.R7);
  const assetInfo: IAssetInfo = {
    id: tokenInfo.tokenId,
    mintingBoxId: tokenInfo.boxId,
    mintingTransactionId: tokenInfo.box.transactionId,
    emissionAmount: tokenInfo.emissionAmount,
    name: tokenInfo.name ?? undefined,
    description: tokenInfo.description ?? undefined,
    decimals: tokenInfo.decimals ?? 0,
    type: decodeType(type),
    subtype: decodeSubtype(type),
    standard:
      tokenInfo.type === AssetStandard.EIP4 ? AssetStandard.EIP4 : AssetStandard.Unstandardized
  };

  if (assetInfo.type === AssetType.NFT) {
    const r8 = safeSigmaDecode<Uint8Array>(registers.R8);
    if (r8 && r8.type.toString() === "SColl[SByte]") {
      assetInfo.artworkHash = hex.encode(r8.data);
    }

    const r9 = safeSigmaDecode(registers.R9);
    if (!r9) {
      return assetInfo;
    } else if (r9.type.toString() === "SColl[SByte]") {
      assetInfo.artworkUrl = utf8.encode(r9.data as Uint8Array);
    } else if (r9.type.toString() === "(SColl[SByte], SColl[SByte])") {
      const [url, cover] = r9.data as [Uint8Array, Uint8Array];
      assetInfo.artworkUrl = some(url) ? utf8.encode(url) : undefined;
      assetInfo.artworkCover = some(cover) ? utf8.encode(cover) : undefined;
    }
  }

  return assetInfo;
}

function decodeSubtype(r7?: SConstant<Uint8Array>): AssetSubtype | undefined {
  if (!r7 || r7.type.toString() !== "SColl[SByte]") return;
  return hex.encode(r7.data) as AssetSubtype;
}

function decodeType(r7?: SConstant<Uint8Array>): AssetType {
  if (!r7 || r7.type.toString() !== "SColl[SByte]") return AssetType.Unknown;
  const encoded = hex.encode(r7.data);
  if (encoded.startsWith(AssetType.NFT)) return AssetType.NFT;
  if (encoded.startsWith(AssetType.MembershipToken)) return AssetType.MembershipToken;
  return AssetType.Unknown;
}
