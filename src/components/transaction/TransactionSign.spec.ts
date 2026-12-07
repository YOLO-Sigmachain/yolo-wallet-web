import { readFileSync } from "node:fs";
import { createRenderer, ssrContextKey } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EIP12UnsignedTransaction } from "@fleet-sdk/common";

// No DOM and no component test library here, and the tests compile components for server
// rendering, so the component is mounted with a renderer that keeps nothing and is driven
// through the bindings its template uses. Every UI component it imports is a stub.

const mocks = await vi.hoisted(async () => {
  const { defineComponent, reactive, ref } = await import("vue");
  const stub = (name: string) => defineComponent({ name, setup: () => () => null });

  return {
    stub,
    wallet: reactive({
      id: 7,
      loading: false,
      type: "standard",
      name: "Wallet 7",
      addresses: [{ script: "own-address" }]
    }),
    activated: ref(false),
    promptName: undefined as (() => string) | undefined,
    toast: vi.fn(),
    validate: vi.fn(),
    signTransaction: vi.fn(),
    submitTransaction: vi.fn()
  };
});

vi.mock("vue-i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock("@regle/core", () => ({
  useRegle: () => ({
    r$: { $validate: mocks.validate, $reset: () => {}, password: { $touch: () => {} } }
  })
}));
vi.mock("ledger-ergo-js", () => ({ DeviceError: class extends Error {}, RETURN_CODE: {} }));
vi.mock("@lucide/vue", () => ({
  AlertCircleIcon: mocks.stub("AlertCircleIcon"),
  Loader2Icon: mocks.stub("Loader2Icon")
}));
vi.mock("@/stores/appStore", () => ({ useAppStore: () => ({ settings: { devMode: false } }) }));
vi.mock("@/stores/assetsStore", () => ({ useAssetsStore: () => ({ metadata: new Map() }) }));
vi.mock("@/stores/walletStore", () => ({ useWalletStore: () => mocks.wallet }));
vi.mock("@/components/ui/alert", () => ({
  Alert: mocks.stub("Alert"),
  AlertDescription: mocks.stub("AlertDescription"),
  AlertTitle: mocks.stub("AlertTitle")
}));
vi.mock("@/components/ui/button", () => ({ Button: mocks.stub("Button") }));
vi.mock("@/components/ui/checkbox", () => ({ Checkbox: mocks.stub("Checkbox") }));
vi.mock("@/components/ui/copy-button", () => ({ CopyButton: mocks.stub("CopyButton") }));
vi.mock("@/components/ui/form", () => ({
  Form: mocks.stub("Form"),
  FormField: mocks.stub("FormField")
}));
vi.mock("@/components/ui/input", () => ({ PasswordInput: mocks.stub("PasswordInput") }));
vi.mock("@/components/ui/json-viewer", () => ({ JsonViewer: mocks.stub("JsonViewer") }));
vi.mock("@/components/ui/scroll-area", () => ({ ScrollArea: mocks.stub("ScrollArea") }));
vi.mock("@/components/ui/separator", () => ({ Separator: mocks.stub("Separator") }));
vi.mock("@/components/ui/toast", () => ({
  ToastAction: mocks.stub("ToastAction"),
  useToast: () => ({ toast: mocks.toast })
}));
vi.mock("../ActionFooter.vue", () => ({ default: mocks.stub("ActionFooter") }));
vi.mock("../LedgerDevice.vue", () => ({ default: mocks.stub("LedgerDevice") }));
vi.mock("./index", () => ({ TransactionEntry: mocks.stub("TransactionEntry") }));
vi.mock("@/chains/ergo/services/graphQlService", () => ({
  graphQLService: { submitTransaction: mocks.submitTransaction }
}));
vi.mock("@/chains/ergo/signing", () => ({ signTransaction: mocks.signTransaction }));
vi.mock("@/chains/ergo/transaction/interpreter", () => ({
  TransactionInterpreter: class {
    burning = undefined;
    totalLeaving = [];
    totalIncoming = [];
    sending = [];
    fee = undefined;
  }
}));
vi.mock("@/composables/useActivationDelay", () => ({ useActivationDelay: () => mocks.activated }));
vi.mock("@/composables/usePasswordPrompt", () => ({
  usePasswordPrompt: (_walletId: () => number, walletName: () => string) => {
    mocks.promptName = walletName;
    return {
      unlocked: false,
      label: "password",
      requiredRule: () => () => true,
      passwordOrSession: (password: string) => password,
      handleError: async () => false
    };
  }
}));
vi.mock("@/composables", () => ({ useFormat: () => ({ string: { shorten: (s: string) => s } }) }));

