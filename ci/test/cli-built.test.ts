import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, FileSystem, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { TestClock } from "effect/testing";
import { chunkProblems, embeddedChunks } from "../src/implementation/cli-chunks.ts";
import { Chunks } from "../src/implementation/cli-start.ts";
import {
  keyStoreProblems,
  replacedNativePart,
  startServer,
} from "../src/implementation/installed-cli.ts";
import {
  linkInstalled,
  nameProblems,
  namesFromSource,
} from "../src/implementation/on-demand-names.ts";
import { compileArguments } from "../src/implementation/recipes/cli.ts";
import { bundleStandalone } from "../src/implementation/recipes/runtime.ts";
import declarations from "./cli-built.verifies.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const Metafile = Schema.fromJsonString(Schema.Struct({ outputs: Chunks }));

const built = Effect.gen(function* () {
  const directory = mkdtempSync(join(tmpdir(), "executor-built-"));
  process.once("exit", () => rmSync(directory, { recursive: true }));
  const web = join(directory, "web");
  execFileSync("bun", ["run", "--cwd", "apps/local/web", "build", "--outDir", web], {
    cwd: root,
    stdio: "ignore",
  });
  const install = join(directory, "install");
  mkdirSync(install);
  const bundle = join(directory, "bundle");
  const metafile = yield* bundleStandalone(root, bundle, web);
  const names = yield* namesFromSource(root, metafile);
  execFileSync("bun", compileArguments("executor", []), { cwd: bundle, stdio: "ignore" });
  const executable = join(install, "executor");
  cpSync(join(bundle, "executor"), executable);
  const { outputs } = Schema.decodeUnknownSync(Metafile)(
    readFileSync(join(bundle, "chunks.json"), "utf8"),
  );
  yield* linkInstalled(root, names.installed, install);
  mkdirSync(join(install, "runtime/node_modules/@executor-js"));
  for (const [link, folder] of Object.entries({
    "runtime/node_modules/apps": "packages/apps/dist",
    "runtime/node_modules/@executor-js/app-templates": "packages/app-templates",
    apps: "apps",
    packages: "packages",
  }))
    symlinkSync(join(root, folder), join(install, link));
  writeFileSync(
    join(install, "runtime/release.json"),
    JSON.stringify({ version: "2.0.0-beta.999" }),
  );
  return { executable, install, names, outputs };
}).pipe(Effect.provide(NodeServices.layer), Effect.cached, Effect.runSync);

const signInHost = Effect.acquireRelease(
  Effect.promise(
    () =>
      new Promise<{ readonly origin: string; readonly close: () => void }>((resolve) => {
        const server = createServer((request, response) => {
          const origin = `http://${request.headers.host ?? ""}`;
          const answers: Readonly<Record<string, unknown>> = {
            "/.well-known/oauth-protected-resource/mcp": {
              resource: `${origin}/mcp`,
              authorization_servers: [origin],
            },
            "/.well-known/oauth-authorization-server": {
              issuer: origin,
              token_endpoint: `${origin}/token`,
              registration_endpoint: `${origin}/register`,
              device_authorization_endpoint: `${origin}/device`,
            },
            "/register": { client_id: "client" },
            "/device": {
              device_code: "device",
              user_code: "CODE",
              verification_uri: `${origin}/approve`,
              expires_in: 60,
              interval: 1,
            },
            "/token": {
              access_token: "access-token",
              refresh_token: "refresh-token",
              expires_in: 3600,
            },
            ...(request.headers.authorization === "Bearer access-token"
              ? {
                  "/mcp/whoami": {
                    organization: { id: "org_stand_in", slug: "stand-in", name: "Stand-in" },
                    access: { kind: "all" },
                    mode: "model",
                  },
                }
              : {}),
          };
          const answer = answers[request.url?.split("?")[0] ?? ""];
          response
            .writeHead(answer === undefined ? 404 : 200, { "content-type": "application/json" })
            .end(JSON.stringify(answer ?? {}));
        }).listen(0, "127.0.0.1", () => {
          const { port } = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Number }))(
            server.address(),
          );
          resolve({ origin: `http://127.0.0.1:${port}`, close: () => server.close() });
        });
      }),
  ),
  ({ close }) => Effect.sync(close),
);

const proxyRefusingAll = Effect.acquireRelease(
  Effect.promise(
    () =>
      new Promise<{
        readonly address: string;
        readonly asked: Set<string>;
        readonly close: () => void;
      }>((resolve) => {
        const asked = new Set<string>();
        const server = createServer((request, response) => {
          asked.add(request.url ?? "");
          response.writeHead(502).end();
        })
          .on("connect", (request, socket) => {
            asked.add(request.url ?? "");
            socket.on("error", () => {}).end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
          })
          .listen(0, "127.0.0.1", () => {
            const { port } = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Number }))(
              server.address(),
            );
            resolve({
              address: `http://127.0.0.1:${port}`,
              asked,
              close: () => server.close(),
            });
          });
      }),
  ),
  ({ close }) => Effect.sync(close),
);

const proxySettings: ReadonlyArray<(proxy: string) => Readonly<Record<string, string>>> = [
  (proxy) => ({ HTTP_PROXY: proxy, HTTPS_PROXY: proxy }),
  (proxy) => ({ http_proxy: proxy, https_proxy: proxy }),
  (proxy) => ({ ALL_PROXY: proxy }),
  (proxy) => ({ HTTP_PROXY: proxy, ALL_PROXY: proxy, NO_PROXY: "127.0.0.2" }),
];

