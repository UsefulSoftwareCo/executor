import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { build, type Plugin } from "esbuild";
import { SQLITE_GLOBAL } from "../../../apps-next/src/preview/entry.ts";

const require = createRequire(import.meta.url);

const packageDirectory = () => dirname(require.resolve("@sqlite.org/sqlite-wasm/package.json"));

const opaqueOriginSafe = (code: string) =>
  code
    .replace(
      /new URL\(\s*["']sqlite3\.wasm["']\s*,\s*import\.meta\.url\s*\)/gu,
      '"embedded:sqlite3.wasm"',
    )
    .replace(
      /new URL\(\s*["']sqlite3-opfs-async-proxy\.js["']\s*,\s*import\.meta\.url\s*\)/gu,
      '"embedded:opfs-unavailable"',
    )
    .replaceAll("import.meta.url", "undefined")
    .replace(
      /globalThis\.(localStorage|sessionStorage)\b/gu,
      "(() => { try { return globalThis.$1; } catch { return undefined; } })()",
    );

const glue: Plugin = {
  name: "preview-sqlite-glue",
  setup(on) {
    on.onLoad({ filter: new RegExp("sqlite3-bundler-friendly[^/]*\\.mjs$") }, async (args) => ({
      contents: opaqueOriginSafe(await readFile(args.path, "utf8")),
      loader: "js",
    }));
  },
};

export const previewSqliteScript = async (): Promise<string> => {
  const directory = packageDirectory();
  const wasm = (await readFile(join(directory, "dist", "sqlite3.wasm"))).toString("base64");
  const entry = [
    `import sqlite3InitModule from "@sqlite.org/sqlite-wasm";`,
    `const wasm = ${JSON.stringify(wasm)};`,
    `const bytes = () => typeof Uint8Array.fromBase64 === "function" ? Uint8Array.fromBase64(wasm) : Uint8Array.from(atob(wasm), (c) => c.charCodeAt(0));`,
    `let loaded;`,
    `globalThis[${JSON.stringify(SQLITE_GLOBAL)}] = () => (loaded ??= sqlite3InitModule({`,
    `  instantiateWasm: (imports, done) => {`,
    `    WebAssembly.instantiate(bytes(), imports).then(({ instance, module }) => done(instance, module), (error) => console.error("SQLite WASM failed to start", error));`,
    `    return {};`,
    `  },`,
    `  print: () => {},`,
    `  printErr: (message) => console.warn(message),`,
    `}));`,
    "",
  ].join("\n");
  const built = await build({
    stdin: { contents: entry, resolveDir: directory, loader: "js" },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2022",
    minify: true,
    legalComments: "inline",
    plugins: [glue],
    logLevel: "silent",
  });
  const output = built.outputFiles[0];
  if (output === undefined || built.outputFiles.length !== 1)
    throw new Error("The preview's SQLite script did not build to one file.");
  if (/\bimport\.meta\b|new URL\("sqlite3\.wasm"/u.test(output.text))
    throw new Error("The preview's SQLite script still names a file beside itself.");
  return output.text;
};
