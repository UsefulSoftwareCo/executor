import { build } from "esbuild";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { relayScript } from "../../src/implementation/app-outbound-relay.ts";
import { answerBytes, programHeader } from "./service.ts";
import type { ProgramSpec, StepOutcome } from "./program.ts";

export interface ServiceCounts {
  readonly most: number;
  readonly received: number;
}

export interface OutboundWorkers {
  readonly run: (
    steps: ProgramSpec["steps"],
  ) => Promise<{ readonly steps: ReadonlyArray<StepOutcome>; readonly service: ServiceCounts }>;
  readonly stop: () => Promise<void>;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const workerd: { default: string } = createRequire(import.meta.url)("workerd");
const slowMillis = 400;
export const atOnce = 55;

interface Counts {
  waiting: number;
  most: number;
  received: number;
  full: boolean;
  readonly untilFull: Array<() => void>;
}

const startService = async () => {
  const programs = new Map<string, Counts>();
  const countsOf = (program: string) => {
    const counts = programs.get(program) ?? {
      waiting: 0,
      most: 0,
      received: 0,
      full: false,
      untilFull: [],
    };
    programs.set(program, counts);
    return counts;
  };
  const server = createServer((request, response) => {
    const counts = countsOf(String(request.headers[programHeader]));
    if (request.url === "/received") return void response.end(String(counts.received));
    counts.received += 1;
    if (request.url === "/deaf") return;
    counts.waiting += 1;
    let waiting = true;
    const ended = () => {
      if (waiting) counts.waiting -= 1;
      waiting = false;
      request.socket.off("end", ended);
    };
    request.socket.on("end", ended);
    response.on("close", ended);
    // external: Node can read this request before the earlier hang-ups of others. By setImmediate it has read every hang-up that came before it.
    setImmediate(() => {
      counts.most = Math.max(counts.most, counts.waiting);
      if (request.url !== "/slow" || counts.waiting < atOnce) return;
      counts.full = true;
      for (const answerNow of counts.untilFull.splice(0)) setTimeout(answerNow, slowMillis);
    });
    if (request.url === "/stuck") return;
    const answer = () => {
      ended();
      if (request.url === "/broken") return void response.destroy();
      response.writeHead(200);
      response.write("a".repeat(answerBytes / 2));
      if (request.url === "/slow")
        setTimeout(() => response.end("b".repeat(answerBytes / 2)), slowMillis);
    };
    if (request.url !== "/slow" || counts.full) return void setTimeout(answer, slowMillis);
    counts.untilFull.push(answer);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    countsOf,
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  };
};

export const startOutboundWorkers = async (
  compatibilityFlags: ReadonlyArray<string>,
): Promise<OutboundWorkers> => {
  const dir = mkdtempSync(path.join(tmpdir(), "cloud-outbound-queue-"));
  const service = await startService();
  const clean = () => {
    service.stop();
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    await build({
      entryPoints: ["outbound", "program"].map((name) => path.join(here, `${name}.ts`)),
      outdir: dir,
      bundle: true,
      format: "esm",
      platform: "browser",
      target: "es2023",
      logLevel: "silent",
    });
    writeFileSync(path.join(dir, "relay.js"), relayScript);
    const flags = JSON.stringify(compatibilityFlags);
    const worker = (name: string, extra: string) => `(
  modules = [(name = "${name}.js", esModule = embed "${name}.js")],
  compatibilityDate = "2026-09-08",
  globalOutbound = "network",${extra}
)`;
    writeFileSync(
      path.join(dir, "config.capnp"),
      `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "program", worker = .program),
    (name = "outbound", worker = .outbound),
    (name = "relay", worker = .relay),
    (name = "network", network = (allow = ["public", "private", "local"])),
  ],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "program")],
);
const program :Workerd.Worker = ${worker("program", `\n  bindings = [(name = "OUTBOUND", service = "outbound"), (name = "SERVICE", service = "network")],`)};
const outbound :Workerd.Worker = ${worker(
        "outbound",
        `\n  compatibilityFlags = ${flags},
  bindings = [
    (name = "UPSTREAM", service = "network"),
    (name = "RELAY", durableObjectNamespace = (className = "AppOutboundRelay", serviceName = "relay")),
  ],`,
      )};
const relay :Workerd.Worker = ${worker(
        "relay",
        `\n  durableObjectNamespaces = [(className = "AppOutboundRelay", uniqueKey = "relay", enableSql = true)],
  durableObjectStorage = (inMemory = void),`,
      )};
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
    const stop = async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await stopped;
      clean();
    };
    const port = await Promise.race([
      once(control, "line").then(([line]) => (JSON.parse(line) as { port: number }).port),
      stopped.then(() => {
        throw new Error(`workerd exited before listening:\n${log.join("\n")}`);
      }),
    ]);
    let programs = 0;
    return {
      run: async (steps) => {
        const program = `program-${++programs}`;
        const spec: ProgramSpec = { program, upstream: service.url, steps };
        const response = await fetch(`http://127.0.0.1:${port}/`, {
          method: "POST",
          body: JSON.stringify(spec),
          signal: AbortSignal.timeout(25_000),
        });
        const text = await response.text();
        if (!response.ok) throw new Error(`${text}\n${log.join("\n")}`);
        const { most, received } = service.countsOf(program);
        return {
          steps: JSON.parse(text) as ReadonlyArray<StepOutcome>,
          service: { most, received },
        };
      },
      stop,
    };
  } catch (error) {
    clean();
    throw error;
  }
};
