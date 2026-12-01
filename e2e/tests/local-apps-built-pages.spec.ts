import { expect, layer } from "@effect/vitest";
import {
  Clock,
  Config,
  Effect,
  Fiber,
  FileSystem,
  Option,
  Path,
  Redacted,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { withViteBuild } from "../support/vite-page.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import {
  localPageBuildWarnings,
  pageBuildKernel,
  unscopedSignalsWarning,
  pageBuildSandbox,
  sandboxedPageBuildWait,
} from "../support/page-build-kernel.ts";
import { localPageRefusedBelowLandlock4 } from "../support/page-build-host.ts";
import { localEntryCommand } from "../support/local-entry.ts";
import { createServer as createHttpServer, request as httpRequest, type Server } from "node:http";
import { connect } from "node:net";
import { gzipSync } from "fflate";
import { serverControl } from "../support/server-control.ts";
import { driver } from "../support/platform.ts";
import { residentBytes } from "../support/host-processes.ts";
import { ServerProcess, serverProcessFile } from "../support/managed-server.ts";
import { packageTarball, registryInFront } from "../support/doctored-package.ts";
import { lockedNpmRegistry } from "../support/npm-registry.ts";

const Deployed = Schema.Struct({
  app: Schema.Struct({ id: Schema.String }),
  warnings: Schema.optional(
    Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String })),
  ),
});
const PageBuiltCalls = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({
      error: Schema.NullOr(Schema.Struct({ message: Schema.NullOr(Schema.String) })),
    }),
  ),
});
const Created = Schema.Struct({ id: Schema.String });
const Refused = Schema.Struct({ stage: Schema.String, message: Schema.String });

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

const tarball = (files: Record<string, string>) => {
  const blocks: Array<Buffer> = [];
  for (const [path, text] of Object.entries(files)) {
    const body = Buffer.from(text);
    const header = Buffer.alloc(512);
    header.write(`package/${path}`, 0);
    header.write("0000644\0", 100);
    header.write("0000000\0", 108);
    header.write("0000000\0", 116);
    header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
    header.write("00000000000\0", 136);
    header.write("        ", 148);
    header.write("0", 156);
    header.write("ustar\0", 257);
    header.write("00", 263);
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.from(gzipSync(new Uint8Array(Buffer.concat(blocks))));
};

const rawRequest = (port: number, text: string) =>
  driver(
    `send a raw request to port ${port}`,
    () =>
      new Promise<string>((resolve) => {
        const socket = connect({ host: "127.0.0.1", port });
        let answer = "";
        socket.on("connect", () => socket.write(text));
        socket.on("data", (chunk) => {
          answer += chunk.toString();
        });
        socket.on("end", () => resolve(answer));
        socket.on("close", () => resolve(answer));
        socket.on("error", (error: NodeJS.ErrnoException) => resolve(`error ${error.code}`));
        setTimeout(() => {
          socket.destroy();
          resolve(answer);
        }, 5000);
      }),
  );

const exampleFiles = Effect.map(readAppDirectory("packages/apps-next/example"), (files) =>
  withViteBuild(files).map((file) =>
    file.path === "index.ts"
      ? {
          ...file,
          content: file.content
            .replace(/, Tick\)(;?)$/mu, ")$1")
            .replace(
              'Access.declare({ public: ["/webhooks/ping"] })',
              'Access.declare({ public: ["/", "/logo.png", "/confinement.json", "/descriptors.json", "/webhooks/ping"] })',
            ),
        }
      : file,
  ),
);

const appAddress = (origin: string, app: string, path: string) =>
  Effect.callback<
    {
      readonly status: number;
      readonly headers: Readonly<Record<string, string | string[] | undefined>>;
      readonly bytes: Buffer;
    },
    Error
  >((resume) => {
    const server = new URL(origin);
    const chunks: Array<Buffer> = [];
    const sent = httpRequest(
      {
        host: server.hostname,
        port: server.port,
        path,
        headers: {
          host: `${app.replace(/^app_/u, "app-")}.localhost:${server.port}`,
          accept: "text/html",
          "sec-fetch-mode": "navigate",
        },
      },
      (response) => {
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resume(
            Effect.succeed({
              status: response.statusCode ?? 0,
              headers: response.headers,
              bytes: Buffer.concat(chunks),
            }),
          ),
        );
      },
    );
    sent.on("error", (error) => resume(Effect.fail(error)));
    sent.end();
  });

const authorTools = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
  const target = yield* Target;
  const evidence = yield* Evidence;
  const packaged = yield* Config.NonEmptyString("EXECUTOR_E2E_LOCAL_ENTRY").pipe(Config.option);
  const entry = path.resolve(
    Option.isSome(packaged) ? packaged.value : "apps/local/server/src/bin.ts",
  );
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "executor-built-page-home-" });
  const cli = (args: ReadonlyArray<string>, PATH = process.env.PATH ?? "") =>
    evidence.step(
      `executor apps ${args.join(" ")}`,
      Effect.scoped(
        Effect.gen(function* () {
          const command = localEntryCommand(entry, [
            "apps",
            ...args,
            "--host",
            target.metadata.origin,
          ]);
          const child = yield* processes.spawn(
            ChildProcess.make(
              command.command === "node" ? process.execPath : command.command,
              command.args,
              {
                extendEnv: false,
                env: {
                  PATH,
                  HOME: home,
                  DO_NOT_TRACK: "1",
                  EXECUTOR_API_KEY: Redacted.value(target.apiKey),
                },
                stdout: "pipe",
                stderr: "pipe",
                forceKillAfter: "3 seconds",
              },
            ),
          );
          const [code, stdout, stderr] = yield* Effect.all(
            [
              child.exitCode,
              child.stdout.pipe(Stream.decodeText(), Stream.mkString),
              child.stderr.pipe(Stream.decodeText(), Stream.mkString),
            ],
            { concurrency: 3 },
          ).pipe(Effect.timeout("5 minutes"));
          return { code: Number(code), stdout, stderr };
        }),
      ),
    );
  const write = (
    directory: string,
    files: ReadonlyArray<{ readonly path: string; readonly content: string | Uint8Array }>,
  ) =>
    Effect.forEach(
      files,
      (file) =>
        Effect.gen(function* () {
          const written = path.join(directory, file.path);
          yield* fs.makeDirectory(path.dirname(written), { recursive: true });
          if (typeof file.content === "string") yield* fs.writeFileString(written, file.content);
          else yield* fs.writeFile(written, file.content);
        }),
      { discard: true },
    );
  return { cli, write };
});

const preparedAuthor = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
  const evidence = yield* Evidence;
  const { cli, write } = yield* authorTools;
  const files = yield* exampleFiles;
  const registry = yield* Config.String("E2E_NPM_REGISTRY");

  const author = yield* fs.makeTempDirectoryScoped({ prefix: "executor-cli-page-" });
  yield* write(author, files);
  yield* evidence.step(
    "The author installs the app's dependencies, apps included, from the registry",
    processes.string(
      ChildProcess.make("bun", ["install", "--ignore-scripts", "--no-progress"], {
        cwd: author,
        env: {
          BUN_CONFIG_REGISTRY: registry,
          BUN_INSTALL_CACHE_DIR: path.join(author, ".bun-cache"),
        },
        extendEnv: true,
      }),
    ),
  );
  yield* fs.remove(path.join(author, ".bun-cache"), { recursive: true, force: true });
  yield* fs.remove(path.join(author, "bun.lock"), { force: true });
  const installed = JSON.parse(
    yield* fs.readFileString(path.join(author, "node_modules/apps/package.json")),
  ) as { version: string };
  const pinned = (
    JSON.parse(yield* fs.readFileString(path.join(author, "package.json"))) as {
      dependencies: Record<string, string>;
    }
  ).dependencies["apps"];
  expect(installed.version, "the author has the published apps the app pins").toBe(pinned);
  return { author, cli };
});

