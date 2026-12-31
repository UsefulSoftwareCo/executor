import { build } from "esbuild";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { type DataReport, reportMark } from "./data-failure-cases.ts";

const run = async () => {
  const dir = await mkdtemp(join(tmpdir(), "data-failures-"));
  try {
    await build({
      entryPoints: [fileURLToPath(new URL("./data-failures.ts", import.meta.url))],
      outfile: join(dir, "host.js"),
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "es2023",
      external: ["node:*", "cloudflare:*"],
      logLevel: "silent",
    });
    const config = join(dir, "config.capnp");
    await writeFile(
      config,
      `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "host", worker = (
    compatibilityDate = "2026-07-30",
    compatibilityFlags = ["nodejs_compat"],
    modules = [(name = "host.js", esModule = embed "host.js")],
    durableObjectNamespaces = [(className = "Data", uniqueKey = "data", enableSql = true)],
    durableObjectStorage = (localDisk = "disk"),
    bindings = [
      (name = "LOADER", workerLoader = ()),
      (name = "DATA", durableObjectNamespace = "Data"),
    ],
  )), (name = "disk", disk = (path = "${dir}", writable = true))],
);`,
    );
    const workerd = fileURLToPath(new URL("../../../node_modules/.bin/workerd", import.meta.url));
    const { stdout, stderr } = await promisify(execFile)(
      workerd,
      ["test", "--experimental", config],
      { maxBuffer: 256 * 1024 * 1024 },
    );
    const line = `${stdout}\n${stderr}`.split("\n").find((text) => text.includes(reportMark));
    if (line === undefined) throw new Error(`workerd reported no outcomes:\n${stderr}`);
    return JSON.parse(line.slice(line.indexOf(reportMark) + reportMark.length)) as DataReport;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

let running: ReturnType<typeof run> | undefined;
export const dataFailures = () => (running ??= run());
