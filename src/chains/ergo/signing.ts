import {
  chunk,
  EIP12UnsignedTransaction,
  first,
  SignedInput,
  SignedTransaction,
  some
} from "@fleet-sdk/common";
import { ErgoMessage } from "@fleet-sdk/core";
import { hex, randomBytes, utf8 } from "@fleet-sdk/crypto";
import { useWalletStore } from "@/stores/walletStore";
import { hdKeyPool } from "@/common/objectPool";
import { addressesDbService } from "@/database/addressesDbService";
import { computeOutputBoxIds, hasVerifiedContent, utxosDbService } from "@/database/utxosDbService";
import { IDbAddress } from "@/types/database";
import { getChangeAddress } from "./addresses";
import { extractAddressesFromInputs } from "./extraction";
import { graphQLService, SERVER_CHANGED_ERROR } from "./services/graphQlService";
import { getPrivateDeriver, Prover, StateCallback } from "./transaction/prover";
import { useAppStore } from "@/stores/appStore";
import { hostOf } from "@/common/origin";

export interface UnsignedAuthMessage {
  message: string;
  origin: string;
}

export interface AuthSignedMessage {
  signedMessage: string;
  proof: string;
}

export interface TransactionSigningParams {
  transaction: EIP12UnsignedTransaction;
  /** The wallet whose keys sign: the one the transaction was reviewed for. */
  walletId: number;
  /** Leave out to use the unlock session. */
  password?: string;
  stateCallback?: StateCallback;
  inputsToSign?: number[];
}

const wallet = useWalletStore();
const app = useAppStore();

/**
 * Ids of the output boxes of the transactions signed in this session. They aren't on the chain
 * yet, but a dApp may chain transactions before submitting them. The ids are computed from the
 * signed transactions, never taken from page-supplied data.
 */
const signedOutputIds = new Set<string>();
const MAX_SIGNED_OUTPUT_IDS = 1000;
const BOX_CHECKS_PER_BATCH = 10;
/** Most inputs that are checked before signing; a transaction with more is refused. */
export const MAX_INPUTS_TO_CHECK = 256;
/** Overall time limit on the backend checks, after which signing is refused. */
export const BACKEND_CHECK_TIMEOUT_MS = 30_000;

function rememberSignedOutputs(signed: SignedTransaction) {
  computeOutputBoxIds(signed).forEach((boxId) => {
    if (signedOutputIds.size >= MAX_SIGNED_OUTPUT_IDS) {
      signedOutputIds.delete(signedOutputIds.values().next().value as string);
    }

    signedOutputIds.add(boxId);
  });
}

/**
 * Throws unless every box the wallet is about to sign is reported by this network's backend as
 * unspent on chain or as an output of a waiting transaction (even when a waiting transaction
 * spends it), is a pending output stored by this wallet, or is an output of a transaction
 * signed earlier in this session. Every input is checked, whatever its script, because a script
 * can carry the user's key in a form the address extraction doesn't recognise. YOLO and Ergo
 * share keys, so without this a page could get a signature that spends the user's coins on Ergo.
 */
