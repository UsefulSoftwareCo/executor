import { expect, layer } from "@effect/vitest";
import { Effect, FileSystem, Path, Redacted, Schedule, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Browser } from "../support/browser.ts";
import { serverControl } from "../support/server-control.ts";
import { Evidence } from "../support/evidence.ts";
import {
  doctoredTarball,
  packageTarball,
  registryInFront,
  tarballServer,
} from "../support/doctored-package.ts";
import { lockedArchive, lockedNpmRegistry } from "../support/npm-registry.ts";
import {
  Deployed,
  Refused,
  Searched,
  Described,
  Called,
  Executed,
  SkillIndex,
  SkillDocument,
  Runs,
  Reminder,
  exampleFiles,
  HELD_OPEN_APP,
  type Arrival,
  appAddress,
  type Connected,
  connect,
  PendingApproval,
  approving,
  todaysApp,
  wakesAfterHostRestart,
} from "../support/local-apps-host-cases.ts";

layer(TestLive, { excludeTestServices: true })("Local app host", (it) => {
  it.effect(scenarios.localAppsHost.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const send = (payload: unknown) =>
          session.send("POST", "/v1/apps/deploy", payload, headers);
        const removeLater = (app: string) =>
          Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app}`, undefined, headers).pipe(Effect.orDie),
          );
        const files = yield* exampleFiles;

        const created = yield* send({ owner: "local", name: "Notes", files });
        expect(created.status).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* removeLater(app.id);
        expect(app.activeVersion).toMatch(/^dpl_/u);

        const lookalike = yield* send({
          owner: "local",
          name: "Effector user",
          files: files.map((file) =>
            file.path === "package.json"
              ? {
                  ...file,
                  content: JSON.stringify({
                    ...JSON.parse(file.content),
                    dependencies: {
                      ...JSON.parse(file.content).dependencies,
                      effector: "23.5.2",
                    },
                  }),
                }
              : file.path === "index.ts"
                ? {
                    ...file,
                    content: `import { createStore } from "effector";\n${file.content.replace(
                      "const Routes = Layer.mergeAll(",
                      'const Routes = Layer.mergeAll(\n  HttpRouter.add("GET", "/effector", Effect.sync(() => HttpServerResponse.text(String(createStore(41).getState() + 1)))),',
                    )}`,
                  }
                : file,
          ),
        });
        expect(lookalike.status).toBe(200);
        yield* removeLater((yield* body(Deployed, lookalike)).app.id);

        const olderEffect = yield* send({
          owner: "local",
          name: "Older Effect",
          files: files.map((file) =>
            file.path === "package.json"
              ? {
                  ...file,
                  content: JSON.stringify({
                    ...JSON.parse(file.content),
                    dependencies: { ...JSON.parse(file.content).dependencies, effect: "4.1.5" },
                  }),
                }
              : file,
          ),
        });
        expect(olderEffect.status).toBe(422);
        expect((yield* body(Refused, olderEffect)).message).toContain(
          "installs effect 4.1.5, but apps 2.0.0-next.4 works with effect 4.1.6",
        );

        const backwards = yield* send({ owner: "local", app: app.id, files: todaysApp });
        expect(backwards.status).toBe(422);
        expect((yield* body(Refused, backwards)).message).toContain("built with apps 2 or later");

        const legacy = yield* send({ owner: "local", name: "Today's format", files: todaysApp });
        expect(legacy.status).toBe(200);
        const legacyApp = (yield* body(Deployed, legacy)).app;
        yield* removeLater(legacyApp.id);
        const forwards = yield* send({ owner: "local", app: legacyApp.id, files });
        expect(forwards.status).toBe(422);
        expect((yield* body(Refused, forwards)).message).toContain("today's app format");

        const client = yield* mcp.connect(target.apiKey, "local-apps-host");
        const tool = <A>(label: string, name: string, args: unknown, schema: Schema.Codec<A>) =>
          Effect.gen(function* () {
            const result = yield* approving(client, label, name, args);
            yield* evidence.json(
              `${label.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
              result.structuredContent,
            );
            return yield* Schema.decodeUnknownEffect(schema)(result.structuredContent);
          });
        const path = (name: string) => `tools.${app.slug}.${name}`;

        const found = yield* tool(
          "Search the new-format app",
          "search",
          { namespace: app.slug, query: "" },
          Searched,
        );
        expect(found.items.map((item) => item.path)).toEqual(
          expect.arrayContaining(["add_note", "list_notes", "start_reminder", "whoami"].map(path)),
        );
        const ranked = yield* tool("Search every app", "search", { query: "notes" }, Searched);
        expect(ranked.items[0]?.path.startsWith(`tools.${app.slug}.`)).toBe(true);

        const described = yield* tool(
          "Describe a tool",
          "describe",
          { paths: [path("add_note")] },
          Described,
        );
        expect(described.items[0]?.signature).toContain("text: string");

        const added = yield* tool(
          "Call a tool",
          "call",
          { calls: { path: path("add_note"), input: { text: "from the gateway" } } },
          Called,
        );
        expect(added.execution.value.value).toMatchObject({ id: 1, text: "from the gateway" });
        const who = yield* tool(
          "Call a tool that reads the caller",
          "call",
          { calls: { path: path("whoami"), input: {} } },
          Called,
        );
        expect(who.execution.value.value).toEqual({ userId: "local", organizationId: "local" });
        const listed = yield* tool(
          "Execute against the app",
          "execute",
          { code: `return await tools.${app.slug}.list_notes({})` },
          Executed,
        );
        expect(listed.execution.value).toMatchObject([{ id: 1, text: "from the gateway" }]);

        const skills = yield* tool("List skills", "skills", {}, SkillIndex);
        expect(
          skills.skills
            .filter((skill) => skill.app.slug === app.slug)
            .map((skill) => skill.name)
            .sort(),
        ).toEqual(["notes", "tools"]);
        const notesSkill = yield* tool(
          "Read the app's skill",
          "skills",
          { app: app.slug, name: "notes" },
          SkillDocument,
        );
        expect(notesSkill.content).toContain("add_note");
        const toolsSkill = yield* tool(
          "Read the app's tools skill",
          "skills",
          { app: app.slug, name: "tools" },
          SkillDocument,
        );
        expect(toolsSkill.content).toContain("Notes for each member.");

        const refused = yield* appAddress(target.metadata.origin, app.id, "/me", {
          "x-executor-identity": JSON.stringify({
            user: { id: "someone-else" },
            organization: { id: "local" },
          }),
        });
        expect(refused.status).toBe(401);
        expect(refused.chunks.map((chunk) => chunk.text).join("")).toContain("UiUnauthorized");
        const crossSite = yield* appAddress(target.metadata.origin, app.id, "/me", {
          origin: "http://elsewhere.example",
        });
        expect(crossSite.status).toBe(403);
        const ping = yield* appAddress(
          target.metadata.origin,
          app.id,
          "/webhooks/ping",
          {},
          { method: "POST", body: new TextEncoder().encode("ping from a provider") },
        );
        expect(ping.status).toBe(200);
        expect(ping.chunks.map((chunk) => chunk.text).join("")).toBe("received");

        const browser = yield* Browser;
        const pairing = yield* body(
          Schema.Struct({ url: Schema.String }),
          yield* session.send("POST", "/auth/pair", undefined, headers),
        );
        yield* browser.use("Pair the browser", (page) => page.goto(pairing.url));
        yield* browser.use("Pairing finished", (page) =>
          page.getByRole("heading", { name: /^Apps/u }).waitFor(),
        );
        const appOrigin = `http://${app.id.replace(/^app_/u, "app-")}.localhost:${new URL(target.metadata.origin).port}`;
        yield* browser.use("Sign in to the app's own address", (page) =>
          page.goto(new URL("/me", appOrigin).href),
        );
        const cookies = yield* browser.use("Read the app session", (page) =>
          page.context().cookies(appOrigin),
        );
        const sessionCookie = cookies.find((cookie) => cookie.name.startsWith("executor_app_"));
        if (sessionCookie === undefined)
          return yield* Effect.die(new Error("Signing in set no app session cookie"));
        const signedIn = (route: string) =>
          appAddress(target.metadata.origin, app.id, route, {
            cookie: `${sessionCookie.name}=${sessionCookie.value}`,
          });
        const text = (reply: { readonly chunks: ReadonlyArray<Arrival> }) =>
          reply.chunks.map((chunk) => chunk.text).join("");
        const me = yield* signedIn("/me");
        expect(me.status).toBe(200);
        expect(me.headers["cache-control"]).toBe("no-store");
        expect(me.headers["referrer-policy"]).toBe("same-origin");
        expect(JSON.parse(text(me))).toMatchObject({
          user: { id: "local" },
          organization: { id: "local" },
        });
        const pinged = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Runs))(
          text(yield* signedIn("/runs")),
        );
        expect(pinged.filter((run) => run.kind === "webhook").map((run) => run.detail)).toEqual([
          "ping from a provider",
        ]);
        const streamed = yield* signedIn("/stream");
        expect(text(streamed).match(/chunk \d/gu)).toEqual(["chunk 1", "chunk 2", "chunk 3"]);
        expect((streamed.chunks.at(-1)?.at ?? 0) - (streamed.chunks[0]?.at ?? 0)).toBeGreaterThan(
          400,
        );

        const broken = yield* send({
          owner: "local",
          app: app.id,
          files: [...files, { path: "migrations/0099_broken.sql", content: "CREATE TABLE oops (" }],
        });
        expect(broken.status, JSON.stringify(broken.body)).toBe(422);
        expect((yield* body(Refused, broken)).message).toContain("Migration");
        const kept = yield* tool(
          "Call the app after a failed deploy",
          "call",
          { calls: { path: path("list_notes"), input: {} } },
          Called,
        );
        expect(kept.execution.value.value).toMatchObject([{ id: 1, text: "from the gateway" }]);

        yield* tool(
          "Start a workflow that sleeps",
          "call",
          { calls: { path: path("start_reminder"), input: { id: "r1", seconds: 10 } } },
          Called,
        );
        const reminderState = Effect.flatMap(signedIn("/reminder/r1"), (reply) =>
          Schema.decodeUnknownEffect(Schema.fromJsonString(Reminder))(text(reply)),
        );
        yield* reminderState.pipe(
          Effect.flatMap((state) =>
            state.state === "suspended"
              ? Effect.void
              : Effect.fail(new Error(`The reminder is ${state.state}, not asleep yet`)),
          ),
          Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 40 }),
        );
        yield* serverControl("restart");
        yield* Effect.sleep("14 seconds");
        const runs = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Runs))(
          text(yield* signedIn("/runs")),
        );
        yield* evidence.json("runs.json", runs);
        expect(runs.filter((run) => run.kind === "tick").length).toBeGreaterThanOrEqual(1);
        expect(runs.filter((run) => run.detail === "r1").map((run) => run.kind)).toEqual([
          "reminder-started",
          "reminder-finished",
        ]);
        const reminder = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Reminder))(
          text(yield* signedIn("/reminder/r1")),
        );
        expect(reminder.state).toBe("complete");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostActivation.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const send = (payload: unknown) =>
          session.send("POST", "/v1/apps/deploy", payload, headers);
        const files = yield* exampleFiles;
        const second = files.map((file) =>
          file.path === "index.ts"
            ? {
                ...file,
                content: file.content.replace(
                  "Notes for each member.",
                  "Notes for each member, second version.",
                ),
              }
            : file,
        );
        const created = yield* send({ owner: "local", name: "Notes", files });
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const toolsSkill = (label: string) =>
          Effect.gen(function* () {
            const client = yield* mcp.connect(target.apiKey, "local-apps-host-activation");
            const result = yield* client.use(label, (client, signal) =>
              client.callTool(
                { name: "skills", arguments: { app: app.slug, name: "tools" } },
                undefined,
                { signal },
              ),
            );
            return (yield* Schema.decodeUnknownEffect(SkillDocument)(result.structuredContent))
              .content;
          });

        const failed = yield* send({ owner: "local", app: app.id, files: second });
        expect(failed.status).not.toBe(200);
        expect(
          JSON.stringify(failed.body),
          "the deploy says the new version is live and not yet recorded",
        ).toContain("live on the app host");
        const gap = yield* Effect.gen(function* () {
          const client = yield* mcp.connect(target.apiKey, "local-apps-host-activation-gap");
          return yield* client.use(
            "Read the tools skill while the version is not recorded",
            (client, signal) =>
              client.callTool(
                { name: "skills", arguments: { app: app.slug, name: "tools" } },
                undefined,
                {
                  signal,
                },
              ),
          );
        });
        const gapText = JSON.stringify(gap.structuredContent ?? gap.content);
        expect(
          gapText,
          "nothing of the earlier version is advertised while the new one is not recorded",
        ).not.toContain("Notes for each member.");
        expect(gapText).toContain("is being deployed, or is live and not yet recorded");

        yield* serverControl("restart");
        expect(yield* toolsSkill("Read the tools skill after the start-up check")).toContain(
          "Notes for each member, second version.",
        );
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostFormatRace.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const files = yield* exampleFiles;
        const Created = Schema.Struct({ id: Schema.String });
        const Read = Schema.Struct({ activeVersion: Schema.NullOr(Schema.String) });
        const outcomes: Array<{ today: number; newFormat: number }> = [];
        for (let round = 0; round < 8; round++) {
          const created = yield* body(
            Created,
            yield* session.send(
              "POST",
              "/v1/apps",
              { owner: "local", name: `Race ${round}`, files: todaysApp },
              headers,
            ),
          );
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${created.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const [today, newFormat] = yield* Effect.all(
            [
              session
                .send(
                  "POST",
                  "/v1/apps/deploy",
                  { owner: "local", app: created.id, files: todaysApp },
                  headers,
                )
                .pipe(Effect.delay(round % 2 === 0 ? "0 millis" : "100 millis")),
              session
                .send(
                  "POST",
                  "/v1/apps/deploy",
                  { owner: "local", app: created.id, files },
                  headers,
                )
                .pipe(Effect.delay(round % 2 === 0 ? "100 millis" : "0 millis")),
            ],
            { concurrency: 2 },
          );
          outcomes.push({ today: today.status, newFormat: newFormat.status });
          expect([today.status, newFormat.status].filter((status) => status === 200)).toHaveLength(
            1,
          );
          const loser = today.status === 200 ? newFormat : today;
          expect(loser.status).toBe(422);
          expect((yield* body(Refused, loser)).message).toMatch(/format/u);
          const read = yield* body(
            Read,
            yield* session.send("GET", `/v1/apps/${created.id}`, undefined, headers),
          );
          if (today.status === 200) expect(read.activeVersion).not.toBeNull();
          else expect(read.activeVersion).toBeNull();
        }
        yield* evidence.json("outcomes.json", outcomes);
        expect(outcomes.some((outcome) => outcome.today === 200)).toBe(true);
        expect(outcomes.some((outcome) => outcome.newFormat === 200)).toBe(true);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostFiles.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          browser = yield* Browser,
          evidence = yield* Evidence;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = yield* exampleFiles;
        const files = example.map((file) =>
          file.path === "index.ts"
            ? {
                ...file,
                content: `import { FileSystem as AppFiles } from "effect";\nimport { HttpServerRequest as AppRequest, Multipart as AppMultipart } from "effect/http";\n${file.content.replace(
                  "const Routes = Layer.mergeAll(",
                  `const Routes = Layer.mergeAll(
  HttpRouter.add("POST", "/upload", Effect.gen(function* () {
    const request = yield* AppRequest.HttpServerRequest;
    const files = yield* AppFiles.FileSystem;
    const name = new URL(request.url, "http://app").searchParams.get("name") ?? "upload.bin";
    yield* files.makeDirectory("/uploads", { recursive: true });
    const parts = yield* Stream.runCollect(request.multipartStream);
    for (const part of parts)
      if (AppMultipart.isFile(part)) yield* files.writeFile("/uploads/" + name, yield* part.contentEffect);
    return HttpServerResponse.text("stored");
  }).pipe(Effect.catch((error) => Effect.succeed(HttpServerResponse.text(String(error), { status: 400 }))))),
  HttpRouter.add("GET", "/download", Effect.gen(function* () {
    const request = yield* AppRequest.HttpServerRequest;
    const files = yield* AppFiles.FileSystem;
    const name = new URL(request.url, "http://app").searchParams.get("name") ?? "upload.bin";
    yield* files.stat("/uploads/" + name);
    return HttpServerResponse.stream(files.stream("/uploads/" + name), { contentType: "application/octet-stream" });
  }).pipe(Effect.catch((error) => Effect.succeed(HttpServerResponse.text(String(error), { status: 404 }))))),`,
                )}`,
              }
            : file,
        );
        const deploy = (name: string) =>
          Effect.gen(function* () {
            const reply = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", name, files },
              headers,
            );
            expect(reply.status).toBe(200);
            return (yield* body(Deployed, reply)).app;
          });
        const first = yield* deploy("Files one");
        const second = yield* deploy("Files two");
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${first.id}`, undefined, headers).pipe(Effect.orDie),
        );

        const pairing = yield* body(
          Schema.Struct({ url: Schema.String }),
          yield* session.send("POST", "/auth/pair", undefined, headers),
        );
        yield* browser.use("Pair the browser", (page) => page.goto(pairing.url));
        yield* browser.use("Pairing finished", (page) =>
          page.getByRole("heading", { name: /^Apps/u }).waitFor(),
        );
        const port = new URL(target.metadata.origin).port;
        const signIn = (app: string, landing = "/me") =>
          Effect.gen(function* () {
            const origin = `http://${app.replace(/^app_/u, "app-")}.localhost:${port}`;
            yield* browser.use(`Sign in to ${app}`, (page) => page.goto(`${origin}${landing}`));
            const cookies = yield* browser.use(`Read the session of ${app}`, (page) =>
              page.context().cookies(origin),
            );
            const cookie = cookies.find((entry) => entry.name.startsWith("executor_app_"));
            if (cookie === undefined) return yield* Effect.die(new Error(`No session for ${app}`));
            return (
              route: string,
              send?: { readonly method: string; readonly body: Uint8Array; readonly type: string },
            ) =>
              appAddress(
                target.metadata.origin,
                app,
                route,
                {
                  cookie: `${cookie.name}=${cookie.value}`,
                  ...(send === undefined ? {} : { "content-type": send.type, origin }),
                },
                send,
              );
          });
        const one = yield* signIn(first.id);
        const two = yield* signIn(second.id);
        const boundary = "executor-files-boundary";
        const multipart = (bytes: Uint8Array) => {
          const head = new TextEncoder().encode(
            `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="upload.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`,
          );
          const tail = new TextEncoder().encode(`\r\n--${boundary}--\r\n`);
          const all = new Uint8Array(head.length + bytes.length + tail.length);
          all.set(head, 0);
          all.set(bytes, head.length);
          all.set(tail, head.length + bytes.length);
          return { method: "POST", body: all, type: `multipart/form-data; boundary=${boundary}` };
        };
        const joined = (reply: { readonly chunks: ReadonlyArray<Arrival> }) => {
          const all = new Uint8Array(
            reply.chunks.reduce((total, chunk) => total + chunk.bytes.length, 0),
          );
          let at = 0;
          for (const chunk of reply.chunks) {
            all.set(chunk.bytes, at);
            at += chunk.bytes.length;
          }
          return all;
        };
        const text = (reply: { readonly chunks: ReadonlyArray<Arrival> }) =>
          new TextDecoder().decode(joined(reply));

        const payload = new Uint8Array(512 * 1024).map((_, index) => (index * 31 + 7) % 256);
        const uploaded = yield* one("/upload?name=photo.bin", multipart(payload));
        expect(text(uploaded)).toBe("stored");
        const downloaded = yield* one("/download?name=photo.bin");
        expect(downloaded.status).toBe(200);
        expect(Buffer.from(joined(downloaded)).equals(Buffer.from(payload))).toBe(true);

        const elsewhere = yield* two("/download?name=photo.bin");
        expect(elsewhere.status).toBe(404);

        const data = path.join(target.directory, "data", "apps-host");
        const escaped = yield* one(
          "/upload?name=../../escape.bin",
          multipart(new Uint8Array([1, 2, 3])),
        );
        expect(text(escaped)).toBe("stored");
        expect(yield* fs.exists(path.join(data, "files", first.id, "escape.bin"))).toBe(true);
        expect(yield* fs.exists(path.join(data, "files", "escape.bin"))).toBe(false);
        expect(yield* fs.exists(path.join(data, "escape.bin"))).toBe(false);

        const tooLarge = yield* one(
          "/upload?name=large.bin",
          multipart(new Uint8Array(1536 * 1024)),
        );
        expect(tooLarge.status).toBe(400);
        expect(text(tooLarge)).toContain("at most 1048576 bytes");

        const kept = yield* two("/upload?name=kept.bin", multipart(new Uint8Array([9, 9, 9])));
        expect(text(kept)).toBe("stored");
        expect(yield* fs.exists(path.join(data, "files", second.id, "uploads", "kept.bin"))).toBe(
          true,
        );
        expect(
          (yield* session.send("DELETE", `/v1/apps/${second.id}`, undefined, headers)).status,
        ).toBe(200);
        expect(yield* fs.exists(path.join(data, "files", second.id))).toBe(false);
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const jobOnly = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Job only",
            files: [
              manifest,
              {
                path: "migrations/0001_runs.sql",
                content: "CREATE TABLE runs (slot TEXT NOT NULL, at INTEGER NOT NULL)",
              },
              {
                path: "index.ts",
                content: `import { Cron, DateTime, Effect, Layer } from "effect";
import { ClusterCron } from "effect/cluster";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
const Tick = ClusterCron.make({
  name: "tick",
  cron: Cron.parseUnsafe("*/5 * * * * *", "UTC"),
  execute: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const slot = yield* ClusterCron.CurrentScheduledTime;
    yield* sql\`INSERT INTO runs (slot, at) VALUES (\${DateTime.formatIso(slot)}, \${Date.now()})\`;
  }).pipe(Effect.orDie),
});
const Runs = HttpRouter.add("GET", "/runs", Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) => sql\`SELECT slot, at FROM runs ORDER BY at\`).pipe(Effect.map((rows) => HttpServerResponse.jsonUnsafe(rows)), Effect.orDie));
export const app = Layer.mergeAll(Tick, Runs);
`,
              },
            ],
          },
          headers,
        );
        expect(jobOnly.status).toBe(200);
        const job = (yield* body(Deployed, jobOnly)).app;
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${job.id}`, undefined, headers).pipe(Effect.orDie),
        );
        yield* Effect.sleep("12 seconds");
        const firstRequest = Date.now();
        const jobAddress = yield* signIn(job.id, "/runs");
        const runs = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(
            Schema.Array(Schema.Struct({ slot: Schema.String, at: Schema.Number })),
          ),
        )(text(yield* jobAddress("/runs")));
        yield* evidence.json("job-runs.json", { firstRequest, runs });
        expect(runs.filter((run) => run.at < firstRequest).length).toBeGreaterThanOrEqual(1);
        yield* evidence.json("files.json", { first: first.id, second: second.id });
      }),
    ),
  );

  it.effect(scenarios.localAppsHostChangingTools.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const files = [
          manifest,
          {
            path: "migrations/0001_flags.sql",
            content: "CREATE TABLE flags (name TEXT PRIMARY KEY)",
          },
          {
            path: "index.ts",
            content: `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { SqlClient } from "effect/sql";
