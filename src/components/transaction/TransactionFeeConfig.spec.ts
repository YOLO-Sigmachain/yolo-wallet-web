import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { ERG_TOKEN_ID } from "@/constants/ergo";

const mocks = vi.hoisted(() => ({ babelFees: { value: false } }));

vi.mock("@/constants/yolo", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/constants/yolo")>();
  return {
    ...original,
    get FEATURE_BABEL_FEES() {
      return mocks.babelFees.value;
    }
  };
});

const stub = (name: string) =>
  defineComponent({
    name,
    inheritAttrs: false,
    setup:
      (_, { slots }) =>
      () =>
        h("div", { "data-stub": name }, slots.default?.())
  });

vi.mock("@/components/asset", () => ({
  AssetIcon: stub("AssetIcon"),
  AssetSelect: stub("AssetSelect")
}));
vi.mock("@/components/ui/button", () => ({ Button: stub("Button") }));
vi.mock("@/components/ui/form", () => ({ FormField: stub("FormField") }));
vi.mock("@/components/ui/popover", () => ({
  Popover: stub("Popover"),
  PopoverContent: stub("PopoverContent"),
  PopoverTrigger: stub("PopoverTrigger")
}));
vi.mock("@/components/ui/slider", () => ({ Slider: stub("Slider") }));
vi.mock("@/chains/ergo/babelFees", () => ({
  fetchBabelBoxes: vi.fn(async () => []),
  getNanoErgsPerTokenRate: vi.fn()
}));
vi.mock("vue-i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock("@/composables/useFormat", () => ({
  useFormat: () => ({
    number: { decimal: String },
    string: { uppercase: (s: string) => s.toUpperCase() },
    asset: { name: (a: { tokenId: string }) => (a.tokenId === ERG_TOKEN_ID ? "YOLO" : a.tokenId) }
  })
}));
vi.mock("@/composables/useValidationScope", () => ({
  useChildRegle: () => ({ r$: { $dirty: false } })
}));
vi.mock("@/stores/appStore", () => ({
  useAppStore: () => ({ settings: { conversionCurrency: "usd" } })
}));
vi.mock("@/stores/assetsStore", () => ({
  useAssetsStore: () => ({ prices: new Map(), metadata: new Map() })
}));
vi.mock("@/stores/walletStore", () => ({
  useWalletStore: () => ({
    id: 1,
    nonArtworkBalance: [{ tokenId: ERG_TOKEN_ID }, { tokenId: "t1" }]
  })
}));

async function render(props: Record<string, unknown> = {}) {
  vi.resetModules();
  const { default: TransactionFeeConfig } = await import("./TransactionFeeConfig.vue");
  const modelValue = { tokenId: ERG_TOKEN_ID, value: undefined };
  return renderToString(createSSRApp(TransactionFeeConfig, { modelValue, ...props }));
}

beforeEach(() => {
  mocks.babelFees.value = false;
});

describe("fee selector", () => {
  it("offers only the coin when Babel fees are off", async () => {
    const html = await render();

    expect(html).not.toContain('data-stub="AssetSelect"');
    expect(html).toContain('data-stub="AssetIcon"');
    expect(html).toContain("YOLO");
  });

  it("offers the token selector when Babel fees are on", async () => {
    mocks.babelFees.value = true;
    expect(await render()).toContain('data-stub="AssetSelect"');
  });

  it("offers only the coin for coin-only fees even with Babel fees on", async () => {
    mocks.babelFees.value = true;
    expect(await render({ ergOnly: true })).not.toContain('data-stub="AssetSelect"');
  });
});
