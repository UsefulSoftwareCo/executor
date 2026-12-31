import { Deferred, Effect, Exit, Scope } from "effect";
import { FetchHttpClient } from "effect/http";
import type { ChildProcess } from "node:child_process";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const stdioApp = (
  server: string,
  allowProcesses: boolean,
  options: {
    readonly app?: string;
    readonly edit?: (source: string) => string;
    readonly variables?: ReadonlyArray<string>;
    readonly path?: () => Promise<string | undefined>;
  } = {},
) =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(join(tmpdir(), "stdio-app-"))),
      (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
    );
    const { startAppsHost } = yield* Effect.promise(
      () => import("../../../packages/apps-host/src/node/host-process.ts"),
    );
    const { buildApp } = yield* Effect.promise(
      () => import("../../../packages/apps-next/testing/build.ts"),
    );
    const script = join(directory, "server.mjs");
    writeFileSync(script, readFileSync(server));
    const example = readFileSync(
      "packages/apps-next/skills/app-authoring/samples/stdio.ts",
      "utf8",
    );
    writeFileSync(
      join(directory, "index.ts"),
      (options.edit?.(example) ?? example).replace('"/path/to/server.mjs"', JSON.stringify(script)),
    );
    const bundle = join(directory, "app.js");
    yield* Effect.promise(() => buildApp(directory, bundle));
    const host = yield* startAppsHost({
      directory,
      allowProcesses,
      commandVariables: options.variables,
      commandPath: options.path,
    });
    const app = options.app ?? "app_stdio";
    const build = "bld_stdio";
    const url = "https://stdio.test.invalid";
    yield* host.storeBuild(build, {
      mainModule: "app.js",
      modules: { "app.js": readFileSync(bundle, "utf8") },
      url,
      vendor: null,
      contractVersion: 2,
    });
    const deployed = yield* host.deploy(app, build, "organization:local");
    if (!deployed.ok) return yield* Effect.die(new Error(deployed.error.message));
    yield* host.deployed(app, build);
    const request = (method: string, params: Record<string, unknown> = {}, revision?: string) =>
      Effect.gen(function* () {
        const response = yield* host.call(
          app,
          new Request(url + "/mcp", {
            method: "POST",
            headers: {
              accept: "application/json, text/event-stream",
              "content-type": "application/json",
              "mcp-method": method,
              "mcp-protocol-version": "2026-07-28",
              ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method,
              params: {
                ...params,
                _meta: {
                  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                  "io.modelcontextprotocol/clientCapabilities": {},
                },
              },
            }),
          }),
          { user: { id: "local" }, organization: { id: "local" } },
          { via: "mcp", from: "gateway", revision },
        );
        return yield* Effect.promise(() => response.json());
      });
    return {
      host,
      build,
      request,
      makeWritable: Effect.sync(() => writeFileSync(join(directory, "writable"), "")),
    };
  });

const probe = `
const { spawn } = require("node:child_process");
const late = setTimeout(() => {
  process.stdout.write("cancellation blocked");
  process.stderr.write("late");
}, 2000);
process.stdin.once("data", () => {
  clearTimeout(late);
  process.stdout.write("ready");
  if (process.platform !== "win32") {
    spawn(process.execPath, ["-e", "setTimeout(() => process.stdout.write('leaked'), 1000)"], {
      stdio: ["ignore", "inherit", "ignore"]
    }).unref();
  }
});
`;

export const processProbe = Effect.gen(function* () {
  const { localProcesses } = yield* Effect.promise(
    () => import("../../../packages/apps-host/src/node/local-process.ts"),
  );
  const { hostProcess } = yield* Effect.promise(
    () => import("../../../packages/apps-host/src/worker/local-process.ts"),
  );
  const { handle: handler } = yield* localProcesses({ allowed: [] });
  const server = yield* Effect.acquireRelease(
    Effect.promise(async () => {
      const server = createServer(handler);
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      return server;
    }),
    (server) =>
      Effect.sync(() => {
        server.close();
        server.closeAllConnections();
      }),
  );
  const address = server.address();
  if (!address || typeof address === "string") return yield* Effect.die("Missing port");
  const send = yield* FetchHttpClient.Fetch;
  const binding = {
    fetch: (url: string, init?: RequestInit) =>
      send(`http://127.0.0.1:${address.port}${new URL(url).pathname}`, {
        ...init,
        duplex: "half",
      } as RequestInit),
  };
  return yield* Effect.promise(async () => {
    const uploads: Array<Promise<unknown>> = [];
    const host = hostProcess(
      binding as unknown as Parameters<typeof hostProcess>[0],
      (task) => uploads.push(task),
      "app_probe",
    );
    const input = new TransformStream<Uint8Array, Uint8Array>();
    const started = await host.spawn({
      command: process.execPath,
      args: ["-e", probe],
      stdin: input.readable,
    });
    if (!started.ok) throw new Error(started.error.message);
    const child = started.value;
    await child.stderr.cancel();
    const writer = input.writable.getWriter();
    await writer.write(new TextEncoder().encode("go"));
    await writer.close();
    const [output, code] = await Promise.all([
      new Response(child.stdout).text(),
      child.exitCode(),
      ...uploads,
    ] as const);
    return { output, code };
  });
});

