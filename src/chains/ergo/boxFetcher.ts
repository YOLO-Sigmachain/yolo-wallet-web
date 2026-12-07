import { BoxSource, ChainProviderBox } from "@fleet-sdk/blockchain-providers";
import { difference, sortBy, unionBy } from "es-toolkit";
import { graphQLService } from "@/chains/ergo/services/graphQlService";
import { ERG_TOKEN_ID } from "@/constants/ergo";
import { addressesDbService } from "@/database/addressesDbService";
import { assetsDbService } from "@/database/assetsDbService";
import { hasVerifiedContent, utxosDbService } from "@/database/utxosDbService";

export async function fetchBoxes(
  walletId: number,
  includeUnconf = true
): Promise<ChainProviderBox<string>[]> {
  let addresses = await assetsDbService.getAddressesByTokenId(walletId, ERG_TOKEN_ID);
  if (!addresses.length) addresses = await getAllAddresses(walletId);
  const localUnconfirmedBoxes = await utxosDbService.getByWalletId(walletId);
  const from: BoxSource = includeUnconf ? "blockchain+mempool" : "blockchain";

  let boxes = await graphQLService.getBoxes({ where: { addresses }, from });
  // only pending outputs whose content gives back their id are spent from
  const pendingOutputs = localUnconfirmedBoxes.filter((b) => !b.locked).filter(hasVerifiedContent);
  if (boxes.length === 0 && pendingOutputs.length === 0) {
    // only the addresses not asked yet, and no lookup at all when none is left
    const remaining = difference(await getAllAddresses(walletId), addresses);
    if (remaining.length > 0) {
      boxes = await graphQLService.getBoxes({ where: { addresses: remaining }, from });
    }
  }

  if (localUnconfirmedBoxes.length > 0) {
    const lockedIds = localUnconfirmedBoxes.filter((x) => x.locked).map((x) => x.id);
    const unconfirmed = pendingOutputs.map((b) => b.content);

    if (lockedIds.length > 0) boxes = boxes.filter((b) => !lockedIds.includes(b.boxId));
    if (unconfirmed.length > 0) boxes = unionBy(boxes, unconfirmed, (b) => b.boxId);
  }

  return sortBy(boxes, [(x) => x.creationHeight]).reverse();
}

async function getAllAddresses(walletId: number): Promise<string[]> {
  const addresses = await addressesDbService.getByWalletId(walletId);
  return addresses.map((a) => a.script);
}
