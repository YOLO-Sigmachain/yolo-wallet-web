import { beforeAll, describe, expect, it, vi } from "vitest";
import { CONNECTOR } from "@/constants/yolo";

/*
 * The injected script, the content script and the background are separate bundles. This
 * imports the three actual modules and checks that they talk over the same names.
 */

const bridge = vi.hoisted(() => ({
  windowNamespaces: [] as string[],
  contentNamespaces: [] as string[],
  contentSends: [] as [string, unknown, string][],
  backgroundHandlers: new Set<string>(),
  dispatched: [] as Event[],
  listened: [] as string[]
}));

vi.mock("webext-bridge/window", () => ({
  sendMessage: vi.fn(),
  setNamespace: (namespace: string) => bridge.windowNamespaces.push(namespace)
}));
vi.mock("webext-bridge/content-script", () => ({
  allowWindowMessaging: (namespace: string) => bridge.contentNamespaces.push(namespace),
  onMessage: (_: string, handler: (msg: { data: unknown }) => unknown) =>
    // forward right away so the internal request the handler sends is recorded
    handler({ data: {} }),
  sendMessage: async (id: string, data: unknown, destination: string) => {
    bridge.contentSends.push([id, data, destination]);
  }
}));
vi.mock("webext-bridge", () => ({ isInternalEndpoint: () => true }));
vi.mock("webext-bridge/background", () => ({
  onMessage: (id: string) => bridge.backgroundHandlers.add(id),
  sendMessage: vi.fn()
}));

// the background's own dependencies, none of which matter here
vi.mock("@/common/browser", () => ({ browser: undefined }));
vi.mock("@/common/uiHelpers", () => ({ createWindow: vi.fn() }));
vi.mock("@/chains/ergo/services/graphQlService", () => ({ graphQLService: {} }));
vi.mock("@/database/addressesDbService", () => ({ addressesDbService: {} }));
vi.mock("@/database/migrations", () => ({ runMigrations: vi.fn() }));
vi.mock("@/database/unlockSession", () => ({ clearStaleMask: vi.fn(), EXPIRY_ALARM: "x" }));
vi.mock("@/database/walletsDbService", () => ({ walletsDbService: {} }));
vi.mock("@/database/connectedDAppsDbService", () => ({ connectedDAppsDbService: {} }));
vi.mock("@/extension/background/ergoHandlers", () => ({}));

const ORIGIN = "https://dapp.example";

beforeAll(async () => {
  const parent = { appendChild: vi.fn(), removeChild: vi.fn() };
  const document = {
    documentElement: { nodeName: "HTML" },
    doctype: null,
    head: parent,
    createElement: () => ({})
  };

  vi.stubGlobal("document", document);
  vi.stubGlobal("window", {
    document,
    addEventListener: (type: string) => bridge.listened.push(type)
  });
  vi.stubGlobal("location", { origin: ORIGIN });
  vi.stubGlobal("chrome", { runtime: { getURL: (path: string) => path } });
  vi.stubGlobal("dispatchEvent", (event: Event) => bridge.dispatched.push(event));

  await import("./content-scripts/contentScript");
  await import("./content-scripts/injected");
  await import("./background/background");
});

describe("connector wiring", () => {
  it("uses the same RPC namespace in the page and the content script", () => {
    expect(bridge.windowNamespaces).toHaveLength(1);
    expect(bridge.windowNamespaces).toEqual(bridge.contentNamespaces);
    expect(bridge.windowNamespaces[0]).toBe(`${CONNECTOR.rpcNamespace}/${ORIGIN}`);
  });

  it("announces the injection on the event the content script waits for", () => {
    const [event] = bridge.dispatched as CustomEvent[];

    expect(event.type).toBe(CONNECTOR.injectedEvent);
    expect(event.detail).toBe(CONNECTOR.key);
    expect(bridge.listened).toContain(event.type);
  });

  it("registers the wallet under its own connector key", () => {
    const { ergoConnector } = globalThis.window as unknown as {
      ergoConnector: Record<string, unknown>;
    };
    expect(Object.keys(ergoConnector)).toEqual([CONNECTOR.key]);
  });

  it("forwards every page request to a request the background handles", () => {
    const sent = bridge.contentSends.map(([id, , destination]) => {
      expect(destination).toBe("background");
      return id as string;
    });

    expect(sent.length).toBeGreaterThan(0);
    for (const id of sent) expect(bridge.backgroundHandlers).toContain(id);
  });
});
