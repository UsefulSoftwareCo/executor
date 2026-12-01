import { expect, layer } from "@effect/vitest";
import { Clock, Config, Effect, FileSystem, Redacted, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { withViteBuild } from "../support/vite-page.ts";
import { Answered, Echo, TABLE_METHODS, echoApp, methodsApp } from "../support/echo-app.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Browser } from "../support/browser.ts";
import { Evidence } from "../support/evidence.ts";
import { deployerBuiltPages } from "../support/deployer-built-page.ts";
import { expectPageNotBuilt, localServerPageBuilds } from "../support/page-build-kernel.ts";
import { request as httpRequest } from "node:http";

const Deployed = Schema.Struct({
  app: Schema.Struct({ id: Schema.String, slug: Schema.String, activeVersion: Schema.String }),
  warnings: Schema.optional(
    Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String })),
  ),
});
const Refused = Schema.Struct({
  _tag: Schema.Literal("VersionBuildFailed"),
  stage: Schema.String,
  message: Schema.String,
});
const Started = Schema.Struct({ at: Schema.Number, id: Schema.String });
const Note = Schema.Struct({ id: Schema.Number, text: Schema.String });

const exampleFiles = Effect.map(readAppDirectory("packages/apps-next/example"), (files) =>
  withViteBuild(files).map((file) =>
    file.path === "index.ts"
      ? { ...file, content: file.content.replace(/, Tick\)(;?)$/mu, ")$1") }
      : file,
  ),
);

const notBuiltHere = (scenario: (typeof scenarios)[keyof typeof scenarios]) =>
  Effect.map(localServerPageBuilds(scenario), (here) => (here.builds ? undefined : here));

const pageSource = (scenario: (typeof scenarios)[keyof typeof scenarios]) =>
  Effect.gen(function* () {
    const notBuilt = yield* notBuiltHere(scenario);
    if (notBuilt === undefined)
      return {
        notBuilt,
        page: (files: ReadonlyArray<{ readonly path: string; readonly content: string }>) =>
          Effect.succeed(files),
      };
    return { notBuilt, page: yield* deployerBuiltPages(yield* exampleFiles) };
  });

interface Reply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly text: string;
}

const appAddress = (
  origin: string,
  app: string,
  path: string,
  init: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
    readonly body?: string;
    readonly headersOnly?: boolean;
  } = {},
) =>
  Effect.callback<Reply, Error>((resume) => {
    const server = new URL(origin);
    const host = `${app.replace(/^app_/u, "app-")}.localhost:${server.port}`;
    const chunks: Array<Buffer> = [];
    const sent = httpRequest(
      {
        host: server.hostname,
        port: server.port,
        path,
        method: init.method ?? "GET",
        headers: { ...init.headers, host },
      },
      (response) => {
        if (init.headersOnly === true) {
          resume(
            Effect.succeed({
              status: response.statusCode ?? 0,
              headers: response.headers,
              text: "",
            }),
          );
          response.destroy();
          return;
        }
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resume(
            Effect.succeed({
              status: response.statusCode ?? 0,
              headers: response.headers,
              text: Buffer.concat(chunks).toString("utf8"),
            }),
          ),
        );
      },
    );
    sent.on("error", (error) => resume(Effect.fail(error)));
    sent.end(init.body);
  });

const navigation = { accept: "text/html", "sec-fetch-mode": "navigate" };