export const startDuringLookup = (then: "waits" | "leaves" | "stops") =>
  Effect.gen(function* () {
    const { localProcesses } = yield* Effect.promise(
      () => import("../../../packages/apps-host/src/node/local-process.ts"),
    );
    const program = `never-installed-${crypto.randomUUID()}`;
    const processes: Array<ChildProcess> = [];
    const created = (message: unknown) => {
      processes.push((message as { readonly process: ChildProcess }).process);
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => subscribe("child_process", created)),
      () => Effect.sync(() => unsubscribe("child_process", created)),
    );
    const asked = yield* Deferred.make<void>();
    const answer = yield* Deferred.make<string | undefined>();
    const left = yield* Deferred.make<void>();
    const handled = yield* Deferred.make<void>();
    const reached = (point: Deferred.Deferred<void>) => {
      Effect.runSync(Deferred.succeed(point, undefined));
    };
    const host = yield* Scope.make();
    const { handle } = yield* localProcesses({
      allowed: [],
      path: () => {
        reached(asked);
        return Effect.runPromise(Deferred.await(answer));
      },
    }).pipe(Scope.provide(host));
    const server = yield* Effect.acquireRelease(
      Effect.promise(async () => {
        const server = createServer((request, response) => {
          response.once("close", () => reached(left));
          void handle(request, response).then(
            () => reached(handled),
            (error) => void Effect.runSync(Deferred.die(handled, error)),
          );
        });
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        return server;
      }),
      (server) =>
        Effect.sync(() => {
          server.close();
          server.closeAllConnections();
        }),
    );
    const address = server.address();
    if (!address || typeof address === "string") return yield* Effect.die("Missing port");
    const send = yield* FetchHttpClient.Fetch;
    const caller = new AbortController();
    const reply = send(`http://127.0.0.1:${address.port}/spawn`, {
      method: "POST",
      body: JSON.stringify({ app: "app_probe", command: program, args: [] }),
      signal: caller.signal,
    }).then(
      () => undefined,
      () => undefined,
    );
    yield* Deferred.await(asked);
    if (then === "leaves") {
      caller.abort();
      yield* Deferred.await(left);
    }
    if (then === "stops") yield* Scope.close(host, Exit.void);
    yield* Deferred.succeed(answer, undefined);
    yield* Deferred.await(handled);
    yield* Effect.promise(() => reply);
    if (then !== "stops") yield* Scope.close(host, Exit.void);
    return processes.some((process) => process.spawnfile === program);
  }).pipe(Effect.scoped);

export const commandApp = (options: {
  readonly server: string;
  readonly parts?: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly environment?: string;
  readonly variables?: ReadonlyArray<string>;
  readonly program?: string;
  readonly shell?: string;
}) =>
  Effect.gen(function* () {
    const testing = yield* Effect.promise(
      () => import("../../../packages/apps-host/testing/command-variables.ts"),
    );
    const { loginPath } = yield* Effect.promise(
      () => import("../../../apps/local/server/src/implementation/login-path.ts"),
    );
    const { shell, ...rest } = options;
    return yield* testing.commandApp({
      ...rest,
      ...(shell === undefined
        ? {}
        : { path: loginPath(process.platform, { ...process.env, SHELL: shell }) }),
    });
  });

export const shellWithProgram = (program: string) =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(join(tmpdir(), "login-shell-"))),
      (made) => Effect.sync(() => rmSync(made, { recursive: true, force: true })),
    );
    const programs = join(directory, "programs");
    const shell = join(directory, "shell");
    const executable = { mode: 0o755 };
    mkdirSync(programs);
    writeFileSync(
      join(programs, program),
      `#!/bin/sh\nexec "${process.execPath}" "$@"\n`,
      executable,
    );
    writeFileSync(
      shell,
      `#!/bin/sh\nPATH="$PATH:${programs}"\nexport PATH\nexec /bin/sh -c "$2"\n`,
      executable,
    );
    return { shell, programs };
  });

const setVariables = (variables: ReadonlyArray<readonly [string, string | undefined]>) => {
  for (const [name, value] of variables)
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
};

export const withVariables = (variables: Readonly<Record<string, string | undefined>>) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const before = Object.keys(variables).map((name) => [name, process.env[name]] as const);
      setVariables(Object.entries(variables));
      return before;
    }),
    (before) => Effect.sync(() => setVariables(before)),
  );
