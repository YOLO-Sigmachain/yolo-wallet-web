import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A check of the view's source text: nothing is mounted or rendered here.

describe("AddWalletIndexView (source text)", () => {
  const source = readFileSync(new URL("./AddWalletIndexView.vue", import.meta.url), "utf8");

  it("counts the stored wallets, not the loaded one, to offer a way back", () => {
    expect(source).toContain("const hasWallets = computed(() => app.wallets.length > 0);");
    expect(source).toContain("const app = useAppStore();");
    expect(source).not.toContain("wallet.id");
    expect(source).toMatch(/<Button v-if="hasWallets"[^>]*@click="\$router\.back\(\)"/);
  });
});
