import { EXPLORER_PATHS } from "@/constants/yolo";

export type ExplorerPage = keyof typeof EXPLORER_PATHS;

const PARAMS: Record<ExplorerPage, string> = {
  transaction: "{txId}",
  address: "{address}"
};

/**
 * Builds the explorer URL of a transaction or address page. Unlike `new URL(path, base)`, it
 * keeps any path the explorer URL has, e.g. `https://host/yolo` + `/tx/…`.
 */
export function explorerLink(explorerUrl: string, page: ExplorerPage, id: string): string {
  const base = explorerUrl.trim().replace(/\/+$/, "");
  const path = EXPLORER_PATHS[page].replace(PARAMS[page], encodeURIComponent(id));
  return `${base}${path}`;
}
