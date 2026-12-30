import { build } from "esbuild";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface DocumentSpec {
  readonly pairing: "upgraded" | "old-api" | "old-dashboard";
  readonly id: string;
  readonly status: number;
  readonly hasBody: boolean;
  readonly chunks: ReadonlyArray<string>;
  readonly chunkDelay: number;
  readonly readDelay: number;
}

export interface Outcome {
  readonly id: string;
  readonly outcome: string;
  readonly exceptions: ReadonlyArray<string>;
}

export interface DocumentWorkers {
  readonly fetch: (spec: DocumentSpec) => Promise<Response>;
  readonly outcome: (id: string) => Promise<Outcome>;
  readonly stop: () => Promise<void>;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const workerd: { default: string } = createRequire(import.meta.url)("workerd");
const tailMarker = "document-tail ";

const worker = (name: string, extra = "") => `(
  modules = [(name = "${name}.js", esModule = embed "${name}.js")],
  compatibilityDate = "2026-09-08",
  compatibilityFlags = ["nodejs_compat", "no_brotli_content_encoding"],${extra}
)`;

export const startDocumentWorkers = async (): Promise<DocumentWorkers> => {
  const dir = mkdtempSync(path.join(tmpdir(), "cloud-document-transfer-"));
  try {
    await build({
      entryPoints: ["api", "dashboard", "tail"].map((name) => path.join(here, `${name}.ts`)),
      outdir: dir,
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "es2023",
      external: ["cloudflare:workers"],
      logLevel: "silent",
    });
    writeFileSync(
      path.join(dir, "config.capnp"),
      `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "api", worker = .api),
    (name = "dashboard", worker = .dashboard),
    (name = "tail", worker = .tail),
  ],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "api")],
);
const api :Workerd.Worker = ${worker(
        "api",
        `\n  bindings = [
    (name = "DASHBOARD", service = (name = "dashboard", entrypoint = "Dashboard")),
    (name = "OLD_DASHBOARD", service = (name = "dashboard", entrypoint = "OldDashboard")),
  ],`,
      )};
const dashboard :Workerd.Worker = ${worker("dashboard", `\n  tails = ["tail"],`)};
const tail :Workerd.Worker = ${worker("tail")};
`,
    );

    const log: Array<string> = [];
    const outcomes = new Map<string, Outcome>();
    const waiting = new Map<string, (outcome: Outcome) => void>();
    const read = (line: string) => {
      log.push(line);
      const at = line.indexOf(tailMarker);
      if (at === -1) return;
      const outcome = JSON.parse(line.slice(at + tailMarker.length)) as Outcome;
      outcomes.set(outcome.id, outcome);
      waiting.get(outcome.id)?.(outcome);
    };
    const child = spawn(
      workerd.default,
      ["serve", path.join(dir, "config.capnp"), "--verbose", "--control-fd=1"],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const control = createInterface({ input: child.stdout });
    control.on("line", read);
    createInterface({ input: child.stderr }).on("line", read);
    const stopped = once(child, "close");
    const stop = async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await stopped;
    };
    const port = await Promise.race([
      once(control, "line").then(([line]) => (JSON.parse(line) as { port: number }).port),
      stopped.then(() => {
        throw new Error(`workerd exited before listening:\n${log.join("\n")}`);
      }),
    ]).catch(async (error: unknown) => {
      await stop();
      throw error;
    });
    const url = `http://127.0.0.1:${port}/`;
    return {
      fetch: (spec) => fetch(`${url}?spec=${encodeURIComponent(JSON.stringify(spec))}`),
      outcome: (id) =>
        new Promise<Outcome>((resolve, reject) => {
          const recorded = outcomes.get(id);
          if (recorded !== undefined) return resolve(recorded);
          const timer = setTimeout(() => {
            waiting.delete(id);
            reject(
              new Error(`no tail event for the Dashboard render of ${id}:\n${log.join("\n")}`),
            );
          }, 10_000);
          waiting.set(id, (outcome) => {
            clearTimeout(timer);
            waiting.delete(id);
            resolve(outcome);
          });
        }),
      stop: async () => {
        await stop();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
};
