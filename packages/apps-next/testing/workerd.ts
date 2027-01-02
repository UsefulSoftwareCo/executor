/**
 * Run the stub host (`host.ts`) with one app in a real workerd, for a test: build both, start
 * workerd on a port it picks itself, with durable storage in a temporary directory, and stop it
 * after.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { prepare } from "./prepare.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
// external: the package's own launcher script drops the descriptor workerd reports its port on.
const workerd: { readonly default: string } = createRequire(import.meta.url)("workerd");

// external: workerd syncs its storage once for every write outside a transaction, and on a busy
// disk one sync can take a tenth of a second. Linux has a memory filesystem here, where it is free.
const storageRoot = process.platform === "linux" ? "/dev/shm" : tmpdir();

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
  const dir = mkdtempSync(path.join(storageRoot, "apps-next-stateless-"));
  const { config } = await prepare(dir, 0, path.resolve(here, appDir), options.privateNetwork);
  let output = "";
  const child = spawn(workerd.default, ["serve", config, "--experimental", "--control-fd=3"], {
    stdio: ["ignore", "pipe", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk) => (output += String(chunk)));
  child.stderr?.on("data", (chunk) => (output += String(chunk)));
  const port = await new Promise<number>((resolve, reject) => {
    createInterface({ input: child.stdio[3] as Readable }).once("line", (line) =>
      resolve((JSON.parse(line) as { port: number }).port),
    );
    child.once("exit", (code) => {
      rmSync(dir, { recursive: true, force: true });
      reject(new Error(`workerd exited (${code}):\n${output}`));
    });
  });
  const url = `http://127.0.0.1:${port}`;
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
