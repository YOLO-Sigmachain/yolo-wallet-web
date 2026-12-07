import { readFileSync } from "node:fs";
import { createRenderer, ssrContextKey } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { error } from "@/extension/connector/rpc/protocol";
import { APIErrorCode } from "@/types/connector";

// The data signing and authentication views, mounted as in TransactionSign.spec.ts: setup runs
// under a renderer that keeps nothing, and the views are driven through their bindings.

const mocks = await vi.hoisted(async () => {
  const { defineComponent, reactive, ref } = await import("vue");
  const stub = (name: string) => defineComponent({ name, setup: () => () => null });

  return {
    stub,
    app: reactive({ loading: false }),
    wallet: reactive({ id: 0, loading: false, type: "standard", name: "", load: vi.fn() }),
    activated: ref(true),
    promptName: undefined as (() => string) | undefined,
    request: undefined as Record<string, unknown> | undefined,
    getByOrigin: vi.fn(),
    signMessage: vi.fn(),
    signAuthMessage: vi.fn()
  };
});

vi.mock("vue-i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock("@regle/core", () => ({
  useRegle: () => ({
    r$: { $validate: async () => ({ valid: true }), password: { $touch: () => {} } }
  })
}));
vi.mock("@vueuse/core", () => ({ useEventListener: () => () => {} }));
vi.mock("@lucide/vue", () => ({ AlertCircleIcon: mocks.stub("AlertCircleIcon") }));
vi.mock("@/stores/appStore", () => ({ useAppStore: () => mocks.app }));
vi.mock("@/stores/walletStore", () => ({ useWalletStore: () => mocks.wallet }));
vi.mock("@/components/ActionFooter.vue", () => ({ default: mocks.stub("ActionFooter") }));
vi.mock("@/components/ui/alert", () => ({
  Alert: mocks.stub("Alert"),
  AlertDescription: mocks.stub("AlertDescription"),
  AlertTitle: mocks.stub("AlertTitle")
}));
vi.mock("@/components/ui/button", () => ({ Button: mocks.stub("Button") }));
vi.mock("@/components/ui/card", () => ({
  Card: mocks.stub("Card"),
  CardContent: mocks.stub("CardContent"),
  CardDescription: mocks.stub("CardDescription"),
  CardHeader: mocks.stub("CardHeader"),
  CardTitle: mocks.stub("CardTitle")
}));
vi.mock("@/components/ui/form", () => ({
  Form: mocks.stub("Form"),
  FormField: mocks.stub("FormField")
}));
vi.mock("@/components/ui/input", () => ({ PasswordInput: mocks.stub("PasswordInput") }));
vi.mock("@/components/ui/json-viewer", () => ({ JsonViewer: mocks.stub("JsonViewer") }));
vi.mock("@/components/ui/scroll-area", () => ({ ScrollArea: mocks.stub("ScrollArea") }));
vi.mock("@/chains/ergo/signing", () => ({
  signMessage: mocks.signMessage,
  signAuthMessage: mocks.signAuthMessage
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
vi.mock("@/database/connectedDAppsDbService", () => ({
  connectedDAppsDbService: { getByOrigin: mocks.getByOrigin }
}));
vi.mock("@/extension/connector/components/RequestHeader.vue", () => ({
  default: mocks.stub("RequestHeader")
}));
vi.mock("@/extension/connector/rpc/uiRpcHandlers", () => ({
  queue: { pop: () => mocks.request }
}));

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

type ViewState = {
  walletReady: boolean;
  isReadonly: boolean;
  isLedger: boolean;
  sign?: () => Promise<void>;
  authenticate?: () => Promise<void>;
};

const CONNECTED = 3;
const flush = () => new Promise((r) => setTimeout(r));

const views = [
  {
    name: "DataSignView",
    file: "./DataSignView.vue",
    load: () => import("./DataSignView.vue"),
    approve: (state: ViewState) => state.sign!(),
    signer: mocks.signMessage
  },
  {
    name: "AuthView",
    file: "./AuthView.vue",
    load: () => import("./AuthView.vue"),
    approve: (state: ViewState) => state.authenticate!(),
    signer: mocks.signAuthMessage
  }
];

let unmount: (() => void) | undefined;
const windowClose = vi.fn();

beforeEach(() => {
  vi.stubGlobal("window", { close: windowClose });
  windowClose.mockReset();
  mocks.app.loading = false;
  mocks.wallet.id = 0;
  mocks.wallet.loading = false;
  mocks.wallet.type = "standard";
  mocks.wallet.name = "";
  mocks.wallet.load.mockReset().mockResolvedValue(undefined);
  mocks.activated.value = true;
  mocks.request = {
    origin: "https://dapp.example",
    data: { address: "own-address", message: "login-challenge-123" },
    resolve: vi.fn()
  };
  mocks.getByOrigin.mockReset().mockResolvedValue({ walletId: CONNECTED });
  mocks.signMessage.mockReset().mockResolvedValue("proof");
  mocks.signAuthMessage.mockReset().mockResolvedValue({ signedMessage: "m", proof: "p" });
});

afterEach(() => {
  unmount?.();
  unmount = undefined;
  vi.unstubAllGlobals();
});

describe.each(views)("$name", ({ file, load, approve, signer }) => {
  async function mount() {
    const { default: View } = await load();
    const app = createApp(View);
    app.provide(ssrContextKey, {});
    app.config.warnHandler = () => {}; // no template is rendered here

    const vm = app.mount({}) as unknown as { $: { setupState: ViewState } };
    unmount = () => app.unmount();
    await flush(); // the connection is read and the wallet load is asked for

    return vm.$.setupState;
  }

  it("ends the request and closes the window when the wallet fails to load", async () => {
    mocks.wallet.load.mockRejectedValue(new Error("wallet read failed"));

    await mount();

    expect(mocks.wallet.load).toHaveBeenCalledExactlyOnceWith(CONNECTED);
    expect(mocks.request!.resolve).toHaveBeenCalledExactlyOnceWith(
      error(APIErrorCode.InternalError, "wallet read failed")
    );
    expect(windowClose).toHaveBeenCalledOnce();
  });

  it("shows nothing of another wallet and approves nothing while it is open", async () => {
    mocks.wallet.id = 9;
    mocks.wallet.type = "readonly";
    mocks.wallet.name = "Other wallet";
    mocks.wallet.load.mockReturnValue(new Promise(() => {})); // still loading

    const state = await mount();

    expect(state.walletReady).toBe(false);
    expect(state.isReadonly).toBe(false);
    expect(mocks.promptName!()).toBe("");

    mocks.wallet.type = "standard";
    await approve(state);
    expect(signer).not.toHaveBeenCalled();
    expect(mocks.request!.resolve).not.toHaveBeenCalled();
  });

  it("approves nothing while the connected wallet is still loading", async () => {
    mocks.wallet.id = CONNECTED;
    mocks.wallet.loading = true;

    const state = await mount();
    await approve(state);

    expect(state.walletReady).toBe(false);
    expect(signer).not.toHaveBeenCalled();
  });

  it("signs for the connected wallet once it is loaded", async () => {
    mocks.wallet.id = CONNECTED;
    mocks.wallet.type = "standard";
    mocks.wallet.name = "Connected wallet";

    const state = await mount();
    expect(state.walletReady).toBe(true);
    expect(mocks.promptName!()).toBe("Connected wallet");

    await approve(state);

    expect(signer).toHaveBeenCalledOnce();
    expect(signer.mock.calls[0][2]).toBe(CONNECTED);
    expect(mocks.request!.resolve).toHaveBeenCalledOnce();
    expect(windowClose).toHaveBeenCalledOnce();
  });

  it("approves nothing before the approval delay has passed, and once after it", async () => {
    mocks.wallet.id = CONNECTED;
    mocks.activated.value = false;

    const state = await mount();
    expect(state.walletReady).toBe(true);

    await approve(state);
    expect(signer).not.toHaveBeenCalled();
    expect(mocks.request!.resolve).not.toHaveBeenCalled();

    mocks.activated.value = true;
    await approve(state);
    expect(signer).toHaveBeenCalledOnce();
    expect(mocks.request!.resolve).toHaveBeenCalledOnce();
  });

  it("starts one signing run when asked twice", async () => {
    mocks.wallet.id = CONNECTED;

    const state = await mount();
    const first = approve(state);
    const second = approve(state);
    await Promise.all([first, second]);

    expect(signer).toHaveBeenCalledOnce();
    expect(mocks.request!.resolve).toHaveBeenCalledOnce();
    expect(windowClose).toHaveBeenCalledOnce();
  });

  it("can be asked again after a signing run has ended", async () => {
    mocks.wallet.id = CONNECTED;
    signer.mockRejectedValueOnce(new Error("signing failed"));

    const state = await mount();
    await approve(state);
    await approve(state);

    expect(signer).toHaveBeenCalledTimes(2);
  });

  it("keeps its approve button off until the connected wallet is loaded", () => {
    const template = readFileSync(new URL(file, import.meta.url), "utf8");

    expect(template).toContain(':disabled="!walletReady || isReadonly || isLedger || !activated"');
  });
});
