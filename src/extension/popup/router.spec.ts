import { describe, expect, it, vi } from "vitest";
import { FEATURE_LEDGER } from "@/constants/yolo";

vi.mock("vue-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("vue-router")>();
  // hash history needs a browser window
  return { ...original, createWebHashHistory: () => original.createMemoryHistory() };
});

vi.mock("@/views/assets/AssetsView.vue", () => ({ default: { render: () => null } }));
vi.mock("@/views/add/AddWalletIndexView.vue", () => ({ default: { render: () => null } }));
vi.mock("@/views/add/LedgerConnectView.vue", () => ({ default: { render: () => null } }));
vi.mock("@/i18n", () => ({ loadDAppsLocale: vi.fn() }));

describe("popup routes", () => {
  it("sends the Ledger route back to the add-wallet screen", async () => {
    expect(FEATURE_LEDGER).toBe(false);
    const { router } = await import("./router");

    await router.push({ name: "add-hw-ledger" });

    expect(router.currentRoute.value.name).toBe("add-wallet");
    expect(router.currentRoute.value.path).toBe("/add");
  });

  it("reaches the add-wallet screen directly", async () => {
    const { router } = await import("./router");

    await router.push("/");
    await router.push({ name: "add-wallet" });
    expect(router.currentRoute.value.name).toBe("add-wallet");
  });
});
