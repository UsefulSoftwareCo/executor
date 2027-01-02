import { fileURLToPath } from "node:url";

const path = (url) => url.split(/[?#]/u)[0];

const workers = `data:text/javascript,${encodeURIComponent(
  "export class DurableObject {} export class WorkerEntrypoint {} export class RpcTarget {}",
)}`;

export async function resolve(specifier, context, next) {
  return specifier === "cloudflare:workers"
    ? { url: workers, shortCircuit: true }
    : next(specifier, context);
}

export async function load(url, context, next) {
  const file = path(url);
  if (file.endsWith("/esbuild-wasm/lib/browser.js"))
    return {
      format: "module",
      shortCircuit: true,
      source: `import { createRequire } from "node:module";
const required = createRequire(${JSON.stringify(file)})(${JSON.stringify(fileURLToPath(file))});
export const { initialize, build, transform, stop, version } = required;
export default required;`,
    };
  if (!file.endsWith(".wasm")) return next(url, context);
  return {
    format: "module",
    shortCircuit: true,
    source: `import { readFileSync } from "node:fs";
export default new WebAssembly.Module(readFileSync(${JSON.stringify(fileURLToPath(file))}));`,
  };
}
