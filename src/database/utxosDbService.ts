import { SignedTransaction } from "@fleet-sdk/common";
import { ErgoBox } from "@fleet-sdk/core";
import { addressFromErgoTree } from "@/chains/ergo/addresses";
import { dbContext } from "@/database/dbContext";
import { IDbUtxo } from "@/types/database";
import { addressesDbService } from "./addressesDbService";

/**
 * Box id of each output of a signed transaction, computed from the transaction id and the
 * output's position among all of its outputs. Only the output's value, script, creation height,
 * tokens and registers are read: the `boxId`, `transactionId` and `index` carried in the
 * transaction data are not covered by its id, so they are never used.
 */
export function computeOutputBoxIds(signedTx: SignedTransaction): string[] {
  return signedTx.outputs.map((output, index) => {
    const candidate = {
      value: output.value,
      ergoTree: output.ergoTree,
      creationHeight: output.creationHeight,
      assets: output.assets,
      additionalRegisters: output.additionalRegisters
    };

    return new ErgoBox(candidate, signedTx.id, index).boxId;
  });
}

type VerifiedUtxo = IDbUtxo & { content: NonNullable<IDbUtxo["content"]> };

/**
 * Whether a stored row is a pending output whose content gives back the row's id: the box id
 * computed from the content's box fields, transaction id and index, and the box id the content
 * carries, must both be the row's id. Rows stored by older builds took the id from the
 * transaction data, so a row that doesn't match is treated as not stored.
 */
export function hasVerifiedContent(row: IDbUtxo): row is VerifiedUtxo {
  const content = row.content;
  if (!content || content.boxId !== row.id) return false;

  try {
    const candidate = {
      value: content.value,
      ergoTree: content.ergoTree,
      creationHeight: content.creationHeight,
      assets: content.assets,
      additionalRegisters: content.additionalRegisters
    };

    return new ErgoBox(candidate, content.transactionId, content.index).boxId === row.id;
  } catch {
    return false; // content that can't be serialized as a box
  }
}

class UTxOsDbService {
  async getAllPending(): Promise<IDbUtxo[]> {
    return await dbContext.utxos.where("spentTxId").notEqual("").toArray();
  }

  async containsAtLeastOneOf(ids: string[]): Promise<boolean> {
    const result = await dbContext.utxos.where("id").anyOf(ids).first();
    return !!result;
  }

  async getByIds(ids: string[]): Promise<IDbUtxo[]> {
    return await dbContext.utxos.where("id").anyOf(ids).toArray();
  }

  async getByTxId(txId: string): Promise<IDbUtxo[]> {
    return await dbContext.utxos.where({ spentTxId: txId }).toArray();
  }

  async getByWalletId(walletId: number): Promise<IDbUtxo[]> {
    return await dbContext.utxos.where({ walletId }).toArray();
  }

  async removeByTxIds(txIds: string[]): Promise<void> {
    await dbContext.utxos.where("spentTxId").anyOf(txIds).delete();
  }

  /**
   * Stores the inputs of a submitted transaction as spent and the outputs that go to the wallet
   * as pending. Each stored output gets the box id computed from the transaction, never the one
   * carried in its data.
   */
  async addFromTx(signedTx: SignedTransaction, walletId: number) {
    const addresses = (await addressesDbService.getByWalletId(walletId)).map((a) => a.script);
    // numbered among all of the outputs, before the wallet's own are picked out
    const outputs = signedTx.outputs.map((output, index) => ({ output, index }));
    const boxIds = computeOutputBoxIds(signedTx);

    const boxes = signedTx.inputs
      .map((input) => {
        return {
          id: input.boxId,
          confirmed: true,
          locked: true,
          spentTxId: signedTx.id,
          spentTimestamp: Date.now(),
          walletId
        } as IDbUtxo;
      })
      .concat(
        outputs
          .filter(({ output }) => addresses.includes(addressFromErgoTree(output.ergoTree)))
          .map(({ output, index }) => {
            return {
              id: boxIds[index],
              confirmed: false,
              locked: false,
              // only the fields of a box are stored
              content: {
                boxId: boxIds[index],
                transactionId: signedTx.id,
                index,
                value: output.value,
                ergoTree: output.ergoTree,
                creationHeight: output.creationHeight,
                assets: output.assets,
                additionalRegisters: output.additionalRegisters,
                confirmed: false
              },
              spentTxId: signedTx.id,
              spentTimestamp: Date.now(),
              address: addressFromErgoTree(output.ergoTree),
              walletId
            } as IDbUtxo;
          })
      );

    await dbContext.utxos.bulkPut(boxes);
  }
}

export const utxosDbService = new UTxOsDbService();
