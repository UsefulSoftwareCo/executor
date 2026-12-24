import { build, type BuildOptions } from "esbuild";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

const workerd = createRequire(import.meta.url)("workerd") as { readonly default: string };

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
    (name = "LEGACY_CODE", text = embed "facet.js"),
  ],
);
`,
  );
  return { config: path.join(outDir, "config.capnp") };
};

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        typeof address === "object" && address !== null
          ? resolve(address.port)
          : reject(new Error("no port")),
      );
    });
  });

export interface RecordsWorkerd {
  readonly post: <A>(route: string, body: unknown, object?: string) => Promise<A>;
  readonly restart: () => Promise<void>;
  readonly stop: () => Promise<void>;
}

export const startRecords = async (): Promise<RecordsWorkerd> => {
  const outDir = mkdtempSync(path.join(tmpdir(), "apps-host-records-"));
  const port = await freePort();
  const { config } = await prepare(outDir, port);
  let child: ChildProcess | undefined;
  let output = "";
  const start = async () => {
    output = "";
    const started = spawn(workerd.default, ["serve", config, "--experimental", "--verbose"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    child = started;
    started.stdout?.on("data", (chunk) => (output += String(chunk)));
    started.stderr?.on("data", (chunk) => (output += String(chunk)));
    const by = Date.now() + 30_000;
    for (;;) {
      if (started.exitCode !== null) throw new Error(`workerd exited:\n${output}`);
      const answered = await fetch(`http://127.0.0.1:${port}/`).then(
        () => true,
        () => false,
      );
      if (answered) return;
      if (Date.now() > by) throw new Error(`workerd did not answer within 30 s:\n${output}`);
      await new Promise((done) => setTimeout(done, 100));
    }
  };
  const stopped = async () => {
    const running = child;
    child = undefined;
    if (running === undefined || running.exitCode !== null) return;
    const exited = new Promise((resolve) => running.once("exit", resolve));
    running.kill("SIGKILL");
    await exited;
  };
  await start();
  return {
    post: async <A>(route: string, body: unknown, object = "records") => {
      const response = await fetch(`http://127.0.0.1:${port}${route}?object=${object}`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      const text = await response.text();
      if (!response.ok) throw new Error(`${route} answered ${response.status}: ${text}`);
      return JSON.parse(text) as A;
    },
    restart: async () => {
      await stopped();
      await start();
    },
    stop: async () => {
      await stopped();
      rmSync(outDir, { recursive: true, force: true });
    },
  };
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [outDir, port] = process.argv.slice(2);
  if (outDir === undefined || port === undefined)
    throw new Error("usage: prepare-records.ts <outDir> <port>");
  console.log(JSON.stringify(await prepare(outDir, Number(port))));
}
