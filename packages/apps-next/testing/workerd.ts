/**
 * Run the stub host (`host.ts`) with one app in a real workerd, for a test: build both, start
 * workerd on a free port with durable storage in a temporary directory, and stop it after.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { prepare } from "./prepare.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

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

export interface RunningHost {
  readonly url: string;
  readonly fetch: (
    path: string,
    init?: RequestInit & { readonly user?: string },
  ) => Promise<Response>;
  readonly json: <A = unknown>(
    path: string,
    init?: RequestInit & { readonly user?: string },
  ) => Promise<A>;
  readonly host: <A = unknown>(method: string, body?: unknown) => Promise<A>;
  readonly log: () => string;
  readonly stop: () => Promise<void>;
}

export const startHost = async (
  appDir: string,
  options: { readonly privateNetwork?: boolean } = {},
): Promise<RunningHost> => {
  const dir = mkdtempSync(path.join(tmpdir(), "apps-next-stateless-"));
  const port = await freePort();
  const { config } = await prepare(dir, port, path.resolve(here, appDir), options.privateNetwork);
  let output = "";
  const child: ChildProcess = spawn(
    path.resolve(here, "../node_modules/.bin/workerd"),
    ["serve", config, "--experimental"],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  child.stdout?.on("data", (chunk) => (output += String(chunk)));
  child.stderr?.on("data", (chunk) => (output += String(chunk)));
  const url = `http://127.0.0.1:${port}`;
  await new Promise<void>((resolve, reject) => {
    const listening = () => {
      if (output.includes("Listening on")) resolve();
    };
    child.stdout?.on("data", listening);
    child.stderr?.on("data", listening);
    child.once("exit", (code) => reject(new Error(`workerd exited (${code}):\n${output}`)));
  });
  const call = (route: string, init: RequestInit & { readonly user?: string } = {}) => {
    const headers = new Headers(init.headers);
    if (init.user !== undefined) headers.set("x-test-user", init.user);
    return fetch(`${url}${route}`, { ...init, headers });
  };
  return {
    url,
    fetch: call,
    json: async (route, init) => {
      const response = await call(route, init);
      const text = await response.text();
      try {
        return JSON.parse(text);
      } catch {
        throw new Error(`${route} answered ${response.status}: ${text}`);
      }
    },
    host: async (method, body) => {
      const response = await call(`/__host/${method}`, {
        method: body === undefined ? "GET" : "POST",
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return (await response.json()) as never;
    },
    log: () => output,
    stop: async () => {
      if (child.exitCode === null) {
        const exited = new Promise((resolve) => child.once("exit", resolve));
        child.kill("SIGKILL");
        await exited;
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
};
