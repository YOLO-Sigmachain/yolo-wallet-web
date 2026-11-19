import { describe, expect, it, vi } from "vitest";
import type { EIP12UnsignedTransaction, Network } from "@fleet-sdk/common";
import { ErgoAddress } from "@fleet-sdk/core";
import { hex, utf8 } from "@fleet-sdk/crypto";
import * as wasm from "ergo-lib-wasm-browser";
import type HdKey from "../hdKey";
import { Prover, STORAGE_RENT_EXTENSION_KEY } from "./prover";

// Fleet's `Network` enum only names Ergo's prefixes
const YOLO_MAINNET = 32 as Network;
const ERGO_MAINNET = 0 as Network;

vi.mock("ergo-lib-wasm-browser", async () =>
  (await import("../../../../tests/unit/ergoLibWasm")).loadErgoLib()
);
vi.mock("ledger-ergo-js", () => ({ ErgoLedgerApp: class {}, Network: {} }));
vi.mock("@/common/ledger", () => ({ createTransport: vi.fn() }));
vi.mock("@/database/walletsDbService", () => ({ walletsDbService: {} }));

const SECRET = hex.decode("11".repeat(32));
const deriver = { derivePrivateKey: () => SECRET } as unknown as HdKey;
const publicKey = wasm.SecretKey.dlog_from_bytes(SECRET).get_address().content_bytes();

describe("message signing", () => {
  it("signs with a YOLO mainnet ('5...') address", () => {
    const address = ErgoAddress.fromPublicKey(publicKey, YOLO_MAINNET).encode();
    expect(address.startsWith("5")).toBe(true);

    const message = utf8.decode("login-challenge");
    const proof = new Prover(deriver).from([{ index: 0, script: address }]).signMessage(message);

    expect(proof.length).toBeGreaterThan(0);
    const parsed = wasm.Address.from_base58(address);
    expect(wasm.verify_signature(parsed, message, proof)).toBe(true);
  });

  it("refuses an address of another network", () => {
    const ergoAddress = ErgoAddress.fromPublicKey(publicKey, ERGO_MAINNET).encode();
    const prover = new Prover(deriver).from([{ index: 0, script: ergoAddress }]);

    expect(() => prover.signMessage(utf8.decode("hi"))).toThrow("not valid for this network");
  });
});

describe("storage-rent spends", () => {
  const tree = `0008cd${hex.encode(publicKey)}`;
  const tx = (extension: Record<string, string>): EIP12UnsignedTransaction => ({
    inputs: [
      {
        boxId: "a1".repeat(32),
        transactionId: "f0".repeat(32),
        index: 0,
        value: "1000000000",
        ergoTree: tree,
        creationHeight: 1,
        assets: [],
        additionalRegisters: {},
        extension
      }
    ],
    dataInputs: [],
    outputs: []
  });

  const prover = () => new Prover(deriver).from([{ index: 0, script: "" }]);

  it(`refuses inputs with context extension key ${STORAGE_RENT_EXTENSION_KEY}`, async () => {
    const rentTx = tx({ 127: "0400" });

    await expect(prover().signTransaction(rentTx)).rejects.toThrow("storage-rent");
    await expect(prover().signInputs(rentTx, [0])).rejects.toThrow("storage-rent");
    expect(() => prover().genCommitments(rentTx)).toThrow("storage-rent");
  });

  it("lets other context extension keys through to the signer", async () => {
    // the box is not a real one, so ergo-lib itself stops with its own error
    const error = await prover()
      .signTransaction(tx({ 0: "0400" }))
      .catch((e: unknown) => String(e));
    expect(error).toMatch(/box/i);
    expect(error).not.toMatch(/storage-rent/);
  });
});
