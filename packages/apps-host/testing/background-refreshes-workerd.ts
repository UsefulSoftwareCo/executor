import { build } from "esbuild";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { type RefreshOutcomes, reportMark } from "./background-refresh-outcomes.ts";

const workerd = createRequire(import.meta.url)("workerd") as { readonly default: string };

const run = async (): Promise<RefreshOutcomes> => {
  const directory = await mkdtemp(join(tmpdir(), "background-refreshes-"));
  try {
    await build({
      stdin: {
        contents: `export { default, Database, Gate } from "./background-refreshes.ts";
export { Brief, Patient } from "../../apps-next/testing/refreshing-app.ts";`,
        resolveDir: fileURLToPath(new URL(".", import.meta.url)),
      },
      outfile: join(directory, "host.js"),
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "es2023",
      external: ["node:*", "cloudflare:*"],
      logLevel: "silent",
    });
    const config = join(directory, "config.capnp");
    await writeFile(
      config,
      `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "redeployed", worker = (
    compatibilityDate = "2026-07-30",
    compatibilityFlags = ["nodejs_compat"],
    modules = [(name = "host.js", esModule = embed "host.js")],
    bindings = [
      (name = "EXECUTOR_APP_BUILD", text = "second"),
      (name = "GATE", durableObjectNamespace = (className = "Gate", serviceName = "host")),
    ],
  )), (name = "host", worker = (
    compatibilityDate = "2026-07-30",
    compatibilityFlags = ["nodejs_compat"],
    modules = [(name = "host.js", esModule = embed "host.js")],
    durableObjectNamespaces = [
      (className = "Database", uniqueKey = "database", enableSql = true),
      (className = "Gate", uniqueKey = "gate", enableSql = true),
    ],
    durableObjectStorage = (localDisk = "disk"),
    bindings = [
      (name = "EXECUTOR_APP_BUILD", text = "first"),
      (name = "REDEPLOYED", service = (name = "redeployed", entrypoint = "Patient")),
      (name = "BRIEF", service = (name = "host", entrypoint = "Brief")),
      (name = "PATIENT", service = (name = "host", entrypoint = "Patient")),
      (name = "DATABASE", durableObjectNamespace = "Database"),
      (name = "GATE", durableObjectNamespace = "Gate"),
    ],
  )), (name = "disk", disk = (path = "${directory}", writable = true))],
);`,
    );
    const { stdout, stderr } = await promisify(execFile)(workerd.default, [
      "test",
      "--experimental",
      config,
      "host",
    ]);
    const line = `${stdout}\n${stderr}`.split("\n").find((text) => text.includes(reportMark));
    if (line === undefined) throw new Error(`workerd reported no outcomes:\n${stderr}`);
    return JSON.parse(line.slice(line.indexOf(reportMark) + reportMark.length)) as RefreshOutcomes;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};

let running: ReturnType<typeof run> | undefined;
export const backgroundRefreshes = () => (running ??= run());
