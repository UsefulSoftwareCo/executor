/**
 * Build the example app and the stub host, and write a workerd config that
 * serves them with durable storage on disk.
 *
 *   node testing/prepare.ts <outDir> <port> [appDir]
 *   node_modules/.bin/workerd serve <outDir>/config.capnp --experimental
 */
import { build } from "esbuild";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildApp } from "./build.ts";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export const prepare = async (
  outDir: string,
  port: number,
  appDir = path.resolve(here, "../example"),
  privateNetwork = false,
) => {
  outDir = path.resolve(outDir);
  mkdirSync(path.join(outDir, "store"), { recursive: true });
  const app = await buildApp(appDir, path.join(outDir, "app.js"));
  await build({
    entryPoints: [path.join(here, "host.ts")],
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2023",
    external: ["cloudflare:workers"],
    outfile: path.join(outDir, "host.js"),
  });
  writeFileSync(
    path.join(outDir, "config.capnp"),
    `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [ (name = "main", worker = .host), (name = "disk", disk = (path = "${path.join(outDir, "store")}", writable = true))${privateNetwork ? `, (name = "internet", network = (allow = ["public", "private"]))` : ""} ],
  sockets = [ (name = "http", address = "127.0.0.1:${port}", http = (), service = "main") ],
);
const host :Workerd.Worker = (
  modules = [ (name = "host.js", esModule = embed "host.js") ],
  compatibilityDate = "2026-07-30",
  compatibilityFlags = ["nodejs_compat"],
  durableObjectNamespaces = [ (className = "AppHost", uniqueKey = "apps-next-stub-host", enableSql = true) ],
  durableObjectStorage = (localDisk = "disk"),
  bindings = [
    (name = "APPS", durableObjectNamespace = "AppHost"),
    (name = "LOADER", workerLoader = ()),
    (name = "APP_CODE", text = embed "app.js"),
    (name = "APP_NAME", text = "notes"),
  ],
);
`,
  );
  return { outDir, config: path.join(outDir, "config.capnp"), app };
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [outDir, port, appDir] = process.argv.slice(2);
  if (outDir === undefined || port === undefined)
    throw new Error("usage: prepare.ts <outDir> <port> [appDir]");
  console.log(JSON.stringify(await prepare(outDir, Number(port), appDir)));
}
