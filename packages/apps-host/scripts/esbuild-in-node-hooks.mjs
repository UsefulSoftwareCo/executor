import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const wasm = "/esbuild-wasm/esbuild.wasm";
const browser = "/esbuild-wasm/lib/browser.js";

const path = (url) => (url ?? "").split(/[?#]/u)[0];

export async function load(url, context, next) {
  if (path(url).endsWith(browser))
    return {
      format: "module",
      shortCircuit: true,
      source: `import { createRequire } from "node:module";
const required = createRequire(${JSON.stringify(path(url))})(${JSON.stringify(fileURLToPath(path(url)))});
export const { initialize, build, transform, formatMessages, analyzeMetafile, context, stop, version } = required;
export default required;`,
    };
  if (!path(url).endsWith(wasm)) return next(url, context);
  const bytes = await readFile(fileURLToPath(path(url)));
  return {
    format: "module",
    shortCircuit: true,
    source: `export default await WebAssembly.compile(new Uint8Array([${bytes.join(",")}]));`,
  };
}