export async function assertInputsOnNetwork(
  transaction: EIP12UnsignedTransaction,
  inputsToSign?: number[]
): Promise<void> {
  const inputs = (
    some(inputsToSign) ? inputsToSign.map((i) => transaction.inputs[i]) : transaction.inputs
  ).filter((input) => input);

  if (inputs.length > MAX_INPUTS_TO_CHECK) {
    throw new Error(
      `The transaction has ${inputs.length} inputs to sign, more than the ` +
        `${MAX_INPUTS_TO_CHECK} that can be checked, so it was not signed`
    );
  }

  const boxIds = inputs
    .filter((input) => !signedOutputIds.has(input.boxId))
    .map((input) => input.boxId);
  if (boxIds.length === 0) return;

  const stored = await utxosDbService.getByIds(boxIds);
  // a stored output counts only if its content gives back its id
  const storedIds = new Set(stored.filter(hasVerifiedContent).map((b) => b.id));
  const remoteIds = boxIds.filter((id) => !storedIds.has(id));
  if (remoteIds.length === 0) return;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error(
            `The inputs could not be checked within ${BACKEND_CHECK_TIMEOUT_MS / 1000} s, ` +
              `so the transaction was not signed`
          )
        ),
      BACKEND_CHECK_TIMEOUT_MS
    );
  });

  try {
    await Promise.race([assertUnspentOnBackend(remoteIds), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function assertUnspentOnBackend(boxIds: string[]): Promise<void> {
  for (const ids of chunk(boxIds, BOX_CHECKS_PER_BATCH)) {
    let found: boolean[];
    try {
      found = await Promise.all(ids.map(isUnspentOnBackend));
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      throw new Error(
        `The inputs can't be checked because the GraphQL server can't be reached, so the ` +
          `transaction was not signed: ${reason}`,
        { cause: e }
      );
    }

    const missing = ids.find((_, i) => !found[i]);
    if (missing) throw new Error(`Input ${missing} is not an unspent box on this network`);
  }
}

function isUnspentOnBackend(boxId: string): Promise<boolean> {
  return graphQLService.isBoxUnspent(boxId);
}

/**
 * Creates a EIP-28 signing message
 * @param message
 * @param origin
 * @returns the signing message formatted as "signingMessage;origin;timestamp;randomBytes"
 */
export function buildAuthMessage(message: string, origin: string): string {
  const rand = hex.encode(randomBytes(32));
  return `${message};${origin};${Math.floor(Date.now() / 1000)};${rand}`;
}

export async function signMessage(
  message: ErgoMessage,
  addresses: string[],
  walletId: number,
  password?: string
): Promise<string> {
  return hex.encode(
    new Prover(await getPrivateDeriver(walletId, password))
      .from(await addressesDbService.getByWalletIdAndScripts(walletId, addresses, "strict"))
      .signMessage(message.serialize().toBytes())
  );
}

export async function signAuthMessage(
  unsigned: UnsignedAuthMessage,
  addresses: string[],
  walletId: number,
  password?: string
): Promise<AuthSignedMessage> {
  const signedMessage = buildAuthMessage(unsigned.message, hostOf(unsigned.origin));
  const proof = new Prover(await getPrivateDeriver(walletId, password))
    .from(await addressesDbService.getByWalletIdAndScripts(walletId, addresses, "strict"))
    .signMessage(utf8.decode(signedMessage));

  return { signedMessage, proof: hex.encode(proof) };
}

export const WALLET_CHANGED_ERROR =
  "The wallet was changed while the transaction was being handled, so it was not signed. Try again.";

/** Throws unless the store holds `walletId`, whose values are then read from it. */
function assertWalletLoaded(walletId: number): void {
  if (!walletId || wallet.id !== walletId) throw new Error(WALLET_CHANGED_ERROR);
}

export async function signTransaction({
  transaction,
  walletId,
  password,
  stateCallback: callback,
  inputsToSign
}: TransactionSigningParams): Promise<SignedTransaction | SignedInput[]> {
  // every transaction signer goes through here, so none signs for a server of another chain
  const serverChanges = graphQLService.urlChanges;
  await graphQLService.assertServerNetwork();

  assertWalletLoaded(walletId);
  const inputAddresses = extractAddressesFromInputs(transaction.inputs);
  const ownAddresses = await addressesDbService.getByWalletId(walletId);
  const addresses = ownAddresses
    .filter((a) => inputAddresses.includes(a.script))
    .map((a) => dbAddressMapper(a));

  // read together, with no wait in between, so they all belong to `walletId`
  assertWalletLoaded(walletId);
  const { defaultChangeIndex } = wallet.settings;
  const isLedger = wallet.type === "ledger";
  const publicKey = wallet.publicKey;

  if (addresses.length === 0) {
    const change = (a: IDbAddress): boolean => a.index === defaultChangeIndex;
    const firstIndex = (a: IDbAddress): boolean => a.index === 0;

    addresses.push(
      dbAddressMapper(
        ownAddresses.find(change) ?? ownAddresses.find(firstIndex) ?? first(ownAddresses)
      )
    );
  }

  if (isLedger && some(inputsToSign)) {
    throw new Error("Signing selected inputs is not supported by Ledger devices.");
  }

  const deriver = isLedger ? hdKeyPool.get(publicKey) : await getPrivateDeriver(walletId, password);

  const encodedAddresses = ownAddresses.map((a) => a.script);
  const changeAddress = getChangeAddress(transaction.outputs, encodedAddresses);

  await assertInputsOnNetwork(transaction, inputsToSign);

  const blockHeaders = isLedger ? [] : await graphQLService.getHeaders({ take: 10 });
  // the inputs and headers came from the server that was checked, even if it was changed and
  // then set back
  if (graphQLService.urlChanges !== serverChanges) throw new Error(SERVER_CHANGED_ERROR);
  const changeIndex = ownAddresses.find((a) => a.script === changeAddress)?.index ?? 0;
  const prover = new Prover(deriver)
    .from(addresses)
    .useLedger(isLedger)
    .withTransport(app.settings.ledger.transport)
    .changeIndex(changeIndex)
    .setHeaders(blockHeaders)
    .setCallback(callback);

  if (some(inputsToSign)) return prover.signInputs(transaction, inputsToSign);

  const signed = await prover.signTransaction(transaction);
  rememberSignedOutputs(signed);
  return signed;
}

function dbAddressMapper(a: IDbAddress) {
  return { ...a, balance: undefined };
}