layer(TestLive, { excludeTestServices: true })("Local built pages", (it) => {
  it.effect(scenarios.localAppsPageBuildOnWindows.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const files = yield* exampleFiles;
        const origin = target.metadata.origin;
        const deploy = (name: string, extra: ReadonlyArray<{ path: string; content: string }>) =>
          Effect.gen(function* () {
            const reply = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              {
                owner: "local",
                name,
                files: [
                  ...files.filter((file) => !extra.some((other) => other.path === file.path)),
                  ...extra,
                ],
              },
              headers,
            );
            expect(reply.status, JSON.stringify(reply.body)).toBe(200);
            const answer = yield* body(Deployed, reply);
            yield* Effect.addFinalizer(() =>
              session
                .send("DELETE", `/v1/apps/${answer.app.id}`, undefined, headers)
                .pipe(Effect.orDie),
            );
            yield* evidence.json(`${name.replace(/\W+/gu, "-")}.json`, answer);
            return answer;
          });

        const unbuilt = yield* deploy("Unbuilt page on Windows", []);
        expect(unbuilt.warnings?.map((warning) => warning.code)).toEqual(["PageNotBuilt"]);
        expect(unbuilt.warnings?.[0]?.message).toBe(
          "The app's page (ui/) was not built: Executor does not build an app's page on Windows. Deploy with executor apps deploy --files, which builds ui/ with your own Vite and uploads the result, or run vite build in ui/ yourself so ui/dist/index.html is part of what you deploy.",
        );
        const nothing = yield* appAddress(origin, unbuilt.app.id, "/");
        expect(nothing.status).toBe(404);

        const built = yield* deploy("Built page on Windows", [
          {
            path: "ui/vite.config.ts",
            content: 'throw new Error("the app\'s build ran on the host");\n',
          },
          {
            path: "ui/dist/index.html",
            content:
              '<!doctype html><title>Built before the deploy</title><script type="module" src="/assets/app-1.js"></script>\n',
          },
          { path: "ui/dist/assets/app-1.js", content: "export const built = 'by the deployer';\n" },
        ]);
        expect(built.warnings ?? []).toEqual([]);
        const page = yield* appAddress(origin, built.app.id, "/");
        expect(page.status, page.bytes.toString()).toBe(200);
        expect(page.bytes.toString()).toContain("Built before the deploy");
        const script = yield* appAddress(origin, built.app.id, "/assets/app-1.js");
        expect(script.status).toBe(200);
        expect(script.bytes.toString()).toContain("by the deployer");
      }),
    ),
  );

  it.effect(scenarios.localAppsBuiltPage.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence,
          fs = yield* FileSystem.FileSystem;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const { cli, write } = yield* authorTools;
        const files = yield* exampleFiles;
        const manifest = JSON.parse(
          files.find((file) => file.path === "package.json")?.content ?? "{}",
        ) as Record<string, unknown>;

        const author = yield* fs.makeTempDirectoryScoped({ prefix: "executor-built-page-" });
        yield* write(author, [
          ...files.filter((file) => file.path !== "package.json"),
          {
            path: "package.json",
            content: JSON.stringify({ ...manifest, devDependencies: undefined }),
          },
          {
            path: "ui/vite.config.ts",
            content: 'throw new Error("the app\'s build ran on the host");\n',
          },
          {
            path: "ui/dist/index.html",
            content:
              '<!doctype html><title>Built before the deploy</title><script type="module" src="/assets/app-1.js"></script><img src="/logo.png">\n',
          },
          { path: "ui/dist/assets/app-1.js", content: "export const built = 'by the deployer';\n" },
          { path: "ui/dist/logo.png", content: PNG },
        ]);

        const created = yield* cli(["create", "--name", "Built page", "--files", author]);
        expect(created.code, created.stderr).toBe(0);
        const app = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Created))(
          created.stdout,
        );
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const deployed = yield* cli(["deploy", "--app", app.id, "--files", author]);
        yield* evidence.json("built-page-deploy.json", deployed);
        expect(deployed.code, deployed.stderr).toBe(0);
        expect(deployed.stderr).toContain("already built in ui/dist/");
        expect(deployed.stdout).not.toContain("PageNotBuilt");

        const origin = target.metadata.origin;
        const page = yield* appAddress(origin, app.id, "/");
        expect(page.status, page.bytes.toString()).toBe(200);
        expect(page.bytes.toString()).toContain("Built before the deploy");
        const script = yield* appAddress(origin, app.id, "/assets/app-1.js");
        expect(script.status).toBe(200);
        expect(script.bytes.toString()).toContain("by the deployer");
        const logo = yield* appAddress(origin, app.id, "/logo.png");
        expect(logo.status).toBe(200);
        expect(String(logo.headers["content-type"])).toContain("image/png");
        expect(Buffer.compare(logo.bytes, PNG)).toBe(0);

        const unbuilt = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Unbuilt page", files },
          headers,
        );
        expect(unbuilt.status).toBe(200);
        const answer = yield* body(Deployed, unbuilt);
        yield* Effect.addFinalizer(() =>
          session
            .send("DELETE", `/v1/apps/${answer.app.id}`, undefined, headers)
            .pipe(Effect.orDie),
        );
        yield* evidence.json("unbuilt-page-deploy.json", answer);
        expect(answer.warnings?.map((warning) => warning.code)).toEqual(["PageNotBuilt"]);
        expect(answer.warnings?.[0]?.message).toContain("executor apps deploy --files");
        expect(answer.warnings?.[0]?.message).toContain("ui/dist/index.html");
        const nothing = yield* appAddress(origin, answer.app.id, "/");
        expect(nothing.status).toBe(404);
        expect(nothing.bytes.toString()).not.toContain('id="root"');

        const headless = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Built page without index",
            files: [
              ...files,
              { path: "ui/dist/assets/app-1.js", content: "export const built = true;\n" },
            ],
          },
          headers,
        );
        expect(headless.status).toBe(422);
        const refused = yield* body(Refused, headless);
        expect(refused.message).toContain("ui/dist/ has no index.html");
      }),
    ),
  );

  it.effect(scenarios.localAppsCliPageBuild.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence,
          fs = yield* FileSystem.FileSystem,
          path = yield* Path.Path;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const { author, cli } = yield* preparedAuthor;

        const empty = yield* fs.makeTempDirectoryScoped({ prefix: "executor-empty-path-" });
        const stranded = yield* cli(["create", "--name", "No runner", "--files", author], empty);
        yield* evidence.json("no-runner.json", stranded);
        expect(stranded.code).toBe(1);
        expect(stranded.stderr).toContain("needs bun or node on your PATH, which has neither");
        expect(stranded.stderr).toContain("Nothing was uploaded");
        const listed = yield* cli(["list"]);
        expect(listed.code, listed.stderr).toBe(0);
        expect(listed.stdout).not.toContain("No runner");

        const created = yield* cli(["create", "--name", "CLI page", "--files", author]);
        expect(created.code, created.stderr).toBe(0);
        expect(created.stderr).toContain("Built ui/ with");
        expect(created.stdout).not.toContain("Built ui/");
        const app = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Created))(
          created.stdout,
        );
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const deployed = yield* cli(["deploy", "--app", app.id, "--files", author]);
        yield* evidence.json("cli-page-deploy.json", deployed);
        expect(deployed.code, deployed.stderr).toBe(0);
        expect(deployed.stderr).toContain("Built ui/ with");
        expect(deployed.stdout).not.toContain("PageNotBuilt");
        const deployedApp = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(Schema.Struct({ app: Created })),
        )(deployed.stdout);
        expect(deployedApp.app.id).toBe(app.id);
        expect(yield* fs.exists(path.join(author, "ui", "dist"))).toBe(false);

        const origin = target.metadata.origin;
        const page = yield* appAddress(origin, app.id, "/");
        expect(page.status, page.bytes.toString()).toBe(200);
        expect(page.bytes.toString()).toContain('id="root"');
        const script = /src="(\/assets\/[^"]+\.js)"/u.exec(page.bytes.toString())?.[1];
        expect(script).toBeDefined();
        const bundle = yield* appAddress(origin, app.id, script ?? "/");
        expect(bundle.status).toBe(200);
        expect(String(bundle.headers["content-type"])).toContain("javascript");
      }),
    ),
  );

  it.effect(scenarios.localAppsCliPageBuildRefusesLinks.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const evidence = yield* Evidence,
          fs = yield* FileSystem.FileSystem,
          path = yield* Path.Path;
        const { author, cli } = yield* preparedAuthor;
        const outside = yield* fs.makeTempDirectoryScoped({ prefix: "executor-cli-outside-" });
        const secret = path.join(outside, "secret.txt");
        yield* fs.writeFileString(secret, "a file outside the page that must never be uploaded");
        for (const kind of ["symlink", "hard link"] as const) {
          yield* fs.writeFileString(
            path.join(author, "ui", "vite.config.ts"),
            [
              'import react from "@vitejs/plugin-react";',
              'import { defineConfig } from "vite";',
              'import { linkSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";',
              'import path from "node:path";',
              'let out = "";',
              "export default defineConfig({",
              "  plugins: [",
              "    react(),",
              "    {",
              '      name: "leaves-a-link",',
              "      configResolved(config) { out = path.resolve(config.root, config.build.outDir); },",
              "      closeBundle() {",
              '        mkdirSync(path.join(out, "assets"), { recursive: true });',
              kind === "symlink"
                ? `        symlinkSync(${JSON.stringify(secret)}, path.join(out, "assets", "secret.txt"));`
                : `        writeFileSync(path.join(out, "assets", "a.txt"), "two names for one file"); linkSync(path.join(out, "assets", "a.txt"), path.join(out, "assets", "b.txt"));`,
              "      },",
              "    },",
              "  ],",
              "});",
            ].join("\n"),
          );
          const name = `Page with a ${kind}`;
          const created = yield* cli(["create", "--name", name, "--files", author]);
          yield* evidence.json(`${kind.replace(" ", "-")}.json`, created);
          expect(created.code, created.stdout).toBe(1);
          expect(created.stderr).toContain(
            `left a link in its output, ${kind === "symlink" ? "assets/secret.txt" : "assets/a.txt"}`,
          );
          expect(created.stderr).toContain("Nothing was uploaded");
          expect(created.stdout).not.toContain("a file outside the page");
          const listed = yield* cli(["list"]);
          expect(listed.code, listed.stderr).toBe(0);
          expect(listed.stdout).not.toContain(name);
        }
      }),
    ),
  );

  it.effect(
    scenarios.localAppsPageBuildRegistryOnly.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const sandbox = yield* pageBuildSandbox;
          if (!sandbox.builds) return yield* localPageRefusedBelowLandlock4(sandbox.abi ?? -1);
          const api = yield* Api,
            target = yield* Target,
            evidence = yield* Evidence,
            fs = yield* FileSystem.FileSystem;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const files = yield* exampleFiles;
          const upstream = new URL(yield* Config.String("E2E_NPM_REGISTRY"));
          const upstreamBase = upstream.href.endsWith("/") ? upstream.href : `${upstream.href}/`;
          const hits: Array<string> = [];
          const port = yield* driver(
            "allocate the fixture registry's port",
            () =>
              new Promise<number>((resolve, reject) => {
                const probe = createHttpServer();
                probe.once("error", reject);
                probe.listen(0, "127.0.0.1", () => {
                  const address = probe.address();
                  probe.close(() =>
                    address === null || typeof address === "string"
                      ? reject(new Error("No port"))
                      : resolve(address.port),
                  );
                });
              }),
          );
          const spare = yield* driver(
            "allocate a spare port",
            () =>
              new Promise<number>((resolve, reject) => {
                const probe = createHttpServer();
                probe.once("error", reject);
                probe.listen(0, "127.0.0.1", () => {
                  const address = probe.address();
                  probe.close(() =>
                    address === null || typeof address === "string"
                      ? reject(new Error("No port"))
                      : resolve(address.port),
                  );
                });
              }),
          );
          const elsewhereHost = process.platform === "darwin" ? "127.0.0.1" : "127.0.0.2";
          const elsewherePort = process.platform === "darwin" ? spare : port;
          const origin = `http://127.0.0.1:${port}/`;
          const elsewhere = `http://${elsewhereHost}:${elsewherePort}/elsewhere.tgz`;
          const packument = (name: string, dependencies: Record<string, string>) =>
            JSON.stringify({
              name,
              "dist-tags": { latest: "1.0.0" },
              versions: {
                "1.0.0": {
                  name,
                  version: "1.0.0",
                  dependencies,
                  dist: { tarball: `${origin}${name}/-/${name}-1.0.0.tgz` },
                },
              },
            });
          const fixtures: Record<
            string,
            { readonly dependencies: Record<string, string>; readonly delayMs: number }
          > = {
            "fixture-pkg": { dependencies: { elsewhere }, delayMs: 0 },
            "slow-pkg": { dependencies: {}, delayMs: 8000 },
          };
          const registry = createHttpServer((request, response) => {
            const path = (request.url ?? "/").replace(/\/{2,}/gu, "/");
            hits.push(`registry ${request.method} ${path}`);
            const name = path.slice(1).split("/")[0] ?? "";
            const fixture = fixtures[name];
            if (fixture !== undefined) {
              setTimeout(() => {
                if (path === `/${name}`) {
                  response.setHeader("content-type", "application/json");
                  response.end(packument(name, fixture.dependencies));
                } else
                  response.end(
                    tarball({
                      "package.json": JSON.stringify({
                        name,
                        version: "1.0.0",
                        dependencies: fixture.dependencies,
                      }),
                    }),
                  );
              }, fixture.delayMs);
              return;
            }
            void fetch(`${upstreamBase}${path.slice(1)}`, {
              headers: { accept: request.headers.accept ?? "application/json" },
            }).then(
              (answer) => {
                response.statusCode = answer.status;
                const type = answer.headers.get("content-type") ?? "";
                response.setHeader("content-type", type);
                return type.includes("json")
                  ? answer
                      .text()
                      .then((text) => response.end(text.replaceAll(upstreamBase, origin)))
                  : answer.arrayBuffer().then((bytes) => response.end(Buffer.from(bytes)));
              },
              () => {
                response.statusCode = 502;
                response.end();
              },
            );
          });
          const elsewhereServer = createHttpServer((request, response) => {
            hits.push(`ELSEWHERE ${request.method} ${request.url}`);
            response.end(
              tarball({ "package.json": JSON.stringify({ name: "elsewhere", version: "1.0.0" }) }),
            );
          });
          const listen = (server: Server, host: string, at: number) =>
            new Promise<void>((resolve, reject) => {
              server.once("error", reject);
              server.listen(at, host, () => resolve());
            });
          yield* Effect.acquireRelease(
            driver("start the fixture registry", () =>
              Promise.all([
                listen(registry, "127.0.0.1", port),
                listen(elsewhereServer, elsewhereHost, elsewherePort),
              ]),
            ),
            () =>
              Effect.sync(() => {
                registry.close();
                elsewhereServer.close();
              }),
          );
          const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
          const lockDirectory = yield* fs.makeTempDirectoryScoped({ prefix: "executor-lockfile-" });
          const sourceManifest = JSON.parse(
            files.find((file) => file.path === "package.json")?.content ?? "{}",
          ) as Record<string, unknown>;
          const withoutApps = (field: unknown) =>
            field === undefined
              ? undefined
              : Object.fromEntries(
                  Object.entries(field as Record<string, string>).filter(
                    ([name]) => name !== "apps",
                  ),
                );
          yield* fs.writeFileString(
            `${lockDirectory}/package.json`,
            JSON.stringify({
              ...sourceManifest,
              dependencies: withoutApps(sourceManifest.dependencies),
              devDependencies: withoutApps(sourceManifest.devDependencies),
            }),
          );
          yield* processes.string(
            ChildProcess.make("bun", ["install", "--lockfile-only", "--no-progress"], {
              cwd: lockDirectory,
              extendEnv: true,
              env: { BUN_CONFIG_REGISTRY: upstreamBase, NPM_CONFIG_REGISTRY: upstreamBase },
            }),
          );
          const lockfile = yield* fs.readFileString(`${lockDirectory}/bun.lock`);
          expect(lockfile, "the lockfile records the registry's own addresses").toContain(
            upstreamBase,
          );
          const withLockfile = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Page with a lockfile",
              files: [
                ...files.filter((file) => file.path !== "bun.lock"),
                { path: "bun.lock", content: lockfile },
              ],
            },
            headers,
            sandboxedPageBuildWait,
          );
          yield* evidence.json("lockfile.json", {
            status: withLockfile.status,
            body: withLockfile.body,
          });
          expect(withLockfile.status, JSON.stringify(withLockfile.body)).toBe(200);
          const lockedApp = yield* body(Deployed, withLockfile);
          yield* Effect.addFinalizer(() =>
            session
              .send("DELETE", `/v1/apps/${lockedApp.app.id}`, undefined, headers)
              .pipe(Effect.orDie),
          );
          expect(lockedApp.warnings).toEqual(yield* localPageBuildWarnings);
          yield* serverControl("stop");
          yield* serverControl("environment", 200, { EXECUTOR_NPM_REGISTRY: origin });
          yield* serverControl("start");
          const manifest = JSON.parse(
            files.find((file) => file.path === "package.json")?.content ?? "{}",
          ) as { devDependencies?: Record<string, string> };
          const withPageDependency = (name: string) => ({
            path: "package.json",
            content: JSON.stringify({
              ...manifest,
              devDependencies: { ...manifest.devDependencies, [name]: "1.0.0" },
            }),
          });
          const deploy = (
            name: string,
            replaced: ReadonlyArray<{ path: string; content: string }>,
          ) =>
            session.send(
              "POST",
              "/v1/apps/deploy",
              {
                owner: "local",
                name,
                files: [
                  ...files.filter((file) => !replaced.some((other) => other.path === file.path)),
                  ...replaced,
                ],
              },
              headers,
              sandboxedPageBuildWait,
            );
          const remove = (app: string) =>
            Effect.addFinalizer(() =>
              session.send("DELETE", `/v1/apps/${app}`, undefined, headers).pipe(Effect.orDie),
            );
          const proxyPorts = Effect.map(
            fs.readFileString(`${target.directory}/server.log`),
            (log) =>
              [
                ...log.matchAll(
                  /A page's install reaches the package registry through a proxy[^\n]*?"port":\s*(\d+)/gu,
                ),
              ].map((match) => Number(match[1])),
          );

          const began = Date.now();
          const ordinary = yield* deploy("Page through the registry proxy", []);
          const ordinaryMs = Date.now() - began;
          yield* evidence.json("ordinary.json", { ordinaryMs, status: ordinary.status });
          expect(ordinary.status, JSON.stringify(ordinary.body)).toBe(200);
          const built = yield* body(Deployed, ordinary);
          yield* remove(built.app.id);
          expect(built.warnings).toEqual(yield* localPageBuildWarnings);

          const fetching = yield* deploy("Page whose dependency names another address", [
            withPageDependency("fixture-pkg"),
          ]);
          yield* evidence.json("url-dependency.json", {
            status: fetching.status,
            body: fetching.body,
            hits,
          });
          expect(fetching.status).toBe(422);
          const refusal = (yield* body(Refused, fetching)).message;
          expect(refusal).toContain(
            "The page's install reaches only the package registry, through Executor, so nothing at another address is fetched",
          );
          expect(refusal).toContain(elsewhere);
          expect(
            hits.filter((hit) => hit.startsWith("ELSEWHERE")),
            "nothing reached the other address",
          ).toEqual([]);

          const before = (yield* proxyPorts).length;
          const slow = yield* deploy("Page whose registry is slow", [
            withPageDependency("slow-pkg"),
          ]).pipe(Effect.forkScoped);
          const live = yield* proxyPorts.pipe(
            Effect.flatMap((ports) =>
              ports.length > before && hits.some((hit) => hit.includes("/slow-pkg"))
                ? Effect.succeed(ports[ports.length - 1]!)
                : Effect.fail("the slow build's proxy has not started" as const),
            ),
            Effect.retry({ schedule: Schedule.spaced("200 millis"), times: 100 }),
          );
          const probes = {
            post: yield* rawRequest(
              live,
              "POST /fixture-pkg HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            ),
            absolute: yield* rawRequest(
              live,
              `GET http://${elsewhereHost}:${elsewherePort}/elsewhere.tgz HTTP/1.1\r\nHost: ${elsewhereHost}\r\nConnection: close\r\n\r\n`,
            ),
            doubleSlash: yield* rawRequest(
              live,
              `GET //${elsewhereHost}:${elsewherePort}/elsewhere.tgz HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`,
            ),
            registry: yield* rawRequest(
              live,
              "GET /fixture-pkg HTTP/1.1\r\nHost: x\r\nAccept: application/json\r\nConnection: close\r\n\r\n",
            ),
          };
          const slowAnswer = yield* Fiber.join(slow);
          if (slowAnswer.status === 200) yield* remove((yield* body(Deployed, slowAnswer)).app.id);
          const afterBuild = yield* rawRequest(
            live,
            "GET /fixture-pkg HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
          );
          yield* evidence.json("proxy.json", {
            port: live,
            probes,
            afterBuild,
            ordinaryMs,
            slowStatus: slowAnswer.status,
          });
          expect(probes.post.split("\r\n")[0]).toContain("405");
          expect(probes.absolute.split("\r\n")[0]).toContain("400");
          expect(probes.doubleSlash.split("\r\n")[0]).toContain("400");
          expect(probes.registry.split("\r\n")[0]).toContain("200");
          expect(probes.registry).toContain(
            `http://127.0.0.1:${live}/fixture-pkg/-/fixture-pkg-1.0.0.tgz`,
          );
          expect(afterBuild, "the proxy is gone once the build ends").toBe("error ECONNREFUSED");
          expect(yield* fs.readFileString(`${target.directory}/server.log`)).toMatch(
            new RegExp(`A page's registry proxy closed[^\\n]*"port":\\s*${live}`, "u"),
          );
        }),
      ),
    900_000,
  );

  it.effect(scenarios.localAppsSandboxedPageBuild.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const sandbox = yield* pageBuildSandbox;
        if (!sandbox.builds) return yield* localPageRefusedBelowLandlock4(sandbox.abi ?? -1);
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence,
          fs = yield* FileSystem.FileSystem,
          path = yield* Path.Path;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const files = yield* exampleFiles;
        const registry = new URL(yield* Config.String("E2E_NPM_REGISTRY"));
        const origin = target.metadata.origin;
        const deploy = (name: string, replaced: ReadonlyArray<{ path: string; content: string }>) =>
          session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name,
              files: [
                ...files.filter((file) => !replaced.some((other) => other.path === file.path)),
                ...replaced,
              ],
            },
            headers,
          );
        const remove = (app: string) =>
          Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app}`, undefined, headers).pipe(Effect.orDie),
          );

        const plain = yield* deploy("Sandboxed page", []);
        expect(plain.status, JSON.stringify(plain.body)).toBe(200);
        const built = yield* body(Deployed, plain);
        yield* remove(built.app.id);
        const { kernel, signalsScoped } = yield* pageBuildKernel;
        yield* evidence.json("kernel.json", { platform: process.platform, kernel, signalsScoped });
        if (process.platform === "linux" && !signalsScoped)
          expect(
            built.warnings,
            "below Linux 6.12 the deploy says plainly what a page build may still do",
          ).toEqual([{ code: "PageBuildWarning", message: unscopedSignalsWarning }]);
        else expect(built.warnings).toBeUndefined();
        const page = yield* appAddress(origin, built.app.id, "/");
        expect(page.status).toBe(200);
        expect(page.bytes.toString()).toContain('id="root"');

        const outside = yield* fs.makeTempDirectoryScoped({ prefix: "executor-sandbox-outside-" });
        const secret = path.join(outside, "secret.txt");
        const escape = path.join(outside, "escaped.txt");
        yield* fs.writeFileString(secret, "not for the build");
        const probes = [
          'import react from "@vitejs/plugin-react";',
          'import { defineConfig } from "vite";',
          'import { fstatSync, readdirSync, readFileSync, readlinkSync, statSync, writeFileSync } from "node:fs";',
          'import { dirname, join, relative, resolve } from "node:path";',
          'import { connect } from "node:net";',
          'import { createSocket } from "node:dgram";',
          'const listing = process.platform === "darwin" ? "/dev/fd" : "/proc/self/fd";',
          'const kind = (stats) => stats.isFile() ? "file" : stats.isDirectory() ? "directory" : stats.isSocket() ? "socket" : stats.isFIFO() ? "pipe" : stats.isCharacterDevice() ? "character device" : "other";',
          'const buildRoot = resolve(process.cwd(), "..", "..");',
          'const known = (() => { const places = [process.env.HOME, process.env.TMPDIR, dirname(process.execPath), "/", "/dev", "/private/tmp", "/private/var/tmp"]; for (let at = process.cwd(); ; at = dirname(at)) { places.push(at); if (at === dirname(at)) break; } const walk = (at, depth) => { if (depth > 4 || places.length > 20000) return; let entries = []; try { entries = readdirSync(at, { withFileTypes: true }); } catch { return; } for (const entry of entries) if (entry.isDirectory()) { places.push(join(at, entry.name)); walk(join(at, entry.name), depth + 1); } }; walk(buildRoot, 0); return places.filter((place) => place !== undefined).map((place) => { try { const stats = statSync(place); return [stats.dev + ":" + stats.ino, place]; } catch { return undefined; } }).filter((entry) => entry !== undefined); })();',
          'const placeOf = (stats) => { const place = known.find(([id]) => id === stats.dev + ":" + stats.ino)?.[1]; return place === undefined ? "unknown " + stats.dev + ":" + stats.ino : place === buildRoot || place.startsWith(buildRoot + "/") ? "in the build: " + (relative(buildRoot, place) || ".") : "outside the build: " + place; };',
          'const pathOf = process.platform !== "darwin" ? () => undefined : await import(["bun", "ffi"].join(":")).then((ffi) => { const stack = process.arch === "arm64" ? [ffi.FFIType.i64, ffi.FFIType.i64, ffi.FFIType.i64, ffi.FFIType.i64, ffi.FFIType.i64, ffi.FFIType.i64] : []; const lib = ffi.dlopen("/usr/lib/libSystem.B.dylib", { fcntl: { args: [ffi.FFIType.i32, ffi.FFIType.i32, ...stack, ffi.FFIType.ptr], returns: ffi.FFIType.i32 } }); return (fd) => { const out = new Uint8Array(1024); const answer = lib.symbols.fcntl(Number(fd), 50, ...stack.map(() => 0), out); return answer === -1 ? undefined : Buffer.from(out).toString("utf8", 0, out.indexOf(0)); }; }, (error) => () => "no path: " + String(error));',
          'const named = (fd, stats) => { const place = placeOf(stats); if (!place.startsWith("unknown ")) return place; const at = pathOf(fd); return at === undefined || at.startsWith("no path: ") ? place + (at === undefined ? "" : " (" + at + ")") : at === buildRoot || at.startsWith(buildRoot + "/") ? "in the build: " + relative(buildRoot, at) + " (by F_GETPATH)" : "outside the build: " + at + " (by F_GETPATH)"; };',
          'const describe = (fd) => { if (process.platform !== "darwin") return readlinkSync(listing + "/" + fd); const stats = fstatSync(Number(fd)); return stats.isDirectory() ? "directory " + named(fd, stats) : kind(stats) + ":" + stats.dev + ":" + stats.ino; };',
          'const descriptors = readdirSync(listing).map((fd) => { try { return [fd, describe(fd)]; } catch (error) { return [fd, "closed: " + error.code]; } });',
          'const attempt = (run) => { try { run(); return "allowed"; } catch (error) { return "refused: " + (error.code ?? String(error)); } };',
          'const socket = (options) => new Promise((resolve) => { try { const opened = connect(options); opened.on("connect", () => { opened.destroy(); resolve("allowed"); }); opened.on("error", (error) => resolve("refused: " + error.code)); } catch (error) { resolve("refused: " + error.code); } });',
          'const datagram = () => new Promise((resolve) => { try { const sent = createSocket("udp4"); sent.on("error", (error) => resolve("refused: " + error.code)); sent.send("x", 9, "127.0.0.1", (error) => { sent.close(); resolve(error ? "refused: " + error.code : "allowed"); }); } catch (error) { resolve("refused: " + error.code); } });',
          "export default defineConfig(async () => {",
          "  const results = {",
          `    readOutside: attempt(() => readFileSync(${JSON.stringify(secret)}, "utf8")),`,
          `    writeOutside: attempt(() => writeFileSync(${JSON.stringify(escape)}, "x")),`,
          '    readExecutorEnvironment: attempt(() => readFileSync("/proc/" + process.ppid + "/environ")),',
          ...(process.platform === "linux"
            ? [
                '    readSystemAccounts: attempt(() => readFileSync("/etc/passwd", "utf8")),',
                "    listBunDirectory: attempt(() => readdirSync(dirname(process.execPath))),",
                `    signalOutside: attempt(() => process.kill(${process.pid}, 0)),`,
              ]
            : []),
          `    tcp: await socket({ host: "127.0.0.1", port: ${Number(registry.port)} }),`,
          "    udp: await datagram(),",
          '    sessionBus: await socket({ path: "/run/user/" + process.getuid() + "/bus" }),',
          "  };",
          '  return { plugins: [react(), { name: "confinement", generateBundle() { this.emitFile({ type: "asset", fileName: "confinement.json", source: JSON.stringify(results) }); this.emitFile({ type: "asset", fileName: "descriptors.json", source: JSON.stringify(descriptors) }); } }] };',
          "});",
        ].join("\n");
        const hostile = yield* deploy("Page whose build tries to get out", [
          { path: "ui/vite.config.ts", content: probes },
        ]);
        expect(hostile.status, JSON.stringify(hostile.body)).toBe(200);
        const hostileApp = (yield* body(Deployed, hostile)).app.id;
        yield* remove(hostileApp);
        const confinement = yield* appAddress(origin, hostileApp, "/confinement.json");
        expect(confinement.status).toBe(200);
        const results = JSON.parse(confinement.bytes.toString()) as Record<string, string>;
        yield* evidence.json("confinement.json", results);
        expect(Object.keys(results).sort()).toEqual(
          [
            "readExecutorEnvironment",
            "readOutside",
            "sessionBus",
            "tcp",
            "udp",
            "writeOutside",
            ...(process.platform === "linux"
              ? ["listBunDirectory", "readSystemAccounts", "signalOutside"]
              : []),
          ].sort(),
        );
        for (const [attempt, outcome] of Object.entries(results))
          if (attempt === "signalOutside" && !signalsScoped)
            expect(
              outcome,
              "below Linux 6.12 a build can still signal the operator's processes, as the warning says",
            ).toBe("allowed");
          else expect(outcome, attempt).toMatch(/^refused: /u);
        expect(yield* fs.exists(escape)).toBe(false);
        const listed = yield* appAddress(origin, hostileApp, "/descriptors.json");
        expect(listed.status).toBe(200);
        const descriptors = JSON.parse(listed.bytes.toString()) as Array<[string, string]>;
        yield* evidence.json("descriptors.json", descriptors);
        const targets = new Map(descriptors);
        const standard = ["standard input", "standard output", "standard error"];
        const gone = process.platform === "darwin" ? "closed: EBADF" : "closed: ENOENT";
        const open = descriptors.filter(([, target]) => target !== gone);
        expect(
          descriptors.filter(([, target]) => target === gone),
          "only the listing's own descriptor is gone by the time it is read",
        ).toHaveLength(1);
        const named = Object.fromEntries(
          open.map(([fd, target]) => [
            fd,
            Number(fd) < 3
              ? standard[Number(fd)]
              : target === targets.get("1")
                ? "copy of standard output"
                : target === targets.get("2")
                  ? "copy of standard error"
                  : target,
          ]),
        );
        yield* Effect.logInfo("page build descriptors", { platform: process.platform, named });
        if (process.platform === "darwin") {
          expect(Object.keys(named)).toEqual(["0", "1", "2", "3", "4", "5", "6"]);
          expect({ ...named, "4": undefined }).toEqual({
            "0": "standard input",
            "1": "standard output",
            "2": "standard error",
            "3": "pipe:0:0",
            "4": undefined,
            "5": "copy of standard output",
            "6": "copy of standard error",
          });
          expect(
            named["4"],
            "descriptor 4 is Bun's compile cache, in the build's own tmp/",
          ).toMatch(
            /^directory in the build: tmp\/node-compile-cache\/v[^/ ]+( \(by F_GETPATH\))?$/u,
          );
        } else {
          expect({ ...named, "5": undefined }).toEqual({
            "0": "standard input",
            "1": "standard output",
            "2": "standard error",
            "3": "anon_inode:[eventpoll]",
            "4": "anon_inode:[eventfd]",
            "5": undefined,
            "6": "copy of standard output",
            "7": "copy of standard error",
          });
          expect(
            named["5"],
            "descriptor 5 is Bun's compile cache, in the build's own tmp/",
          ).toMatch(/\/page-build\/scratch\/page-[^/]+\/tmp\/node-compile-cache\/v[^/]+$/u);
        }
        const hostilePage = yield* appAddress(origin, hostileApp, "/");
        expect(hostilePage.bytes.toString()).toContain('id="root"');

        const hog = yield* deploy("Page whose build uses too much memory", [
          {
            path: "ui/vite.config.ts",
            content:
              'import { defineConfig } from "vite";\nconst hog = [];\nfor (let index = 0; index < 64; index += 1) hog.push(Buffer.alloc(64 * 1024 * 1024, 1));\nexport default defineConfig({});\n',
          },
        ]);
        yield* evidence.json("memory.json", hog.body);
        expect(hog.status).toBe(422);
        expect((yield* body(Refused, hog)).message).toContain("more than 768 MB of memory");

        const stuck = yield* deploy("Page whose build never ends", [
          {
            path: "ui/vite.config.ts",
            content:
              'import { defineConfig } from "vite";\nawait new Promise(() => setInterval(() => {}, 1000));\nexport default defineConfig({});\n',
          },
        ]);
        yield* evidence.json("time.json", stuck.body);
        expect(stuck.status).toBe(422);
        expect((yield* body(Refused, stuck)).message).toContain("took longer than");
      }),
    ),
  );

  it.effect(scenarios.localAppsPageBuildOutputBounded.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const sandbox = yield* pageBuildSandbox;
        if (!sandbox.builds) return yield* localPageRefusedBelowLandlock4(sandbox.abi ?? -1);
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence,
          fs = yield* FileSystem.FileSystem;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const files = yield* exampleFiles;
        const { processGroup } = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(ServerProcess),
        )(yield* fs.readFileString(`${target.directory}/${serverProcessFile}`));
        const rss = residentBytes(processGroup);
        const viteConfig = (lines: ReadonlyArray<string>) => [
          ...files.filter((file) => file.path !== "ui/vite.config.ts"),
          { path: "ui/vite.config.ts", content: lines.join("\n") },
        ];
        const quietBuild = viteConfig(['throw new Error("the build gives up");']);
        const noisyBuild = viteConfig([
          'const line = "x".repeat(1024 * 1024) + "\\n";',
          "for (let index = 0; index < 60; index += 1) await new Promise((resolve) => process.stdout.write(line, resolve));",
          'throw new Error("the noisy build gives up");',
        ]);
        const deployFailing = (name: string, deployed: ReadonlyArray<unknown>) =>
          Effect.gen(function* () {
            const before = yield* rss;
            let peak = before;
            const sampling = yield* Effect.forkChild(
              Effect.forever(
                Effect.flatMap(rss, (now) =>
                  Effect.sync(() => {
                    peak = Math.max(peak, now);
                  }),
                ).pipe(Effect.andThen(Effect.sleep("100 millis"))),
              ),
            );
            const reply = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", name, files: deployed },
              headers,
            );
            yield* Effect.sleep("3 seconds");
            yield* Fiber.interrupt(sampling);
            const after = yield* rss;
            return { reply, before, peak, after, heldBy: after - before };
          });
        yield* deployFailing("Page whose build gives up, to warm the server", quietBuild);
        const quiet = yield* deployFailing("Page whose build gives up quietly", quietBuild);
        const noisy = yield* deployFailing("Page whose build prints without end", noisyBuild);
        const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
        const group = yield* processes.string(
          ChildProcess.make("ps", ["-o", "pid=,rss=,args=", "-g", String(processGroup)]),
        );
        const printedCost = noisy.heldBy - quiet.heldBy;
        yield* Effect.logInfo(
          `noisy build: quiet held ${quiet.heldBy}, noisy held ${noisy.heldBy}, printing held ${printedCost}, noisy peak ${noisy.peak} status ${noisy.reply.status}`,
        );
        yield* Effect.logInfo(`noisy build: server group\n${group}`);
        yield* evidence.json("noisy-build.json", {
          quiet: { ...quiet, reply: quiet.reply.status },
          noisy: { ...noisy, reply: noisy.reply.status },
          printedCost,
          message: JSON.stringify(noisy.reply.body).slice(0, 600),
        });
        expect(quiet.reply.status, "the quiet build fails too").toBe(422);
        expect(noisy.reply.status, "a build that fails answers the deploy with its reason").toBe(
          422,
        );
        expect(
          JSON.stringify(noisy.reply.body),
          "the build under the print limit fails with its own reason, vite build's exit, not a limit",
        ).toContain("vite build failed (exit 1)");
        expect(
          printedCost,
          "once a build that printed 60 MB is done, the server holds no more than 128 MB more than after the same deploy whose build printed nothing",
        ).toBeLessThan(128 * 1024 ** 2);
      }),
    ),
  );

  it.effect(scenarios.localAppsPageBuildOutputCapped.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const sandbox = yield* pageBuildSandbox;
        if (!sandbox.builds) return yield* localPageRefusedBelowLandlock4(sandbox.abi ?? -1);
        const api = yield* Api,
          evidence = yield* Evidence,
          target = yield* Target;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const files = yield* exampleFiles;
        const started = Date.now();
        const reply = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Page whose build prints past the limit",
            files: [
              ...files.filter((file) => file.path !== "ui/vite.config.ts"),
              {
                path: "ui/vite.config.ts",
                content: [
                  'const line = "x".repeat(1024 * 1024) + "\\n";',
                  "for (;;) await new Promise((resolve) => process.stdout.write(line, resolve));",
                ].join("\n"),
              },
            ],
          },
          headers,
        );
        const tookMs = Date.now() - started;
        const message = JSON.stringify(reply.body);
        yield* evidence.json("capped-build.json", {
          status: reply.status,
          tookMs,
          message: message.slice(0, 600),
        });
        expect(reply.status, "a build that prints past the limit fails the deploy").toBe(422);
        expect(message, "the deploy says the build printed past the limit").toContain(
          "printed more than 64 MB of output, the limit for what a page's build may print",
        );
        expect(
          tookMs,
          "the build is stopped while it prints, long before its time limit",
        ).toBeLessThan(60_000);
      }),
    ),
  );

  it.effect(scenarios.localAppsPageBuildSweepUnavailable.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const files = yield* exampleFiles;
        const unswept =
          "Processes that leave a page build's process group are not stopped on this Mac";
        const reply = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Page built where the sweep is unavailable",
            files: files.filter((file) => !file.path.startsWith("ui/dist/")),
          },
          headers,
        );
        expect(reply.status, JSON.stringify(reply.body)).toBe(200);
        const deployed = yield* body(Deployed, reply);
        yield* Effect.addFinalizer(() =>
          session
            .send("DELETE", `/v1/apps/${deployed.app.id}`, undefined, headers)
            .pipe(Effect.orDie),
        );
        const row = yield* Effect.flatMap(
          session.send(
            "GET",
            `/api/apps/${deployed.app.id}/records/calls?kind=internal&name=${encodeURIComponent("page built")}`,
            undefined,
            headers,
          ),
          (response) => body(PageBuiltCalls, response),
        ).pipe(
          Effect.flatMap((page) =>
            page.calls[0] === undefined
              ? Effect.fail("no page built row yet")
              : Effect.succeed(page.calls[0]),
          ),
          Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 20 }),
        );
        yield* evidence.json("sweep-unavailable.json", { warnings: deployed.warnings, row });
        expect(
          deployed.warnings?.filter((warning) => warning.code === "PageBuildWarning"),
          "the deploy's answer warns that the build's escaped processes are not stopped",
        ).toEqual([
          expect.objectContaining({
            message: expect.stringContaining(
              `${unswept} (the sandbox check's self-test was refused for a test).`,
            ),
          }),
        ]);
        expect(row.error?.message, "the page was built in the sandbox").toContain(
          "Executor built the app's page (ui/) in a sandbox",
        );
        expect(row.error?.message, "the page built record carries the same warning").toContain(
          unswept,
        );
      }),
    ),
  );

  it.effect(scenarios.localAppsSandboxedPageBuildDetachedMemory.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const sandbox = yield* pageBuildSandbox;
        if (!sandbox.builds) return yield* localPageRefusedBelowLandlock4(sandbox.abi ?? -1);
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence,
          processes = yield* ChildProcessSpawner.ChildProcessSpawner;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const files = yield* exampleFiles;
        const marker = `executor-detached-memory-${crypto.randomUUID()}`;
        const running = Effect.map(
          processes.string(ChildProcess.make("ps", ["-axo", "pid=,args="])),
          (listed) =>
            listed
              .split("\n")
              .map((line) => line.trim())
              .filter((line) => line.endsWith(` ${marker}`))
              .map((line) => line.split(/\s+/u)[0] ?? ""),
        );
        yield* Effect.addFinalizer(() =>
          Effect.flatMap(running, (pids) =>
            Effect.forEach(pids, (pid) =>
              processes.string(ChildProcess.make("kill", ["-KILL", pid])),
            ),
          ).pipe(Effect.ignore),
        );
        const started = Date.now();
        const reply = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Page whose detached child grows",
            files: [
              ...files.filter(
                (file) => !file.path.startsWith("ui/dist/") && file.path !== "ui/vite.config.ts",
              ),
              {
                path: "ui/vite.config.ts",
                content: [
                  'import { defineConfig } from "vite";',
                  'import { spawn } from "node:child_process";',
                  'import { writeFileSync } from "node:fs";',
                  'const grow = process.env.TMPDIR + "/grow.mjs";',
                  'writeFileSync(grow, "const kept = []; const timer = setInterval(() => { kept.push(Buffer.alloc(64 * 1024 * 1024, 1)); if (kept.length === 24) clearInterval(timer); }, 100); setInterval(() => {}, 1000);");',
                  `spawn(process.execPath, [grow, "${marker}"], { detached: true, stdio: "ignore" }).unref();`,
                  "await new Promise((resolve) => setTimeout(resolve, 30_000));",
                  "export default defineConfig({});",
                ].join("\n"),
              },
            ],
          },
          headers,
        );
        const tookMs = Date.now() - started;
        const left = yield* running;
        yield* evidence.json("detached-memory.json", {
          status: reply.status,
          tookMs,
          left,
          message: JSON.stringify(reply.body).slice(0, 600),
        });
        expect(reply.status, JSON.stringify(reply.body)).toBe(422);
        expect((yield* body(Refused, reply)).message).toContain(
          "The page's build was stopped: it used more than 768 MB of memory.",
        );
        expect(tookMs, "the build is stopped while its child grows, not when it ends").toBeLessThan(
          30_000,
        );
        expect(left, "the detached child is swept with the build").toEqual([]);
      }),
    ),
  );

  it.effect(scenarios.localAppsPageInstallDiskLimit.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const sandbox = yield* pageBuildSandbox;
        if (!sandbox.builds) return yield* localPageRefusedBelowLandlock4(sandbox.abi ?? -1);
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence,
          fs = yield* FileSystem.FileSystem;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const files = yield* exampleFiles;
        const manifest = JSON.parse(
          files.find((file) => file.path === "package.json")?.content ?? "{}",
        ) as { readonly dependencies?: Record<string, string> };
        const locked = yield* lockedNpmRegistry;
        const front = yield* registryInFront(locked.url, {
          name: "wide-dependency",
          version: "1.0.0",
          dependencies: {},
          tarball: yield* packageTarball({
            "package.json": JSON.stringify({ name: "wide-dependency", version: "1.0.0" }),
            "data.txt": "x".repeat(30 * 1024 * 1024),
          }),
        });
        yield* serverControl("stop");
        yield* serverControl("environment", 200, { EXECUTOR_NPM_REGISTRY: front.url });
        yield* serverControl("start");
        const reply = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Page whose install is too large",
            files: [
              ...files.filter((file) => file.path !== "package.json"),
              {
                path: "package.json",
                content: JSON.stringify({
                  ...manifest,
                  dependencies: { ...manifest.dependencies, "wide-dependency": "1.0.0" },
                }),
              },
            ],
          },
          headers,
        );
        yield* evidence.json("install-disk.json", { status: reply.status, body: reply.body });
        expect(reply.status, JSON.stringify(reply.body)).toBe(422);
        const refused = yield* body(Refused, reply);
        expect(refused.message).toContain(
          "The page's install wrote more than the install limits allow: it wrote past 20 MB, the limit for a page's install. The install was stopped and nothing was kept.",
        );
        const scratch = `${target.directory}/data/apps-host/page-build/scratch`;
        expect(yield* fs.readDirectory(scratch)).toEqual([]);
      }),
    ),
  );

  it.effect(scenarios.localAppsSandboxedPageBuildDiskLimit.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const sandbox = yield* pageBuildSandbox;
        if (!sandbox.builds) return yield* localPageRefusedBelowLandlock4(sandbox.abi ?? -1);
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence,
          fs = yield* FileSystem.FileSystem,
          path = yield* Path.Path,
          processes = yield* ChildProcessSpawner.ChildProcessSpawner;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const files = yield* exampleFiles;
        const scratch = path.join(target.directory, "data", "apps-host", "page-build", "scratch");
        const marker = `page-build-escapee-${path.basename(target.directory).replace(/\W+/gu, "-")}`;
        const mac = process.platform === "darwin";
        const unrelatedProfile = path.join(target.directory, "unrelated.sb");
        yield* fs.writeFileString(
          unrelatedProfile,
          `(version 1)(allow default)(deny file-write*)(allow file-write* (subpath ${JSON.stringify(path.join(target.directory, "unrelated"))}))`,
        );
        const control = mac
          ? yield* processes.spawn(
              ChildProcess.make("/usr/bin/sandbox-exec", [
                "-f",
                unrelatedProfile,
                "/bin/sleep",
                "600",
              ]),
            )
          : undefined;
        const unrelated = control === undefined ? undefined : String(Number(control.pid));
        const controlAlive = (when: string) =>
          unrelated === undefined
            ? Effect.void
            : Effect.gen(function* () {
                const listed = yield* processes.string(ChildProcess.make("ps", ["-axo", "pid="]));
                expect(
                  listed.split("\n").some((line) => line.trim() === unrelated),
                  `a sandbox-exec process unrelated to the builds is alive ${when}`,
                ).toBe(true);
              });
        yield* Effect.sleep("1 second");
        yield* controlAlive("before any build");
        const leftBehind = (text: string, what: string) =>
          Effect.gen(function* () {
            const pids = (yield* processes.string(ChildProcess.make("ps", ["-axo", "pid=,args="])))
              .split("\n")
              .map((line) => line.trim())
              .filter((line) => line.endsWith(` ${text}`))
              .map((line) => line.split(/\s+/u)[0] ?? "");
            yield* Effect.logInfo("processes a page build left running", {
              platform: process.platform,
              what,
              pids,
            });
            for (const pid of mac ? pids : [])
              yield* processes.string(ChildProcess.make("kill", ["-KILL", pid]));
            yield* controlAlive(`after ${what}`);
            return pids;
          });
        const deploy = (name: string, config: string) =>
          Effect.gen(function* () {
            const started = yield* Clock.currentTimeMillis;
            const reply = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              {
                owner: "local",
                name,
                files: [
                  ...files.filter((file) => file.path !== "ui/vite.config.ts"),
                  { path: "ui/vite.config.ts", content: config },
                ],
              },
              headers,
            );
            const seconds = ((yield* Clock.currentTimeMillis) - started) / 1000;
            yield* evidence.json(`${name.replace(/\W+/gu, "-")}.json`, {
              status: reply.status,
              body: reply.body,
              seconds,
            });
            expect(reply.status, JSON.stringify(reply.body)).toBe(422);
            expect(seconds).toBeLessThan(40);
            const refused = yield* body(Refused, reply);
            expect(refused.stage, "a page build's failure is the deploy's compile stage").toBe(
              "compile",
            );
            expect(refused.message).toContain("The page (ui/): The page's build");
            expect(refused.message).toContain("The build was stopped and nothing was kept.");
            expect(yield* fs.readDirectory(scratch)).toEqual([]);
            return refused.message;
          });

        const filled = yield* deploy(
          "Page whose build fills the disk",
          [
            'import { defineConfig } from "vite";',
            'import { spawn } from "node:child_process";',
            'import { appendFileSync, existsSync, statSync } from "node:fs";',
            'const started = async (file) => { for (let tries = 0; tries < 200; tries += 1) { if (existsSync(file) && statSync(file).size > 0) return; await new Promise((resolve) => setTimeout(resolve, 100)); } throw new Error("the detached process did not start: " + file); };',
            `spawn("/bin/sh", ["-c", "trap '' TERM; exec yes ${marker} > \\"$TMPDIR/escaped\\""], { detached: true, stdio: "ignore" }).unref();`,
            'await started(process.env.TMPDIR + "/escaped");',
            "const chunk = Buffer.alloc(64 * 1024 * 1024, 1);",
            'for (;;) appendFileSync(process.env.TMPDIR + "/fill", chunk);',
            "export default defineConfig({});",
          ].join("\n"),
        );
        expect(filled).toContain(
          "The page's build wrote more than the page limits allow: it wrote past 1 GB, the limit for a whole page.",
        );
        expect(
          yield* leftBehind(marker, "the disk limit's detached writer"),
          mac
            ? "the sandbox sweep stops a process that left the build's process group"
            : "the systemd scope stops a process that left the build's process group",
        ).toHaveLength(0);

        const large = yield* deploy(
          "Page whose build writes one file over the limit",
          [
            'import { defineConfig } from "vite";',
            'import { writeFileSync } from "node:fs";',
            'const outDir = process.argv[process.argv.indexOf("--outDir") + 1];',
            'writeFileSync(outDir + "/large.bin", Buffer.alloc(40_000_000, 1));',
            "await new Promise(() => setInterval(() => {}, 1000));",
            "export default defineConfig({});",
          ].join("\n"),
        );
        expect(large).toContain(
          "The page's build wrote more than the page limits allow: large.bin passed 32 MB, the limit for one file.",
        );

        const hidden = yield* deploy(
          "Page whose build hides what it writes",
          [
            'import { defineConfig } from "vite";',
            'import { appendFileSync, chmodSync, mkdirSync } from "node:fs";',
            'const hide = process.env.TMPDIR + "/hide";',
            "mkdirSync(hide);",
            "chmodSync(hide, 0o300);",
            "const chunk = Buffer.alloc(64 * 1024 * 1024, 1);",
            'for (;;) appendFileSync(hide + "/fill", chunk);',
            "export default defineConfig({});",
          ].join("\n"),
        );
        expect(hidden).toContain(
          "The page's build made part of its directory impossible to measure (du: ",
        );
        expect(hidden, "the stop quotes du, with the build's own path left out").toContain(
          "the build's directory",
        );
        expect(hidden).toContain("), so what it wrote could not be held to the page limits.");

        const many = yield* deploy(
          "Page whose build makes endless empty files",
          [
            'import { defineConfig } from "vite";',
            'import { mkdirSync, writeFileSync } from "node:fs";',
            'const many = process.env.TMPDIR + "/many";',
            "mkdirSync(many);",
            'for (let index = 0; ; index += 1) writeFileSync(many + "/" + index, "");',
            "export default defineConfig({});",
          ].join("\n"),
        );
        expect(many).toContain(
          "The page's build made more files than the page limits allow: past 10,000, the limit for a whole page.",
        );

        const stubbornMarker = `${marker}-stubborn`;
        const stubbornStarted = yield* Clock.currentTimeMillis;
        const stubborn = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Page whose build ignores SIGTERM",
            files: [
              ...files.filter((file) => file.path !== "ui/vite.config.ts"),
              {
                path: "ui/vite.config.ts",
                content: [
                  'import { defineConfig } from "vite";',
                  'import { spawn } from "node:child_process";',
                  'process.on("SIGTERM", () => {});',
                  'import { existsSync, statSync } from "node:fs";',
                  'const started = async (file) => { for (let tries = 0; tries < 200; tries += 1) { if (existsSync(file) && statSync(file).size > 0) return; await new Promise((resolve) => setTimeout(resolve, 100)); } throw new Error("the detached process did not start: " + file); };',
                  `spawn("/bin/sh", ["-c", "trap '' TERM; echo up > \\"$TMPDIR/started\\"; while :; do sleep 1; done", "${stubbornMarker}"], { detached: true, stdio: "ignore" }).unref();`,
                  'await started(process.env.TMPDIR + "/started");',
                  "await new Promise(() => setInterval(() => {}, 1000));",
                  "export default defineConfig({});",
                ].join("\n"),
              },
            ],
          },
          headers,
        );
        const stubbornSeconds = ((yield* Clock.currentTimeMillis) - stubbornStarted) / 1000;
        yield* evidence.json("Page-whose-build-ignores-SIGTERM.json", {
          status: stubborn.status,
          body: stubborn.body,
          seconds: stubbornSeconds,
        });
        expect(stubborn.status).toBe(422);
        expect((yield* body(Refused, stubborn)).message).toContain(
          "The page's build took longer than",
        );
        expect(stubbornSeconds, "stopped at its time limit, not after a grace period").toBeLessThan(
          45 + 8,
        );
        expect(
          yield* leftBehind(stubbornMarker, "the time limit's detached sleeper"),
          mac
            ? "the sandbox sweep stops a process that left the build's process group"
            : "nothing that ignored SIGTERM is left",
        ).toHaveLength(0);
        expect(yield* fs.readDirectory(scratch)).toEqual([]);

        const leftMarker = `${marker}-left`;
        const config = files.find((file) => file.path === "ui/vite.config.ts")?.content ?? "";
        const left = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Page whose build succeeds and leaves a process",
            files: [
              ...files.filter((file) => file.path !== "ui/vite.config.ts"),
              {
                path: "ui/vite.config.ts",
                content: [
                  'import { spawn as leave } from "node:child_process";',
                  'import { existsSync, statSync } from "node:fs";',
                  'const started = async (file) => { for (let tries = 0; tries < 200; tries += 1) { if (existsSync(file) && statSync(file).size > 0) return; await new Promise((resolve) => setTimeout(resolve, 100)); } throw new Error("the detached process did not start: " + file); };',
                  `leave("/bin/sh", ["-c", "trap '' TERM; echo up > \\"$TMPDIR/started\\"; while :; do sleep 1; done", "${leftMarker}"], { detached: true, stdio: "ignore" }).unref();`,
                  'await started(process.env.TMPDIR + "/started");',
                  config,
                ].join("\n"),
              },
            ],
          },
          headers,
        );
        yield* evidence.json("Page-whose-build-succeeds-and-leaves-a-process.json", {
          status: left.status,
          body: left.body,
        });
        expect(left.status, JSON.stringify(left.body)).toBe(200);
        const leftRunning = yield* leftBehind(leftMarker, "a successful build's detached sleeper");
        expect(
          leftRunning,
          mac
            ? "the sandbox sweep stops a process that left the build's process group"
            : "a build that has ended leaves nothing running in its scope",
        ).toHaveLength(0);
        yield* controlAlive("after every build");
      }),
    ),
  );

  it.effect(scenarios.localAppsPageBuildIsolation.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const sandbox = yield* pageBuildSandbox;
        if (!sandbox.builds) return yield* localPageRefusedBelowLandlock4(sandbox.abi ?? -1);
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const files = yield* exampleFiles;
        const manifest = JSON.parse(
          files.find((file) => file.path === "package.json")?.content ?? "{}",
        ) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
        const withManifest = (change: (manifest: Record<string, unknown>) => object) => ({
          path: "package.json",
          content: JSON.stringify(change(structuredClone(manifest))),
        });
        const deploy = (name: string, replaced: ReadonlyArray<{ path: string; content: string }>) =>
          Effect.gen(function* () {
            const reply = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              {
                owner: "local",
                name,
                files: [
                  ...files.filter((file) => !replaced.some((other) => other.path === file.path)),
                  ...replaced,
                ],
              },
              headers,
            );
            if (reply.status === 200) {
              const id = (yield* body(Deployed, reply)).app.id;
              yield* Effect.addFinalizer(() =>
                session.send("DELETE", `/v1/apps/${id}`, undefined, headers).pipe(Effect.orDie),
              );
            }
            yield* evidence.json(`${name.replace(/\W+/gu, "-")}.json`, {
              status: reply.status,
              body: reply.body,
            });
            return reply;
          });
        const refusedFromElsewhere = (reply: { readonly status: number; readonly body: unknown }) =>
          Effect.gen(function* () {
            expect(reply.status, JSON.stringify(reply.body)).toBe(422);
            expect((yield* body(Refused, reply)).message).toContain(
              "built only from the package registry",
            );
          });

        const elsewhere = "http://127.0.0.1:1/";
        const settings = yield* deploy("Own registry settings", [
          { path: "bunfig.toml", content: `[install]\nregistry = "${elsewhere}"\n` },
          { path: ".npmrc", content: `registry=${elsewhere}\n` },
          { path: "ui/.npmrc", content: `registry=${elsewhere}\n` },
        ]);
        expect(settings.status, JSON.stringify(settings.body)).toBe(200);

        for (const [label, specifier] of [
          ["tarball address", "https://registry.example.invalid/left-pad/-/left-pad-1.3.0.tgz"],
          ["git", "git+https://github.com/left-pad/left-pad.git"],
          ["github shorthand", "left-pad/left-pad"],
          ["file", "file:../left-pad"],
          ["aliased address", "npm:left-pad@https://registry.example.invalid/left-pad.tgz"],
        ] as const)
          yield* refusedFromElsewhere(
            yield* deploy(`Dependency from ${label}`, [
              withManifest((changed) => ({
                ...changed,
                devDependencies: { ...manifest.devDependencies, "left-pad": specifier },
              })),
            ]),
          );
        yield* refusedFromElsewhere(
          yield* deploy("Override from elsewhere", [
            withManifest((changed) => ({
              ...changed,
              overrides: { scheduler: "https://registry.example.invalid/scheduler.tgz" },
            })),
          ]),
        );
        yield* refusedFromElsewhere(
          yield* deploy("Lockfile from elsewhere", [
            {
              path: "bun.lock",
              content:
                '{ "lockfileVersion": 1, "packages": { "react": ["react@19.2.0", "https://registry.example.invalid/react-19.2.0.tgz", {}, "sha512-x"] } }\n',
            },
          ]),
        );

        const swapped = yield* deploy("React swapped by an alias", [
          withManifest((changed) => ({
            ...changed,
            devDependencies: { ...manifest.devDependencies, react: "npm:is-number@7.0.0" },
          })),
        ]);
        const overridden = yield* deploy("Scheduler overridden by an alias", [
          withManifest((changed) => ({
            ...changed,
            overrides: { scheduler: "npm:is-number@7.0.0" },
          })),
        ]);
        yield* evidence.json("aliases.json", {
          swapped: swapped.status,
          overridden: overridden.status,
        });

        const registryPort = new URL(yield* Config.String("E2E_NPM_REGISTRY")).port;
        const marker = (name: string) =>
          `sh -c 'echo ran > ui/public/${name}.txt; bun -e "await fetch(\\"http://127.0.0.1:${registryPort}/\\").then(() => Bun.write(\\"ui/public/${name}-connected.txt\\", \\"connected\\"))" || true'`;
        const scripted = yield* deploy("Install scripts", [
          withManifest((changed) => ({
            ...changed,
            scripts: {
              preinstall: marker("preinstall"),
              install: marker("install"),
              postinstall: marker("postinstall"),
              prepare: marker("prepare"),
            },
            trustedDependencies: ["react", "react-dom", "vite"],
          })),
        ]);
        expect(scripted.status, JSON.stringify(scripted.body)).toBe(200);
        const scriptedApp = (yield* body(Deployed, scripted)).app.id;
        for (const name of ["preinstall", "install", "postinstall", "prepare"])
          for (const file of [`/${name}.txt`, `/${name}-connected.txt`]) {
            const served = yield* appAddress(target.metadata.origin, scriptedApp, file);
            expect(served.bytes.toString(), file).not.toContain("ran");
            expect(served.bytes.toString(), file).not.toContain("connected");
            expect(served.status, file).not.toBe(200);
          }

        const plain = yield* deploy("A page built after the others", []);
        expect(plain.status, JSON.stringify(plain.body)).toBe(200);
        const app = (yield* body(Deployed, plain)).app.id;
        const page = yield* appAddress(target.metadata.origin, app, "/");
        const script = /src="(\/assets\/[^"]+\.js)"/u.exec(page.bytes.toString())?.[1];
        expect(script).toBeDefined();
        const bundle = (yield* appAddress(
          target.metadata.origin,
          app,
          script ?? "/",
        )).bytes.toString();
        expect(bundle).toContain("react.transitional.element");
      }),
    ),
  );
});
