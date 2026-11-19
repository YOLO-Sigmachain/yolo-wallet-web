/* eslint-disable @typescript-eslint/no-explicit-any */
// Globals injected by the wallet into dApp pages (see src/extension/content-scripts/injected.ts).
interface Window {
  ergoConnector: Record<(typeof import("../../src/constants/yolo").CONNECTOR)["key"], any> & {
    [key: string]: any;
  };
  ergo?: any;
  ergo_request_read_access?: () => Promise<boolean>;
  ergo_check_read_access?: () => Promise<boolean>;
}
