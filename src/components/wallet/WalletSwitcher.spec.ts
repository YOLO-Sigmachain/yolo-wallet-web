import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A check of the component's source text: nothing is mounted or rendered here.

describe("WalletSwitcher (source text)", () => {
  const source = readFileSync(new URL("./WalletSwitcher.vue", import.meta.url), "utf8");

  it("shows every stored wallet in its list, whether or not a wallet is loaded", () => {
    expect(source).toContain('v-for="w in app.wallets"');
    expect(source).toContain('<WalletItem :wallet="w" concise />');
    expect(source).not.toMatch(/<WalletItem[^>]*v-if="current"[^>]*:wallet="w"/);
  });

  it("shows the loaded wallet, and only that one, on its button", () => {
    expect(source).toContain('<WalletItem v-if="current" :wallet="current" />');
  });
});
