import { build } from "esbuild";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

export const runRetirement = async () => {
  const dir = await mkdtemp(join(tmpdir(), "app-worker-retirement-"));
  try {
    await build({
      entryPoints: [fileURLToPath(new URL("./app-worker-retirement.ts", import.meta.url))],
      outfile: join(dir, "host.js"),
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "es2023",
      external: ["node:*"],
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
    bindings = [(name = "LOADER", workerLoader = ())],
  ))],
);`,
    );
    const workerd = fileURLToPath(new URL("../../../node_modules/.bin/workerd", import.meta.url));
    const { stdout, stderr } = await promisify(execFile)(workerd, [
      "test",
      "--experimental",
      config,
    ]);
    return stdout + stderr;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