layer(TestLive, { excludeTestServices: true })("Local app pages", (it) => {
  it.effect(
    scenarios.localAppsPages.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            mcp = yield* McpClient,
            evidence = yield* Evidence,
            browser = yield* Browser;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const source = yield* exampleFiles;
          const { notBuilt, page: deployable } = yield* pageSource(scenarios.localAppsPages);
          const files = yield* deployable(source);
          const deploy = (payload: unknown) =>
            session.send("POST", "/v1/apps/deploy", payload, headers);

          const created = yield* deploy({ owner: "local", name: "Notes page", files: source });
          expect(created.status).toBe(200);
          const { app, warnings } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const port = new URL(target.metadata.origin).port;
          const appOrigin = `http://${app.id.replace(/^app_/u, "app-")}.localhost:${port}`;

          const pairing = yield* body(
            Schema.Struct({ url: Schema.String }),
            yield* session.send("POST", "/auth/pair", undefined, headers),
          );
          yield* browser.use("Pair the browser", (page) => page.goto(pairing.url));
          yield* browser.use("Pairing finished", (page) =>
            page.getByRole("heading", { name: /^Apps/u }).waitFor(),
          );
          const readDetail = browser.use("Read the app's page in the dashboard API", (page) =>
            page.evaluate(
              (id) => fetch(`/dashboard/api/apps/${id}`).then((response) => response.json()),
              app.id,
            ),
          );
          if (notBuilt !== undefined) {
            const unbuilt = yield* readDetail;
            yield* evidence.json("dashboard-app-not-built.json", { warnings, detail: unbuilt });
            expect(unbuilt, "a page this host did not build has no address").toMatchObject({
              uiUrl: null,
            });
            yield* expectPageNotBuilt(notBuilt, {
              warnings,
              pageStatus: (yield* appAddress(target.metadata.origin, app.id, "/")).status,
              serverLog: `${target.directory}/server.log`,
            });
            const fixed = yield* deploy({ owner: "local", app: app.id, files });
            expect(fixed.status, "the page the deployer built deploys as it is").toBe(200);
            expect((yield* body(Deployed, fixed)).warnings ?? []).toEqual([]);
          }
          const detail = yield* readDetail;
          yield* evidence.json("dashboard-app.json", detail);
          expect(detail).toMatchObject({ uiUrl: appOrigin, uiMenuBar: false });

          yield* browser.use("Open the app's page, signing in on its address", (page) =>
            page.goto(appOrigin),
          );
          yield* browser.use("The page shows who is signed in", (page) =>
            page.getByTestId("who").getByText("Local operator").waitFor(),
          );
          yield* browser.use("Add a note from the page", (page) =>
            page.getByLabel("New note").fill("from the page"),
          );
          yield* browser.use("Send it", (page) =>
            page.getByRole("button", { name: "Add" }).click(),
          );
          yield* browser.use("The note is on the page", (page) =>
            page.getByTestId("notes").getByText("from the page").waitFor(),
          );
          yield* browser.use("Mark this page, to see later whether it reloaded", (page) =>
            page.evaluate(() => {
              (window as unknown as { marker: number }).marker = 1;
            }),
          );

          const cookies = yield* browser.use("Read the app session", (page) =>
            page.context().cookies(appOrigin),
          );
          const sessionCookie = cookies.find((cookie) => cookie.name.startsWith("executor_app_"));
          if (sessionCookie === undefined)
            return yield* Effect.die(new Error("Signing in set no app session cookie"));
          const cookie = `${sessionCookie.name}=${sessionCookie.value}`;
          const signedIn = (
            path: string,
            init: {
              method?: string;
              headers?: Record<string, string>;
              body?: string;
              headersOnly?: boolean;
            } = {},
          ) =>
            appAddress(target.metadata.origin, app.id, path, {
              ...init,
              headers: { cookie, ...init.headers },
            });
          const outsider = (path: string, extra: Record<string, string> = {}) =>
            appAddress(target.metadata.origin, app.id, path, { headers: extra });
          const started = Effect.flatMap(signedIn("/started"), (reply) =>
            Schema.decodeUnknownEffect(Schema.fromJsonString(Started))(reply.text),
          );

          const index = yield* signedIn("/", { headers: navigation });
          expect(index.status).toBe(200);
          expect(index.headers["content-type"]).toContain("text/html");
          expect(index.headers["cache-control"]).toBe("no-store");
          const script = /src="(\/assets\/[^"]+\.js)"/u.exec(index.text)?.[1];
          if (script === undefined)
            return yield* Effect.die(new Error("index.html names no script"));
          const asset = yield* signedIn(script);
          expect(asset.status).toBe(200);
          expect(
            asset.headers["cache-control"],
            "a file named by the app's own Vite build is revalidated, never cached for a year",
          ).toBe("private, no-cache");
          expect(asset.text).toContain("/_executor/changes");
          const deep = yield* signedIn("/notes/42", { headers: navigation });
          expect(deep.status).toBe(200);
          expect(deep.text).toBe(index.text);
          const notes = yield* signedIn("/api/notes");
          expect(notes.status).toBe(200);
          expect(
            (yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Note)))(
              notes.text,
            )).map((note) => note.text),
          ).toEqual(["from the page"]);
          const ownStream = yield* signedIn("/_executor/changes", {
            headers: {
              origin: appOrigin,
              "sec-fetch-site": "same-origin",
              "sec-fetch-mode": "cors",
            },
            headersOnly: true,
          });
          expect(ownStream.status).toBe(200);
          const otherOrigin = `http://app-00000000-0000-4000-8000-000000000000.localhost:${port}`;
          const crossApp = yield* signedIn("/_executor/changes", {
            headers: {
              origin: otherOrigin,
              "sec-fetch-site": "same-site",
              "sec-fetch-mode": "cors",
            },
            headersOnly: true,
          });
          expect(crossApp.status, "the change stream from another app's page").toBe(403);
          const me = yield* signedIn("/_executor/session");
          expect(me.status).toBe(200);
          expect(JSON.parse(me.text)).toMatchObject({ user: { id: "local" } });

          expect((yield* outsider("/_executor/session")).status).toBe(401);
          expect((yield* outsider("/", navigation)).status).toBe(302);
          expect((yield* outsider(script)).status).toBe(401);
          expect((yield* outsider("/api/notes")).status).toBe(401);
          expect((yield* outsider("/notes/42", navigation)).status).toBe(302);

          const RequestsReached = Schema.Struct({
            calls: Schema.Array(
              Schema.Struct({ kind: Schema.String, name: Schema.NullOr(Schema.String) }),
            ),
          });
          const reachedSince = (since: number) =>
            Effect.flatMap(
              session.send(
                "GET",
                `/api/apps/${app.id}/records/calls?kind=request&since=${new Date(since).toISOString()}&limit=200`,
                undefined,
                headers,
              ),
              (response) => body(RequestsReached, response),
            ).pipe(Effect.map((page) => page.calls.map((call) => call.name)));
          const awake = yield* started;
          yield* Effect.sleep("6 seconds");
          const before = Date.now();
          for (const path of ["/", script, "/_executor/session"]) {
            expect((yield* signedIn(path, { headers: navigation })).status).toBe(200);
          }
          const after = yield* started;
          const reached = yield* reachedSince(before);
          yield* evidence.json("files-do-not-wake.json", { awake, before, after, reached });
          expect(reached).toContain("GET /started");
          expect(reached).not.toContain("GET /");
          expect(reached).not.toContain(`GET ${script}`);
          expect(reached).not.toContain("GET /_executor/session");
          expect(after.id).not.toBe(awake.id);

          yield* Effect.sleep("6 seconds");
          const written = Date.now();
          const added = yield* signedIn("/api/notes", {
            method: "POST",
            headers: { "content-type": "application/json", origin: appOrigin },
            body: JSON.stringify({ text: "from another tab" }),
          });
          expect(added.status).toBe(200);
          const woken = yield* started;
          yield* evidence.json("idle-with-a-page-open.json", { after, written, woken });
          expect(woken.id).not.toBe(after.id);
          yield* browser
            .use("The open page shows the other tab's note without reloading", (page) =>
              page
                .getByTestId("notes")
                .getByText("from another tab")
                .waitFor({ timeout: 5_000 })
                .then(() => page.evaluate(() => (window as unknown as { marker?: number }).marker)),
            )
            .pipe(Effect.tap((marker) => Effect.sync(() => expect(marker).toBe(1))));

          const client = yield* mcp.connect(target.apiKey, "local-apps-pages");
          const found = yield* client.use("An agent finds the tool", (client, signal) =>
            client.callTool(
              { name: "search", arguments: { namespace: app.slug, query: "add_note" } },
              undefined,
              { signal },
            ),
          );
          const addNote = (yield* Schema.decodeUnknownEffect(
            Schema.Struct({ items: Schema.Array(Schema.Struct({ path: Schema.String })) }),
          )(found.structuredContent)).items.find((item) => item.path.endsWith(".add_note"))?.path;
          if (addNote === undefined)
            return yield* Effect.die(new Error("search found no add_note"));
          const agentCall = yield* client.use("An agent adds a note", (client, signal) =>
            client.callTool(
              {
                name: "call",
                arguments: {
                  calls: { path: addNote, input: { text: "from the agent" } },
                },
              },
              undefined,
              { signal },
            ),
          );
          yield* evidence.json("agent-call.json", agentCall.structuredContent ?? agentCall);
          const pending = Schema.decodeUnknownOption(
            Schema.Struct({
              status: Schema.Literal("approval-required"),
              requestId: Schema.String,
            }),
          )(agentCall.structuredContent);
          if (pending._tag === "Some") {
            const requestId = pending.value.requestId;
            yield* client.use("The person approves the agent's call", (client, signal) =>
              client.callTool(
                {
                  name: "resume",
                  arguments: { requestId, response: { action: "accept", content: {} } },
                },
                undefined,
                { signal },
              ),
            );
          }
          yield* browser.use("The open page shows the agent's note", (page) =>
            page.getByTestId("notes").getByText("from the agent").waitFor({ timeout: 5_000 }),
          );

          const notified = yield* browser.use(
            "The open page fetches again when the app calls Changes.notify",
            (page) =>
              Promise.all([
                page.waitForRequest(
                  (request) => request.method() === "GET" && request.url().endsWith("/api/notes"),
                  { timeout: 5_000 },
                ),
                page.evaluate(() =>
                  fetch("/api/refresh", { method: "POST" }).then((response) => response.status),
                ),
              ]).then(([, status]) => status),
          );
          expect(notified).toBe(204);

          const again = yield* deploy({ owner: "local", app: app.id, files });
          expect(again.status).toBe(200);
          yield* browser.use("The open page reloads onto the new version", (page) =>
            page
              .waitForFunction(
                () => (window as unknown as { marker?: number }).marker === undefined,
                undefined,
                {
                  timeout: 10_000,
                },
              )
              .then(() => page.getByTestId("notes").getByText("from the agent").waitFor()),
          );

          const scriptOf = (text: string) => /src="(\/assets\/[^"]+\.js)"/u.exec(text)?.[1] ?? "";
          const redeploy = (label: string) =>
            Effect.gen(function* () {
              yield* browser.use(`Mark the open page before deploy ${label}`, (page) =>
                page.evaluate(() => {
                  (window as unknown as { marker: number }).marker = 1;
                }),
              );
              const changed = yield* deployable(
                source.map((file) =>
                  file.path === "ui/src/main.tsx"
                    ? {
                        ...file,
                        content: file.content.replace('"A new note"', `"A new note, ${label}"`),
                      }
                    : file,
                ),
              );
              const reply = yield* deploy({ owner: "local", app: app.id, files: changed });
              expect(reply.status).toBe(200);
              yield* browser.use(`The open page reloads onto deploy ${label}`, (page) =>
                page
                  .waitForFunction(
                    () => (window as unknown as { marker?: number }).marker === undefined,
                    undefined,
                    { timeout: 10_000 },
                  )
                  .then(() => page.getByPlaceholder(`A new note, ${label}`).waitFor()),
              );
              return scriptOf((yield* signedIn("/", { headers: navigation })).text);
            });
          const scriptB = yield* redeploy("B");
          expect(scriptB).not.toBe(script);
          expect((yield* signedIn(script)).status).toBe(200);
          const scriptC = yield* redeploy("C");
          expect(scriptC).not.toBe(scriptB);
          yield* evidence.json("page-files-kept.json", { first: script, scriptB, scriptC });
          expect((yield* signedIn(scriptC)).status).toBe(200);
          expect((yield* signedIn(scriptB)).status).toBe(200);
          expect((yield* signedIn(script)).status).toBe(404);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 180_000 },
  );

  it.effect(scenarios.localAppsPageBuilds.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const files = yield* exampleFiles;
        const deploy = (name: string, extra: ReadonlyArray<{ path: string; content: string }>) =>
          session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name,
              files: [
                ...files.filter((file) => !extra.some((replaced) => replaced.path === file.path)),
                ...extra,
              ],
            },
            headers,
          );

        const broken = yield* deploy("Broken page", [
          {
            path: "ui/vite.config.ts",
            content: 'throw new Error("the page config is broken on purpose");\n',
          },
        ]);
        const twice = yield* deploy("Two manifests", [{ path: "ui/package.json", content: "{}" }]);
        const fs = yield* FileSystem.FileSystem;
        const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
        const registry = yield* Config.String("E2E_NPM_REGISTRY");
        const manifest = files.find((file) => file.path === "package.json")?.content ?? "{}";
        const withoutApps = JSON.parse(manifest) as { dependencies: Record<string, string> };
        delete withoutApps.dependencies.apps;
        const locking = yield* fs.makeTempDirectoryScoped({ prefix: "page-lock-" });
        yield* fs.writeFileString(`${locking}/package.json`, JSON.stringify(withoutApps));
        yield* processes.string(
          ChildProcess.make("bun", ["install", "--lockfile-only", "--ignore-scripts"], {
            cwd: locking,
            env: {
              BUN_CONFIG_REGISTRY: registry,
              BUN_INSTALL_CACHE_DIR: `${locking}/.cache`,
            },
            extendEnv: true,
          }),
        );
        const lock = { path: "bun.lock", content: yield* fs.readFileString(`${locking}/bun.lock`) };
        const locked = yield* deploy("Locked page", [lock]);
        const parsed = JSON.parse(manifest) as { dependencies: Record<string, string> };
        const stale = yield* deploy("Stale lockfile", [
          lock,
          {
            path: "package.json",
            content: JSON.stringify({
              ...parsed,
              dependencies: { ...parsed.dependencies, "is-number": "7.0.0" },
            }),
          },
        ]);
        const notBuilt = yield* notBuiltHere(scenarios.localAppsPageBuilds);
        if (notBuilt === undefined) {
          expect(broken.status).toBe(422);
          const brokenReason = yield* body(Refused, broken);
          expect(brokenReason.stage).toBe("compile");
          expect(brokenReason.message).toContain("vite build failed");
          expect(brokenReason.message).toContain("the page config is broken on purpose");
          expect(twice.status).toBe(422);
          const twiceReason = yield* body(Refused, twice);
          expect(twiceReason.stage).toBe("source");
          expect(twiceReason.message).toContain("one package.json, at its root");
          expect(locked.status, JSON.stringify(locked.body)).toBe(200);
          const lockedApp = (yield* body(Deployed, locked)).app;
          yield* Effect.addFinalizer(() =>
            session
              .send("DELETE", `/v1/apps/${lockedApp.id}`, undefined, headers)
              .pipe(Effect.orDie),
          );
          expect(stale.status).toBe(422);
          const staleReason = yield* body(Refused, stale);
          expect(staleReason.stage).toBe("dependencies");
          expect(staleReason.message).toContain("lockfile");
        } else
          for (const unbuilt of [broken, twice, locked, stale]) {
            expect(unbuilt.status, JSON.stringify(unbuilt.body)).toBe(200);
            const answer = yield* body(Deployed, unbuilt);
            yield* Effect.addFinalizer(() =>
              session
                .send("DELETE", `/v1/apps/${answer.app.id}`, undefined, headers)
                .pipe(Effect.orDie),
            );
            yield* expectPageNotBuilt(notBuilt, {
              warnings: answer.warnings,
              pageStatus: (yield* appAddress(target.metadata.origin, answer.app.id, "/")).status,
              serverLog: `${target.directory}/server.log`,
            });
          }

        const exampleIndex = files.find((file) => file.path === "index.ts");
        if (exampleIndex === undefined)
          return yield* Effect.die(new Error("The example has no index.ts"));
        const prebuilt = yield* deploy("Prebuilt page", [
          {
            path: "index.ts",
            content: exampleIndex.content.replace(
              'Access.declare({ public: ["/webhooks/ping"] })',
              'Access.declare({ public: ["/", "/webhooks/ping"] })',
            ),
          },
          {
            path: "ui/dist/index.html",
            content: '<!doctype html><script type="module" src="/assets/app-Bq7Kx2Ma.js"></script>',
          },
          {
            path: "ui/dist/assets/app-Bq7Kx2Ma.js",
            content: "export const built = 'by the deployer';\n",
          },
        ]);
        expect(prebuilt.status).toBe(200);
        const { app } = yield* body(Deployed, prebuilt);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const asset = yield* appAddress(target.metadata.origin, app.id, "/assets/app-Bq7Kx2Ma.js");
        expect(asset.status).toBe(200);
        expect(asset.text).toBe("export const built = 'by the deployer';\n");
        expect(
          asset.headers["cache-control"],
          "a file the deployer built is revalidated, even when its name looks content-hashed",
        ).toBe("no-cache");
        for (const outside of [
          "/assets/../package.json",
          "/%2e%2e/index.ts",
          "/assets/%2e%2e/api.ts",
        ])
          expect((yield* appAddress(target.metadata.origin, app.id, outside)).status).toBe(401);
      }),
    ),
  );

  it.effect(scenarios.localAppsPageAccess.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          browser = yield* Browser,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = yield* exampleFiles;
        const withExtras = (publicPaths: ReadonlyArray<string>) => [
          ...example
            .filter((file) => file.path !== "ui/vite.config.ts")
            .map((file) =>
              file.path === "index.ts"
                ? {
                    ...file,
                    content: file.content.replace(
                      'Access.declare({ public: ["/webhooks/ping"] })',
                      `Access.declare({ public: ${JSON.stringify(publicPaths)} })`,
                    ),
                  }
                : file,
            ),
          {
            path: "ui/vite.config.ts",
            content:
              'import react from "@vitejs/plugin-react"\nimport { defineConfig } from "vite"\n\nexport default defineConfig({ plugins: [react()], build: { rollupOptions: { input: ["index.html", "menubar.html"] } } })\n',
          },
          {
            path: "ui/menubar.html",
            content: "<!doctype html><title>Menu</title><p>Notes menu</p>\n",
          },
          {
            path: "ui/public/icon.svg",
            content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"/>',
          },
        ];
        const { notBuilt, page: deployable } = yield* pageSource(scenarios.localAppsPageAccess);
        const deploy = (name: string, publicPaths: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const source = withExtras(publicPaths);
            const reply = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", name, files: source },
              headers,
            );
            expect(reply.status).toBe(200);
            const { app, warnings } = yield* body(Deployed, reply);
            yield* Effect.addFinalizer(() =>
              session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
            );
            if (notBuilt === undefined) return app;
            const unbuilt = yield* appAddress(target.metadata.origin, app.id, "/", {
              headers: navigation,
            });
            yield* evidence.json(`${name.replace(/\W+/gu, "-")}-not-built.json`, {
              warnings,
              page: unbuilt.status,
            });
            if (publicPaths.includes("/"))
              expect(unbuilt.status, "a public page this host did not build is not there").toBe(
                404,
              );
            yield* expectPageNotBuilt(notBuilt, {
              warnings,
              pageStatus: unbuilt.status,
              serverLog: `${target.directory}/server.log`,
            });
            const built = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", app: app.id, files: yield* deployable(source) },
              headers,
            );
            expect(built.status, "the page the deployer built deploys as it is").toBe(200);
            expect((yield* body(Deployed, built)).warnings ?? []).toEqual([]);
            return app;
          });
        const webhookOnly = yield* deploy("Private page", ["/webhooks/ping"]);
        const publicPage = yield* deploy("Public page", ["/", "/book", "/webhooks/ping"]);

        const pairing = yield* body(
          Schema.Struct({ url: Schema.String }),
          yield* session.send("POST", "/auth/pair", undefined, headers),
        );
        yield* browser.use("Pair the browser", (page) => page.goto(pairing.url));
        yield* browser.use("Pairing finished", (page) =>
          page.getByRole("heading", { name: /^Apps/u }).waitFor(),
        );
        const port = new URL(target.metadata.origin).port;
        const originOf = (app: string) =>
          `http://${app.replace(/^app_/u, "app-")}.localhost:${port}`;
        const cookieFor = (app: string) =>
          Effect.gen(function* () {
            yield* browser.use(`Sign in to ${app}`, (page) => page.goto(originOf(app)));
            const cookies = yield* browser.use(`Read ${app}'s session`, (page) =>
              page.context().cookies(originOf(app)),
            );
            const found = cookies.find((cookie) => cookie.name.startsWith("executor_app_"));
            if (found === undefined)
              return yield* Effect.die(new Error("Signing in set no app session cookie"));
            return `${found.name}=${found.value}`;
          });
        const builtFiles = (text: string) => [
          ...new Set(
            [...text.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css))"/gu)].map((m) => m[1]!),
          ),
        ];
        const outsider = (app: string, path: string, init: Parameters<typeof appAddress>[3] = {}) =>
          appAddress(target.metadata.origin, app, path, init);
        const member = (app: string, cookie: string, path: string) =>
          appAddress(target.metadata.origin, app, path, { headers: { cookie } });

        const privateCookie = yield* cookieFor(webhookOnly.id);
        const privateIndex = yield* member(webhookOnly.id, privateCookie, "/");
        const privateFiles = builtFiles(privateIndex.text);
        expect(privateFiles.length).toBeGreaterThan(0);
        const signedInAsset = yield* member(webhookOnly.id, privateCookie, privateFiles[0]!);
        expect(
          signedInAsset.headers["cache-control"],
          "a private page's file from the app's own Vite build is revalidated",
        ).toBe("private, no-cache");

        const refused: Record<string, number> = {};
        const webhook = yield* outsider(webhookOnly.id, "/webhooks/ping", {
          method: "POST",
          body: "ping",
        });
        expect(webhook.status).toBe(200);
        expect(webhook.text).toBe("received");
        refused["GET / (navigation)"] = (yield* outsider(webhookOnly.id, "/", {
          headers: navigation,
        })).status;
        for (const file of [
          ...privateFiles,
          "/icon.svg",
          "/_executor/menubar",
          "/_executor/icon.svg",
        ])
          refused[file] = (yield* outsider(webhookOnly.id, file)).status;
        refused["/_executor/changes"] = (yield* outsider(webhookOnly.id, "/_executor/changes", {
          headersOnly: true,
        })).status;
        refused["/_executor/changes cross-site"] = (yield* outsider(
          webhookOnly.id,
          "/_executor/changes",
          {
            headers: { origin: "http://elsewhere.example", "sec-fetch-site": "cross-site" },
            headersOnly: true,
          },
        )).status;
        const webhookAsPage = yield* outsider(webhookOnly.id, "/webhooks/ping", {
          headers: navigation,
        });
        refused["GET /webhooks/ping (navigation)"] = webhookAsPage.status;
        yield* evidence.json("private-page-outsider.json", refused);
        expect(refused["GET / (navigation)"]).toBe(302);
        for (const [path, status] of Object.entries(refused))
          if (path !== "GET / (navigation)" && path !== "GET /webhooks/ping (navigation)")
            expect([401, 403], path).toContain(status);
        expect(webhookAsPage.status).not.toBe(200);
        expect(webhookAsPage.text).not.toContain('<div id="root">');
        expect([404, 405]).toContain(
          (yield* outsider(webhookOnly.id, "/_executor/session", { method: "POST" })).status,
        );

        const publicIndex = yield* outsider(publicPage.id, "/", { headers: navigation });
        expect(publicIndex.status).toBe(200);
        expect(publicIndex.text).toContain('<div id="root">');
        const publicFiles = builtFiles(publicIndex.text);
        for (const file of publicFiles) {
          const reply = yield* outsider(publicPage.id, file);
          expect(reply.status, file).toBe(200);
          expect(
            reply.headers["cache-control"],
            `${file} comes from the app's own Vite build, so it is revalidated`,
          ).toBe("no-cache");
        }
        expect((yield* outsider(publicPage.id, "/_executor/icon.svg")).status).toBe(200);
        const stream = yield* outsider(publicPage.id, "/_executor/changes", { headersOnly: true });
        expect(stream.status).toBe(200);
        expect(stream.headers["content-type"]).toContain("text/event-stream");
        const fromAnotherApp = yield* outsider(publicPage.id, "/_executor/changes", {
          headers: {
            origin: `http://${webhookOnly.id.replace(/^app_/u, "app-")}.localhost:${new URL(target.metadata.origin).port}`,
            "sec-fetch-site": "same-site",
            "sec-fetch-mode": "cors",
          },
          headersOnly: true,
        });
        expect(fromAnotherApp.status).toBe(403);
        for (const [label, headers] of [
          ["an outsider's navigation", navigation],
          ["a fetch from the page", { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" }],
          ["another app's page", { "sec-fetch-site": "same-site", "sec-fetch-mode": "navigate" }],
        ] as const) {
          const link = yield* outsider(publicPage.id, "/_executor/accounts/link?name=slack", {
            headers: { ...headers },
          });
          expect(link.status, `/_executor/accounts/link from ${label}`).not.toBe(200);
          expect(link.status, `/_executor/accounts/link from ${label}`).not.toBe(303);
          expect([302, 401, 403], `/_executor/accounts/link from ${label}`).toContain(link.status);
        }
        expect([401, 403]).toContain((yield* outsider(publicPage.id, "/_executor/menubar")).status);
        expect([401, 403]).toContain((yield* outsider(publicPage.id, "/api/notes")).status);
        const publicRoute = yield* outsider(publicPage.id, "/book", { headers: navigation });
        expect(publicRoute.status).toBe(200);
        expect(publicRoute.text).toBe(publicIndex.text);
        expect((yield* outsider(publicPage.id, "/notes/42", { headers: navigation })).status).toBe(
          302,
        );
      }),
    ),
  );

  it.effect(scenarios.localAppsSessionStaysWithApp.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence,
          browser = yield* Browser;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const deploy = (name: string) =>
          Effect.gen(function* () {
            const reply = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", name, files: echoApp(name.toLowerCase().replace(/\W+/gu, "-")) },
              headers,
            );
            expect(reply.status, JSON.stringify(reply.body)).toBe(200);
            const { app } = yield* body(Deployed, reply);
            yield* Effect.addFinalizer(() =>
              session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
            );
            return app;
          });
        const first = yield* deploy("Echo one");
        const second = yield* deploy("Echo two");
        const port = new URL(target.metadata.origin).port;
        const firstOrigin = `http://${first.id.replace(/^app_/u, "app-")}.localhost:${port}`;

        const pairing = yield* body(
          Schema.Struct({ url: Schema.String }),
          yield* session.send("POST", "/auth/pair", undefined, headers),
        );
        yield* browser.use("Pair the browser", (page) => page.goto(pairing.url));
        yield* browser.use("Pairing finished", (page) =>
          page.getByRole("heading", { name: /^Apps/u }).waitFor(),
        );
        yield* browser.use("Sign in at the first app's address", (page) =>
          page.goto(`${firstOrigin}/echo`).then(() => page.getByText('"user":"local"').waitFor()),
        );
        const cookies = yield* browser.use("Read the first app's session", (page) =>
          page.context().cookies(firstOrigin),
        );
        const appCookie = cookies.find((cookie) => cookie.name.startsWith("executor_app_"));
        if (appCookie === undefined)
          return yield* Effect.die(new Error("Signing in set no app session cookie"));
        const cookie = `${appCookie.name}=${appCookie.value}`;

        const seen = yield* appAddress(target.metadata.origin, first.id, "/echo", {
          headers: {
            cookie,
            authorization: headers.authorization,
            "x-executor-identity": JSON.stringify({
              user: { id: "someone-else" },
              organization: { id: "elsewhere" },
            }),
          },
        });
        expect(seen.status, seen.text).toBe(200);
        const echoed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Echo))(seen.text);
        yield* evidence.json("what-the-app-saw.json", echoed);
        expect(echoed.user).toBe("local");
        expect(Object.keys(echoed.headers)).not.toContain("cookie");
        expect(Object.keys(echoed.headers)).not.toContain("authorization");
        expect(JSON.stringify(echoed.headers)).not.toContain(appCookie.value);
        expect(JSON.stringify(echoed.headers)).not.toContain(Redacted.value(target.apiKey));
        expect(JSON.stringify(echoed.headers)).not.toContain("someone-else");

        const elsewhere = yield* appAddress(target.metadata.origin, second.id, "/echo", {
          headers: { cookie },
        });
        yield* evidence.json("replayed-at-another-app.json", {
          status: elsewhere.status,
          text: elsewhere.text,
        });
        expect(elsewhere.text).not.toContain('"user":"local"');
        expect([401, 302, 403]).toContain(elsewhere.status);

        const detailPath = `/dashboard/api/apps/${first.id}`;
        expect((yield* session.send("GET", detailPath, undefined, headers)).status).toBe(200);
        expect((yield* session.send("GET", "/v1/apps", undefined, headers)).status).toBe(200);
        const asDashboard = yield* session.send("GET", detailPath, undefined, {
          cookie: `${cookie}; executor_session_${port}=${appCookie.value}`,
        });
        yield* evidence.json("replayed-at-the-product.json", { status: asDashboard.status });
        expect([401, 403]).toContain(asDashboard.status);
        const asBearer = yield* session.send("GET", "/v1/apps", undefined, {
          authorization: `Bearer ${appCookie.value}`,
        });
        expect([401, 403]).toContain(asBearer.status);
      }),
    ),
  );

  it.effect(scenarios.localAppsAddressMethods.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence,
          browser = yield* Browser;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const deployed = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Methods", files: methodsApp("methods") },
          headers,
        );
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const { app } = yield* body(Deployed, deployed);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const port = new URL(target.metadata.origin).port;
        const appOrigin = `http://${app.id.replace(/^app_/u, "app-")}.localhost:${port}`;
        const startedAt = Date.now();

        const pairing = yield* body(
          Schema.Struct({ url: Schema.String }),
          yield* session.send("POST", "/auth/pair", undefined, headers),
        );
        yield* browser.use("Pair the browser", (page) => page.goto(pairing.url));
        yield* browser.use("Pairing finished", (page) =>
          page.getByRole("heading", { name: /^Apps/u }).waitFor(),
        );
        yield* browser.use("Sign in at the app's address", (page) =>
          page.goto(`${appOrigin}/closed`).then(() => page.getByText('"method":"GET"').waitFor()),
        );
        const cookies = yield* browser.use("Read the app session", (page) =>
          page.context().cookies(appOrigin),
        );
        const appCookie = cookies.find((cookie) => cookie.name.startsWith("executor_app_"));
        if (appCookie === undefined)
          return yield* Effect.die(new Error("Signing in set no app session cookie"));
        const cookie = `${appCookie.name}=${appCookie.value}`;

        const send = (
          method: string,
          path: string,
          signedIn: boolean,
          payload?: string,
          framing: Record<string, string> = payload === undefined
            ? {}
            : { "content-length": String(new TextEncoder().encode(payload).length) },
        ) =>
          appAddress(target.metadata.origin, app.id, path, {
            method,
            headers: {
              ...(signedIn ? { cookie, origin: appOrigin } : {}),
              ...(payload === undefined ? {} : { "content-type": "application/octet-stream" }),
              ...framing,
            },
            ...(payload === undefined ? {} : { body: payload }),
          });
        const outcomes: Array<{ method: string; path: string; signedIn: boolean; status: number }> =
          [];
        for (const signedIn of [false, true])
          for (const path of ["/open", "/closed"])
            for (const method of TABLE_METHODS) {
              const payload = method === "GET" ? undefined : `${method} ${path}`;
              const reply = yield* send(method, path, signedIn, payload);
              outcomes.push({ method, path, signedIn, status: reply.status });
              if (path === "/open" || signedIn) {
                expect(
                  reply.status,
                  `${method} ${path} signed in: ${signedIn}: ${reply.text}`,
                ).toBe(207);
                const answered = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Answered))(
                  reply.text,
                );
                expect(answered).toEqual({
                  method,
                  bytes: payload === undefined ? 0 : new TextEncoder().encode(payload).length,
                });
              } else
                expect([401, 302, 403], `${method} ${path} with no session`).toContain(
                  reply.status,
                );
            }
        const large = "x".repeat(4 * 1024 * 1024);
        const big = yield* send("POST", "/open", false, large, {
          "content-length": String(large.length),
          expect: "100-continue",
        });
        expect(big.status, big.text).toBe(207);
        expect(JSON.parse(big.text)).toEqual({ method: "POST", bytes: large.length });
        const chunked = yield* send("PUT", "/open", false, "sent in chunks", {
          "transfer-encoding": "chunked",
        });
        expect(chunked.status, chunked.text).toBe(207);
        expect(JSON.parse(chunked.text)).toEqual({ method: "PUT", bytes: 14 });
        yield* evidence.json("outcomes.json", outcomes);

        const Recorded = Schema.Struct({
          calls: Schema.Array(
            Schema.Struct({ kind: Schema.String, name: Schema.NullOr(Schema.String) }),
          ),
        });
        const recorded = yield* body(
          Recorded,
          yield* session.send(
            "GET",
            `/api/apps/${app.id}/records/calls?kind=request&since=${new Date(startedAt).toISOString()}&limit=200`,
            undefined,
            headers,
          ),
        );
        const names = recorded.calls.map((call) => call.name ?? "").sort();
        yield* evidence.json("recorded.json", names);
        const expected = [
          ...TABLE_METHODS.map((method) => `${method} /open`),
          ...TABLE_METHODS.map((method) => `${method} /open`),
          ...TABLE_METHODS.map((method) => `${method} /closed`),
          "GET /closed",
          "POST /open",
          "PUT /open",
        ].sort();
        expect(names).toEqual(expected);
      }),
    ),
  );
  it.effect(scenarios.localAppsPageForms.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          browser = yield* Browser,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = yield* exampleFiles;
        const { notBuilt, page: deployable } = yield* pageSource(scenarios.localAppsPageForms);
        const port = new URL(target.metadata.origin).port;
        const originOf = (app: string) =>
          `http://${app.replace(/^app_/u, "app-")}.localhost:${port}`;
        const form = (action: string) =>
          `<!doctype html><title>Form</title><form method="post" action="${action}"><input name="note" value="hello"><button>Send</button></form>\n`;
        const deploy = (
          name: string,
          publicPaths: ReadonlyArray<string>,
          pages: ReadonlyArray<{ readonly path: string; readonly content: string }>,
        ) =>
          Effect.gen(function* () {
            const files = [
              ...example.map((file) =>
                file.path === "index.ts"
                  ? {
                      ...file,
                      content: file.content
                        .replace(
                          'Access.declare({ public: ["/webhooks/ping"] })',
                          `Access.declare({ public: ${JSON.stringify(publicPaths)} })`,
                        )
                        .replace(
                          '  HttpRouter.add(\n    "POST",\n    "/webhooks/ping",',
                          '  HttpRouter.add(\n    "POST",\n    "/forms/note",\n    Effect.gen(function* () {\n      const request = yield* HttpServerRequest.HttpServerRequest;\n      return HttpServerResponse.text("noted: " + (yield* request.text));\n    }).pipe(Effect.orDie),\n  ),\n  HttpRouter.add(\n    "POST",\n    "/webhooks/ping",',
                        ),
                    }
                  : file,
              ),
              ...pages,
            ];
            expect(files.find((file) => file.path === "index.ts")?.content).toContain(
              '"/forms/note"',
            );
            const reply = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", name, files },
              headers,
            );
            expect(reply.status, JSON.stringify(reply.body)).toBe(200);
            const { app, warnings } = yield* body(Deployed, reply);
            yield* Effect.addFinalizer(() =>
              session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
            );
            if (notBuilt === undefined) return app.id;
            yield* expectPageNotBuilt(notBuilt, {
              warnings,
              pageStatus: (yield* appAddress(target.metadata.origin, app.id, "/form.html")).status,
              serverLog: `${target.directory}/server.log`,
            });
            const built = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", app: app.id, files: yield* deployable(files) },
              headers,
            );
            expect(built.status, "the page the deployer built deploys as it is").toBe(200);
            expect((yield* body(Deployed, built)).warnings ?? []).toEqual([]);
            return app.id;
          });
        const members = yield* deploy(
          "Member form",
          ["/webhooks/ping"],
          [{ path: "ui/public/form.html", content: form("/forms/note") }],
        );
        const outside = yield* deploy(
          "Public form",
          ["/form.html", "/elsewhere.html", "/webhooks/ping"],
          [
            { path: "ui/public/form.html", content: form("/webhooks/ping") },
            {
              path: "ui/public/elsewhere.html",
              content: form(`${originOf(members)}/forms/note`),
            },
          ],
        );

        const served = yield* appAddress(target.metadata.origin, outside, "/form.html");
        expect(served.status).toBe(200);
        expect(served.headers["referrer-policy"]).toBe("same-origin");

        const submit = (what: string, address: string) =>
          browser.use(what, (page) =>
            page
              .goto(address)
              .then(() =>
                Promise.all([
                  page.waitForResponse((response) => response.request().method() === "POST"),
                  page.getByRole("button", { name: "Send" }).click(),
                ]).then(([response]) =>
                  Promise.all([
                    response.request().headerValue("origin"),
                    response.text(),
                    response.status(),
                  ]).then(([origin, text, status]) => ({ origin, text, status })),
                ),
              ),
          );

        const publicPost = yield* submit(
          "Send the public page's form",
          `${originOf(outside)}/form.html`,
        );
        expect(publicPost.origin, "the form's POST carries the app's own origin").toBe(
          originOf(outside),
        );
        expect(publicPost.status).toBe(200);
        expect(publicPost.text, "the public form reaches the app").toBe("received");

        const pairing = yield* body(
          Schema.Struct({ url: Schema.String }),
          yield* session.send("POST", "/auth/pair", undefined, headers),
        );
        yield* browser.use("Pair the browser", (page) => page.goto(pairing.url));
        yield* browser.use("Pairing finished", (page) =>
          page.getByRole("heading", { name: /^Apps/u }).waitFor(),
        );
        yield* browser.use("Sign in to the member app", (page) => page.goto(originOf(members)));
        const memberPost = yield* submit(
          "Send the member page's form",
          `${originOf(members)}/form.html`,
        );
        expect(memberPost.origin).toBe(originOf(members));
        expect(memberPost.status).toBe(200);
        expect(memberPost.text, "a member's form reaches the app").toBe("noted: note=hello");

        const elsewherePost = yield* submit(
          "Send a form at the member app from another app's page",
          `${originOf(outside)}/elsewhere.html`,
        );
        yield* evidence.json("form-posts.json", { publicPost, memberPost, elsewherePost });
        expect(
          elsewherePost.origin,
          "towards another origin the page's referrer policy gives away nothing, so the form posts with Origin: null",
        ).toBe("null");
        expect(
          elsewherePost.text,
          "a form from another origin does not reach the app",
        ).not.toContain("noted:");
        expect(elsewherePost.status).toBeGreaterThanOrEqual(400);
      }),
    ),
  );
  it.effect(scenarios.localAppsPublicPathRateLimit.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const reply = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Rate limited", files: yield* exampleFiles },
          headers,
        );
        expect(reply.status, JSON.stringify(reply.body)).toBe(200);
        const { app } = yield* body(
          Schema.Struct({ app: Schema.Struct({ id: Schema.String }) }),
          reply,
        );
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const write = appAddress(target.metadata.origin, app.id, "/webhooks/ping", {
          method: "POST",
          body: "ping",
        });
        const started = yield* Clock.currentTimeMillis;
        const answers: Array<Effect.Success<typeof write>> = [];
        while (answers.length < 40 && answers.at(-1)?.status !== 429) answers.push(yield* write);
        const seconds = ((yield* Clock.currentTimeMillis) - started) / 1000;
        yield* evidence.json("public-writes.json", {
          seconds,
          answers: answers.map((answer) => ({
            status: answer.status,
            retryAfter: answer.headers["retry-after"] ?? null,
            text: answer.text,
          })),
        });
        const admitted = answers.slice(0, -1);
        const limited = answers.at(-1)!;
        expect(
          limited.status,
          "a write from the same address is refused once the limit is passed",
        ).toBe(429);
        expect(
          admitted.map((answer) => [answer.status, answer.text]),
          "every write before it reached the app",
        ).toEqual(admitted.map(() => [200, "received"]));
        expect(
          admitted.length,
          "at least the ten writes a minute allows reach the app",
        ).toBeGreaterThanOrEqual(10);
        expect(
          admitted.length,
          "no more than ten, plus the one the limit refills every six seconds the writes took",
        ).toBeLessThanOrEqual(10 + Math.floor(seconds / 6));
        expect(Number(limited.headers["retry-after"])).toBeGreaterThanOrEqual(1);
        const refused = JSON.parse(limited.text) as {
          readonly _tag: string;
          readonly retryAfterSeconds: number;
        };
        expect(refused._tag).toBe("RateLimited");
        expect(refused.retryAfterSeconds).toBe(Number(limited.headers["retry-after"]));
      }),
    ),
  );
  it.effect(scenarios.localAppsNoServiceWorker.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          browser = yield* Browser,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const reply = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Service worker",
            files: [
              manifest,
              {
                path: "index.ts",
                content: `import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/", "/sw.js"] });
export const app = HttpRouter.add("GET", "/ping", Effect.succeed(HttpServerResponse.text("pong")));
`,
              },
              {
                path: "ui/dist/index.html",
                content: "<!doctype html><title>Service worker</title>\n",
              },
              { path: "ui/dist/sw.js", content: "self.addEventListener('fetch', () => {});\n" },
            ],
          },
          headers,
        );
        expect(reply.status, JSON.stringify(reply.body)).toBe(200);
        const { app } = yield* body(
          Schema.Struct({ app: Schema.Struct({ id: Schema.String }) }),
          reply,
        );
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const port = new URL(target.metadata.origin).port;
        const origin = `http://${app.id.replace(/^app_/u, "app-")}.localhost:${port}`;
        const registered = yield* browser.use(
          "The app's page tries to register a service worker",
          (page) =>
            page.goto(`${origin}/`).then(() =>
              page.evaluate(() =>
                navigator.serviceWorker.register("/sw.js").then(
                  () => "registered",
                  (error: unknown) => `refused: ${String(error)}`,
                ),
              ),
            ),
        );
        yield* evidence.json("service-worker.json", { registered });
        expect(registered, "an app's address cannot register a service worker").toMatch(
          /^refused/u,
        );
      }),
    ),
  );
});
