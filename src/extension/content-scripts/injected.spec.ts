import { beforeEach, describe, expect, it, vi } from "vitest";
import { CONNECTOR } from "@/constants/yolo";

const { sendMessage } = vi.hoisted(() => ({ sendMessage: vi.fn() }));

vi.mock("webext-bridge/window", () => ({ sendMessage, setNamespace: vi.fn() }));

type ConnectorApi = {
  connect(options?: { createErgoObject?: boolean }): Promise<boolean>;
  disconnect(): Promise<boolean>;
};

const win = {} as { ergoConnector: Record<string, ConnectorApi>; ergo?: unknown };

beforeEach(async () => {
  for (const key of Object.keys(win)) delete (win as Record<string, unknown>)[key];
  vi.stubGlobal("window", win);
  vi.stubGlobal("location", { origin: "https://dapp.example" });
  vi.stubGlobal("dispatchEvent", vi.fn());
  sendMessage.mockReset().mockResolvedValue(true);

  vi.resetModules();
  await import("./injected");
});

const api = () => win.ergoConnector[CONNECTOR.key];

describe("disconnect", () => {
  it("removes window.ergo while it is this wallet's", async () => {
    await api().connect();
    expect(win.ergo).toBeDefined();

    await api().disconnect();
    expect("ergo" in win).toBe(false);
  });

  it("leaves another wallet's window.ergo in place", async () => {
    await api().connect();
    const other = Object.freeze({ get_utxos: () => [] });
    win.ergo = other;

    await expect(api().disconnect()).resolves.toBe(true);
    expect(win.ergo).toBe(other);
  });

  it("leaves window.ergo alone when it never created it", async () => {
    const other = Object.freeze({ get_utxos: () => [] });
    win.ergo = other;
    await api().connect({ createErgoObject: false });

    await api().disconnect();
    expect(win.ergo).toBe(other);
  });

  it("keeps window.ergo when the wallet refuses to disconnect", async () => {
    await api().connect();
    const ours = win.ergo;
    sendMessage.mockResolvedValueOnce(false);

    await expect(api().disconnect()).resolves.toBe(false);
    expect(win.ergo).toBe(ours);
  });
});
