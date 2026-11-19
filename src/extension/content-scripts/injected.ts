import type { EIP12UnsignedTransaction, SignedTransaction } from "@fleet-sdk/common";
import { SelectionTarget } from "@nautilus-js/eip12-types";
import type { JsonValue } from "type-fest";
import { sendMessage, setNamespace } from "webext-bridge/window";
import { CONNECTOR } from "@/constants/yolo";
import { APIErrorCode } from "@/types/connector";
import {
  buildNamespaceFor,
  ExternalEvent,
  ExternalRequest,
  Result
} from "../connector/rpc/protocol";

const CONTENT_SCRIPT = "content-script";
const _ = undefined;
const PAGINATION_ERROR = {
  code: APIErrorCode.InvalidRequest,
  info: "Pagination is not supported."
};

declare global {
  interface Window {
    ergo?: Readonly<WalletErgoApi>;
    ergoConnector: Record<string, unknown>;
  }
}

class WalletAuthApi {
  #context?: Readonly<WalletErgoApi>;

  async connect({ createErgoObject = true } = {}): Promise<boolean> {
    const granted = await sendMessage(ExternalRequest.Connect, _, CONTENT_SCRIPT);
    if (granted) {
      this.#context = Object.freeze(new WalletErgoApi());
      if (createErgoObject) window.ergo = this.#context;
    }

    return granted;
  }

  isAuthorized() {
    return sendMessage(ExternalRequest.CheckConnection, _, CONTENT_SCRIPT);
  }

  isConnected() {
    return Promise.resolve(this.#context !== undefined);
  }

  async disconnect() {
    const disconnected = await sendMessage(ExternalRequest.Disconnect, _, CONTENT_SCRIPT);
    if (disconnected) {
      // window.ergo is shared by every EIP-12 wallet, so only remove it while it is ours
      if (window.ergo && window.ergo === this.#context) delete window.ergo;
      this.#context = undefined;
    }

    return disconnected;
  }

  getContext() {
    return this.#context
      ? Promise.resolve(this.#context)
      : Promise.reject({ code: APIErrorCode.Refused, info: "Not connected." });
  }
}

class WalletErgoApi {
  static instance: WalletErgoApi;

  constructor() {
    if (WalletErgoApi.instance) {
      return WalletErgoApi.instance;
    }

    WalletErgoApi.instance = this;
    return this;
  }

  async get_utxos(
    amountOrTarget?: SelectionTarget | string,
    tokenId?: string,
    paginate?: undefined
  ) {
    if (paginate) throw PAGINATION_ERROR;

    let target: SelectionTarget | undefined;
    if (amountOrTarget) {
      if (typeof amountOrTarget === "string") {
        target =
          !tokenId || tokenId === "ERG"
            ? { nanoErgs: amountOrTarget }
            : { tokens: [{ tokenId, amount: amountOrTarget }] };
      } else {
        target = amountOrTarget;
      }
    }

    return handle(await sendMessage(ExternalRequest.GetUTxOs, { target }, CONTENT_SCRIPT));
  }

  async get_balance(tokenId = "ERG") {
    return handle(await sendMessage(ExternalRequest.GetBalance, { tokenId }, CONTENT_SCRIPT));
  }

  async get_used_addresses(paginate: undefined) {
    if (paginate) throw PAGINATION_ERROR;
    return handle(await sendMessage(ExternalRequest.GetAddresses, "used", CONTENT_SCRIPT));
  }

  async get_unused_addresses(paginate: undefined) {
    if (paginate) throw PAGINATION_ERROR;
    return handle(await sendMessage(ExternalRequest.GetAddresses, "unused", CONTENT_SCRIPT));
  }

  async get_change_address() {
    return handle(await sendMessage(ExternalRequest.GetAddresses, "change", CONTENT_SCRIPT));
  }

  async sign_tx(transaction: EIP12UnsignedTransaction) {
    return handle(await sendMessage(ExternalRequest.SignTx, { transaction }, CONTENT_SCRIPT));
  }

  async sign_tx_inputs(transaction: EIP12UnsignedTransaction, indexes: number[]) {
    return handle(
      await sendMessage(ExternalRequest.SignTxInputs, { transaction, indexes }, CONTENT_SCRIPT)
    );
  }

  async sign_data(address: string, message: JsonValue) {
    return handle(
      await sendMessage(ExternalRequest.SignData, { address, message }, CONTENT_SCRIPT)
    );
  }

  async auth(address: string, message: string) {
    return handle(await sendMessage(ExternalRequest.Auth, { address, message }, CONTENT_SCRIPT));
  }

  async get_current_height() {
    return handle(await sendMessage(ExternalRequest.GetCurrentHeight, _, CONTENT_SCRIPT));
  }

  async submit_tx(transaction: SignedTransaction) {
    return handle(
      await sendMessage(ExternalRequest.SubmitTransaction, { transaction }, CONTENT_SCRIPT)
    );
  }
}

function handle<T>(result: Result<T>) {
  if (result.success) return result.data;
  else throw result.error;
}

(() => {
  setNamespace(buildNamespaceFor(location.origin));

  const api = Object.freeze(new WalletAuthApi());
  window.ergoConnector = { ...window.ergoConnector, [CONNECTOR.key]: api };

  dispatchEvent(new CustomEvent(ExternalEvent.Injected, { detail: CONNECTOR.key }));
})();
