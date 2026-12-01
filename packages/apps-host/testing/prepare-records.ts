import { build, type BuildOptions } from "esbuild";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export const prepare = async (outDir: string, port: number) => {
  outDir = path.resolve(outDir);
  mkdirSync(path.join(outDir, "store"), { recursive: true });
  const common: BuildOptions = {
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2023",
    external: ["cloudflare:workers"],
  };
  await build({
    ...common,
    entryPoints: [path.join(here, "records-harness.ts")],
    outfile: path.join(outDir, "harness.js"),
  });
  await build({
    ...common,
    entryPoints: [path.join(here, "records-facet.ts")],
    outfile: path.join(outDir, "facet.js"),
  });
  writeFileSync(
    path.join(outDir, "config.capnp"),
    `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [ (name = "main", worker = .harness), (name = "disk", disk = (path = "${path.join(outDir, "store")}", writable = true)) ],
  sockets = [ (name = "http", address = "127.0.0.1:${port}", http = (), service = "main") ],
);
const harness :Workerd.Worker = (
  modules = [ (name = "harness.js", esModule = embed "harness.js") ],
  compatibilityDate = "2026-07-30",
  compatibilityFlags = ["nodejs_compat"],
  durableObjectNamespaces = [ (className = "Harness", uniqueKey = "apps-host-records", enableSql = true) ],
  durableObjectStorage = (localDisk = "disk"),
  bindings = [
    (name = "HARNESS", durableObjectNamespace = "Harness"),
    (name = "LOADER", workerLoader = ()),
    (name = "FACET_CODE", text = embed "facet.js"),
  ],
);
`,
  );
  return { config: path.join(outDir, "config.capnp") };
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [outDir, port] = process.argv.slice(2);
  if (outDir === undefined || port === undefined)
    throw new Error("usage: prepare-records.ts <outDir> <port>");
  console.log(JSON.stringify(await prepare(outDir, Number(port))));
}
