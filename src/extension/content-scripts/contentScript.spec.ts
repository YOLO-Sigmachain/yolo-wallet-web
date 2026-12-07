import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ExternalRequest, InternalRequest } from "../connector/rpc/protocol";

type Handler = (msg: { data: unknown }) => Promise<unknown>;

const { allowWindowMessaging, handlers, sendMessage } = vi.hoisted(() => ({
  allowWindowMessaging: vi.fn(),
  handlers: new Map<string, Handler>(),
  sendMessage: vi.fn()
}));

vi.mock("webext-bridge/content-script", () => ({
  allowWindowMessaging,
  onMessage: (id: string, handler: Handler) => handlers.set(id, handler),
  sendMessage
}));

const ORIGIN = "https://attacker.io";
const SPOOFED_PAYLOAD = { origin: "victim-dapp.io", favicon: "https://attacker.io/fake.png" };

describe("content script request forwarding", () => {
  beforeAll(async () => {
    vi.resetModules();
    handlers.clear();
    allowWindowMessaging.mockClear();

    const element = { nodeName: "HTML" };
    const parent = { appendChild: vi.fn(), removeChild: vi.fn() };
    const document = {
      documentElement: element,
      doctype: null,
      head: parent,
      createElement: () => ({})
    };

    vi.stubGlobal("document", document);
    vi.stubGlobal("window", { document, addEventListener: vi.fn() });
    vi.stubGlobal("location", { origin: ORIGIN });
    vi.stubGlobal("chrome", { runtime: { getURL: (path: string) => path } });

    await import("./contentScript");
  });

  beforeEach(() => {
    sendMessage.mockReset();
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  const cases: [ExternalRequest, InternalRequest, Record<string, unknown>][] = [
    [ExternalRequest.GetUTxOs, InternalRequest.GetUTxOs, { target: { nanoErgs: "1" } }],
    [ExternalRequest.GetBalance, InternalRequest.GetBalance, { tokenId: "ERG" }],
    [ExternalRequest.SubmitTransaction, InternalRequest.SubmitTransaction, { transaction: {} }],
    [ExternalRequest.SignData, InternalRequest.SignData, { address: "9f", message: "hi" }],
    [ExternalRequest.Auth, InternalRequest.Auth, { address: "9f", message: "hi" }],
    [ExternalRequest.SignTx, InternalRequest.SignTx, { transaction: {} }],
    [ExternalRequest.SignTxInputs, InternalRequest.SignTxInputs, { transaction: {}, indexes: [0] }]
  ];

  it.each(cases)("%s should not let the page override the payload", async (ext, int, args) => {
    await handlers.get(ext)!({ data: { ...args, payload: SPOOFED_PAYLOAD } });

    expect(sendMessage).toHaveBeenCalledOnce();
    expect(sendMessage).toHaveBeenCalledWith(
      int,
      { ...args, payload: { origin: ORIGIN } },
      "background"
    );
  });

  it.each(cases)("%s should drop unexpected fields", async (ext, int, args) => {
    await handlers.get(ext)!({ data: { ...args, favicon: "x", foo: "bar" } });

    expect(sendMessage).toHaveBeenCalledWith(
      int,
      { ...args, payload: { origin: ORIGIN } },
      "background"
    );
  });

  it.each(cases)("%s should handle non-object data", async (ext, int) => {
    for (const data of [undefined, null, "payload", 1]) {
      sendMessage.mockReset();
      await handlers.get(ext)!({ data });

      expect(sendMessage).toHaveBeenCalledWith(int, { payload: { origin: ORIGIN } }, "background");
    }
  });

  it("should not read inherited fields", async () => {
    const data = Object.create({ tokenId: "inherited", payload: SPOOFED_PAYLOAD });
    await handlers.get(ExternalRequest.GetBalance)!({ data });

    expect(sendMessage).toHaveBeenCalledWith(
      InternalRequest.GetBalance,
      { payload: { origin: ORIGIN } },
      "background"
    );
  });

  it("should always use the page origin for requests without data", async () => {
    for (const [ext, int] of [
      [ExternalRequest.Connect, InternalRequest.Connect],
      [ExternalRequest.CheckConnection, InternalRequest.CheckConnection],
      [ExternalRequest.Disconnect, InternalRequest.Disconnect],
      [ExternalRequest.GetCurrentHeight, InternalRequest.GetCurrentHeight]
    ]) {
      sendMessage.mockReset();
      await handlers.get(ext)!({ data: { payload: SPOOFED_PAYLOAD } });

      expect(sendMessage).toHaveBeenCalledWith(int, { payload: { origin: ORIGIN } }, "background");
    }
  });

  it("should wrap address filter without spreading page data", async () => {
    await handlers.get(ExternalRequest.GetAddresses)!({ data: { payload: SPOOFED_PAYLOAD } });

    expect(sendMessage).toHaveBeenCalledWith(
      InternalRequest.GetAddresses,
      { payload: { origin: ORIGIN }, filter: { payload: SPOOFED_PAYLOAD } },
      "background"
    );
  });
});

describe("document eligibility", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function load(
    documentElement: { nodeName: string } | null,
    doctype: { name: string } | null
  ) {
    vi.resetModules();
    handlers.clear();
    allowWindowMessaging.mockClear();

    const appendChild = vi.fn();
    const createElement = vi.fn(() => ({}));
    const addEventListener = vi.fn();
    const document = {
      documentElement,
      doctype,
      head: { appendChild, removeChild: vi.fn() },
      createElement
    };

    vi.stubGlobal("document", document);
    vi.stubGlobal("window", { document, addEventListener });
    vi.stubGlobal("location", { origin: ORIGIN });
    vi.stubGlobal("chrome", { runtime: { getURL: (path: string) => path } });

    await import("./contentScript");
    return { appendChild, createElement, addEventListener };
  }

  it.each([
    ["SVG document", { nodeName: "svg" }, null],
    ["XML document", { nodeName: "feed" }, null],
    ["non-HTML doctype", { nodeName: "HTML" }, { name: "svg" }]
  ])("injects nothing and registers no listener on %s", async (_, documentElement, doctype) => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    const { appendChild, createElement, addEventListener } = await load(documentElement, doctype);

    expect(createElement).not.toHaveBeenCalled();
    expect(appendChild).not.toHaveBeenCalled();
    expect(addEventListener).not.toHaveBeenCalled();
    expect(allowWindowMessaging).not.toHaveBeenCalled();
    expect(handlers.size).toBe(0);
  });

  it.each([
    ["no doctype", null],
    ["an HTML doctype", { name: "html" }]
  ])(
    "injects nothing and registers no listener on a document without a root element, %s",
    async (_, doctype) => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

      const { appendChild, createElement, addEventListener } = await load(null, doctype);

      expect(consoleError).toHaveBeenCalled();
      expect(createElement).not.toHaveBeenCalled();
      expect(appendChild).not.toHaveBeenCalled();
      expect(addEventListener).not.toHaveBeenCalled();
      expect(allowWindowMessaging).not.toHaveBeenCalled();
      expect(handlers.size).toBe(0);
    }
  );

  it("still injects and registers listeners on an HTML document", async () => {
    const { appendChild, createElement, addEventListener } = await load(
      { nodeName: "HTML" },
      {
        name: "html"
      }
    );

    expect(createElement).toHaveBeenCalledWith("script");
    expect(appendChild).toHaveBeenCalledOnce();
    expect(addEventListener).toHaveBeenCalled();
    expect(allowWindowMessaging).toHaveBeenCalledOnce();
    expect(handlers.has(ExternalRequest.SignTx)).toBe(true);

    // the listener that drops port offers from other windows is registered before the bridge's
    const capture = addEventListener.mock.calls.findIndex(
      ([type, , options]) => type === "message" && options?.capture === true
    );
    expect(capture).toBeGreaterThanOrEqual(0);
    expect(addEventListener.mock.invocationCallOrder[capture]).toBeLessThan(
      allowWindowMessaging.mock.invocationCallOrder[0]
    );
  });
});
