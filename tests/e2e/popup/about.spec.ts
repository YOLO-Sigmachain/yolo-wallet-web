import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { WALLET_NAME } from "../../../src/constants/yolo";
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
    await expect(page.getByText(`v${pkg.version}-`)).toBeVisible();
    await expect(page.getByRole("link", { name: commit.slice(0, 7) })).toHaveAttribute(
      "href",
      new RegExp(commit)
    );
    await expect(page.getByRole("link", { name: "Privacy Policy" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Terms of Use" })).toBeVisible();
  });

  test("has no donation link or address", async ({ popup }) => {
    await popup.importWallet(WALLET_A);
    await popup.menu("About");

    await expect(popup.page.locator("#donate")).toHaveCount(0);
    await expect(popup.page.locator("[data-donation-address]")).toHaveCount(0);
  });
});