type Node = object;
const { createApp } = createRenderer<Node, Node>({
  createElement: () => ({}),
  createText: () => ({}),
  createComment: () => ({}),
  setText: () => {},
  setElementText: () => {},
  insert: () => {},
  remove: () => {},
  parentNode: () => null,
  nextSibling: () => null,
  patchProp: () => {}
});

type SignState = {
  sign: () => Promise<void>;
  canSign: boolean;
  signing: boolean;
  isLedger: boolean;
  isReadonly: boolean;
};

/** The click handler of the "Try again" action of the last toast shown. */
function lastToastRetry(): () => Promise<unknown> {
  const options = mocks.toast.mock.calls.at(-1)![0] as {
    action: { props: { onClick: () => Promise<unknown> } };
  };
  return options.action.props.onClick;
}

const flush = () => new Promise((r) => setTimeout(r));

const TRANSACTION = { inputs: [], dataInputs: [], outputs: [] } as EIP12UnsignedTransaction;
const SIGNED = { id: "c0".repeat(32), inputs: [], dataInputs: [], outputs: [] };

let unmount: (() => void) | undefined;

async function mount(props: Record<string, unknown> = {}) {
  const { default: TransactionSign } = await import("./TransactionSign.vue");
  const events = { success: vi.fn(), fail: vi.fn(), refused: vi.fn() };
  const app = createApp(TransactionSign, {
    transaction: TRANSACTION,
    walletId: 7,
    broadcast: false,
    onSuccess: events.success,
    onFail: events.fail,
    onRefused: events.refused,
    ...props
  });
  app.provide(ssrContextKey, {});
  app.config.warnHandler = () => {}; // no template is rendered here

  const vm = app.mount({}) as unknown as { $: { setupState: SignState } };
  unmount = () => app.unmount();

  return { events, state: vm.$.setupState };
}

beforeEach(() => {
  mocks.wallet.id = 7;
  mocks.wallet.loading = false;
  mocks.wallet.type = "standard";
  mocks.wallet.name = "Wallet 7";
  mocks.activated.value = false;
  mocks.toast.mockReset();
  mocks.validate.mockReset().mockResolvedValue({ valid: true });
  mocks.signTransaction.mockReset().mockResolvedValue(SIGNED);
  mocks.submitTransaction.mockReset().mockResolvedValue({ transactionId: SIGNED.id });
});

afterEach(() => {
  unmount?.();
  unmount = undefined;
});