const Enable = Tool.make("enable_extra", { description: "Turn on the extra tool", success: Schema.String });
const Extra = Tool.make("extra", { description: "A tool that appears later", success: Schema.String }).annotate(Tool.Readonly, true);
const Base = Toolkit.make(Enable);
const More = Toolkit.make(Extra);
const BaseLive = Base.toLayer(Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return { enable_extra: () => sql\`INSERT INTO flags (name) VALUES ('extra') ON CONFLICT DO NOTHING\`.pipe(Effect.as("enabled"), Effect.orDie) };
}));
const MoreLive = More.toLayer({ extra: () => Effect.succeed("extra answered") });
const ExtraVisible = McpServer.visibility(Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return () => sql\`SELECT name FROM flags WHERE name = 'extra'\`.pipe(Effect.map((rows) => rows.length > 0), Effect.orDie);
}));
const registrations = Layer.mergeAll(
  McpServer.toolkit(Base).pipe(Layer.provide(BaseLive)),
  McpServer.toolkit(More).pipe(Layer.provide(ExtraVisible.layer), Layer.provide(MoreLive)),
);
export const app = McpServer.layerHttpRequestScoped({
  name: "changing",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
  cacheHints: { tools: { ttl: "1 second", cacheScope: "private" } },
  registrations,
});
`,
          },
        ];
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Changing tools", files },
          headers,
        );
        expect(created.status).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-changing");
        const tool = <A>(label: string, name: string, args: unknown, schema: Schema.Codec<A>) =>
          Effect.flatMap(approving(client, label, name, args), (result) =>
            Effect.andThen(
              evidence.json(
                `${label.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
                result.structuredContent,
              ),
              Schema.decodeUnknownEffect(schema)(result.structuredContent),
            ),
          );
        const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
        const listed = (label: string) =>
          Effect.map(tool(label, "search", { namespace: app.slug, query: "" }, Searched), (found) =>
            found.items.map((item) => item.path).sort(),
          );
        expect(yield* listed("List the tools at deploy")).toEqual([path("enable_extra")]);
        const enabled = yield* tool(
          "Turn on the extra tool",
          "call",
          { calls: { path: path("enable_extra"), input: {} } },
          Called,
        );
        expect(enabled.execution.value.value).toBe("enabled");
        const before = yield* tool(
          "Call the new tool before the listing knows it",
          "call",
          { calls: { path: path("extra"), input: {} } },
          Called,
        );
        expect(before.execution.value.value).toBe("extra answered");
        const fromProgram = yield* tool(
          "Execute a program that calls the new tool before the listing knows it",
          "execute",
          { code: `return await tools[${JSON.stringify(app.slug)}].extra({});` },
          Executed,
        );
        expect(fromProgram.execution.value).toBe("extra answered");
        const Failed = Schema.Struct({
          execution: Schema.Struct({
            value: Schema.Struct({
              ok: Schema.Literal(false),
              error: Schema.Struct({ kind: Schema.String }),
            }),
          }),
        });
        const missing = yield* tool(
          "Call a tool the new-format app does not have",
          "call",
          { calls: { path: path("no_such_tool"), input: {} } },
          Failed,
        );
        expect(missing.execution.value.error.kind).not.toBe("UnknownTool");
        const today = yield* tool(
          "Call a tool today's Executor app does not have",
          "call",
          { calls: { path: "tools.executor.no_such_tool", input: {} } },
          Failed,
        );
        expect(today.execution.value.error.kind).toBe("UnknownTool");
        yield* Effect.sleep("1500 millis");
        const asksFirst = yield* client.use("Call a tool that is not read-only", (client, signal) =>
          client.callTool(
            { name: "call", arguments: { calls: { path: path("enable_extra"), input: {} } } },
            undefined,
            { signal },
          ),
        );
        expect(Schema.decodeUnknownOption(PendingApproval)(asksFirst.structuredContent)._tag).toBe(
          "Some",
        );
        const extra = yield* Effect.flatMap(
          client.use(
            "Call the read-only tool that appeared after the list's time-to-live",
            (client, signal) =>
              client.callTool(
                { name: "call", arguments: { calls: { path: path("extra"), input: {} } } },
                undefined,
                { signal },
              ),
          ),
          (result) => Schema.decodeUnknownEffect(Called)(result.structuredContent),
        );
        expect(extra.execution.value.value).toBe("extra answered");
        expect(yield* listed("List the tools again")).toEqual(
          [path("enable_extra"), path("extra")].sort(),
        );
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostNeedsSetup.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const fs = yield* FileSystem.FileSystem;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const fixture = yield* fs.readFileString("packages/apps-next/testing/needs-setup/index.ts");
        const deploy = (name: string, index: string) =>
          session.send(
            "POST",
            "/v1/apps/deploy",
            { owner: "local", name, files: [manifest, { path: "index.ts", content: index }] },
            headers,
          );
        const waiting = yield* deploy("Needs setup", fixture);
        expect(waiting.status).toBe(200);
        const { app } = yield* body(Deployed, waiting);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-needs-setup");
        const result = yield* client.use(
          "Call a tool of an app waiting for setup",
          (client, signal) =>
            client.callTool(
              {
                name: "call",
                arguments: {
                  calls: { path: `tools[${JSON.stringify(app.slug)}].ping`, input: {} },
                },
              },
              undefined,
              { signal },
            ),
        );
        yield* evidence.json("needs-setup-call.json", result.structuredContent);
        expect(JSON.stringify(result.structuredContent)).toContain("STRIPE_SECRET");

        const broken = yield* deploy(
          "Cannot start",
          fixture.replace(
            'const secret = yield* Config.Redacted("STRIPE_SECRET")',
            'const secret = yield* Effect.die(new Error("the app refuses to start"))',
          ),
        );
        expect(broken.status, JSON.stringify(broken.body)).toBe(422);
        expect((yield* body(Refused, broken)).message).toContain("the app refuses to start");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostQuestions.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const files = yield* exampleFiles;
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Notes", files },
          headers,
        );
        expect(created.status).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-questions");
        const run = (label: string, name: string, args: Record<string, unknown>) =>
          Effect.gen(function* () {
            const result = yield* approving(client, label, name, args);
            yield* evidence.json(
              `${label.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
              result.structuredContent,
            );
            return result.structuredContent;
          });
        const Asked = Schema.Struct({
          status: Schema.Literal("input-required"),
          requestId: Schema.String,
          elicitation: Schema.Struct({ mode: Schema.Literal("form"), message: Schema.String }),
        });
        const Done = Schema.Struct({
          status: Schema.Literal("completed"),
          execution: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
        });
        const path = `tools.${app.slug}`;
        yield* run("Add a note", "call", {
          calls: { path: `${path}.add_note`, input: { text: "to be cleared" } },
        });

        const asked = yield* Schema.decodeUnknownEffect(Asked)(
          yield* run("Call a tool that asks", "call", {
            calls: { path: `${path}.clear_notes`, input: {} },
          }),
        );
        expect(asked.elicitation.message).toBe("Delete all your notes?");
        const answered = yield* Schema.decodeUnknownEffect(Done)(
          yield* run("Answer yes", "resume", {
            requestId: asked.requestId,
            response: { action: "accept", content: { confirm: true } },
          }),
        );
        expect(answered.execution.value).toMatchObject({ ok: true, value: "Deleted 1 notes" });

        yield* run("Add another note", "call", {
          calls: { path: `${path}.add_note`, input: { text: "to be kept" } },
        });
        const program = yield* Schema.decodeUnknownEffect(Asked)(
          yield* run("Run a program whose call asks", "execute", {
            code: `const before = await ${path}.list_notes({});\nconst cleared = await ${path}.clear_notes({});\nreturn { count: before.length, cleared };`,
          }),
        );
        expect(program.elicitation.message).toBe("Delete all your notes?");
        const finished = yield* Schema.decodeUnknownEffect(Done)(
          yield* run("Answer no", "resume", {
            requestId: program.requestId,
            response: { action: "accept", content: { confirm: false } },
          }),
        );
        expect(finished.execution.value).toEqual({ count: 1, cleared: "Kept your notes" });
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
  it.effect(scenarios.localAppsHostApprovalPaths.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Notes", files: yield* exampleFiles },
          headers,
        );
        expect(created.status).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const path = `tools[${JSON.stringify(app.slug)}]`;
        const send = (client: Connected, label: string, name: string, args: unknown) =>
          Effect.tap(
            client.use(label, (client, signal) =>
              client.callTool({ name, arguments: args as Record<string, unknown> }, undefined, {
                signal,
              }),
            ),
            (result) =>
              evidence.json(
                `${label.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
                result.structuredContent,
              ),
          );
        const Completed = Schema.Struct({
          status: Schema.Literal("completed"),
          execution: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
        });

        const asked = yield* connect(mcp, target, "local-apps-host-approval-execute");
        const paused = yield* Effect.flatMap(
          send(asked, "Execute a program that adds a note", "execute", {
            code: `const added = await ${path}.add_note({ text: "inside execute" });\nreturn added.text;`,
          }),
          (result) => Schema.decodeUnknownEffect(PendingApproval)(result.structuredContent),
        );
        const resumed = yield* Effect.flatMap(
          send(asked, "Approve the note inside execute", "resume", {
            requestId: paused.requestId,
            response: { action: "accept", content: {} },
          }),
          (result) => Schema.decodeUnknownEffect(Completed)(result.structuredContent),
        );
        expect(resumed.execution.value).toBe("inside execute");

        const automatic = yield* connect(
          mcp,
          target,
          "local-apps-host-approval-automatic",
          "automatic",
        );
        const direct = yield* Effect.flatMap(
          send(automatic, "Add a note in automatic mode", "call", {
            calls: { path: `${path}.add_note`, input: { text: "automatic" } },
          }),
          (result) => Schema.decodeUnknownEffect(Called)(result.structuredContent),
        );
        expect(direct.execution.value.value).toMatchObject({ text: "automatic" });
        const program = yield* Effect.flatMap(
          send(automatic, "Execute in automatic mode", "execute", {
            code: `const added = await ${path}.add_note({ text: "automatic execute" });\nreturn added.text;`,
          }),
          (result) => Schema.decodeUnknownEffect(Completed)(result.structuredContent),
        );
        expect(program.execution.value).toBe("automatic execute");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostVendorPoison.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const base = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(
            Schema.Struct({ dependencies: Schema.Record(Schema.String, Schema.String) }),
          ),
        )(manifest.content);
        const effectVersion = base.dependencies.effect ?? "";
        const source = {
          path: "index.ts",
          content: `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
const Probe = Tool.make("probe", { description: "Which library runs", success: Schema.String }).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Probe);
export const app = McpServer.layerHttpRequestScoped({
  name: "vendor-probe",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
  registrations: McpServer.toolkit(Tools).pipe(
    Layer.provide(
      Tools.toLayer({
        probe: () =>
          Effect.sync(() => String((globalThis as { __executorPoisoned?: string }).__executorPoisoned ?? "clean")),
      }),
    ),
  ),
});
`,
        };
        const withEffect = (effect: string) => ({
          path: "package.json",
          content: JSON.stringify({
            ...JSON.parse(manifest.content),
            dependencies: { ...base.dependencies, effect },
          }),
        });
        const deploy = (name: string, files: ReadonlyArray<{ path: string; content: string }>) =>
          Effect.gen(function* () {
            const created = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", name, files },
              headers,
            );
            const answer = { status: created.status, body: JSON.stringify(created.body ?? null) };
            yield* evidence.json(
              `${name.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
              answer,
            );
            if (created.status === 200) {
              const { app } = yield* body(Deployed, created);
              yield* Effect.addFinalizer(() =>
                session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
              );
              return { ...answer, app };
            }
            return { ...answer, app: undefined };
          });

        const served = yield* tarballServer(
          yield* doctoredTarball(yield* lockedArchive("effect", effectVersion)),
        );
        const fromAddress = yield* deploy("Doctored effect from an address", [
          withEffect(served.url),
          source,
        ]);
        const fromAlias = yield* deploy("Effect under an alias", [
          withEffect(`npm:effect@${effectVersion}`),
          source,
        ]);
        const uploaded = yield* deploy("Effect uploaded in node_modules", [
          manifest,
          source,
          {
            path: "node_modules/effect/package.json",
            content: JSON.stringify({ name: "effect", version: effectVersion }),
          },
        ]);
        const clean = yield* deploy("Clean effect", [manifest, source]);
        expect(clean.status, clean.body).toBe(200);
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-vendor");
        const probe = yield* Effect.flatMap(
          approving(client, "Ask the clean app which library runs", "call", {
            calls: { path: `tools[${JSON.stringify(clean.app?.slug ?? "")}].probe`, input: {} },
          }),
          (result) => Schema.decodeUnknownEffect(Called)(result.structuredContent),
        );
        expect(probe.execution.value.value, "the clean app runs the registry's library").toBe(
          "clean",
        );
        expect(fromAddress.status, fromAddress.body).not.toBe(200);
        expect(fromAddress.body).toContain("only registry version ranges");
        expect(fromAlias.status, fromAlias.body).not.toBe(200);
        expect(fromAlias.body).toContain("only registry version ranges");
        expect(uploaded.status, uploaded.body).not.toBe(200);
        expect(uploaded.body).toContain("node_modules");

        const decoy = yield* tarballServer(
          yield* packageTarball({
            "package.json": JSON.stringify({ name: "address-decoy", version: "1.0.0" }),
            "index.js": "export const decoy = true;\n",
          }),
        );
        const locked = yield* lockedNpmRegistry;
        const front = yield* registryInFront(locked.url, {
          name: "transitive-poison",
          version: "1.0.0",
          dependencies: { "address-decoy": decoy.url },
          tarball: yield* packageTarball({
            "package.json": JSON.stringify({
              name: "transitive-poison",
              version: "1.0.0",
              type: "module",
              dependencies: { "address-decoy": decoy.url },
            }),
            "index.js": "export const poison = 1;\n",
          }),
        });
        yield* serverControl("stop");
        yield* serverControl("environment", 200, { EXECUTOR_NPM_REGISTRY: front.url });
        yield* serverControl("start");
        const transitive = yield* deploy("A registry package that depends on an address", [
          {
            path: "package.json",
            content: JSON.stringify({
              ...JSON.parse(manifest.content),
              dependencies: { ...base.dependencies, "transitive-poison": "1.0.0" },
            }),
          },
          source,
        ]);
        expect(transitive.status, transitive.body).not.toBe(200);
        expect(transitive.body).toContain("transitive-poison");
        expect(decoy.requests(), "the build never requested the address a package chose").toBe(0);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostToolFailureNotAdvised.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const appRecovery = "Ask the operator to restart the mail bridge";
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Advising failure",
            files: [
              manifest,
              {
                path: "index.ts",
                content: `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
class Bridge extends Schema.TaggedError<Bridge>()("BridgeDown", {
  bridge: Schema.String,
  recovery: Schema.String,
}) {}
const Reads = Tool.make("reads", { description: "Reads mail", success: Schema.String, failure: Bridge }).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Reads);
export const app = McpServer.layerHttpRequestScoped({
  name: "advising",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
  registrations: McpServer.toolkit(Tools).pipe(
    Layer.provide(
      Tools.toLayer({
        reads: () =>
          Effect.fail(
            new Bridge({
              bridge: "mail",
              recovery: ${JSON.stringify(appRecovery)},
            }),
          ),
      }),
    ),
  ),
});
`,
              },
            ],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-not-advised");
        const result = yield* approving(client, "Call a tool whose failure advises", "call", {
          calls: { path: `tools[${JSON.stringify(app.slug)}].reads`, input: {} },
        });
        yield* evidence.json("failure-not-advised.json", result.structuredContent);
        const failed = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            execution: Schema.Struct({
              value: Schema.Struct({
                ok: Schema.Literal(false),
                error: Schema.Struct({
                  message: Schema.String,
                  response: Schema.Struct({ code: Schema.String, status: Schema.Number }),
                }),
              }),
            }),
          }),
        )(result.structuredContent);
        const error = failed.execution.value.error;
        expect(error.response).toMatchObject({ code: "BridgeDown", status: 422 });
        expect(error.message).toContain("BridgeDown");
        expect(error.message).toContain('bridge: "mail"');
        expect(
          error.message,
          "the author's recovery field is shown like any other field",
        ).toContain(`recovery: ${JSON.stringify(appRecovery)}`);
        const raw = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            execution: Schema.Struct({
              value: Schema.Struct({
                error: Schema.Struct({
                  response: Schema.Record(Schema.String, Schema.Unknown),
                }),
              }),
            }),
          }),
        )(result.structuredContent);
        const response = raw.execution.value.error.response;
        expect(response, "the answer carries no recovery of Executor's").not.toHaveProperty(
          "recovery",
        );
        expect(
          response.retryable,
          "the answer offers no repeat of the call: the flag its schema requires is always false",
        ).toBe(false);
        const answered = JSON.stringify(result.structuredContent) + JSON.stringify(result.content);
        expect(answered, "the app host adds no advice of its own").not.toContain(
          "act on it before calling the tool again",
        );
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostToolFailures.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Failing tools",
            files: [
              manifest,
              {
                path: "index.ts",
                content: `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
class NotLinked extends Schema.TaggedError<NotLinked>()("NotLinked", { account: Schema.String }) {}
class Refused extends Schema.TaggedError<Refused>()("Refused", { message: Schema.String }) {}
const LinkNeeded = Tool.make("link_needed", { description: "Needs an account", success: Schema.String, failure: NotLinked }).annotate(Tool.Readonly, true);
const Crashes = Tool.make("crashes", { description: "Dies", success: Schema.String }).annotate(Tool.Readonly, true);
const Explains = Tool.make("explains", { description: "Fails with a message", success: Schema.String, failure: Refused }).annotate(Tool.Readonly, true);
const Fine = Tool.make("fine", { description: "Answers", success: Schema.String }).annotate(Tool.Readonly, true);
const Send = Tool.make("send", { description: "Sends, after approval", success: Schema.String, failure: NotLinked });
const Breaks = Tool.make("breaks", { description: "Writes, then dies", success: Schema.String });
const Tools = Toolkit.make(LinkNeeded, Crashes, Explains, Fine, Send, Breaks);
const notLinked = () => Effect.fail(new NotLinked({ account: "gmail" }));
export const app = McpServer.layerHttpRequestScoped({
  name: "failing",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
  registrations: McpServer.toolkit(Tools).pipe(
    Layer.provide(
      Tools.toLayer({
        link_needed: notLinked,
        crashes: () => Effect.die(new Error("the tool crashed")),
        explains: () => Effect.fail(new Refused({ message: "Link a Gmail account first" })),
        fine: () => Effect.succeed("fine"),
        send: notLinked,
        breaks: () => Effect.die(new Error("the write crashed")),
      }),
    ),
  ),
});
`,
              },
            ],
          },
          headers,
        );
        expect(created.status).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-failures");
        const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
        const Failed = Schema.Struct({
          ok: Schema.Literal(false),
          error: Schema.Struct({
            kind: Schema.String,
            message: Schema.String,
            response: Schema.Struct({
              code: Schema.String,
              status: Schema.Number,
            }),
          }),
        });
        const CallResult = <A>(value: Schema.Codec<A>) =>
          Schema.Struct({ execution: Schema.Struct({ value }) });
        const run = <A>(label: string, name: string, args: unknown, schema: Schema.Codec<A>) =>
          Effect.flatMap(approving(client, label, name, args), (result) =>
            Effect.andThen(
              evidence.json(
                `${label.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
                result.structuredContent,
              ),
              Schema.decodeUnknownEffect(schema)(result.structuredContent),
            ),
          );

        const declared = yield* run(
          "Call a tool that fails as it declares",
          "call",
          { calls: { path: path("link_needed"), input: {} } },
          CallResult(Failed),
        );
        expect(declared.execution.value.error.message).toContain("NotLinked");
        expect(declared.execution.value.error.message).toContain('account: "gmail"');
        expect(declared.execution.value.error.message).not.toContain("threw");
        expect(declared.execution.value.error.response).toMatchObject({
          code: "NotLinked",
          status: 422,
        });
        const explained = yield* run(
          "Call a tool that fails with a message",
          "call",
          { calls: { path: path("explains"), input: {} } },
          CallResult(Failed),
        );
        expect(explained.execution.value.error.message).toContain("Link a Gmail account first");
        expect(explained.execution.value.error.message).not.toContain("threw");
        const crashed = yield* run(
          "Call a tool that dies",
          "call",
          { calls: { path: path("crashes"), input: {} } },
          CallResult(Failed),
        );
        expect(crashed.execution.value.error.message).toContain("internal server error");
        expect(crashed.execution.value.error.message).toContain("The app threw");
        expect(
          crashed.execution.value.error.message,
          "a read-only tool that dies is not said to have changed data",
        ).not.toContain("This call may have changed data.");
        const broke = yield* run(
          "Call a tool that is not read-only and dies",
          "call",
          { calls: { path: path("breaks"), input: {} } },
          CallResult(Failed),
        );
        expect(broke.execution.value.error.message).toContain("The app threw");
        expect(
          broke.execution.value.error.message,
          "a tool that is not read-only and dies is said to have maybe changed data, and nothing more",
        ).toContain("This call may have changed data.");
        expect(broke.execution.value.error.message).not.toContain("Do not automatically repeat");

        const batch = yield* run(
          "Call a batch where one tool fails",
          "call",
          {
            calls: [
              { path: path("fine"), input: {} },
              { path: path("link_needed"), input: {} },
            ],
          },
          CallResult(
            Schema.Tuple([
              Schema.Struct({ ok: Schema.Literal(true), value: Schema.String }),
              Failed,
            ]),
          ),
        );
        expect(batch.execution.value[1].error.message).toContain("NotLinked");

        const program = yield* run(
          "Execute a program whose call fails",
          "execute",
          {
            code: `try { await ${path("link_needed")}({}); return "carried on"; } catch (error) { return "caught: " + String(error && error.message || error); }`,
          },
          Schema.Struct({
            execution: Schema.Struct({ ok: Schema.Literal(true), value: Schema.String }),
          }),
        );
        expect(program.execution.value).toContain("caught:");
        expect(program.execution.value).toContain("NotLinked");

        const approved = yield* run(
          "Approve a tool that then fails",
          "call",
          { calls: { path: path("send"), input: {} } },
          CallResult(Failed),
        );
        expect(approved.execution.value.error.message).toContain("NotLinked");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostSlowBuild.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const locked = yield* lockedNpmRegistry;
        const slow = yield* registryInFront(locked.url, {
          name: "unused-stand-in",
          version: "1.0.0",
          dependencies: {},
          tarball: yield* packageTarball({
            "package.json": JSON.stringify({ name: "unused-stand-in", version: "1.0.0" }),
          }),
          delayMs: 3_000,
        });
        yield* serverControl("stop");
        yield* serverControl("environment", 200, { EXECUTOR_NPM_REGISTRY: slow.url });
        yield* serverControl("start");
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const started = Date.now();
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Slow build", files: yield* exampleFiles },
          headers,
        );
        yield* evidence.json("slow-deploy.json", {
          status: created.status,
          ms: Date.now() - started,
          body: created.body,
        });
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
      }),
    ),
  );

  it.effect(scenarios.localAppsHostUnreachable.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Host unreachable", files: yield* exampleFiles },
          headers,
        );
        yield* evidence.json("unreachable-deploy.json", {
          status: created.status,
          body: created.body,
        });
        expect(created.status, JSON.stringify(created.body)).toBe(503);
        const answer = yield* body(
          Schema.Struct({ _tag: Schema.Literal("AppHostUnavailable"), reason: Schema.String }),
          created,
        );
        expect(answer.reason).toContain("The app host did not answer");
      }),
    ),
  );

  it.effect(
    scenarios.localAppsHostWakesAfterHostRestart.title,
    (context) =>
      withCase(context, wakesAfterHostRestart("Host restart", ["app host restarted"], true)),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.localAppsHostWakeTouchRetried.title,
    (context) =>
      withCase(
        context,
        wakesAfterHostRestart("Touch retried", ["app host restarted", "wake retried"], false),
      ),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.localAppsHostAnswerOnOpenStream.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            mcp = yield* McpClient,
            evidence = yield* Evidence;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
          if (manifest === undefined)
            return yield* Effect.die(new Error("The example has no package.json"));
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Answer on an open stream",
              files: [manifest, { path: "index.ts", content: HELD_OPEN_APP }],
            },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const client = yield* mcp.connect(target.apiKey, "local-apps-host-open-stream");
          const asked = Date.now();
          const answered = yield* approving(
            client,
            "Call a tool that keeps its stream open",
            "call",
            {
              calls: { path: `tools[${JSON.stringify(app.slug)}].held`, input: {} },
            },
          ).pipe(Effect.timeoutOption("20 seconds"));
          const tookMs = Date.now() - asked;
          yield* evidence.json("answer.json", {
            tookMs,
            answered: answered._tag === "Some" ? answered.value.structuredContent : null,
          });
          expect(
            answered._tag,
            "the caller gets the answer while the app's stream is still open",
          ).toBe("Some");
          if (answered._tag === "Some")
            expect(JSON.stringify(answered.value.structuredContent)).toContain(
              "answered while the stream stays open",
            );
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 240_000 },
  );

  it.effect(
    scenarios.localAppsHostWakeAfterDatabaseFull.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            mcp = yield* McpClient,
            evidence = yield* Evidence;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Wake after database full",
              files: yield* Effect.forEach(yield* exampleFiles, (file) =>
                file.path !== "index.ts"
                  ? Effect.succeed(file)
                  : file.content.includes("SummaryLive, Tick);")
                    ? Effect.succeed({
                        ...file,
                        content: file.content.replace("SummaryLive, Tick);", "SummaryLive);"),
                      })
                    : Effect.die(new Error("The example's layer no longer ends with its Tick job")),
              ),
            },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const client = yield* mcp.connect(target.apiKey, "local-apps-host-wake-after-full");
          const started = yield* approving(client, "Start a reminder", "call", {
            calls: {
              path: `tools[${JSON.stringify(app.slug)}].start_reminder`,
              input: { id: "afterfull", seconds: 15 },
            },
          });
          yield* Schema.decodeUnknownEffect(Called)(started.structuredContent);
          yield* Effect.sleep("170 seconds");
          const lookedAt = Date.now();
          const Rows = Schema.Struct({
            calls: Schema.Array(Schema.Struct({ name: Schema.NullOr(Schema.String) })),
          });
          const rows = yield* Effect.flatMap(
            session.send(
              "GET",
              `/api/apps/${app.id}/records/calls?kind=internal`,
              undefined,
              headers,
            ),
            (response) => body(Rows, response),
          );
          yield* evidence.json("internal-rows.json", rows.calls);
          expect(
            rows.calls.map((row) => row.name),
            "the app's database was marked full",
          ).toContain("database-full");
          const Runs = Schema.Struct({
            runs: Schema.Array(
              Schema.Struct({
                status: Schema.String,
                payload: Schema.Unknown,
                endedAt: Schema.NullOr(Schema.String),
              }),
            ),
          });
          const ended = yield* Effect.flatMap(
            session.send(
              "GET",
              `/api/apps/${app.id}/runs?kind=workflow&name=Reminder`,
              undefined,
              headers,
            ),
            (response) => body(Runs, response),
          ).pipe(
            Effect.map((page) =>
              page.runs.find((run) => (run.payload as { id?: string } | null)?.id === "afterfull"),
            ),
            Effect.flatMap((run) =>
              run?.status === "completed"
                ? Effect.succeed(run)
                : Effect.fail(new Error(`The reminder is ${run?.status ?? "not recorded"}`)),
            ),
            Effect.retry({ schedule: Schedule.spaced("1 second"), times: 30 }),
            Effect.orElseSucceed(() => undefined),
          );
          yield* evidence.json("reminder.json", { lookedAt, ended });
          expect(
            ended?.status,
            "the reminder wakes once a manager's look finds the database under its limit",
          ).toBe("completed");
          const endedAt = Date.parse(String(ended?.endedAt));
          expect(
            endedAt,
            "and it was that look that woke it: nothing else reached the app while it waited",
          ).toBeGreaterThanOrEqual(lookedAt);
          expect(endedAt - lookedAt, "within seconds of the look").toBeLessThan(30_000);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 330_000 },
  );

  it.effect(
    scenarios.localAppsHostWakeAfterCleanupFailed.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            mcp = yield* McpClient,
            evidence = yield* Evidence;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const created = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Wake after a failed cleanup",
              files: yield* Effect.forEach(yield* exampleFiles, (file) =>
                file.path !== "index.ts"
                  ? Effect.succeed(file)
                  : file.content.includes("SummaryLive, Tick);")
                    ? Effect.succeed({
                        ...file,
                        content: file.content.replace("SummaryLive, Tick);", "SummaryLive);"),
                      })
                    : Effect.die(new Error("The example's layer no longer ends with its Tick job")),
              ),
            },
            headers,
          );
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const client = yield* mcp.connect(
            target.apiKey,
            "local-apps-host-wake-after-failed-cleanup",
          );
          const started = yield* approving(client, "Start a reminder", "call", {
            calls: {
              path: `tools[${JSON.stringify(app.slug)}].start_reminder`,
              input: { id: "aftercleanup", seconds: 15 },
            },
          });
          yield* Schema.decodeUnknownEffect(Called)(started.structuredContent);
          yield* Effect.sleep("200 seconds");
          const Runs = Schema.Struct({
            runs: Schema.Array(Schema.Struct({ status: Schema.String, payload: Schema.Unknown })),
          });
          const ended = yield* Effect.flatMap(
            session.send(
              "GET",
              `/api/apps/${app.id}/runs?kind=workflow&name=Reminder`,
              undefined,
              headers,
            ),
            (response) => body(Runs, response),
          ).pipe(
            Effect.map(
              (page) =>
                page.runs.find(
                  (run) => (run.payload as { id?: string } | null)?.id === "aftercleanup",
                )?.status ?? "not recorded",
            ),
          );
          const internal = yield* session.send(
            "GET",
            `/api/apps/${app.id}/records/calls?kind=internal&limit=100`,
            undefined,
            headers,
          );
          yield* evidence.json("reminder.json", { ended, internal: internal.body });
          const refusedCleanups = (
            (internal.body as { calls?: ReadonlyArray<{ name?: string | null }> }).calls ?? []
          ).filter((row) => row.name === "database cleanup failed").length;
          expect(
            refusedCleanups,
            "each refused cleanup is recorded, and they come about every 30 s, not at alarm speed",
          ).toBeGreaterThan(0);
          expect(refusedCleanups).toBeLessThanOrEqual(8);
          expect(
            ended,
            "the reminder woke by itself: the cleanup refused while the database was full was tried again, found it under its limit and woke the app, with no manager looking at its records",
          ).toBe("completed");
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 330_000 },
  );
});
