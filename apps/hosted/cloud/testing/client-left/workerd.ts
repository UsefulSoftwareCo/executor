import { build } from "esbuild";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Handled } from "./gateway.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const workerd: { default: string } = createRequire(import.meta.url)("workerd");
const alchemy = path.dirname(fileURLToPath(import.meta.resolve("alchemy/Cloudflare")));

export const startGateway = async (
  compatibilityFlags: ReadonlyArray<string>,
  sessionServerPort = 9,
) => {
  const dir = mkdtempSync(path.join(tmpdir(), "cloud-client-left-"));
  await build({
    entryPoints: [path.join(here, "gateway.ts")],
    outdir: dir,
    bundle: true,
    format: "esm",
    platform: "browser",
    conditions: ["workerd", "worker", "browser"],
    target: "es2023",
    external: ["cloudflare:*", "node:*"],
    // external: alchemy's index also loads its deploy tools, which cannot be bundled for a Worker.
    alias: {
      "alchemy/Cloudflare/Workers": path.join(alchemy, "Workers/HttpServer.js"),
      "alchemy/Cloudflare": path.join(alchemy, "Fetcher.js"),
    },
    logLevel: "silent",
  });
  writeFileSync(
    path.join(dir, "config.capnp"),
    `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "gateway", worker = .gateway),
    (name = "session-server", external = (address = "127.0.0.1:${sessionServerPort}", http = ())),
  ],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "gateway")],
);
const gateway :Workerd.Worker = (
  modules = [(name = "gateway.js", esModule = embed "gateway.js")],
  compatibilityDate = "2026-09-08",
  compatibilityFlags = ${JSON.stringify(compatibilityFlags)},
  bindings = [
    (name = "SESSION", durableObjectNamespace = "Session"),
    (name = "SESSION_SERVER", service = "session-server"),
  ],
  durableObjectNamespaces = [(className = "Session", uniqueKey = "session")],
  durableObjectStorage = (inMemory = void),
);
`,
  );
  const log: Array<string> = [];
  const child = spawn(
    workerd.default,
    ["serve", path.join(dir, "config.capnp"), "--control-fd=1"],
    {
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  createInterface({ input: child.stderr }).on("line", (line) => log.push(line));
  const stopped = once(child, "close");
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await stopped;
    rmSync(dir, { recursive: true, force: true });
  };
  const port = await Promise.race([
    once(createInterface({ input: child.stdout }), "line").then(
      ([line]) => (JSON.parse(line) as { port: number }).port,
    ),
    stopped.then(() => {
      throw new Error(`workerd exited before listening:\n${log.join("\n")}`);
    }),
  ]);
  const seen = async () =>
    (await (await fetch(`http://127.0.0.1:${port}/handled`)).json()) as {
      readonly handled: ReadonlyArray<Handled>;
      readonly received: ReadonlyArray<string>;
      readonly closed: ReadonlyArray<Readonly<Record<string, unknown>>>;
    };
  return {
    stop,
    served: async (requests: unknown, by: "served" | "session" = "served") => {
      const response = await fetch(`http://127.0.0.1:${port}/${by}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(requests),
      });
      return { status: response.status, text: await response.text().catch(() => "(broken off)") };
    },
    listens: async (request: unknown) => {
      const client = new AbortController();
      const response = await fetch(`http://127.0.0.1:${port}/served`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
        signal: client.signal,
      });
      const received = { status: response.status, text: "", open: true };
      const reading = (async () => {
        const decoder = new TextDecoder();
        const reader = response.body?.getReader();
        for (
          let part = await reader?.read();
          part?.value !== undefined;
          part = await reader?.read()
        )
          received.text += decoder.decode(part.value, { stream: true });
      })()
        .catch(() => undefined)
        .finally(() => (received.open = false));
      return {
        received,
        leave: async () => {
          client.abort();
          await reading;
        },
      };
    },
    leavesOnceOpened: async (request: unknown) => {
      const before = (await seen()).closed.length;
      const client = new AbortController();
      const response = await fetch(`http://127.0.0.1:${port}/served`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
        signal: client.signal,
      });
      const opened = await response.body?.getReader().read();
      client.abort();
      for (let waited = 0; waited < 400; waited += 1) {
        const now = await seen();
        if (now.closed.length > before)
          return {
            opened: new TextDecoder().decode(opened?.value),
            handled: now.handled.at(-1),
            closed: now.closed.at(-1),
          };
        await sleep(50);
      }
      throw new Error(`The gateway never closed the reply:\n${log.join("\n")}`);
    },
    closed: async () => (await seen()).closed,
    send: async (tool: string, leavesWhileSending: boolean, route = "/mcp") => {
      const before = await seen();
      const body = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: tool, arguments: { text: "a".repeat(200) } },
      });
      const socket = connect(port, "127.0.0.1");
      let answer = "";
      socket.on("data", (chunk) => (answer += String(chunk)));
      socket.on("error", () => undefined);
      await once(socket, "connect");
      socket.write(
        `POST ${route} HTTP/1.1\r\nhost: gateway\r\ncontent-type: application/json\r\ncontent-length: ${body.length}\r\n\r\n`,
      );
      socket.write(leavesWhileSending ? body.slice(0, 100) : body);
      if (leavesWhileSending) {
        await sleep(250);
        socket.destroy();
      }
      for (let waited = 0; waited < 100; waited += 1) {
        const now = await seen();
        if (now.handled.length > before.handled.length) {
          await sleep(50);
          socket.destroy();
          return {
            ...now.handled[before.handled.length]!,
            answer: answer.split(" ")[1],
            received: (await seen()).received.length - before.received.length,
          };
        }
        await sleep(50);
      }
      socket.destroy();
      throw new Error(`The gateway never finished:\n${log.join("\n")}`);
    },
  };
};
