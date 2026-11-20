import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { INFO_LINKS, UPSTREAM_NAME, UPSTREAM_URL, WALLET_NAME } from "../../../src/constants/yolo";
import { expect, test } from "../fixtures/test";
import { WALLET_A } from "../fixtures/wallets";

const pkg = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));

test.describe("about", () => {
  test("shows the version and links", async ({ popup }) => {
    await popup.importWallet(WALLET_A);
    await popup.menu("About");
    const page = popup.page;

    const commit = execSync("git rev-parse HEAD").toString().trim();
    await expect(page.getByRole("heading", { name: WALLET_NAME })).toBeVisible();
    // the commit is shown as text: upstream linked it to its own repository
    await expect(
      page.getByText(`v${pkg.version}-${commit.slice(0, 7)}`, { exact: true })
    ).toBeVisible();
    await expect(page.getByRole("link", { name: commit.slice(0, 7) })).toHaveCount(0);
    await expect(page.getByText(`A fork of ${UPSTREAM_NAME}`)).toBeVisible();
    await expect(page.getByRole("link", { name: UPSTREAM_NAME })).toHaveAttribute(
      "href",
      UPSTREAM_URL
    );
    // the source code icon
    await expect(
      page.locator(`a[href="${INFO_LINKS.sourceCode}"]:has(svg[role="img"])`)
    ).toBeVisible();
  });

  test("has no donation link or address", async ({ popup }) => {
    await popup.importWallet(WALLET_A);
    await popup.menu("About");

    await expect(popup.page.locator("#donate")).toHaveCount(0);
    await expect(popup.page.locator("[data-donation-address]")).toHaveCount(0);
  });

  test("doesn't link to upstream's privacy policy and terms of use", async ({ popup }) => {
    const page = popup.page;
    const termsOfUse = page.getByRole("link", { name: "Terms of Use" });
    const privacyPolicy = page.getByRole("link", { name: "Privacy Policy" });
    const upstreamFiles = page.locator('a[href*="nautls/nautilus-wallet/blob"]');

    // first screen of the onboarding: only the terms of use are linked there
    await popup.goto();
    await expect(page.getByText(`Welcome to ${WALLET_NAME}`)).toBeVisible();
    if (INFO_LINKS.termsOfUse) {
      await expect(termsOfUse).toHaveAttribute("href", INFO_LINKS.termsOfUse);
    } else {
      await expect(termsOfUse).toHaveCount(0);
      await expect(page.getByText(/you agree to/)).toHaveCount(0);
    }
    await expect(privacyPolicy).toHaveCount(0);
    await expect(upstreamFiles).toHaveCount(0);

    await popup.importWallet(WALLET_A);
    await popup.menu("About");
    await expect(page.getByRole("heading", { name: WALLET_NAME })).toBeVisible();
    for (const [link, href] of [
      [termsOfUse, INFO_LINKS.termsOfUse],
      [privacyPolicy, INFO_LINKS.privacyPolicy]
    ] as const) {
      if (href) await expect(link).toHaveAttribute("href", href);
      else await expect(link).toHaveCount(0);
    }
    await expect(upstreamFiles).toHaveCount(0);
    await expect(page.locator('a[href*="docs/legal"]')).toHaveCount(0);
  });
});
