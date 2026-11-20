import type { Network } from "@fleet-sdk/common";
import { ErgoAddress } from "@fleet-sdk/core";
import { NETWORKS } from "../../../src/constants/yolo";

/**
 * Address network prefix of the wallet under test. `pnpm build:e2e` makes a mainnet build, which
 * encodes every address with this same constant (`NETWORK` in `src/constants/ergo.ts`), so the
 * fixtures and the wallet can't disagree on how an address is written.
 */
export const ADDRESS_NETWORK = NETWORKS.mainnet.addressPrefix as Network;

/** Writes `address` for the chain under test. The script, and so the ErgoTree, stays the same. */
export function onTestChain(address: string): string {
  return ErgoAddress.decode(address).encode(ADDRESS_NETWORK);
}