describe("TransactionSign", () => {
  it("signs nothing when asked before the approval delay has passed", async () => {
    const { state, events } = await mount();
    expect(state.canSign).toBe(true);

    await state.sign();
    await flush();

    expect(mocks.validate).not.toHaveBeenCalled();
    expect(mocks.signTransaction).not.toHaveBeenCalled();
    expect(events.success).not.toHaveBeenCalled();
  });

  it("starts one signing run when asked twice", async () => {
    let validated!: (result: { valid: boolean }) => void;
    mocks.validate.mockReturnValue(new Promise((r) => (validated = r)));
    const { state, events } = await mount();
    mocks.activated.value = true;

    const first = state.sign();
    const second = state.sign();
    expect(state.signing).toBe(true);
    validated({ valid: true });
    await Promise.all([first, second]);

    expect(mocks.validate).toHaveBeenCalledOnce();
    expect(mocks.signTransaction).toHaveBeenCalledOnce();
    expect(events.success).toHaveBeenCalledOnce();
    expect(state.signing).toBe(false);
  });

  it("can sign again after a password that is not valid", async () => {
    mocks.validate.mockResolvedValueOnce({ valid: false });
    const { state, events } = await mount();
    mocks.activated.value = true;

    await state.sign();
    expect(state.signing).toBe(false);
    expect(mocks.signTransaction).not.toHaveBeenCalled();

    await state.sign();
    expect(events.success).toHaveBeenCalledExactlyOnceWith(SIGNED);
  });

  it("signs once the approval delay has passed, for the wallet that was reviewed", async () => {
    const { state, events } = await mount();
    mocks.activated.value = true;

    await state.sign();

    expect(mocks.signTransaction).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ transaction: TRANSACTION, walletId: 7 })
    );
    expect(events.success).toHaveBeenCalledExactlyOnceWith(SIGNED);
  });

  it("gives the signer the reviewed wallet even if the open one changes meanwhile", async () => {
    let validated!: (result: { valid: boolean }) => void;
    mocks.validate.mockReturnValue(new Promise((r) => (validated = r)));
    const { state } = await mount();
    mocks.activated.value = true;

    const signing = state.sign();
    mocks.wallet.id = 8;
    validated({ valid: true });
    await signing;

    expect(mocks.signTransaction).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ walletId: 7 })
    );
  });

  it("signs in the wallet for the open wallet, and submits for that wallet", async () => {
    const { state, events } = await mount({ walletId: undefined, broadcast: true });
    mocks.activated.value = true;

    const signing = state.sign();
    mocks.wallet.id = 8;
    await signing;

    expect(mocks.signTransaction).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ walletId: 7 })
    );
    expect(mocks.submitTransaction).toHaveBeenCalledExactlyOnceWith(SIGNED, 7);
    expect(events.success).toHaveBeenCalledExactlyOnceWith(SIGNED);
  });

  it("takes the wallet that is open when signing starts, and stops if the signer refuses", async () => {
    let validated!: (result: { valid: boolean }) => void;
    mocks.validate.mockReturnValue(new Promise((r) => (validated = r)));
    // the signer refuses a wallet that is not the open one, see signing.spec.ts
    mocks.signTransaction.mockRejectedValue(new Error("the wallet was changed"));
    const { state, events } = await mount({ walletId: undefined, broadcast: true });
    mocks.activated.value = true;

    const signing = state.sign();
    mocks.wallet.id = 8;
    validated({ valid: true });
    await signing;

    expect(mocks.signTransaction).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ transaction: TRANSACTION, walletId: 7 })
    );
    expect(mocks.submitTransaction).not.toHaveBeenCalled();
    expect(events.success).not.toHaveBeenCalled();
    expect(events.fail).toHaveBeenCalledExactlyOnceWith("the wallet was changed");
    expect(state.signing).toBe(false);
  });

  it("shows the name and type of the reviewed wallet only once it is the loaded one", async () => {
    mocks.wallet.id = 8;
    mocks.wallet.name = "Other wallet";
    mocks.wallet.type = "readonly";
    const { state } = await mount();

    expect(mocks.promptName!()).toBe("");
    expect(state.isReadonly).toBe(false);
    mocks.wallet.type = "ledger";
    expect(state.isLedger).toBe(false);
    expect(state.canSign).toBe(false);

    // the reviewed wallet, still loading
    mocks.wallet.id = 7;
    mocks.wallet.name = "Wallet 7";
    mocks.wallet.loading = true;
    expect(mocks.promptName!()).toBe("");
    expect(state.isLedger).toBe(false);
    expect(state.canSign).toBe(false);

    mocks.wallet.loading = false;
    expect(mocks.promptName!()).toBe("Wallet 7");
    expect(state.isLedger).toBe(true);
    expect(state.isReadonly).toBe(false);
    expect(state.canSign).toBe(true);

    mocks.wallet.type = "readonly";
    expect(state.isReadonly).toBe(true);
    expect(state.canSign).toBe(false);
  });

  it("shows no wallet name or type while the transaction is loading", async () => {
    mocks.wallet.type = "readonly";
    const { state } = await mount({ loading: true });

    expect(mocks.promptName!()).toBe("");
    expect(state.isReadonly).toBe(false);
    expect(state.canSign).toBe(false);
  });

  it("shows the open wallet's name and type when signing in the wallet", async () => {
    mocks.wallet.type = "readonly";
    const { state } = await mount({ walletId: undefined });

    expect(mocks.promptName!()).toBe("Wallet 7");
    expect(state.isReadonly).toBe(true);
    expect(state.canSign).toBe(false);

    mocks.wallet.loading = true;
    expect(mocks.promptName!()).toBe("");
    expect(state.isReadonly).toBe(false);
    expect(state.canSign).toBe(false);
  });

  it("submits again from the toast of a failed submit, holding the sign button meanwhile", async () => {
    mocks.submitTransaction.mockRejectedValueOnce(new Error("server down"));
    const { state, events } = await mount({ broadcast: true });
    mocks.activated.value = true;

    await state.sign();
    expect(mocks.toast).toHaveBeenCalledOnce();
    expect(events.success).not.toHaveBeenCalled();
    expect(state.signing).toBe(false);

    let submitted!: (result: { transactionId: string }) => void;
    mocks.submitTransaction.mockReturnValue(new Promise((r) => (submitted = r)));
    const retry = lastToastRetry()();
    expect(state.signing).toBe(true);

    submitted({ transactionId: SIGNED.id });
    await retry;

    expect(mocks.submitTransaction).toHaveBeenCalledTimes(2);
    expect(mocks.submitTransaction).toHaveBeenLastCalledWith(SIGNED, 7);
    expect(state.signing).toBe(false);
  });

  it("does not submit again from an old toast while a signing run is going on", async () => {
    mocks.submitTransaction.mockRejectedValueOnce(new Error("server down"));
    const { state, events } = await mount({ broadcast: true });
    mocks.activated.value = true;

    await state.sign();
    const retry = lastToastRetry();

    let validated!: (result: { valid: boolean }) => void;
    mocks.validate.mockReturnValue(new Promise((r) => (validated = r)));
    const second = state.sign();
    expect(state.signing).toBe(true);

    await retry();

    expect(mocks.submitTransaction).toHaveBeenCalledOnce(); // the first run's only
    expect(state.signing).toBe(true); // still held by the run that is going on

    validated({ valid: true });
    await second;

    expect(mocks.signTransaction).toHaveBeenCalledTimes(2);
    expect(mocks.submitTransaction).toHaveBeenCalledTimes(2);
    expect(events.success).toHaveBeenCalledExactlyOnceWith(SIGNED);
    expect(state.signing).toBe(false);
  });

  it("does not sign while the reviewed wallet is not the loaded one", async () => {
    mocks.wallet.id = 8;
    const { state } = await mount();
    mocks.activated.value = true;

    expect(state.canSign).toBe(false);
    await state.sign();

    expect(mocks.signTransaction).not.toHaveBeenCalled();
  });

  it("is what the form and the sign button call", () => {
    const template = readFileSync(new URL("./TransactionSign.vue", import.meta.url), "utf8");

    expect(template).toContain('<Form v-else-if="!prompt.unlocked" @submit="sign">');
    expect(template).toMatch(
      /:disabled="loading \|\| signing \|\| !canSign \|\| !activated"\s*@click="sign"/
    );
  });
});