const signedInPage = async (origin: string, password: string, betweenSignInAndPage: () => void) => {
  const issued = await fetch(`${origin}/auth/pair`, {
    method: "POST",
    headers: { authorization: `Bearer ${password}` },
  });
  const { url } = Schema.decodeUnknownSync(Schema.Struct({ url: Schema.String }))(
    await issued.json(),
  );
  const token = url.split("#pair=")[1];
  const paired = await fetch(`${origin}/auth/exchange`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  const cookies = paired.headers.getSetCookie().map((line) => line.split(";")[0]);
  betweenSignInAndPage();
  return (await fetch(`${origin}/apps`, { headers: { cookie: cookies.join("; ") } })).text();
};

tests(declarations, {
  "on-demand-code-keeps-its-names": property(
    {},
    (_, { setup: { executable, names, outputs } }) =>
      Effect.gen(function* () {
        const read = (module: string) =>
          Object.values(names.chunks).find((chunk) => chunk.module.endsWith(module))?.names;
        expect(read("@napi-rs/keyring")).toMatchObject({ AsyncEntry: "function" });
        expect(read("@effect/platform-node/dist/Undici.js")).toMatchObject({
          Agent: "function",
          FormData: "function",
        });
        const embedded = embeddedChunks(readFileSync(executable));
        expect(chunkProblems(embedded, outputs, "cli.mjs").join("\n")).toBe("");
        const problems = yield* nameProblems(root, embedded, outputs, names);
        expect(problems.join("\n")).toBe("");
      }).pipe(Effect.provide(NodeServices.layer)),
    { runs: 1, setup: built },
  ),
  "keys-survive-restart": property(
    {},
    (_, { setup: { executable } }) =>
      keyStoreProblems(executable).pipe(
        TestClock.withLive,
        Effect.map((problems) => expect(problems.join("\n")).toBe("")),
        Effect.provide(NodeServices.layer),
      ),
    { runs: 1, setup: built },
  ),
  "sign-ins-stay-in-the-key-store": property(
    {},
    (_, { setup: { executable } }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "executor-sign-in-" });
        const store = yield* replacedNativePart(home);
        const { origin } = yield* signInHost;
        const run = (command: string) =>
          spawner.string(
            ChildProcess.make(executable, [command, "--host", origin], {
              env: { HOME: home, PATH: "/usr/bin:/bin", SSH_TTY: "none", ...store.env },
              extendEnv: false,
              stdin: "ignore",
            }),
          );
        const inStore = store.entry("Executor Tools", origin);
        const files = Effect.gen(function* () {
          const state = join(home, ".local/state/executor");
          const names = yield* fs.readDirectory(state, { recursive: true });
          const read = yield* Effect.forEach(names, (name) =>
            fs.readFileString(join(state, name)).pipe(Effect.orElseSucceed(() => "")),
          );
          return read.filter((text) => text.includes("access-token"));
        });
        yield* run("login");
        expect(yield* inStore).toContain("access-token");
        expect(yield* files).toEqual([]);
        expect(yield* run("whoami")).toContain("stand-in");
        yield* run("logout");
        expect(yield* inStore).toBeUndefined();
      }).pipe(Effect.scoped, TestClock.withLive, Effect.provide(NodeServices.layer)),
    { runs: 1, setup: built },
  ),
  "pages-load-after-the-install-moves": property(
    {},
    (_, { setup: { install } }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "executor-moved-" });
        const copy = join(home, "install");
        cpSync(install, copy, { recursive: true, verbatimSymlinks: true });
        const password = "a-password-chosen-by-the-starting-process";
        const { output } = yield* startServer(
          join(copy, "executor"),
          home,
          { EXECUTOR_KEY_STORAGE: "file", EXECUTOR_SERVICE_PASSWORD: password },
          '{"url":',
          "stdio",
        );
        const [, origin = ""] = /\{"url":"([^"]+)"/u.exec(output) ?? [];
        const page = yield* Effect.promise(() =>
          signedInPage(origin, password, () => renameSync(copy, join(home, "moved"))),
        );
        expect(page).toContain("Your installed apps and their linked accounts.");
      }).pipe(Effect.scoped, TestClock.withLive, Effect.provide(NodeServices.layer)),
    { runs: 1, setup: built },
  ),
  "own-addresses-are-reached-directly": property(
    {},
    (_, { setup: { executable } }) =>
      Effect.forEach(
        proxySettings,
        (settings) =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
            const home = yield* fs.makeTempDirectoryScoped({ prefix: "executor-proxy-" });
            const store = yield* replacedNativePart(home);
            const { origin } = yield* signInHost;
            const { address, asked } = yield* proxyRefusingAll;
            const run = (command: string, host: string) =>
              spawner.string(
                ChildProcess.make(executable, [command, "--host", host], {
                  env: {
                    HOME: home,
                    PATH: "/usr/bin:/bin",
                    SSH_TTY: "none",
                    EXECUTOR_NO_UPDATE_CHECK: "1",
                    ...store.env,
                    ...settings(address),
                  },
                  extendEnv: false,
                  stdin: "ignore",
                }),
              );
            for (const host of [origin, origin.replace("127.0.0.1", "localhost")]) {
              yield* run("login", host);
              expect(yield* run("whoami", host)).toContain("stand-in");
            }
            if ("NO_PROXY" in settings(address)) yield* run("login", "https://127.0.0.2:9");
            expect([...asked]).toEqual([]);
            yield* run("login", "https://executor.example");
            expect([...asked]).toEqual(["executor.example:443"]);
          }).pipe(Effect.scoped),
        { concurrency: "unbounded", discard: true },
      ).pipe(TestClock.withLive, Effect.provide(NodeServices.layer)),
    { runs: 1, setup: built },
  ),
});
