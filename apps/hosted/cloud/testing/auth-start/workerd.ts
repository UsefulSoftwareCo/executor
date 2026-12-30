import { build } from "esbuild";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const workerd: { default: string } = createRequire(import.meta.url)("workerd");

// external: the library loads a part of itself on demand, which takes time only in a bundle of several files, like Cloud's own.
const bundle = async (dir: string) => {
  await build({
    entryPoints: [path.join(here, "worker.ts")],
    outdir: dir,
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "browser",
    conditions: ["workerd", "worker", "browser"],
    target: "es2023",
    external: ["cloudflare:*", "node:*"],
    logLevel: "silent",
  });
  const files = readdirSync(dir).filter((file) => file !== "worker.js");
  return ["worker.js", ...files];
};

export const startAuthWorker = async (compatibilityFlags: ReadonlyArray<string>) => {
  const dir = mkdtempSync(path.join(tmpdir(), "cloud-auth-start-"));
  const files = await bundle(dir);
  const modules = files.map((file) => `(name = "${file}", esModule = embed "${file}")`);
  writeFileSync(
    path.join(dir, "config.capnp"),
    `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "auth", worker = .auth)],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "auth")],
);
const auth :Workerd.Worker = (
  modules = [${modules.join(", ")}],
  compatibilityDate = "2026-09-08",
  compatibilityFlags = ${JSON.stringify(compatibilityFlags)},
);
`,
  );
  const log: Array<string> = [];
  const child = spawn(
    workerd.default,
    ["serve", path.join(dir, "config.capnp"), "--control-fd=1"],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  createInterface({ input: child.stderr }).on("line", (line) => log.push(line));
  const stopped = once(child, "close");
  const port = await Promise.race([
    once(createInterface({ input: child.stdout }), "line").then(
      ([line]) => (JSON.parse(line) as { port: number }).port,
    ),
    stopped.then(() => {
      throw new Error(`workerd exited before listening:\n${log.join("\n")}`);
    }),
  ]);
  return {
    ask: async (route: "starts" | "asks") => {
      const response = await fetch(`http://127.0.0.1:${port}/${route}`);
      return { status: response.status, answer: await response.text() };
    },
    stop: async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await stopped;
      rmSync(dir, { recursive: true, force: true });
    },
  };
};
