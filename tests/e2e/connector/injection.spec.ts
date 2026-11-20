import { expect, test } from "../fixtures/test";
import { DAPP_ORIGIN } from "../mocks/services";
import { invoke } from "../pages/connector";

test.describe("content script injection", () => {
  test("exposes the EIP-12 connector API", async ({ dapp }) => {
    const api = await dapp.evaluate(() => {
      const nautilus = window.ergoConnector.yolo;
      return {
        connectors: Object.keys(window.ergoConnector),
        methods: ["connect", "disconnect", "isAuthorized", "isConnected", "getContext"].filter(
          (m) => typeof nautilus[m] === "function"
        ),
        frozen: Object.isFrozen(nautilus),
        ergo: typeof window.ergo
      };
    });

    expect(api.connectors).toEqual(["yolo"]);
    expect(api.methods).toEqual([
      "connect",
      "disconnect",
      "isAuthorized",
      "isConnected",
      "getContext"
    ]);
    expect(api.frozen).toBe(true);
    expect(api.ergo).toBe("undefined");
  });

  // upstream's deprecated globals aren't keyed by wallet, so Nautilus and this wallet would
  // compete for them; the fork doesn't define them
  test("doesn't expose the deprecated read access functions", async ({ dapp }) => {
    expect(
      await dapp.evaluate(() => [
        typeof window.ergo_request_read_access,
        typeof window.ergo_check_read_access
      ])
    ).toEqual(["undefined", "undefined"]);
  });

  test("removes the injected script tag after injection", async ({ dapp }) => {
    expect(await dapp.locator("script[src*='injected.js']").count()).toBe(0);
  });

  test("reports a disconnected state before connecting", async ({ dapp }) => {
    expect(await invoke(dapp, () => window.ergoConnector.yolo.isConnected())).toEqual({
      ok: true,
      value: false
    });
    expect(await invoke(dapp, () => window.ergoConnector.yolo.isAuthorized())).toEqual({
      ok: true,
      value: false
    });
    expect(await invoke(dapp, () => window.ergoConnector.yolo.getContext())).toEqual({
      ok: false,
      error: { code: -3, info: "Not connected." }
    });
  });

  test("injects into iframes", async ({ dapp }) => {
    const frame = dapp.frame({ url: `${DAPP_ORIGIN}/frame` });
    expect(frame).not.toBeNull();

    await frame!.waitForFunction(() => window.ergoConnector?.yolo !== undefined);
    expect(await frame!.evaluate(() => window.ergoConnector.yolo.isAuthorized())).toBe(false);
  });

  test("doesn't inject into XML documents", async ({ context }) => {
    await context.route(`${DAPP_ORIGIN}/feed.xml`, (route) =>
      route.fulfill({ contentType: "application/xml", body: "<feed><item>1</item></feed>" })
    );

    const page = await context.newPage();
    await page.goto(`${DAPP_ORIGIN}/feed.xml`);

    // give the content script a chance to run
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => typeof window.ergoConnector)).toBe("undefined");
  });
});
