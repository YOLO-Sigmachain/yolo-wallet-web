import { describe, expect, it } from "vitest";
import { createI18n } from "vue-i18n";
import { COIN_TICKER, WALLET_NAME } from "@/constants/yolo";
import de from "./locales/de-DE.json";
import en from "./locales/en-US.json";
import { BRAND_MESSAGES } from ".";

describe("brand names in messages", () => {
  const i18n = createI18n({
    legacy: false,
    locale: "en-US",
    fallbackLocale: "en-US",
    messages: { "en-US": { ...en, ...BRAND_MESSAGES }, "de-DE": de }
  });
  const { t } = i18n.global;

  it("links the wallet, coin and ticker names to the constants", () => {
    expect(t("wallet.index.title")).toBe(`Welcome to ${WALLET_NAME}`);
    expect(t("validation.invalidAddress")).toBe("Enter a valid YOLO address");
    expect(t("common.buyErg")).toBe(`Buy ${COIN_TICKER}`);
  });

  it("resolves the names through the fallback locale", () => {
    i18n.global.locale.value = "de-DE";
    expect(t("wallet.unlockTitle")).toBe(`${WALLET_NAME} entsperren`);
    expect(t("validation.invalidAddress")).toBe("Gib eine gültige YOLO-Adresse ein");
  });
});
