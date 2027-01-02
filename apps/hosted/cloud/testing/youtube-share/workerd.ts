import { build } from "esbuild";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { youTubeShareScript } from "../../src/implementation/youtube-share.ts";
import type { ShareAnswer, ShareCall } from "./program.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const workerd: { default: string } = createRequire(import.meta.url)("workerd");

const unwritableScript = `import { YouTubeShare } from "share.js";

export class Unwritable extends YouTubeShare {
  constructor(ctx, env) {
    super(ctx, env);
    const storage = {
      get: (key) => ctx.storage.get(key),
      put: () => Promise.reject(new Error("storage is full")),
    };
    Object.defineProperty(this, "ctx", { value: { storage } });
  }
}

export default {};`;

export interface ShareWorkers {
  readonly askAtOnce: (calls: ReadonlyArray<ShareCall>) => Promise<ReadonlyArray<ShareAnswer>>;
  readonly stop: () => Promise<void>;
}

export const startShareWorkers = async (): Promise<ShareWorkers> => {
  const dir = mkdtempSync(path.join(tmpdir(), "cloud-youtube-share-"));
  const clean = () => rmSync(dir, { recursive: true, force: true });
  try {
    await build({
      entryPoints: [path.join(here, "program.ts")],
      outdir: dir,
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "es2023",
      logLevel: "silent",
    });
    writeFileSync(path.join(dir, "share.js"), youTubeShareScript);
    writeFileSync(path.join(dir, "unwritable.js"), unwritableScript);
    writeFileSync(
      path.join(dir, "config.capnp"),
      `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "program", worker = .program),
    (name = "share", worker = .share),
    (name = "unwritable", worker = .unwritable),
  ],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "program")],
);
const program :Workerd.Worker = (
  modules = [(name = "program.js", esModule = embed "program.js")],
  compatibilityDate = "2026-09-08",
  compatibilityFlags = ["nodejs_compat"],
  bindings = [
    (name = "SHARE", durableObjectNamespace = (className = "YouTubeShare", serviceName = "share")),
    (name = "UNWRITABLE", durableObjectNamespace = (className = "Unwritable", serviceName = "unwritable")),
  ],
);
const share :Workerd.Worker = (
  modules = [(name = "share.js", esModule = embed "share.js")],
  compatibilityDate = "2026-09-08",
  durableObjectNamespaces = [(className = "YouTubeShare", uniqueKey = "share", enableSql = true)],
  durableObjectStorage = (inMemory = void),
);
const unwritable :Workerd.Worker = (
  modules = [
    (name = "unwritable.js", esModule = embed "unwritable.js"),
    (name = "share.js", esModule = embed "share.js"),
  ],
  compatibilityDate = "2026-09-08",
  durableObjectNamespaces = [(className = "Unwritable", uniqueKey = "unwritable", enableSql = true)],
  durableObjectStorage = (inMemory = void),
);
`,
    );
    const log: Array<string> = [];
    const child = spawn(
      workerd.default,
      ["serve", path.join(dir, "config.capnp"), "--control-fd=1"],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const control = createInterface({ input: child.stdout });
    createInterface({ input: child.stderr }).on("line", (line) => log.push(line));
    const stopped = once(child, "close");
    const port = await Promise.race([
      once(control, "line").then(([line]) => (JSON.parse(line) as { port: number }).port),
      stopped.then(() => {
        throw new Error(`workerd exited before listening:\n${log.join("\n")}`);
      }),
    ]);
    return {
      askAtOnce: async (calls) => {
        const response = await fetch(`http://127.0.0.1:${port}/`, {
          method: "POST",
          body: JSON.stringify(calls),
        });
        const text = await response.text();
        if (!response.ok) throw new Error(`${text}\n${log.join("\n")}`);
        return JSON.parse(text) as ReadonlyArray<ShareAnswer>;
      },
      stop: async () => {
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await stopped;
        clean();
      },
    };
  } catch (error) {
    clean();
    throw error;
  }
};
