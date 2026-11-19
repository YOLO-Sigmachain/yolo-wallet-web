import { afterEach, describe, expect, it, vi } from "vitest";
import type { EIP12UnsignedTransaction, Network } from "@fleet-sdk/common";
import { ErgoAddress } from "@fleet-sdk/core";

// Fleet's `Network` enum only names Ergo's prefixes
const YOLO_MAINNET = 32 as Network;
const YOLO_TESTNET = 16 as Network;
const ERGO_MAINNET = 0 as Network;

type InterpreterModule = typeof import(".");

const PK = "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
const RECIPIENT_PK = "02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";
const OWN_TREE = `0008cd${PK}`;
const RECIPIENT_TREE = `0008cd${RECIPIENT_PK}`;

async function loadFor(network: "mainnet" | "testnet"): Promise<InterpreterModule> {
  vi.stubEnv("NETWORK", network);
  vi.resetModules();
  return await import(".");
}

function box(ergoTree: string, value: string) {
  return { value, ergoTree, creationHeight: 1, assets: [], additionalRegisters: {} };
}

const tx: EIP12UnsignedTransaction = {
  inputs: [
    {
      ...box(OWN_TREE, "3000000000"),
      boxId: "a1".repeat(32),
      transactionId: "f0".repeat(32),
      index: 0,
      extension: {}
    }
  ],
  dataInputs: [],
  outputs: [box(RECIPIENT_TREE, "1000000000"), box(OWN_TREE, "1998900000")]
};

afterEach(() => vi.unstubAllEnvs());

describe("transaction approval screen", () => {
  it("shows output addresses with prefix 32 on a mainnet build", async () => {
    const { TransactionInterpreter } = await loadFor("mainnet");
    const own = ErgoAddress.fromErgoTree(OWN_TREE, YOLO_MAINNET).encode();

    const parsed = new TransactionInterpreter(tx, [own], new Map());
    const receivers = parsed.sending!.map((output) => output.receiver);

    expect(receivers).toEqual([ErgoAddress.fromErgoTree(RECIPIENT_TREE, YOLO_MAINNET).encode()]);
    expect(receivers[0].startsWith("5")).toBe(true);
    expect(receivers[0]).not.toBe(ErgoAddress.fromErgoTree(RECIPIENT_TREE, ERGO_MAINNET).encode());
    expect(parsed.from).toEqual([own]);
  });

  it("recognizes the wallet's own outputs by their prefix 32 address", async () => {
    const { OutputInterpreter } = await loadFor("mainnet");
    const own = ErgoAddress.fromErgoTree(OWN_TREE, YOLO_MAINNET).encode();

    const output = new OutputInterpreter(tx.outputs[1], tx.inputs, new Map(), [own]);
    expect(output.receiver).toBe(own);
    expect(output.isReceiving).toBe(true);

    // the same key under Ergo's prefix is not this wallet's address on this network
    const ergo = ErgoAddress.fromErgoTree(OWN_TREE, ERGO_MAINNET).encode();
    expect(new OutputInterpreter(tx.outputs[1], tx.inputs, new Map(), [ergo]).isReceiving).toBe(
      false
    );
  });

  it("shows output addresses with prefix 16 on a testnet build", async () => {
    const { OutputInterpreter } = await loadFor("testnet");

    const output = new OutputInterpreter(tx.outputs[0], tx.inputs, new Map());
    expect(output.receiver).toBe(ErgoAddress.fromErgoTree(RECIPIENT_TREE, YOLO_TESTNET).encode());
  });
});
