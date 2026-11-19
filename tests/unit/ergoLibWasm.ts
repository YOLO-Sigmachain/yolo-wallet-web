import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Loads `ergo-lib-wasm-browser` under Node, for `vi.mock("ergo-lib-wasm-browser", ...)`. The
 * package imports its `.wasm` file as an ES module, which only the browser bundle supports.
 */
export async function loadErgoLib() {
  const require = createRequire(import.meta.url);
  const dir = path.dirname(require.resolve("ergo-lib-wasm-browser"));
  const bg = await import(
    /* @vite-ignore */ pathToFileURL(path.join(dir, "ergo_lib_wasm_bg.js")).href
  );

  const module = new WebAssembly.Module(readFileSync(path.join(dir, "ergo_lib_wasm_bg.wasm")));
  const imports: Record<string, Record<string, unknown>> = {};
  for (const { module: name, name: field } of WebAssembly.Module.imports(module)) {
    imports[name] ??= {};
    imports[name][field] = bg[field];
  }

  const instance = new WebAssembly.Instance(module, imports as WebAssembly.Imports);
  bg.__wbg_set_wasm(instance.exports);
  (instance.exports.__wbindgen_start as (() => void) | undefined)?.();

  return bg;
}
