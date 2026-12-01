import { expect, layer } from "@effect/vitest";
import {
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
import { scenarios } from "../test-plan.ts";
import {
  keptSecretScript,
  keptSecretText,
  privatePageFiles,
  publicRouteAnswer,
  publicRouteFiles,
} from "../support/kept-assets-files.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Browser } from "../support/browser.ts";
import { serverControl } from "../support/server-control.ts";
import { Evidence, Telemetry } from "../support/evidence.ts";
import { appsManifest } from "../support/apps-release.ts";
import { todaysFormatPing } from "../support/call-time-apps.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { serverProcessFile } from "../support/managed-server.ts";
import {
  builtInPageFiles,
  expectBuiltInPage,
  expectRoutesAfterFallback,
  outsideSurfacePage,
  servedBuiltInPage,
} from "../support/built-in-page-app.ts";
import { Workspace } from "../support/app-authoring.ts";
import { localEntryCommand } from "../support/local-entry.ts";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { hostProcesses, openFiles, processGroupPids } from "../support/host-processes.ts";
import { memberMcpUpstream } from "../support/member-mcp-upstream.ts";
import { memberToolsApp } from "../support/member-tools-app.ts";
import { ownShippedSets } from "../support/shipped-sets.ts";
import {
  Deployed,
  Refused,
  Searched,
  Called,
  exampleFiles,
  linkMemberKey,
  shortcutApp,
  type Arrival,
  appAddress,
  type Connected,
  connect,
  PendingApproval,
  approving,
  RestartRows,
  abortedCallSetup,
  egress,
  bounds,
  isolateCalls,
  idleMeasured,
} from "../support/local-apps-host-cases.ts";

layer(TestLive, { excludeTestServices: true })("Local app host", (it) => {
  it.effect(scenarios.localAppsHostAmongVersioned.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence,
          telemetry = yield* Telemetry;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const Listed = Schema.Array(
          Schema.Struct({ id: Schema.String, activeVersion: Schema.NullOr(Schema.String) }),
        );
        const before = yield* body(
          Listed,
          yield* session.send("GET", "/v1/apps", undefined, headers),
        );
        expect(
          before.filter((app) => app.activeVersion === null).map((app) => app.id),
          "no app without a version is left from another scenario",
        ).toEqual([]);
        const marker = crypto.randomUUID().slice(0, 8);
        const deploy = (name: string, files: ReadonlyArray<{ path: string; content: string }>) =>
          Effect.gen(function* () {
            const created = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", name, files },
              headers,
            );
            expect(created.status, JSON.stringify(created.body)).toBe(200);
            const { app } = yield* body(Deployed, created);
            yield* Effect.addFinalizer(() =>
              session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
            );
            return app;
          });
        const today = yield* deploy(`Versioned ${marker}`, [
          {
            path: "index.ts",
            content: `import { defineApp, query, object, router } from "apps";
export default defineApp({}, { name: "Today's ${marker}", tools: router({ ping: query({ input: object({}) }, async () => "pong from today's format") }) });`,
          },
          appsManifest,
        ]);
        const client = yield* connect(mcp, target, "local-apps-host-among-versioned");
        const statementsIn = (traceId: string) =>
          telemetry.query(traceId).pipe(
            Effect.flatMap((result) => {
              const statements = result.data
                .filter(({ span }) => span.operationName === "sql.execute")
                .map(({ span }) => String(span.tags["db.query.text"] ?? ""));
              return statements.length === 0
                ? Effect.fail(new Error("SQL statements must reach the collector"))
                : Effect.succeed(statements.filter((text) => text.includes("apps_host_active")));
            }),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 40 }),
            Effect.timeout("25 seconds"),
          );
        const lastMcpRequest = Effect.gen(function* () {
          const request = (yield* evidence.requests)
            .filter((entry) => entry.path === "/mcp")
            .at(-1);
          if (request === undefined)
            return yield* Effect.die(new Error("MCP request evidence missing"));
          return request.traceId;
        });
        const appsHostStatements = Effect.flatMap(lastMcpRequest, statementsIn);
        const addressPath = `/among-versioned-${marker}`;
        const openAddress = Effect.gen(function* () {
          const traceId = crypto.randomUUID().replaceAll("-", "");
          const spanId = crypto.randomUUID().replaceAll("-", "").slice(0, 16);
          yield* appAddress(target.metadata.origin, today.id, addressPath, {
            traceparent: `00-${traceId}-${spanId}-01`,
          });
          return yield* statementsIn(traceId);
        });
        const search = (label: string) =>
          approving(client, label, "search", { query: "notes", limit: 100 });
        const callToday = (label: string) =>
          approving(client, label, "call", {
            calls: { path: `tools[${JSON.stringify(today.slug)}].ping`, input: {} },
          });
        yield* search("Search with only versioned apps");
        const allVersionedSearch = yield* appsHostStatements;
        const allVersionedCalled = yield* callToday("Call today's app with only versioned apps");
        const allVersionedCall = yield* appsHostStatements;
        const allVersionedAddress = yield* openAddress;
        const next = yield* deploy(`Unversioned ${marker}`, yield* exampleFiles);
        const searched = yield* search("Search every app");
        const searchStatements = yield* appsHostStatements;
        const versioned = yield* callToday("Call an app in today's format");
        const versionedStatements = yield* appsHostStatements;
        const versionedAddress = yield* openAddress;
        yield* evidence.json("local-among-versioned.json", {
          allVersionedSearch,
          allVersionedCall,
          searchStatements,
          versionedStatements,
          allVersionedAddress,
          versionedAddress,
        });
        expect(
          allVersionedSearch,
          "with every app versioned, a search asks the app host nothing",
        ).toEqual([]);
        expect(
          allVersionedCall,
          "with every app versioned, a call asks the app host nothing",
        ).toEqual([]);
        expect(
          allVersionedAddress,
          "with every app versioned, a request to a today's app's address asks the app host nothing",
        ).toEqual([]);
        expect(
          versionedAddress,
          "with an unversioned app too, a request to a today's app's address asks the app host nothing",
        ).toEqual([]);
        expect(JSON.stringify(allVersionedCalled.structuredContent)).toContain(
          "pong from today's format",
        );
        expect(
          JSON.stringify(searched.structuredContent),
          "search finds the unversioned app",
        ).toContain(next.slug);
        const narrowListing = (text: string) =>
          /^select\s+a\.app,\s*a\.deployment\s+from\s+apps_host_active/u.test(text.trim());
        const fullRead = (text: string) => /^select\s+d\.app,\s*d\.id/u.test(text.trim());
        const shown = JSON.stringify({ searchStatements, versionedStatements });
        expect(
          searchStatements.filter(narrowListing).length,
          `with an unversioned app, a search lists the app host's apps in exactly one narrow statement: ${shown}`,
        ).toBe(1);
        expect(
          searchStatements.filter(fullRead).length,
          `with an unversioned app, a search reads the apps it searches in at most one batched statement: ${shown}`,
        ).toBeLessThanOrEqual(1);
        expect(
          searchStatements.filter((text) => !narrowListing(text) && !fullRead(text)),
          "a search asks the app host nothing else",
        ).toEqual([]);
        expect(
          versionedStatements,
          `with an unversioned app, a call into an app in today's format makes only the one narrow listing: ${shown}`,
        ).toHaveLength(1);
        expect(narrowListing(versionedStatements[0] ?? ""), shown).toBe(true);
        expect(JSON.stringify(versioned.structuredContent)).toContain("pong from today's format");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostAlarmWaitsForOpenCall.title, (context) =>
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
        const holdApp = (cron: boolean) => `import { Cron, Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { ClusterCron } from "effect/cluster";
const Hold = Tool.make("hold", { description: "Waits three seconds", success: Schema.String }).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Hold);
const Mcp = McpServer.layerHttpRequestScoped({
  name: "hold",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
  registrations: McpServer.toolkit(Tools).pipe(
    Layer.provide(Tools.toLayer({ hold: () => Effect.sleep("3 seconds").pipe(Effect.as("held")) })),
  ),
});
${
  cron
    ? `const Tick = ClusterCron.make({ name: "tick", cron: Cron.parseUnsafe("* * * * * *", "UTC"), execute: Effect.void });
export const app = Layer.mergeAll(Mcp, Tick);`
    : "export const app = Mcp;"
}
`;
        const deploy = (name: string, cron: boolean) =>
          Effect.gen(function* () {
            const created = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              {
                owner: "local",
                name,
                files: [manifest, { path: "index.ts", content: holdApp(cron) }],
              },
              headers,
            );
            expect(created.status, JSON.stringify(created.body)).toBe(200);
            const { app } = yield* body(Deployed, created);
            yield* Effect.addFinalizer(() =>
              session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
            );
            return app;
          });
        const internal = (app: { readonly id: string }) =>
          Effect.flatMap(
            session.send(
              "GET",
              `/api/apps/${app.id}/records/calls?kind=internal`,
              undefined,
              headers,
            ),
            (response) => body(RestartRows, response),
          );
        const alarmsDuringCalls = (app: { readonly id: string }) =>
          Effect.map(
            internal(app),
            (rows) => rows.calls.filter((row) => row.name === "alarm during a call").length,
          );
        const idle = yield* deploy("Alarm with nothing due", false);
        const due = yield* deploy("Alarm with a wake due", true);
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-alarm-open-call");
        const hold = (app: { readonly slug: string }, label: string) =>
          approving(client, label, "call", {
            calls: { path: `tools[${JSON.stringify(app.slug)}].hold`, input: {} },
          });
        const idleAnswer = yield* hold(idle, "Hold a call open with nothing due");
        const dueAnswer = yield* hold(due, "Hold a call open while a wake comes due");
        const dueRows = yield* alarmsDuringCalls(due).pipe(
          Effect.flatMap((count) =>
            count > 0
              ? Effect.succeed(count)
              : Effect.fail("no alarm during the call yet" as const),
          ),
          Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 20 }),
        );
        const idleRows = yield* alarmsDuringCalls(idle);
        yield* evidence.json("alarm-waits-for-open-call.json", {
          idle: yield* internal(idle),
          due: yield* internal(due),
        });
        expect(JSON.stringify(idleAnswer.structuredContent)).toContain("held");
        expect(JSON.stringify(dueAnswer.structuredContent)).toContain("held");
        expect(
          dueRows,
          "with a wake due during the call, the alarm goes into the app during it and says so",
        ).toBeGreaterThan(0);
        expect(
          idleRows,
          "with nothing due, the alarm that fires during the call does not go into the app",
        ).toBe(0);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostAnswerLost.title, (context) =>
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
        const toolApp = (
          name: string,
          readOnly: boolean,
        ) => `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
const Answer = Tool.make("${name}", { description: "Answers at once", success: Schema.String })${readOnly ? ".annotate(Tool.Readonly, true)" : ""};
const Tools = Toolkit.make(Answer);
export const app = McpServer.layerHttpRequestScoped({
  name: "${name}",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
  registrations: McpServer.toolkit(Tools).pipe(
    Layer.provide(Tools.toLayer({ ${name}: () => Effect.succeed("answered by ${name}") })),
  ),
});
`;
        const deploy = (name: string, readOnly: boolean) =>
          Effect.gen(function* () {
            const created = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              {
                owner: "local",
                name: `Answer lost ${name}`,
                files: [manifest, { path: "index.ts", content: toolApp(name, readOnly) }],
              },
              headers,
            );
            expect(created.status, JSON.stringify(created.body)).toBe(200);
            const { app } = yield* body(Deployed, created);
            yield* Effect.addFinalizer(() =>
              session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
            );
            return app;
          });
        const Rows = Schema.Struct({ rows: Schema.Array(Schema.Array(Schema.Unknown)) });
        const toolRows = (app: { readonly id: string }) =>
          Effect.flatMap(
            session.send(
              "POST",
              `/api/apps/${app.id}/records/query`,
              {
                sql: "SELECT outcome, via, error_tag FROM records_invocations WHERE kind = 'tool' ORDER BY started_at",
              },
              headers,
            ),
            (response) => body(Rows, response),
          );
        const peek = yield* deploy("peek", true);
        const poke = yield* deploy("poke", false);
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-answer-lost");
        const peeked = yield* approving(
          client,
          "Call a read-only tool whose first answer is lost",
          "call",
          {
            calls: { path: `tools[${JSON.stringify(peek.slug)}].peek`, input: {} },
          },
        );
        const poked = yield* approving(
          client,
          "Call a tool that is not read-only whose answer is lost",
          "call",
          {
            calls: { path: `tools[${JSON.stringify(poke.slug)}].poke`, input: {} },
          },
        );
        const peekRows = yield* toolRows(peek);
        const pokeRows = yield* toolRows(poke);
        yield* evidence.json("answer-lost.json", {
          peeked: peeked.structuredContent,
          poked: poked.structuredContent,
          peekRows: peekRows.rows,
          pokeRows: pokeRows.rows,
        });
        expect(
          JSON.stringify(peeked.structuredContent),
          "a read-only call whose answer was lost is sent again once and answered",
        ).toContain("answered by peek");
        expect(
          peekRows.rows,
          "its first row says the answer was not delivered, and the resend's is its own",
        ).toEqual([
          ["undelivered", "call", "AnswerNotDelivered"],
          ["ok", "resent:call", null],
        ]);
        const pokedText = JSON.stringify(poked.structuredContent);
        expect(pokedText, "a call that is not read-only is not sent again").not.toContain(
          "answered by poke",
        );
        expect(pokedText).toContain("The app ran this call and answered (HTTP 200)");
        expect(pokedText).toContain("was not delivered");
        expect(
          pokeRows.rows,
          "its approval's row, then its one call row saying the answer was not delivered, and no resend",
        ).toEqual([
          ["approved", "call", null],
          ["undelivered", "call", "AnswerNotDelivered"],
        ]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostApprovedResend.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const upstream = yield* memberMcpUpstream({ manyTools: 3 });
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const base = memberToolsApp(upstream.url);
        const source = (pong: string) => ({
          ...base,
          content: base.content
            .replace(
              `    url: ${JSON.stringify(upstream.url)},`,
              `    url: ${JSON.stringify(upstream.url)},
    approval: ({ tool }) => (tool === "list_events" ? "ask" : undefined),`,
            )
            .replace(`description: "Answers pong"`, `description: ${JSON.stringify(pong)}`),
        });
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-approved-resend");
        const deploy = (
          target: { readonly name: string } | { readonly app: string },
          pong: string,
        ) =>
          session.send(
            "POST",
            "/v1/apps/deploy",
            { owner: "local", ...target, files: [manifest, source(pong)] },
            headers,
          );
        const install = (name: string) =>
          Effect.gen(function* () {
            const created = yield* deploy({ name }, "Answers pong");
            expect(created.status, JSON.stringify(created.body)).toBe(200);
            const { app } = yield* body(Deployed, created);
            yield* Effect.addFinalizer(() =>
              session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
            );
            yield* linkMemberKey(session, headers, app.id, upstream.few.token, "Few");
            yield* approving(client, `List ${name}'s tools`, "search", {
              namespace: app.slug,
              query: "",
              limit: 100,
            });
            return app;
          });
        const Rows = Schema.Struct({ rows: Schema.Array(Schema.Array(Schema.Unknown)) });
        const toolRows = (app: { readonly id: string }) =>
          Effect.map(
            Effect.flatMap(
              session.send(
                "POST",
                `/api/apps/${app.id}/records/query`,
                {
                  sql: "SELECT outcome, via, error_tag, approval, version FROM records_invocations WHERE kind = 'tool' ORDER BY started_at",
                },
                headers,
              ),
              (response) => body(Rows, response),
            ),
            (rows) => rows.rows,
          );
        const listEventsCalls = Effect.map(
          upstream.received,
          (received) =>
            received.filter((row) => row.method === "tools/call" && row.tool === "list_events")
              .length,
        );
        const ask = (app: { readonly slug: string }, label: string) =>
          Effect.gen(function* () {
            const asked = yield* client.use(label, (client, signal) =>
              client.callTool(
                {
                  name: "call",
                  arguments: {
                    calls: {
                      path: `tools[${JSON.stringify(app.slug)}].work.list_events`,
                      input: {},
                    },
                  },
                },
                undefined,
                { signal },
              ),
            );
            const pending = Schema.decodeUnknownOption(PendingApproval)(asked.structuredContent);
            expect(
              pending._tag,
              `${label}: the app's approval function asks about this read-only call: ${JSON.stringify(asked.structuredContent)}`,
            ).toBe("Some");
            return pending._tag === "Some" ? pending.value.requestId : "";
          });
        const approve = (requestId: string, label: string) =>
          client.use(label, (client, signal) =>
            client.callTool(
              {
                name: "resume",
                arguments: { requestId, response: { action: "accept", content: {} } },
              },
              undefined,
              { signal },
            ),
          );
        const statusOf = (structured: unknown) =>
          (structured as { readonly status?: string } | undefined)?.status;
        const callOf = (structured: unknown) =>
          (
            structured as
              | {
                  readonly execution?: {
                    readonly value?: {
                      readonly ok?: boolean;
                      readonly error?: { readonly message?: string };
                    };
                  };
                }
              | undefined
          )?.execution?.value;
        const allRows = (app: { readonly id: string }) =>
          Effect.map(
            Effect.flatMap(
              session.send(
                "POST",
                `/api/apps/${app.id}/records/query`,
                {
                  sql: "SELECT kind, name, outcome, via, error_tag, approval, version, started_at FROM records_invocations ORDER BY started_at",
                },
                headers,
              ),
              (response) => body(Rows, response),
            ),
            (rows) => rows.rows,
          );

        const kept = yield* install("Approved resend kept");
        const keptRequest = yield* ask(kept, "Call a read-only tool the app asks about");
        yield* upstream.forget;
        const keptAnswer = yield* approve(keptRequest, "Approve it; its first answer is lost");
        const keptCalls = yield* listEventsCalls;
        const keptRows = yield* toolRows(kept);

        const changed = yield* install("Approved resend changed");
        const changedRequest = yield* ask(changed, "Call the same tool of a second app");
        const versionBefore = (yield* toolRows(changed)).at(-1)?.[4];
        yield* upstream.forget;
        const resuming = yield* Effect.forkChild(
          approve(changedRequest, "Approve it; its first answer is lost, then the app changes"),
        );
        yield* toolRows(changed).pipe(
          Effect.flatMap((rows) =>
            rows.some((row) => row[0] === "undelivered")
              ? Effect.void
              : Effect.fail("the first answer is not yet lost" as const),
          ),
          Effect.retry({ schedule: Schedule.spaced("200 millis"), times: 100 }),
        );
        const redeployed = yield* deploy({ app: changed.id }, "Answers pong, and changed");
        expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);
        const changedAnswer = yield* Fiber.join(resuming);
        const changedCalls = yield* listEventsCalls;
        const changedRows = yield* toolRows(changed);
        const changedAll = yield* allRows(changed);
        yield* evidence.json("approved-resend.json", {
          kept: { answer: keptAnswer.structuredContent, calls: keptCalls, rows: keptRows },
          changed: {
            answer: changedAnswer.structuredContent,
            calls: changedCalls,
            rows: changedRows,
            all: changedAll,
            versionBefore,
          },
        });

        expect(callOf(keptAnswer.structuredContent)?.ok, "the resent call answered").toBe(true);
        expect(
          statusOf(keptAnswer.structuredContent),
          "the approved call whose answer was lost is sent again under the same approval and answered, without asking again",
        ).toBe("completed");
        expect(keptCalls, "the remote ran the call twice: the lost answer and the resend").toBe(2);
        expect(
          keptRows.map((row) => row.slice(0, 4)),
          "the approval's row is approved, and the lost call and its resend both carry that approval",
        ).toEqual([
          ["approved", "call", null, keptRequest],
          ["undelivered", "call", "AnswerNotDelivered", keptRequest],
          ["ok", "resent:call", null, keptRequest],
        ]);

        expect(
          callOf(changedAnswer.structuredContent)?.ok,
          "once the app has changed version, the resend does not run under the old approval",
        ).toBe(false);
        expect(
          callOf(changedAnswer.structuredContent)?.error?.message,
          "and the caller is told the app changed version, so the call did not run",
        ).toContain("The app changed version after Executor checked this call");
        expect(changedCalls, "the remote ran only the call whose answer was lost").toBe(1);
        expect(
          changedRows.map((row) => row.slice(0, 5)),
          "the approval and the lost call are the version that was approved, and no call row follows",
        ).toEqual([
          ["approved", "call", null, changedRequest, versionBefore],
          ["undelivered", "call", "AnswerNotDelivered", changedRequest, versionBefore],
        ]);
        const resends = changedAll.filter((row) => row[3] === "resent:call");
        expect(resends.length, "the resend reached the app host").toBeGreaterThan(0);
        expect(
          resends.filter(
            (row) =>
              !(row[2] === "refused" && row[4] === "VersionChanged" && row[6] !== versionBefore),
          ),
          "the new version refuses every part of the resend as a change of version, before any call",
        ).toEqual([]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostAnswerEmptied.title, (context) =>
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
        const toolApp = (
          name: string,
          readOnly: boolean,
        ) => `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
const Answer = Tool.make("${name}", { description: "Answers at once", success: Schema.String })${readOnly ? ".annotate(Tool.Readonly, true)" : ""};
const Tools = Toolkit.make(Answer);
export const app = McpServer.layerHttpRequestScoped({
  name: "${name}",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
  registrations: McpServer.toolkit(Tools).pipe(
    Layer.provide(Tools.toLayer({ ${name}: () => Effect.succeed("answered by ${name}") })),
  ),
});
`;
        const deploy = (name: string, readOnly: boolean) =>
          Effect.gen(function* () {
            const created = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              {
                owner: "local",
                name: `Answer emptied ${name}`,
                files: [manifest, { path: "index.ts", content: toolApp(name, readOnly) }],
              },
              headers,
            );
            expect(created.status, JSON.stringify(created.body)).toBe(200);
            const { app } = yield* body(Deployed, created);
            yield* Effect.addFinalizer(() =>
              session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
            );
            return app;
          });
        const Rows = Schema.Struct({ rows: Schema.Array(Schema.Array(Schema.Unknown)) });
        const toolRows = (app: { readonly id: string }) =>
          Effect.flatMap(
            session.send(
              "POST",
              `/api/apps/${app.id}/records/query`,
              {
                sql: "SELECT outcome, via, error_tag FROM records_invocations WHERE kind = 'tool' ORDER BY started_at",
              },
              headers,
            ),
            (response) => body(Rows, response),
          );
        const peek = yield* deploy("peek", true);
        const poke = yield* deploy("poke", false);
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-answer-emptied");
        const poked = yield* approving(
          client,
          "Call a tool that is not read-only whose answer is lost",
          "call",
          {
            calls: { path: `tools[${JSON.stringify(poke.slug)}].poke`, input: {} },
          },
        );
        const peeked = yield* approving(
          client,
          "Call a read-only tool whose first answer is lost",
          "call",
          {
            calls: { path: `tools[${JSON.stringify(peek.slug)}].peek`, input: {} },
          },
        );
        const peekRows = yield* toolRows(peek);
        const pokeRows = yield* toolRows(poke);
        yield* evidence.json("answer-emptied.json", {
          peeked: peeked.structuredContent,
          poked: poked.structuredContent,
          peekRows: peekRows.rows,
          pokeRows: pokeRows.rows,
        });
        expect(
          JSON.stringify(peeked.structuredContent),
          "a read-only call whose answer was lost is sent again once and answered",
        ).toContain("answered by peek");
        expect(
          peekRows.rows,
          "its first row says the answer was not delivered, and the resend's is its own",
        ).toEqual([
          ["undelivered", "call", "AnswerNotDelivered"],
          ["ok", "resent:call", null],
        ]);
        const pokedText = JSON.stringify(poked.structuredContent);
        expect(pokedText, "a call that is not read-only is not sent again").not.toContain(
          "answered by poke",
        );
        expect(pokedText).toContain("The app ran this call and answered (HTTP 200)");
        expect(pokedText).toContain("was not delivered");
        expect(
          pokeRows.rows,
          "its approval's row, then its one call row saying the answer was not delivered, and no resend",
        ).toEqual([
          ["approved", "call", null],
          ["undelivered", "call", "AnswerNotDelivered"],
        ]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostTodayReadFails.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const marker = crypto.randomUUID().slice(0, 8);
        const deploy = (name: string, files: ReadonlyArray<{ path: string; content: string }>) =>
          Effect.gen(function* () {
            const created = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", name, files },
              headers,
            );
            expect(created.status, JSON.stringify(created.body)).toBe(200);
            const { app } = yield* body(Deployed, created);
            yield* Effect.addFinalizer(() =>
              session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
            );
            return app;
          });
        const today = yield* deploy(`Today read ${marker}`, [
          {
            path: "index.ts",
            content: `import { defineApp, query, object, router } from "apps";
export default defineApp({}, { name: "Today read ${marker}", tools: router({ ping: query({ input: object({}) }, async () => "pong") }) });`,
          },
          appsManifest,
        ]);
        const next = yield* deploy(`New-format read ${marker}`, yield* exampleFiles);
        const failing = { "x-executor-test-today-read-fails": "1" };
        const open = (app: string, extra: Record<string, string>) =>
          Effect.map(
            appAddress(target.metadata.origin, app, `/today-read-${marker}`, extra),
            (answer) => ({
              status: answer.status,
              contentType: answer.headers["content-type"] ?? null,
              body: Buffer.concat(answer.chunks.map((chunk) => chunk.bytes)).toString("base64"),
            }),
          );
        const todayRead = yield* open(today.id, {});
        const todayFailed = yield* open(today.id, failing);
        const nextRead = yield* open(next.id, {});
        const nextFailed = yield* open(next.id, failing);
        yield* evidence.json("today-read-fails.json", {
          todayRead,
          todayFailed,
          nextRead,
          nextFailed,
        });
        expect(
          todayFailed,
          "a today's app's caller sees today's answer byte for byte when the read fails",
        ).toEqual(todayRead);
        expect(nextRead.status, "the new-format app answers when the read works").not.toBe(503);
        expect(nextFailed.status, "and is unavailable, not absent, when today's read fails").toBe(
          503,
        );
        const created = yield* session.send(
          "POST",
          "/v1/apps",
          {
            owner: "local",
            name: `Never deployed ${marker}`,
            files: [{ path: "index.ts", content: "export default {};" }, appsManifest],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const undeployed = yield* body(Schema.Struct({ id: Schema.String }), created);
        yield* Effect.addFinalizer(() =>
          session
            .send("DELETE", `/v1/apps/${undeployed.id}`, undefined, headers)
            .pipe(Effect.orDie),
        );
        const hostFailing = { "x-executor-test-apps-host-read-fails": "1" };
        const undeployedRead = yield* open(undeployed.id, {});
        const undeployedHostFailed = yield* open(undeployed.id, hostFailing);
        const todayHostFailed = yield* open(today.id, hostFailing);
        yield* evidence.json("apps-host-read-fails.json", {
          undeployedRead,
          undeployedHostFailed,
          todayHostFailed,
        });
        expect(
          undeployedHostFailed,
          "when the app host's read fails, a today's app with no version gets today's answer byte for byte",
        ).toEqual(undeployedRead);
        expect(todayHostFailed, "and so does a today's app with a version").toEqual(todayRead);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostRowsClosedFromAnswer.title, (context) =>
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
            name: `Rows closed from answers ${crypto.randomUUID().slice(0, 8)}`,
            files: [
              manifest,
              {
                path: "index.ts",
                content: `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
class Refused extends Schema.TaggedError<Refused>()("Refused", { message: Schema.String }) {}
const Fine = Tool.make("fine", { description: "Answers", success: Schema.String }).annotate(Tool.Readonly, true);
const Refuses = Tool.make("refuses", { description: "Fails as it declares", success: Schema.String, failure: Refused }).annotate(Tool.Readonly, true);
const Tools = Toolkit.make(Fine, Refuses);
export const app = McpServer.layerHttpRequestScoped({
  name: "rows",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
  registrations: McpServer.toolkit(Tools).pipe(
    Layer.provide(Tools.toLayer({ fine: () => Effect.succeed("fine"), refuses: () => Effect.fail(new Refused({ message: "no" })) })),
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
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-rows-closed-from-answer");
        const call = (tool: string) =>
          approving(client, `Call ${tool}, whose row the host does not close`, "call", {
            calls: { path: `tools[${JSON.stringify(app.slug)}].${tool}`, input: {} },
          });
        yield* call("fine");
        yield* call("refuses");
        const Rows = Schema.Struct({ rows: Schema.Array(Schema.Array(Schema.Unknown)) });
        const rows = yield* Effect.flatMap(
          session.send(
            "POST",
            `/api/apps/${app.id}/records/query`,
            {
              sql: "SELECT name, outcome, status_code FROM records_invocations WHERE kind = 'tool' ORDER BY started_at",
            },
            headers,
          ),
          (response) => body(Rows, response),
        ).pipe(
          Effect.flatMap((found) =>
            found.rows.some((row) => row[1] === "running")
              ? Effect.fail(new Error(`a row is still running: ${JSON.stringify(found.rows)}`))
              : Effect.succeed(found),
          ),
          Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 20 }),
        );
        yield* evidence.json("rows-closed-from-answer.json", { rows: rows.rows });
        expect(
          rows.rows,
          "each row the host left running is closed from the caller's whole answer",
        ).toEqual([
          ["fine", "ok", 200],
          ["refuses", "tool_error", 200],
        ]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostCallAbortedBeforeBegin.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const evidence = yield* Evidence;
        const { deploy, call, rows } = yield* abortedCallSetup("Aborted before begin");
        const app = yield* deploy("counter");
        const bumped = yield* call(app, "bump");
        const counted = yield* call(app, "count");
        const recorded = yield* rows(app);
        yield* evidence.json("aborted-before-begin.json", { bumped, counted, recorded });
        expect(
          bumped,
          "a call that is not read-only, cut before it began, is sent once more and answers",
        ).toContain('"value":1');
        expect(counted, "and its effect is seen exactly once").toContain('"value":1');
        expect(
          recorded,
          "the approval's row, then the first attempt left no row, and the call's one row is the resend's",
        ).toEqual([
          ["bump", "approved", "call", null],
          ["bump", "ok", "resent:call", null],
          ["count", "ok", "call", null],
        ]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostCallAbortedAfterBegin.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const evidence = yield* Evidence;
        const { deploy, call, rows } = yield* abortedCallSetup("Aborted after begin");
        const writer = yield* deploy("writer");
        const reader = yield* deploy("reader");
        const bumped = yield* call(writer, "bump");
        const read = yield* call(reader, "count");
        const writerRows = yield* rows(writer);
        const readerRows = yield* rows(reader);
        yield* evidence.json("aborted-after-begin.json", { bumped, read, writerRows, readerRows });
        expect(
          bumped,
          "a call that is not read-only, cut after it began, is not sent again",
        ).toContain("The call may have partly run.");
        expect(
          writerRows,
          "the approval's row, then its row, written before the cut and there afterwards, once",
        ).toEqual([
          ["bump", "approved", "call", null],
          ["bump", "crashed", "call", "StoppedByPlatform"],
        ]);
        expect(read, "a read-only call cut the same way is sent once more and answers").toContain(
          '"value":0',
        );
        expect(readerRows.map((row) => [row[1], row[2]])).toEqual([
          ["crashed", "call"],
          ["ok", "resent:call"],
        ]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsOffSourceRule.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const name = `Off source rule ${crypto.randomUUID().slice(0, 8)}`;
        const text = [
          {
            path: "index.ts",
            content: `import { Effect } from "effect";\nexport const app = Effect.void;\n`,
          },
          {
            path: "package.json",
            content: `${JSON.stringify({ dependencies: { apps: "2.0.0-next.4" } }, null, 2)}\n`,
          },
        ];
        const page = { path: "ui/dist/logo.png", content: "iVBORw0KGgo=", encoding: "base64" };
        const Listed = Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String }));
        const listed = Effect.flatMap(
          session.send("GET", "/v1/apps?owner=local", undefined, headers),
          (response) => body(Listed, response),
        );

        const withPage = yield* session.send(
          "POST",
          "/v1/apps",
          { owner: "local", name, files: [...text, page] },
          headers,
        );
        yield* evidence.json("create-with-page.json", withPage.body);
        expect(
          withPage.status,
          `a binary file under ui/dist/ is refused, as on the base: ${JSON.stringify(withPage.body)}`,
        ).toBe(400);
        expect(
          (yield* listed).some((app) => app.name === name),
          "and nothing is saved",
        ).toBe(false);

        const textOnly = yield* session.send(
          "POST",
          "/v1/apps",
          { owner: "local", name, files: text },
          headers,
        );
        expect(textOnly.status, JSON.stringify(textOnly.body)).toBe(200);
        const app = yield* body(Schema.Struct({ id: Schema.String }), textOnly);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const workspace = yield* Effect.flatMap(
          session.send("GET", `/v1/apps/${app.id}/workspace?owner=local`, undefined, headers),
          (response) =>
            body(Schema.Struct({ revision: Schema.Struct({ commit: Schema.String }) }), response),
        );
        const saved = yield* session.send(
          "POST",
          `/v1/apps/${app.id}/commits`,
          {
            owner: "local",
            expected: workspace.revision.commit,
            files: [...text, page],
            message: "add a built page",
          },
          headers,
        );
        yield* evidence.json("commit-with-page.json", saved.body);
        expect(
          saved.status,
          `a save with a binary file under ui/dist/ is refused too: ${JSON.stringify(saved.body)}`,
        ).toBe(400);

        const manyPageFiles = Array.from({ length: 4_097 }, (_, index) => ({
          path: `ui/dist/page-${index}.txt`,
          content: "a",
        }));
        const tooMany = yield* session.send(
          "POST",
          "/v1/apps",
          { owner: "local", name: `${name} many`, files: [...text, ...manyPageFiles] },
          headers,
        );
        yield* evidence.json("create-with-many-page-files.json", tooMany.body);
        expect(
          tooMany.status,
          `more than 4,096 text files under ui/dist/ exceed the base's code file limit, so it is refused as on the base: ${JSON.stringify(tooMany.body)}`,
        ).not.toBe(200);
        expect(JSON.stringify(tooMany.body)).toContain("at most 4,096 code files");
        expect(
          (yield* listed).some((listedApp) => listedApp.name === `${name} many`),
          "and nothing is saved",
        ).toBe(false);

        const elsewhere = yield* session.send(
          "POST",
          "/v1/apps",
          {
            owner: "local",
            name: `${name} elsewhere`,
            files: [
              ...text,
              { path: "assets/logo.png", content: "iVBORw0KGgo=", encoding: "base64" },
            ],
          },
          headers,
        );
        yield* evidence.json("create-with-binary-elsewhere.json", elsewhere.body);
        expect(elsewhere.status).toBe(400);
        expect(
          JSON.stringify(elsewhere.body),
          "a binary file outside ui/public/ is refused with the base's words, which name no other folder",
        ).toContain("only files under ui/public/ may be binary or stored");
        expect(JSON.stringify(elsewhere.body)).not.toContain("ui/dist/");
      }),
    ),
  );

  it.effect(scenarios.localAppsPlatformOff.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence,
          fs = yield* FileSystem.FileSystem;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `Platform off ${crypto.randomUUID().slice(0, 8)}`,
            files: [
              {
                path: "index.ts",
                content: `import { defineApp, query, object, router } from "apps";
export default defineApp({}, { name: "Platform off", tools: router({ ping: query({ input: object({}) }, async () => "pong") }) });`,
              },
              appsManifest,
            ],
          },
          headers,
        );
        const appsHostData = yield* fs.exists(`${target.directory}/data/apps-host`);
        const { processGroup } = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(Schema.Struct({ processGroup: Schema.Number })),
        )(yield* fs.readFileString(`${target.directory}/${serverProcessFile}`));
        const ours = yield* processGroupPids(processGroup);
        const workerds = (yield* hostProcesses).filter(
          (entry) => entry.command === "workerd" && ours.has(String(entry.pid)),
        );
        const holdingAppsHost: Array<number> = [];
        for (const entry of workerds)
          if ((yield* openFiles(entry.pid)).some((file) => file.includes("/data/apps-host/")))
            holdingAppsHost.push(entry.pid);
        const passThrough = yield* session.send("POST", "/mcp/apps/anything", {}, headers);
        const newFormat = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: `New format off ${crypto.randomUUID().slice(0, 8)}`,
            files: shortcutApp(),
          },
          headers,
        );
        const listed = yield* session.send("GET", "/v1/apps", undefined, headers);
        yield* evidence.json("platform-off.json", {
          created: { status: created.status },
          newFormat: { status: newFormat.status, body: newFormat.body },
          appsHostData,
          workerds: workerds.length,
          holdingAppsHost,
          passThrough: passThrough.status,
        });
        expect(created.status, "a today's app deploys with the platform off").toBe(200);
        expect(appsHostData, "nothing of the app host is created on disk").toBe(false);
        expect(holdingAppsHost, "no workerd runs the app host").toEqual([]);
        expect(passThrough.status, "the new format's MCP address is not mounted").toBe(404);
        expect(
          JSON.stringify(newFormat.body),
          "a new-format deploy is refused with the operator's sentence",
        ).toContain(
          "New-format apps are switched off on this Executor. An administrator turns them on with EXECUTOR_APPS_PLATFORM=true.",
        );
        expect(newFormat.status, "the refusal is the deploy's build failure").toBe(422);
        expect(JSON.stringify(listed.body), "the refused app was never created").not.toContain(
          "New format off",
        );
        const { app } = yield* body(Deployed, created);
        yield* session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers);
      }),
    ),
  );

  it.effect(scenarios.localAppsPlatformOffAfterOn.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence,
          fs = yield* FileSystem.FileSystem;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const files = yield* exampleFiles;
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: `Off after on ${crypto.randomUUID().slice(0, 8)}`, files },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        const path = `tools[${JSON.stringify(app.slug)}]`;
        const before = yield* mcp.connect(target.apiKey, "off-after-on-before");
        const added = yield* approving(before, "Add a note with it on", "call", {
          calls: { path: `${path}.add_note`, input: { text: "kept across off" } },
        });
        yield* evidence.json("added.json", added.structuredContent);
        yield* Schema.decodeUnknownEffect(Called)(added.structuredContent);
        const switchTo = (value: "true" | "false") =>
          Effect.gen(function* () {
            yield* serverControl("stop");
            yield* serverControl("environment", 200, { EXECUTOR_APPS_PLATFORM: value });
            yield* serverControl("start");
          });

        yield* switchTo("false");
        const Listed = Schema.Array(
          Schema.Struct({ id: Schema.String, activeVersion: Schema.NullOr(Schema.String) }),
        );
        const listed = yield* body(
          Listed,
          yield* session.send("GET", "/v1/apps", undefined, headers),
        );
        const read = yield* session.send("GET", `/v1/apps/${app.id}`, undefined, headers);
        const offClient = yield* mcp.connect(target.apiKey, "off-after-on-off");
        const searched = yield* offClient.use("Search the app with it off", (client, signal) =>
          client.callTool(
            { name: "search", arguments: { namespace: app.slug, query: "" } },
            undefined,
            { signal },
          ),
        );
        const called = yield* offClient.use("Call the app with it off", (client, signal) =>
          client.callTool(
            {
              name: "call",
              arguments: { calls: { path: `${path}.list_notes`, input: {} } },
            },
            undefined,
            { signal },
          ),
        );
        const { processGroup } = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(Schema.Struct({ processGroup: Schema.Number })),
        )(yield* fs.readFileString(`${target.directory}/${serverProcessFile}`));
        const ours = yield* processGroupPids(processGroup);
        const holdingAppsHost: Array<number> = [];
        for (const entry of (yield* hostProcesses).filter((entry) => ours.has(String(entry.pid))))
          if ((yield* openFiles(entry.pid)).some((file) => file.includes("/data/apps-host/")))
            holdingAppsHost.push(entry.pid);
        const redeployed = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", app: app.id, files },
          headers,
        );
        yield* evidence.json("off-after-on.json", {
          listed: listed.filter((entry) => entry.id === app.id),
          read: { status: read.status, body: read.body },
          searched: searched.structuredContent,
          called: called.structuredContent,
          holdingAppsHost,
          redeployed: { status: redeployed.status, body: redeployed.body },
        });
        expect(
          listed.filter((entry) => entry.id === app.id),
          "the app stays listed, with no active version",
        ).toEqual([{ id: app.id, activeVersion: null }]);
        expect(read.status, "its own read answers").toBe(200);
        expect((read.body as { readonly activeVersion: unknown }).activeVersion).toBeNull();
        expect(
          (yield* Schema.decodeUnknownEffect(Searched)(searched.structuredContent)).items,
          "no tool of it is listed",
        ).toEqual([]);
        expect(
          Schema.decodeUnknownOption(Called)(called.structuredContent)._tag,
          "no tool of it is callable",
        ).toBe("None");
        expect(holdingAppsHost, "nothing runs its jobs: no process holds the app host").toEqual([]);
        expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(422);
        expect((yield* body(Refused, redeployed)).message).toBe(
          "New-format apps are switched off on this Executor. An administrator turns them on with EXECUTOR_APPS_PLATFORM=true.",
        );

        yield* switchTo("true");
        const after = yield* mcp.connect(target.apiKey, "off-after-on-after");
        const notes = yield* approving(after, "List notes with it on again", "call", {
          calls: { path: `${path}.list_notes`, input: {} },
        }).pipe(
          Effect.flatMap((result) => Schema.decodeUnknownEffect(Called)(result.structuredContent)),
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 30 }),
        );
        yield* evidence.json("on-again.json", notes);
        expect(
          notes.execution.value.value,
          "on again, the app answers with its rows",
        ).toMatchObject([{ text: "kept across off" }]);
        yield* session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsFormatHeldAcrossTheSetting.title, (context) =>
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
          { owner: "local", name: `Format held ${crypto.randomUUID().slice(0, 8)}`, files },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.ignore),
        );
        const path = `tools[${JSON.stringify(app.slug)}]`;
        const before = yield* mcp.connect(target.apiKey, "format-held-before");
        yield* Schema.decodeUnknownEffect(Called)(
          (yield* approving(before, "Add a note while new-format", "call", {
            calls: { path: `${path}.add_note`, input: { text: "new-format row" } },
          })).structuredContent,
        );
        const switchTo = (value: "true" | "false") =>
          Effect.gen(function* () {
            yield* serverControl("stop");
            yield* serverControl("environment", 200, { EXECUTOR_APPS_PLATFORM: value });
            yield* serverControl("start");
          });
        yield* switchTo("false");
        const replaced = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", app: app.id, files: todaysFormatPing("today") },
          headers,
        );
        expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
        yield* switchTo("true");

        const Listed = Schema.Array(
          Schema.Struct({ id: Schema.String, activeVersion: Schema.NullOr(Schema.String) }),
        );
        const listed = (yield* body(
          Listed,
          yield* session.send("GET", "/v1/apps", undefined, headers),
        )).find((entry) => entry.id === app.id);
        const got = yield* session.send("GET", `/v1/apps/${app.id}`, undefined, headers);
        const after = yield* mcp.connect(target.apiKey, "format-held-after");
        const call = (tool: string) =>
          after.use(`Call ${tool} after the replacement`, (client, signal) =>
            client.callTool(
              { name: "call", arguments: { calls: { path: `${path}.${tool}`, input: {} } } },
              undefined,
              { signal },
            ),
          );
        const todaysTool = yield* call("ping");
        const newFormatTool = yield* call("list_notes");
        const ownMcp = yield* session.send(
          "POST",
          `/mcp/apps/${app.slug}`,
          {
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "format-held", version: "1" },
            },
          },
          {
            ...headers,
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28",
          },
        );
        const address = yield* appAddress(
          target.metadata.origin,
          app.id,
          "/webhooks/ping",
          {},
          { method: "POST", body: new TextEncoder().encode("ping") },
        );
        yield* evidence.json("format-held.json", {
          listed,
          got: got.body,
          todaysTool: todaysTool.structuredContent,
          newFormatTool: newFormatTool.structuredContent,
          address: address.status,
          ownMcp: { status: ownMcp.status, body: ownMcp.body },
        });
        const gotVersion = (got.body as { readonly activeVersion: string | null }).activeVersion;
        expect(gotVersion, "the app has today's active version").not.toBeNull();
        expect(listed?.activeVersion, "list and get name the same active version").toBe(gotVersion);
        expect(
          Schema.decodeUnknownOption(Called)(todaysTool.structuredContent)._tag,
          "MCP calls today's version",
        ).toBe("Some");
        expect(
          Schema.decodeUnknownOption(Called)(newFormatTool.structuredContent)._tag,
          "MCP no longer reaches the replaced new-format version",
        ).toBe("None");
        expect(
          ownMcp.status,
          `the app's own MCP address no longer serves the new-format version: ${JSON.stringify(ownMcp.body)}`,
        ).toBe(409);
        expect(
          address.status,
          "the app's address no longer serves the new-format version",
        ).not.toBe(200);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsDeleteWhileOffRefused.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const deploy = (name: string, files: ReadonlyArray<unknown>) =>
          Effect.flatMap(
            session.send("POST", "/v1/apps/deploy", { owner: "local", name, files }, headers),
            (answer) => body(Deployed, answer),
          );
        const held = (yield* deploy(`Held ${crypto.randomUUID().slice(0, 8)}`, yield* exampleFiles))
          .app;
        const today = (yield* deploy(
          `Today ${crypto.randomUUID().slice(0, 8)}`,
          todaysFormatPing("off"),
        )).app;
        const switchTo = (value: "true" | "false") =>
          Effect.gen(function* () {
            yield* serverControl("stop");
            yield* serverControl("environment", 200, { EXECUTOR_APPS_PLATFORM: value });
            yield* serverControl("start");
          });
        yield* switchTo("false");
        const refused = yield* session.send("DELETE", `/v1/apps/${held.id}`, undefined, headers);
        const todayRemoved = yield* session.send(
          "DELETE",
          `/v1/apps/${today.id}`,
          undefined,
          headers,
        );
        const listedOff = JSON.stringify(
          (yield* session.send("GET", "/v1/apps", undefined, headers)).body,
        ).includes(held.id);
        yield* switchTo("true");
        const removedOn = yield* session.send("DELETE", `/v1/apps/${held.id}`, undefined, headers);
        yield* evidence.json("delete-while-off.json", {
          refused: { status: refused.status, body: refused.body },
          todayRemoved: todayRemoved.status,
          listedOff,
          removedOn: removedOn.status,
        });
        expect(refused.status, JSON.stringify(refused.body)).toBe(409);
        expect((refused.body as { readonly _tag?: string })._tag).toBe("NewFormatAppsOff");
        expect(listedOff, "the refused app is still there").toBe(true);
        expect(todayRemoved.status, "a today's app is deleted as before").toBe(200);
        expect(removedOn.status, "with the setting on again it is deleted").toBe(200);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostApprovalModes.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const deploy = (name: string, files: ReadonlyArray<{ path: string; content: string }>) =>
          Effect.gen(function* () {
            const created = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", name, files },
              headers,
            );
            expect(created.status, JSON.stringify(created.body)).toBe(200);
            const deployed = (yield* body(Deployed, created)).app;
            yield* Effect.addFinalizer(() =>
              session
                .send("DELETE", `/v1/apps/${deployed.id}`, undefined, headers)
                .pipe(Effect.orDie),
            );
            return deployed;
          });
        const today = yield* deploy("Approval modes today", [
          appsManifest,
          {
            path: "index.ts",
            content: `import { defineApp, mutation, object, string, router } from "apps";
import { always } from "apps/operations/approval";
export default defineApp({}, async () => ({ tools: router({
  review: mutation({ input: object({ note: string() }), approval: always(), description: "Record a reviewed note" },
    async (_ctx, { note }) => ({ reviewed: note })),
}) }));`,
          },
        ]);
        const next = yield* deploy("Approval modes next", yield* exampleFiles);
        const Whoami = Schema.Struct({ mode: Schema.String });
        const cell = (
          client: Connected,
          label: string,
          path: string,
          input: Record<string, unknown>,
        ) =>
          Effect.gen(function* () {
            const asked = yield* client.elicitationCount;
            const result = yield* client.use(label, (connection, signal) =>
              connection.callTool(
                { name: "call", arguments: { calls: { path, input } } },
                undefined,
                { signal },
              ),
            );
            const status = (result.structuredContent as { readonly status?: unknown } | undefined)
              ?.status;
            const prompted = (yield* client.elicitationCount) > asked;
            return status === "approval-required"
              ? "asked, answered through resume"
              : prompted
                ? "asked, answered by the client"
                : "not asked";
          });
        const rows: Array<{
          readonly connection: string;
          readonly whoami: string;
          readonly today: string;
          readonly next: string;
        }> = [];
        for (const mode of [undefined, "model", "native"] as const) {
          const connection = mode === undefined ? "API key at the plain address" : mode;
          const client = yield* mcp.connect(
            target.apiKey,
            `local-apps-host-approval-modes-${mode ?? "plain"}`,
            mode === undefined ? {} : { mode },
          );
          const whoami = yield* Effect.flatMap(
            session.send(
              "GET",
              `/mcp/whoami${mode === undefined ? "" : `?elicitation_mode=${mode}`}`,
              undefined,
              headers,
            ),
            (response) => body(Whoami, response),
          );
          rows.push({
            connection,
            whoami: whoami.mode,
            today: yield* cell(
              client,
              `${connection}: today's-format review`,
              `tools[${JSON.stringify(today.slug)}].review`,
              { note: "checked" },
            ),
            next: yield* cell(
              client,
              `${connection}: new-format add_note`,
              `tools[${JSON.stringify(next.slug)}].add_note`,
              { text: "checked" },
            ),
          });
        }
        yield* evidence.json("approval-modes.json", rows);
        yield* Effect.logInfo("Approval modes on local", { rows });
        for (const row of rows)
          expect(row.next, `${row.connection}: the new format does what today's does`).toBe(
            row.today,
          );
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostNamedLoaderCalls.title, (context) =>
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
          { owner: "local", name: "Named loader calls", files: yield* exampleFiles },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-named-loader");
        const answers = yield* Effect.forEach([1, 2, 3, 4], (index) =>
          approving(client, `Call ${index} into the new copy`, "call", {
            calls: { path: `tools[${JSON.stringify(app.slug)}].list_notes`, input: {} },
          }).pipe(Effect.map((result) => result.structuredContent)),
        );
        yield* evidence.json("named-loader-calls.json", answers);
        for (const [index, answer] of answers.entries())
          expect(JSON.stringify(answer), `call ${index + 1}`).toContain('"ok":true');
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsBuiltInPageInlineModule.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const greeting = "Greeted by an inline module";
        const files = [
          ...builtInPageFiles(manifest).filter((file) => file.path !== "ui/index.html"),
          {
            path: "ui/index.html",
            content: `<!doctype html><html><head><title>Inline module</title></head><body><div id="root"></div><script type="module">import { greeting } from "./greeting.ts";
document.getElementById("root").textContent = greeting;</script></body></html>
`,
          },
          {
            path: "ui/greeting.ts",
            content: `export const greeting = ${JSON.stringify(greeting)};\n`,
          },
        ];
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Inline module page", files },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const fetchText = (path: string) =>
          appAddress(target.metadata.origin, app.id, path, { accept: "text/html" }).pipe(
            Effect.map((reply) => reply.chunks.map((chunk) => chunk.text).join("")),
          );
        const html = yield* fetchText("/");
        const script = /<script type="module" src="(\/assets\/[^"]+\.js)"><\/script>/u.exec(
          html,
        )?.[1];
        const js = script === undefined ? "" : yield* fetchText(script);
        yield* evidence.json("inline-module.json", { html, script, js });
        expect(html, "the inline module's import is not left for the browser").not.toContain(
          "./greeting.ts",
        );
        expect(script, "the inline module became a built script in assets/").toBeDefined();
        expect(js, "the built script holds what the inline module imported").toContain(greeting);
      }),
    ),
  );

  it.effect(scenarios.localAppsBuiltPageThroughAppManagement.title, (context) =>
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
        const code = [
          manifest,
          {
            path: "index.ts",
            content: `import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/", "/logo.png"] });
export const app = HttpRouter.add("GET", "/api/ping", Effect.succeed(HttpServerResponse.text("pong")));
`,
          },
        ];
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          { owner: "local", name: "Page through appManagement", files: code },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const logo = Uint8Array.from([
          137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
        ]);
        const files = [
          ...code,
          {
            path: "ui/vite.config.ts",
            content: 'throw new Error("the app\'s build ran on the host");\n',
          },
          {
            path: "ui/dist/index.html",
            content:
              '<!doctype html><title>Written by the agent</title><script type="module" src="/assets/app.js"></script><img src="/logo.png">\n',
          },
          { path: "ui/dist/assets/app.js", content: "export const written = 'by hand';\n" },
          {
            path: "ui/dist/logo.png",
            encoding: "base64",
            content: Buffer.from(logo).toString("base64"),
          },
        ];
        const client = yield* mcp.connect(target.apiKey, "local-apps-built-page-app-management");
        const redeployed = yield* approving(
          client,
          "Deploy the built page through appManagement",
          "call",
          {
            calls: {
              path: "tools.executor.appManagement.deploy",
              input: { path: { app: app.id }, body: { files } },
            },
          },
        );
        const managed = yield* Schema.decodeUnknownEffect(Called)(redeployed.structuredContent);
        yield* evidence.json("app-management-deploy.json", managed.execution.value.value);
        expect(
          (managed.execution.value.value as { readonly warnings?: ReadonlyArray<unknown> })
            .warnings ?? [],
          "a page built before the deploy needs no build",
        ).toEqual([]);
        const text = (reply: { readonly chunks: ReadonlyArray<Arrival> }) =>
          reply.chunks.map((chunk) => chunk.text).join("");
        const page = yield* appAddress(target.metadata.origin, app.id, "/", {
          accept: "text/html",
        });
        expect(page.status).toBe(200);
        expect(text(page)).toContain("Written by the agent");
        const script = yield* appAddress(target.metadata.origin, app.id, "/assets/app.js");
        expect(script.status).toBe(200);
        expect(text(script)).toContain("by hand");
        const image = yield* appAddress(target.metadata.origin, app.id, "/logo.png");
        expect(image.status).toBe(200);
        expect(String(image.headers["content-type"])).toContain("image/png");
        expect(Number(image.headers["content-length"])).toBe(logo.byteLength);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsPageFallbackKeepsRoutes.title, (context) =>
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
          {
            owner: "local",
            name: "Page outside the surface",
            files: outsideSurfacePage(yield* exampleFiles),
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.ignore),
        );
        const fetched = (path: string, accept: string) =>
          appAddress(target.metadata.origin, app.id, path, { accept }).pipe(
            Effect.map((reply) => ({
              status: reply.status,
              text: reply.chunks.map((chunk) => chunk.text).join(""),
            })),
          );
        const document = yield* fetched("/", "text/html");
        const script = /<script type="module"[^>]* src="(\/assets\/[^"]+\.js)"/u.exec(
          document.text,
        )?.[1];
        expect(script, "the page loads its built script").toBeDefined();
        const answers = {
          script: (yield* fetched(script!, "*/*")).text,
          notes: yield* fetched("/api/notes", "application/json"),
        };
        yield* evidence.json("page-fallback-routes.json", {
          script,
          notes: answers.notes,
        });
        expectRoutesAfterFallback(answers);
      }),
    ),
  );

  it.effect(
    scenarios.localAppsHostLateActivationKeepsNewer.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            evidence = yield* Evidence;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const files = yield* exampleFiles;
          const described = (text: string) =>
            files.map((file) =>
              file.path === "index.ts"
                ? { ...file, content: file.content.replace("Notes for each member.", text) }
                : file,
            );
          const send = (input: Record<string, unknown>) =>
            session.send("POST", "/v1/apps/deploy", { owner: "local", ...input }, headers);
          const Read = Schema.Struct({ hostDeployment: Schema.optionalKey(Schema.String) });
          const created = yield* send({
            name: `Late activation ${crypto.randomUUID().slice(0, 8)}`,
            files: described("Notes, first version."),
          });
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const { app } = yield* body(Deployed, created);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.ignore),
          );
          const active = session.send("GET", `/v1/apps/${app.id}`, undefined, headers).pipe(
            Effect.flatMap((answer) => body(Read, answer)),
            Effect.map((read) => read.hostDeployment ?? null),
          );
          const unrecorded = yield* send({
            app: app.id,
            files: described("Notes, second version."),
          });
          expect(
            JSON.stringify(unrecorded.body),
            "the second deploy is live on the app host and not yet recorded",
          ).toContain("live on the app host");
          yield* Effect.sleep("12 seconds");
          const third = yield* send({ app: app.id, files: described("Notes, third version.") });
          expect(third.status, JSON.stringify(third.body)).toBe(200);
          const afterThird = yield* active;
          yield* Effect.sleep("35 seconds");
          const later = yield* active;
          yield* evidence.json("late-activation.json", {
            unrecorded: unrecorded.status,
            third: third.status,
            afterThird,
            later,
          });
          expect(afterThird, "the third deploy is active").not.toBeNull();
          expect(
            later,
            "the second deploy's late retry does not make it active over the third",
          ).toBe(afterThird);
        }),
      ),
    120_000,
  );

  it.effect(scenarios.localAppsHostRecoveredActivationKeepsPage.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const version = (script: string, text: string) => [
          manifest,
          {
            path: "index.ts",
            content: `import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/"] });
export const app = HttpRouter.add("GET", "/api/ping", Effect.succeed(HttpServerResponse.text("pong")));
`,
          },
          {
            path: "ui/dist/index.html",
            content: `<!doctype html><title>Page</title><script type="module" src="/assets/${script}"></script>\n`,
          },
          {
            path: `ui/dist/assets/${script}`,
            content: `document.title = ${JSON.stringify(text)};\n`,
          },
        ];
        const send = (input: Record<string, unknown>) =>
          session.send("POST", "/v1/apps/deploy", { owner: "local", ...input }, headers);
        const created = yield* send({
          name: `Recovered page ${crypto.randomUUID().slice(0, 8)}`,
          files: version("first-AAAA1111.js", "first page"),
        });
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.ignore),
        );
        const unrecorded = yield* send({
          app: app.id,
          files: version("recovered-BBBB2222.js", "recovered page"),
        });
        expect(
          JSON.stringify(unrecorded.body),
          "the second deploy is live on the app host and not yet recorded",
        ).toContain("live on the app host");
        yield* serverControl("stop");
        yield* serverControl("environment", 200, {
          EXECUTOR_TEST_APPS_HOST_FAIL_ACTIVATION_WRITE: "1000",
        });
        yield* serverControl("start");
        const replaced = yield* send({
          app: app.id,
          files: version("third-CCCC3333.js", "third page"),
        });
        expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
        const anonymous = (path: string) =>
          appAddress(target.metadata.origin, app.id, path).pipe(
            Effect.map((reply) => ({
              status: reply.status,
              text: reply.chunks.map((chunk) => chunk.text).join(""),
            })),
          );
        const answers = {
          current: yield* anonymous("/assets/third-CCCC3333.js"),
          recovered: yield* anonymous("/assets/recovered-BBBB2222.js"),
        };
        yield* evidence.json("recovered-page.json", {
          unrecorded: unrecorded.status,
          current: answers.current.status,
          recovered: answers.recovered.status,
        });
        expect(
          { current: answers.current.status, recovered: answers.recovered.status },
          "a page loaded from the version the start-up check made active can still fetch its files after the next deploy",
        ).toEqual({ current: 200, recovered: 200 });
        expect(answers.recovered.text).toContain("recovered page");
      }),
    ),
  );

  it.effect(scenarios.localAppsKeptAssetsStayTheirs.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const server = (access: string, exported: string) => ({
          path: "index.ts",
          content: `import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
${access}
${exported} HttpRouter.add("GET", "/api/ping", Effect.succeed(HttpServerResponse.text("pong")));
`,
        });
        const page = (script: string, text: string) => [
          {
            path: "ui/dist/index.html",
            content: `<!doctype html><title>Page</title><script type="module" src="/assets/${script}"></script>\n`,
          },
          {
            path: `ui/dist/assets/${script}`,
            content: `document.title = ${JSON.stringify(text)};\n`,
          },
        ];
        const send = (body: Record<string, unknown>) =>
          session.send("POST", "/v1/apps/deploy", { owner: "local", ...body }, headers);
        const created = yield* send({
          name: `Kept assets ${crypto.randomUUID().slice(0, 8)}`,
          files: [
            manifest,
            server("", "export const app ="),
            ...page("secret-AAAA1111.js", "private secret"),
          ],
        });
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.ignore),
        );
        const madePublic = yield* send({
          app: app.id,
          files: [
            manifest,
            server(
              'export const access = Access.declare({ public: ["/"] });',
              "export const app =",
            ),
            ...page("public-BBBB2222.js", "public page"),
          ],
        });
        expect(madePublic.status, JSON.stringify(madePublic.body)).toBe(200);
        const refused = yield* send({
          app: app.id,
          files: [
            manifest,
            server('export const access = Access.declare({ public: ["/"] });', "export default"),
            ...page("leak-CCCC3333.js", "refused deploy"),
          ],
        });
        expect(refused.status, "a deploy that exports no app is refused").not.toBe(200);
        const anonymous = (path: string) =>
          appAddress(target.metadata.origin, app.id, path).pipe(
            Effect.map((reply) => ({
              status: reply.status,
              text: reply.chunks.map((chunk) => chunk.text).join(""),
            })),
          );
        const answers = {
          active: yield* anonymous("/assets/public-BBBB2222.js"),
          earlierPrivate: yield* anonymous("/assets/secret-AAAA1111.js"),
          refused: yield* anonymous("/assets/leak-CCCC3333.js"),
        };
        yield* evidence.json("kept-assets.json", answers);
        expect(answers.active.status, "the active public page's own file is served").toBe(200);
        expect(
          {
            status: answers.earlierPrivate.status,
            leaked: answers.earlierPrivate.text.includes("private secret"),
          },
          "a file of an earlier private page is refused to someone outside the app with the sign-in answer any private path gets, and its bytes are not served",
        ).toEqual({ status: 401, leaked: false });
        expect(
          {
            status: answers.refused.status,
            leaked: answers.refused.text.includes("refused deploy"),
          },
          "a file of a refused deploy is not kept: to an outsider it is an undeclared path, refused with the sign-in answer, and its bytes are not served",
        ).toEqual({ status: 401, leaked: false });
        const replaced = yield* send({
          app: app.id,
          files: [
            manifest,
            server(
              'export const access = Access.declare({ public: ["/"] });',
              "export const app =",
            ),
            ...page("next-DDDD4444.js", "next page"),
          ],
        });
        expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
        const afterReplace = {
          current: yield* anonymous("/assets/next-DDDD4444.js"),
          previousPublic: yield* anonymous("/assets/public-BBBB2222.js"),
        };
        yield* evidence.json("kept-assets-after-replace.json", afterReplace);
        expect(
          { current: afterReplace.current.status, previous: afterReplace.previousPublic.status },
          "after a redeploy, a page loaded from the previous public build can still fetch that build's files",
        ).toEqual({ current: 200, previous: 200 });
        expect(afterReplace.previousPublic.text).toContain("public page");
      }),
    ),
  );

  it.effect(scenarios.localAppsKeptAssetUnderPublicRoute.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const send = (body: Record<string, unknown>) =>
          session.send("POST", "/v1/apps/deploy", { owner: "local", ...body }, headers);
        const created = yield* send({
          name: `Kept under a route ${crypto.randomUUID().slice(0, 8)}`,
          files: privatePageFiles,
        });
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.ignore),
        );
        const replaced = yield* send({ app: app.id, files: publicRouteFiles });
        expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
        const reply = yield* appAddress(
          target.metadata.origin,
          app.id,
          `/assets/${keptSecretScript}`,
        );
        const answer = {
          status: reply.status,
          text: reply.chunks.map((chunk) => chunk.text).join(""),
        };
        yield* evidence.json("kept-under-public-route.json", answer);
        expect(
          {
            status: answer.status,
            leaked: answer.text.includes(keptSecretText),
            answeredByCurrent: answer.text.includes(publicRouteAnswer),
          },
          "an outsider asking a path the current version declares public gets the current version's own answer, not a file kept from an earlier private page",
        ).toEqual({ status: 200, leaked: false, answeredByCurrent: true });
      }),
    ),
  );

  it.effect(scenarios.localAppsPageOutlivesItsSet.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const fs = yield* FileSystem.FileSystem;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const { directory: first } = yield* ownShippedSets("shipped-first");
        const restartWith = (shipped: string) =>
          Effect.gen(function* () {
            yield* serverControl("stop");
            yield* serverControl("environment", 200, {
              EXECUTOR_TEST_APPS_HOST_SHIPPED_VENDOR: shipped,
            });
            yield* serverControl("start");
          });
        yield* restartWith(`${first}/vendor`);
        const deploy = (where: { readonly name: string } | { readonly app: string }) =>
          Effect.gen(function* () {
            const created = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", ...where, files: builtInPageFiles(manifest) },
              headers,
            );
            expect(created.status, JSON.stringify(created.body)).toBe(200);
            return (yield* body(Deployed, created)).app;
          });
        const app = yield* deploy({ name: "Page outlives its set" });
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.ignore),
        );
        const fetchText = (path: string) =>
          appAddress(target.metadata.origin, app.id, path, { accept: "text/html" }).pipe(
            Effect.map((reply) => reply.chunks.map((chunk) => chunk.text).join("")),
          );
        const marker = "a later page vendor set";
        const before = yield* servedBuiltInPage(fetchText);
        expect(
          before.js,
          "the page's script imports its React and effect from the page surface it was built with",
        ).toMatch(/["']\/assets\/surface-[^"']+\.js["']/u);
        expect(before.js, "the page was built against the first set").not.toContain(marker);

        const second = `${target.directory}/shipped-second`;
        yield* fs.copy(`${first}/vendor`, `${second}/vendor`);
        const set = JSON.parse(yield* fs.readFileString(`${first}/vendor/page-files.json`)) as {
          readonly surface: { readonly file: string };
        };
        const later = set.surface.file.replace(/\.js$/u, "N.js");
        yield* fs.writeFileString(
          `${second}/vendor/page-files/${later}`,
          `${yield* fs.readFileString(`${first}/vendor/page-files/${set.surface.file}`)}\nglobalThis.executorPageVendorSet = ${JSON.stringify(marker)};\n`,
        );
        yield* fs.remove(`${second}/vendor/page-files/${set.surface.file}`);
        yield* fs.writeFileString(
          `${second}/vendor/page-files.json`,
          JSON.stringify({ ...set, surface: { ...set.surface, file: later } }),
        );
        yield* fs.remove(first, { recursive: true });
        yield* restartWith(`${second}/vendor`);

        const after = yield* servedBuiltInPage(fetchText);
        expect(
          { script: after.script, stylesheet: after.stylesheet, js: after.js, css: after.css },
          "the page built against the old set serves the same files under the same names, though that set is gone",
        ).toEqual({
          script: before.script,
          stylesheet: before.stylesheet,
          js: before.js,
          css: before.css,
        });

        yield* deploy({ app: app.id });
        const rebuilt = yield* servedBuiltInPage(fetchText);
        yield* evidence.json("page-outlives-its-set.json", {
          before: { script: before.script, stylesheet: before.stylesheet },
          after: { script: after.script, stylesheet: after.stylesheet },
          rebuilt: { script: rebuilt.script, stylesheet: rebuilt.stylesheet },
        });
        const surfaceOf = (js: string) => /["'](\/assets\/surface-[^"']+\.js)["']/u.exec(js)?.[1];
        expect(surfaceOf(rebuilt.js), "a redeploy builds against the new set").toBe(
          `/assets/${later.split("/").pop()}`,
        );
        expect(
          yield* fetchText(surfaceOf(rebuilt.js)!),
          "the new set's surface is served with the rebuilt page",
        ).toContain(marker);
        expect(
          yield* fetchText(surfaceOf(before.js)!),
          "the page built before keeps its own copy of the old surface",
        ).not.toContain(marker);
        expect(rebuilt.script, "the rebuilt page is a new file").not.toBe(before.script);
      }),
    ),
  );

  it.effect(scenarios.localAppsBuiltInPageOverMcp.title, (context) =>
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
        const client = yield* mcp.connect(target.apiKey, "local-apps-built-in-page-over-mcp");
        const deployed = yield* approving(client, "Deploy an app with a page over MCP", "call", {
          calls: {
            path: "tools.executor.apps.deploy",
            input: {
              body: {
                owner: "local",
                name: "Built-in page over MCP",
                files: builtInPageFiles(manifest),
              },
            },
          },
        });
        yield* evidence.json("built-in-deploy-answer.json", deployed.structuredContent);
        const answer = (yield* Schema.decodeUnknownEffect(Called)(deployed.structuredContent))
          .execution.value.value as {
          readonly app: { readonly id: string };
          readonly warnings?: ReadonlyArray<{ readonly code: string }>;
        };
        yield* Effect.addFinalizer(() =>
          session
            .send("DELETE", `/v1/apps/${answer.app.id}`, undefined, headers)
            .pipe(Effect.ignore),
        );
        const served = yield* servedBuiltInPage((path) =>
          appAddress(target.metadata.origin, answer.app.id, path, { accept: "text/html" }).pipe(
            Effect.map((reply) => reply.chunks.map((chunk) => chunk.text).join("")),
          ),
        );
        yield* evidence.json("built-in-page.json", {
          warnings: answer.warnings ?? [],
          script: served.script,
          stylesheet: served.stylesheet,
          html: served.html,
        });
        expect(
          (answer.warnings ?? []).map((warning) => warning.code),
          "the page is built, not left unbuilt",
        ).not.toContain("PageNotBuilt");
        expectBuiltInPage(served);
        const cachingOf = (path: string | undefined) =>
          path === undefined
            ? Effect.succeed(undefined)
            : Effect.map(
                appAddress(target.metadata.origin, answer.app.id, path),
                (reply) => reply.headers["cache-control"],
              );
        const builtCaching = {
          script: yield* cachingOf(served.script),
          stylesheet: yield* cachingOf(served.stylesheet),
          publicFile: yield* cachingOf("/robots.txt"),
        };
        yield* evidence.json("built-in-page-caching.json", builtCaching);
        expect(
          builtCaching,
          "the files Executor's own page build named by their content are cached for a year, while a file copied from ui/public/ is revalidated",
        ).toEqual({
          script: "public, max-age=31536000, immutable",
          stylesheet: "public, max-age=31536000, immutable",
          publicFile: "no-cache",
        });
        const browser = yield* Browser;
        const appOrigin = `http://${answer.app.id.replace(/^app_/u, "app-")}.localhost:${new URL(target.metadata.origin).port}`;
        const drawn = yield* browser.use("Open the built page", (page) =>
          page
            .goto(new URL("/", appOrigin).href)
            .then(() => page.getByText("Drawn by the built-in build").waitFor({ timeout: 15_000 }))
            .then(() => page.locator("p").first().textContent()),
        );
        expect(
          drawn,
          "the browser runs the page against the shipped React and React draws it",
        ).toBe("Drawn by the built-in build");
        yield* approving(client, "Redeploy the page with another class", "call", {
          calls: {
            path: "tools.executor.apps.deploy",
            input: {
              body: {
                owner: "local",
                app: answer.app.id,
                files: builtInPageFiles(manifest, "text-sky-700"),
              },
            },
          },
        });
        const restyled = yield* servedBuiltInPage((path) =>
          appAddress(target.metadata.origin, answer.app.id, path, { accept: "text/html" }).pipe(
            Effect.map((reply) => reply.chunks.map((chunk) => chunk.text).join("")),
          ),
        );
        yield* evidence.json("built-in-page-restyled.json", {
          script: restyled.script,
          stylesheet: restyled.stylesheet,
        });
        expect(restyled.css, "the redeploy's stylesheet carries its new class").toContain(
          "text-sky-700",
        );
        expect(
          restyled.stylesheet,
          "a stylesheet whose compiled bytes changed is served under a new name, never under one a browser already holds",
        ).not.toBe(served.stylesheet);
        const record = yield* session
          .send(
            "GET",
            `/api/apps/${answer.app.id}/records/calls?kind=internal&name=${encodeURIComponent("page built")}`,
            undefined,
            headers,
          )
          .pipe(
            Effect.map((reply) => JSON.stringify(reply.body)),
            Effect.flatMap((text) =>
              text.includes("Executor built the app's page")
                ? Effect.succeed(text)
                : Effect.fail("no page built record yet"),
            ),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 20 }),
          );
        expect(record, "the page built record says Executor's own build made it").toContain(
          "Executor built the app's page (ui/) with its own build, beside the app's server code",
        );
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostDatabaseFull.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const firstFiles = [
          manifest,
          {
            path: "migrations/0001_blobs.sql",
            content: "CREATE TABLE blobs (data TEXT NOT NULL)",
          },
          {
            path: "index.ts",
            content: `import { Access } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
export const access = Access.declare({ public: ["/fill", "/ping"] });
export const app = Layer.mergeAll(
  HttpRouter.add("POST", "/fill", Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (let index = 0; index < 40; index++) yield* sql\`INSERT INTO blobs (data) VALUES (\${"x".repeat(10_000)})\`;
    return HttpServerResponse.text("filled");
  }).pipe(Effect.orDie)),
  HttpRouter.add("GET", "/ping", Effect.succeed(HttpServerResponse.text("pong"))),
);
`,
          },
        ];
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Fills its database",
            files: firstFiles,
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const filled = yield* appAddress(
          target.metadata.origin,
          app.id,
          "/fill",
          {},
          {
            method: "POST",
            body: new Uint8Array(),
          },
        );
        expect(filled.status).toBe(200);
        const refused = yield* appAddress(target.metadata.origin, app.id, "/ping").pipe(
          Effect.flatMap((answer) =>
            answer.status === 507 ? Effect.succeed(answer) : Effect.fail("not yet" as const),
          ),
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 20 }),
        );
        const text = refused.chunks.map((chunk) => chunk.text).join("");
        yield* evidence.json("database-full.json", { status: refused.status, text });
        expect(text).toContain("stopped the app and refuses its requests");
        const rows = yield* Effect.flatMap(
          session.send(
            "GET",
            `/api/apps/${app.id}/records/calls?kind=internal`,
            undefined,
            headers,
          ),
          (response) =>
            body(
              Schema.Struct({
                calls: Schema.Array(
                  Schema.Struct({
                    name: Schema.NullOr(Schema.String),
                    error: Schema.NullOr(Schema.Struct({ tag: Schema.NullOr(Schema.String) })),
                  }),
                ),
              }),
              response,
            ),
        );
        expect(rows.calls.find((row) => row.name === "database-full")?.error?.tag).toBe(
          "DatabaseFull",
        );
        const detail = yield* Effect.flatMap(
          session.send("GET", `/dashboard/api/apps/${app.id}`, undefined, headers),
          (response) =>
            body(
              Schema.Struct({
                databaseFull: Schema.NullOr(
                  Schema.Struct({
                    bytes: Schema.Number,
                    limit: Schema.Number,
                    at: Schema.String,
                    message: Schema.String,
                  }),
                ),
              }),
              response,
            ),
        );
        yield* evidence.json("database-full-facts.json", detail);
        expect(detail.databaseFull?.limit).toBe(200_000);
        expect(detail.databaseFull?.bytes).toBeGreaterThanOrEqual(200_000);
        expect(detail.databaseFull?.message).toContain("stopped the app and refuses its requests");
        const refusedRows = yield* Effect.flatMap(
          session.send("GET", `/api/apps/${app.id}/records/calls?kind=request`, undefined, headers),
          (response) =>
            body(
              Schema.Struct({
                calls: Schema.Array(
                  Schema.Struct({
                    outcome: Schema.String,
                    statusCode: Schema.NullOr(Schema.Number),
                    error: Schema.NullOr(Schema.Struct({ tag: Schema.NullOr(Schema.String) })),
                  }),
                ),
              }),
              response,
            ),
        );
        expect(
          refusedRows.calls.find((row) => row.outcome === "refused"),
          "a request refused for a full database is recorded",
        ).toMatchObject({ statusCode: 507, error: { tag: "DatabaseFull" } });
        const cleaned = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            app: app.id,
            files: [
              ...firstFiles,
              { path: "migrations/0002_clean.sql", content: "DELETE FROM blobs" },
            ],
          },
          headers,
        );
        yield* evidence.json("database-full-way-out.json", {
          status: cleaned.status,
          body: cleaned.body,
        });
        expect(
          cleaned.status,
          `a deploy runs its migrations while the app is full: ${JSON.stringify(cleaned.body)}`,
        ).toBe(200);
        const answered = yield* appAddress(target.metadata.origin, app.id, "/ping").pipe(
          Effect.flatMap((answer) =>
            answer.status === 200 ? Effect.succeed(answer) : Effect.fail("still full" as const),
          ),
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 20 }),
        );
        expect(answered.chunks.map((chunk) => chunk.text).join("")).toBe("pong");
      }),
    ),
  );

  it.effect(scenarios.localAppsHostQuestionsRestart.title, (context) =>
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
        const connect = (label: string, mode?: "automatic") =>
          mcp.connect(target.apiKey, label, mode === undefined ? {} : { mode });
        const run = (client: Connected, label: string, name: string, args: unknown) =>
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
        });
        const Done = Schema.Struct({
          status: Schema.Literal("completed"),
          execution: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
        });
        const Unavailable = Schema.Struct({
          status: Schema.Literal("unavailable"),
          reason: Schema.String,
          message: Schema.String,
        });
        const path = `tools.${app.slug}`;
        const notes = (client: Connected, label: string) =>
          Effect.flatMap(
            run(client, label, "call", { calls: { path: `${path}.list_notes`, input: {} } }),
            Schema.decodeUnknownEffect(
              Schema.Struct({
                execution: Schema.Struct({
                  value: Schema.Struct({ value: Schema.Array(Schema.Unknown) }),
                }),
              }),
            ),
          ).pipe(Effect.map((listed) => listed.execution.value.value.length));

        const before = yield* connect("local-apps-host-questions-restart");
        yield* run(before, "Add a note", "call", {
          calls: { path: `${path}.add_note`, input: { text: "to be cleared" } },
        });
        const asked = yield* Schema.decodeUnknownEffect(Asked)(
          yield* run(before, "Call a tool that asks", "call", {
            calls: { path: `${path}.clear_notes`, input: {} },
          }),
        );
        yield* serverControl("restart");

        const after = yield* connect("local-apps-host-questions-restart-after");
        const other = yield* connect("local-apps-host-questions-other-caller", "automatic");
        const refused = yield* Schema.decodeUnknownEffect(Unavailable)(
          yield* run(other, "Another caller answers the question", "resume", {
            requestId: asked.requestId,
            response: { action: "accept", content: { confirm: true } },
          }),
        );
        expect(refused.reason).toBe("not-found");
        const answered = yield* Schema.decodeUnknownEffect(Done)(
          yield* run(after, "Answer yes after the restart", "resume", {
            requestId: asked.requestId,
            response: { action: "accept", content: { confirm: true } },
          }),
        );
        expect(answered.execution.value).toMatchObject({ ok: true, value: "Deleted 1 notes" });
        const again = yield* Schema.decodeUnknownEffect(Unavailable)(
          yield* run(after, "Answer the same question again", "resume", {
            requestId: asked.requestId,
            response: { action: "accept", content: { confirm: true } },
          }),
        );
        expect(again.reason).toBe("not-found");
        expect(yield* notes(after, "List the notes after the answer")).toBe(0);

        yield* run(after, "Add a note to keep", "call", {
          calls: { path: `${path}.add_note`, input: { text: "to be kept" } },
        });
        const program = yield* Schema.decodeUnknownEffect(Asked)(
          yield* run(after, "Run a program whose call asks", "execute", {
            code: `const before = await ${path}.list_notes({});\nconst cleared = await ${path}.clear_notes({});\nreturn { count: before.length, cleared };`,
          }),
        );
        yield* serverControl("restart");
        const last = yield* connect("local-apps-host-questions-restart-last");
        const lost = yield* Schema.decodeUnknownEffect(Unavailable)(
          yield* run(last, "Answer the program's question after the restart", "resume", {
            requestId: program.requestId,
            response: { action: "accept", content: { confirm: true } },
          }),
        );
        expect(lost.reason).toBe("lost");
        expect(lost.message).toContain("so the program was lost: nothing after the question ran");
        expect(yield* notes(last, "List the notes after the lost program")).toBe(1);

        const unknown = yield* Schema.decodeUnknownEffect(Unavailable)(
          yield* run(last, "Resume an id Executor never issued", "resume", {
            requestId: `elc_${crypto.randomUUID()}`,
            response: { action: "accept", content: {} },
          }),
        );
        expect(unknown.reason).toBe("not-found");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostEgressOpen.title, (context) => withCase(context, egress(false)));
  it.effect(scenarios.localAppsHostEgressClosed.title, (context) =>
    withCase(context, egress(true)),
  );

  it.effect(scenarios.localAppsHostWakeLimit.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const evidence = yield* Evidence;
        const { deploy, calls, until } = yield* bounds;
        const started = Date.now();
        const failing = yield* deploy("Always failing job", "fails");
        const refused = yield* until(
          Effect.map(calls(failing.id, "kind=wake&outcome=refused"), (rows) =>
            rows.length > 0 ? rows : undefined,
          ),
          "a refused wake",
        ).pipe(
          Effect.tapError(() =>
            Effect.flatMap(calls(failing.id, "limit=100"), (rows) =>
              evidence.json("calls-without-a-refused-wake.json", rows),
            ),
          ),
        );
        const woken = yield* calls(failing.id, "kind=wake&outcome=ok");
        yield* evidence.json("wakes.json", { elapsedMs: Date.now() - started, refused, woken });
        expect(refused[0]?.error?.tag).toBe("WakeLimit");
        expect(refused[0]?.error?.message).toContain("Woken 3 times this hour, the limit is 3");
        const spacedOut = (rows: ReadonlyArray<{ readonly startedAt: unknown }>) => {
          const times = rows.map((row) => Date.parse(String(row.startedAt))).sort((a, b) => a - b);
          return times
            .slice(3)
            .map((at, index) => ({ at, gap: at - times[index + 2]! }))
            .filter(({ gap }) => gap < 20_000);
        };
        expect(
          spacedOut(woken.filter((row) => row.via === "alarm")),
          "past the limit, an alarm wake comes no sooner than the spacing after the one before",
        ).toEqual([]);
        expect(woken.filter((row) => row.via === "deploy").length).toBe(1);
        yield* Effect.sleep("8 seconds");
        const spaced = yield* calls(failing.id, "kind=wake");
        yield* evidence.json("wakes-after-the-limit.json", spaced);
        expect(
          spacedOut(spaced.filter((row) => row.via === "alarm" && row.outcome === "ok")),
          "past the limit, an alarm wake comes no sooner than the spacing after the one before",
        ).toEqual([]);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostWakeDelayed.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const { calls, until } = yield* bounds;
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Frequent job",
            files: [
              manifest,
              {
                path: "migrations/0001_runs.sql",
                content: "CREATE TABLE runs (slot INTEGER NOT NULL, at INTEGER NOT NULL)",
              },
              {
                path: "index.ts",
                content: `import { Cron, DateTime, Effect } from "effect";
import { ClusterCron } from "effect/cluster";
import { SqlClient } from "effect/sql";
export const app = ClusterCron.make({
  name: "frequent",
  cron: Cron.parseUnsafe("*/5 * * * * *", "UTC"),
  execute: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const slot = yield* ClusterCron.CurrentScheduledTime;
    yield* sql\`INSERT INTO runs (slot, at) VALUES (\${DateTime.toEpochMillis(slot)}, \${Date.now()})\`;
  }).pipe(Effect.orDie),
});
`,
              },
            ],
          },
          headers,
        );
        expect(created.status).toBe(200);
        const deployed = yield* body(
          Schema.Struct({
            app: Deployed.fields.app,
            warnings: Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String })),
          }),
          created,
        );
        const app = deployed.app;
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        yield* evidence.json("deploy-warnings.json", deployed.warnings);
        const byCode = new Map(deployed.warnings.map((warning) => [warning.code, warning.message]));
        expect(byCode.get("WakesOverLimit")).toContain("ask for 720 wakes an hour by themselves");
        expect(byCode.get("WakesOverLimit")).toContain("at most 3 times an hour");
        expect(byCode.get("WakesOverLimit")).toContain("late rather than dropped");
        expect(deployed.warnings.map((warning) => warning.code)).toEqual(["WakesOverLimit"]);

        const refused = yield* until(
          Effect.map(calls(app.id, "kind=wake&outcome=refused"), (rows) =>
            rows.length > 0 ? rows : undefined,
          ),
          "a refused wake",
        );
        expect(refused.length).toBeGreaterThan(0);
        yield* Effect.sleep("30 seconds");
        const refusals = (yield* calls(app.id, "kind=wake&outcome=refused")).map((row) =>
          Date.parse(String(row.startedAt)),
        );
        const answer = yield* session.send(
          "POST",
          `/api/apps/${app.id}/database/query`,
          { sql: "SELECT slot, at FROM runs ORDER BY slot" },
          headers,
        );
        const runs = (yield* body(
          Schema.Struct({ rows: Schema.Array(Schema.Tuple([Schema.Number, Schema.Number])) }),
          answer,
        )).rows.map(([slot, at]) => ({ slot, at }));
        const heldBack = refusals.flatMap((refusedAt) =>
          runs
            .filter((run) => run.slot <= refusedAt && run.at > refusedAt)
            .map((run) => ({ refusedAt, ...run })),
        );
        yield* evidence.json("runs.json", { refusals, runs, heldBack });
        expect(
          heldBack.length,
          "a run that was due when a wake was refused ran after the refusal",
        ).toBeGreaterThan(0);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostStartsAtOnce.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const { calls } = yield* bounds;
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const files = [
          manifest,
          {
            path: "migrations/0001_runs.sql",
            content: "CREATE TABLE runs (slot INTEGER NOT NULL, at INTEGER NOT NULL)",
          },
          {
            path: "index.ts",
            content: `import { Cron, DateTime, Effect } from "effect";
import { ClusterCron } from "effect/cluster";
import { SqlClient } from "effect/sql";
export const app = ClusterCron.make({
  name: "together",
  cron: Cron.parseUnsafe("0,20,40 * * * * *", "UTC"),
  execute: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const slot = yield* ClusterCron.CurrentScheduledTime;
    yield* sql\`INSERT INTO runs (slot, at) VALUES (\${DateTime.toEpochMillis(slot)}, \${Date.now()})\`;
  }).pipe(Effect.orDie),
});
`,
          },
        ];
        const apps = yield* Effect.forEach([1, 2, 3, 4, 5], (index) =>
          Effect.gen(function* () {
            const created = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              { owner: "local", name: `Together ${index}`, files },
              headers,
            );
            expect(created.status).toBe(200);
            const { app } = yield* body(Deployed, created);
            yield* Effect.addFinalizer(() =>
              session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
            );
            return app;
          }),
        );
        const slot = Math.ceil((Date.now() + 8_000) / 20_000) * 20_000;
        yield* Effect.sleep(`${slot + 15_000 - Date.now()} millis`);
        const Rows = Schema.Struct({
          rows: Schema.Array(Schema.Tuple([Schema.Number, Schema.Number])),
        });
        const seen = yield* Effect.forEach(apps, (app) =>
          Effect.gen(function* () {
            const answer = yield* session.send(
              "POST",
              `/api/apps/${app.id}/database/query`,
              { sql: "SELECT slot, at FROM runs ORDER BY slot" },
              headers,
            );
            const runs = (yield* body(Rows, answer)).rows.map(([slot, at]) => ({ slot, at }));
            const starts = (yield* calls(app.id, "kind=internal&name=starting")).map((row) => {
              const at = Date.parse(String(row.startedAt));
              return { at, until: at + row.durationMs };
            });
            return { app: app.slug, runs, starts };
          }),
        );
        const windowStarts = seen.flatMap((entry) =>
          entry.starts.filter((start) => start.at >= slot - 1_000 && start.at <= slot + 15_000),
        );
        const edges = windowStarts
          .flatMap((start) => [
            { at: start.at, step: 1 },
            { at: start.until, step: -1 },
          ])
          .sort((a, b) => a.at - b.at || a.step - b.step);
        let open = 0;
        let most = 0;
        for (const edge of edges) {
          open += edge.step;
          most = Math.max(most, open);
        }
        yield* evidence.json("starts.json", { slot, most, seen });
        for (const entry of seen)
          expect(
            entry.runs.some((run) => run.slot === slot),
            `${entry.app} ran its slot at ${new Date(slot).toISOString()}`,
          ).toBe(true);
        expect(windowStarts.length, "every app was started for the slot").toBeGreaterThanOrEqual(5);
        expect(most, "apps starting at once").toBeLessThanOrEqual(2);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostStartsAtOnceHttp.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const source = (handler: string, limit: string) => `import { Access, Http } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
export const access = Access.declare({ public: ["/hello", "/starts"] });
export const http = Http.declare({ firstResponse: "${limit}" });
const Starting = Layer.effectDiscard(Effect.gen(function* () {
  const began = Date.now();
  yield* Effect.sleep("3 seconds");
  const sql = yield* SqlClient.SqlClient;
  yield* sql\`INSERT INTO starts (began, ended) VALUES (\${began}, \${Date.now()})\`.pipe(Effect.ignore);
}));
export const app = Layer.mergeAll(
  Starting,
  HttpRouter.add("GET", "/hello", ${handler}),
  HttpRouter.add("GET", "/starts", Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ began: number; ended: number }>\`SELECT began, ended FROM starts ORDER BY began\`;
    return HttpServerResponse.text(JSON.stringify(rows));
  }).pipe(Effect.orDie)),
);
`;
        const deploy = (name: string, handler: string, limit: string) =>
          Effect.gen(function* () {
            const created = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              {
                owner: "local",
                name: `${name} ${crypto.randomUUID().slice(0, 8)}`,
                files: [
                  manifest,
                  {
                    path: "migrations/0001_starts.sql",
                    content:
                      "CREATE TABLE starts (began INTEGER NOT NULL, ended INTEGER NOT NULL);",
                  },
                  { path: "index.ts", content: source(handler, limit) },
                ],
              },
              headers,
            );
            expect(created.status, JSON.stringify(created.body)).toBe(200);
            const { app } = yield* body(Deployed, created);
            yield* Effect.addFinalizer(() =>
              session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
            );
            return app;
          });
        const slow = yield* deploy(
          "Slow handler",
          `Effect.sleep("5 seconds").pipe(Effect.as(HttpServerResponse.text("slow")))`,
          "20 seconds",
        );
        const quick = yield* deploy(
          "Quick handler",
          `Effect.succeed(HttpServerResponse.text("quick"))`,
          "6 seconds",
        );
        yield* Effect.sleep("8 seconds");
        const asked = (app: typeof slow) =>
          Effect.map(appAddress(target.metadata.origin, app.id, "/hello"), (answer) => ({
            status: answer.status,
            text: Buffer.concat(answer.chunks.map((chunk) => chunk.bytes)).toString(),
            at: Date.now(),
          }));
        const firedAt = Date.now();
        const [slowAnswer, quickAnswers] = yield* Effect.all(
          [
            asked(slow),
            Effect.sleep("500 millis").pipe(
              Effect.andThen(
                Effect.all([asked(quick), asked(quick)], { concurrency: "unbounded" }),
              ),
            ),
          ],
          { concurrency: "unbounded" },
        );
        const lastAnswer = Math.max(slowAnswer.at, ...quickAnswers.map((answer) => answer.at));
        const Starts = Schema.fromJsonString(
          Schema.Array(Schema.Struct({ began: Schema.Number, ended: Schema.Number })),
        );
        const startsOf = (app: typeof slow) =>
          Effect.flatMap(appAddress(target.metadata.origin, app.id, "/starts"), (answer) =>
            Schema.decodeUnknownEffect(Starts)(
              Buffer.concat(answer.chunks.map((chunk) => chunk.bytes)).toString(),
            ),
          ).pipe(
            Effect.map((rows) =>
              rows.filter((row) => row.began >= firedAt - 1_000 && row.began < lastAnswer),
            ),
          );
        const slowStarts = yield* startsOf(slow);
        const quickStarts = yield* startsOf(quick);
        yield* evidence.json("cold-http-starts.json", {
          firedAt,
          slowAnswer,
          quickAnswers,
          slowStarts,
          quickStarts,
        });
        expect(slowAnswer, "the slow app answers its own request").toMatchObject({
          status: 200,
          text: "slow",
        });
        expect(
          quickAnswers.map((answer) => [answer.status, answer.text]),
          "both requests to the neighbour are answered, its wait for a start not charged to its own limit",
        ).toEqual([
          [200, "quick"],
          [200, "quick"],
        ]);
        expect(slowStarts.length, "the slow app started once").toBe(1);
        expect(quickStarts.length, "the neighbour started once, for both its requests").toBe(1);
        const [first] = slowStarts;
        const [second] = quickStarts;
        expect(
          second!.began >= first!.ended || first!.began >= second!.ended,
          "with one start allowed at a time, the two starts did not overlap",
        ).toBe(true);
        expect(
          second!.began,
          "the neighbour started once the slow app's first call, which holds the one start permit, had answered",
        ).toBeGreaterThanOrEqual(slowAnswer.at - 500);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostStartsAtOnceAfterFailure.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const deploy = (name: string) =>
          Effect.gen(function* () {
            const created = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              {
                owner: "local",
                name: `${name} ${crypto.randomUUID().slice(0, 8)}`,
                files: [
                  manifest,
                  {
                    path: "index.ts",
                    content: `import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/hello"] });
export const app = HttpRouter.add("GET", "/hello", Effect.succeed(HttpServerResponse.text("hello")));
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
            return app;
          });
        const failing = yield* deploy("Fails after admission");
        const neighbour = yield* deploy("Neighbour");
        yield* Effect.sleep("8 seconds");
        const failed = yield* appAddress(target.metadata.origin, failing.id, "/hello", {
          "x-executor-test-fails-after-admission": "1",
        });
        const asked = Date.now();
        const answered = yield* appAddress(target.metadata.origin, neighbour.id, "/hello");
        const waited = Date.now() - asked;
        yield* evidence.json("after-a-failed-admission.json", {
          failed: failed.status,
          neighbour: answered.status,
          waited,
        });
        expect(
          failed.status,
          "the call that failed after its start was admitted",
        ).toBeGreaterThanOrEqual(500);
        expect(answered.status, "the neighbour's cold start").toBe(200);
        expect(
          waited,
          "the failed call gave its start permit back, so the neighbour's start did not wait for it",
        ).toBeLessThan(10_000);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostQueuedStartAfterRedeploy.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const files = (handler: string) => [
          manifest,
          {
            path: "index.ts",
            content: `import { Access, Http } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/hello"] });
export const http = Http.declare({ firstResponse: "30 seconds" });
export const app = HttpRouter.add("GET", "/hello", ${handler});
`,
          },
        ];
        const deploy = (body_: Record<string, unknown>) =>
          Effect.gen(function* () {
            const created = yield* session.send("POST", "/v1/apps/deploy", body_, headers);
            expect(created.status, JSON.stringify(created.body)).toBe(200);
            return (yield* body(Deployed, created)).app;
          });
        const holder = yield* deploy({
          owner: "local",
          name: `Holds the permit ${crypto.randomUUID().slice(0, 8)}`,
          files: files(
            `Effect.sleep("12 seconds").pipe(Effect.as(HttpServerResponse.text("held")))`,
          ),
        });
        const queued = yield* deploy({
          owner: "local",
          name: `Queued start ${crypto.randomUUID().slice(0, 8)}`,
          files: files(`Effect.succeed(HttpServerResponse.text("first version"))`),
        });
        for (const app of [holder, queued])
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
        yield* Effect.sleep("8 seconds");
        const text = (answer: { readonly chunks: ReadonlyArray<{ readonly bytes: Uint8Array }> }) =>
          Buffer.concat(answer.chunks.map((chunk) => chunk.bytes)).toString();
        const [held, waited, redeployed] = yield* Effect.all(
          [
            appAddress(target.metadata.origin, holder.id, "/hello"),
            Effect.sleep("500 millis").pipe(
              Effect.andThen(appAddress(target.metadata.origin, queued.id, "/hello")),
            ),
            Effect.sleep("1 second").pipe(
              Effect.andThen(
                deploy({
                  owner: "local",
                  app: queued.id,
                  files: files(`Effect.succeed(HttpServerResponse.text("second version"))`),
                }),
              ),
            ),
          ],
          { concurrency: "unbounded" },
        );
        const after = yield* appAddress(target.metadata.origin, queued.id, "/hello");
        yield* evidence.json("queued-start-after-redeploy.json", {
          held: [held.status, text(held)],
          waited: [waited.status, text(waited)],
          redeployed: redeployed.activeVersion,
          after: [after.status, text(after)],
        });
        expect([held.status, text(held)], "the app holding the start permit answers").toEqual([
          200,
          "held",
        ]);
        expect(
          waited.status,
          "a start that waited while its copy was stopped for a redeploy is refused, not served by the version the redeploy replaced",
        ).toBe(503);
        expect(text(waited)).not.toContain("first version");
        expect([after.status, text(after)], "the next request is the new version's").toEqual([
          200,
          "second version",
        ]);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostQueuedStartAfterSettingsSave.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const deploy = (name: string, index: string) =>
          Effect.gen(function* () {
            const created = yield* session.send(
              "POST",
              "/v1/apps/deploy",
              {
                owner: "local",
                name: `${name} ${crypto.randomUUID().slice(0, 8)}`,
                files: [manifest, { path: "index.ts", content: index }],
              },
              headers,
            );
            expect(created.status, JSON.stringify(created.body)).toBe(200);
            const { app } = yield* body(Deployed, created);
            yield* Effect.addFinalizer(() =>
              session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
            );
            return app;
          });
        const holder = yield* deploy(
          "Holds the permit",
          `import { Access, Http } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/hello"] });
export const http = Http.declare({ firstResponse: "30 seconds" });
export const app = HttpRouter.add("GET", "/hello", Effect.sleep("12 seconds").pipe(Effect.as(HttpServerResponse.text("held"))));
`,
        );
        const queued = yield* deploy(
          "Queued start",
          `import { Access, Http, Settings } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/hello"] });
export const http = Http.declare({ firstResponse: "30 seconds" });
export const settings = Settings.declare({ MODE: Settings.text("Mode", { default: "before" }) });
export const app = HttpRouter.add("GET", "/hello", Effect.map(settings.MODE, (mode) => HttpServerResponse.text(mode)).pipe(Effect.orDie));
`,
        );
        yield* Effect.sleep("8 seconds");
        const text = (answer: { readonly chunks: ReadonlyArray<{ readonly bytes: Uint8Array }> }) =>
          Buffer.concat(answer.chunks.map((chunk) => chunk.bytes)).toString();
        const [held, waited, saved] = yield* Effect.all(
          [
            appAddress(target.metadata.origin, holder.id, "/hello"),
            Effect.sleep("500 millis").pipe(
              Effect.andThen(appAddress(target.metadata.origin, queued.id, "/hello")),
            ),
            Effect.sleep("1 second").pipe(
              Effect.andThen(
                session.send(
                  "PUT",
                  `/dashboard/api/apps-host/apps/${queued.id}/settings/MODE`,
                  { value: "after" },
                  headers,
                ),
              ),
            ),
          ],
          { concurrency: "unbounded" },
        );
        yield* evidence.json("queued-start-after-settings-save.json", {
          held: [held.status, text(held)],
          waited: [waited.status, text(waited)],
          saved: saved.status,
        });
        expect([held.status, text(held)], "the app holding the start permit answers").toEqual([
          200,
          "held",
        ]);
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        expect(
          [waited.status, text(waited)],
          "a start that waited while its app's settings were saved goes ahead once it has the permit, as a fresh copy that reads the saved setting",
        ).toEqual([200, "after"]);
      }),
    ),
  );

  it.effect(scenarios.localAppsHostNewIsolateRecorded.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const evidence = yield* Evidence;
        const seen = yield* isolateCalls("New isolate");
        yield* evidence.json("new-isolate.json", seen);
        expect(seen.second, "the next copy started in a new isolate").not.toBe(seen.first);
        expect(
          seen.afterSecond.length,
          "the start in a new isolate is recorded; any other start the host made between adds its own",
        ).toBeGreaterThan(seen.afterFirst.length);
        expect(seen.afterSecond[0]?.error?.tag).toBe("NewIsolate");
        expect(seen.afterSecond[0]?.reference, "the record names the new isolate").not.toBeNull();
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostNewIsolateAfterRestart.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const evidence = yield* Evidence;
        const seen = yield* isolateCalls("New isolate after restart", true);
        yield* evidence.json("new-isolate-after-restart.json", seen);
        expect(seen.second, "the copy after the restart is a new one").not.toBe(seen.first);
        expect(
          seen.afterSecond.length,
          "the start in a new isolate after the app host itself restarted is recorded once",
        ).toBe(seen.afterFirst.length + 1);
        expect(seen.afterSecond[0]?.error?.tag).toBe("NewIsolate");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsHostSameIsolateNotRecorded.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const evidence = yield* Evidence;
        const seen = yield* isolateCalls("Same isolate");
        yield* evidence.json("same-isolate.json", seen);
        expect(seen.second, "the next copy started in the same isolate").toBe(seen.first);
        expect(seen.afterSecond, "no start in a new isolate is recorded").toEqual([]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
  it.effect(
    scenarios.localAppsHostIdleHeld.title,
    (context) => withCase(context, idleMeasured(true)),
    { timeout: 600_000 },
  );
  it.effect(
    scenarios.localAppsHostIdleLetGo.title,
    (context) => withCase(context, idleMeasured(false)),
    { timeout: 600_000 },
  );
  it.effect(scenarios.localAppsHostLoadedLimit.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence;
        const { deploy, calls, until } = yield* bounds;
        const busy = [
          yield* deploy("Busy one", "every second"),
          yield* deploy("Busy two", "every second"),
          yield* deploy("Busy three", "every second"),
        ];
        const letGo = yield* until(
          Effect.map(
            Effect.forEach(busy, (app) =>
              Effect.map(calls(app.id, "kind=internal&name=let%20go"), (rows) =>
                rows.map((row) => ({ app: app.slug, ...row })),
              ),
            ),
            (rows) => (rows.flat().length > 0 ? rows.flat() : undefined),
          ),
          "an app let go",
        );
        yield* evidence.json("let-go.json", letGo);
        expect(letGo[0]?.error?.tag).toBe("LoadedAppsLimit");
        expect(letGo[0]?.error?.message).toContain("at most 2 apps");
        const client = yield* mcp.connect(target.apiKey, "local-apps-host-loaded");
        const again = busy.find((app) => app.slug === letGo[0]?.app);
        if (again === undefined) return yield* Effect.die(new Error("No app was let go"));
        const pong = yield* Effect.flatMap(
          approving(client, `Ping ${again.slug} after it was let go`, "call", {
            calls: { path: `tools[${JSON.stringify(again.slug)}].ping`, input: {} },
          }),
          (result) => Schema.decodeUnknownEffect(Called)(result.structuredContent),
        );
        expect(pong.execution.value.value).toBe("pong");
        yield* Effect.sleep("20 seconds");
        const endedAt = Date.now();
        const timeline = (yield* Effect.forEach(busy, (app) =>
          Effect.map(calls(app.id, "kind=internal&limit=200"), (rows) =>
            rows.flatMap((row) => {
              const at = Date.parse(String(row.startedAt));
              return row.name === "deploy steps" || row.name === "starting"
                ? [{ app: app.slug, at, loaded: true }]
                : row.name === "let go"
                  ? [{ app: app.slug, at, loaded: false }]
                  : [];
            }),
          ),
        ))
          .flat()
          .sort((a, b) => a.at - b.at);
        const loaded = new Set<string>();
        const over: Array<{ from: number; to: number; apps: ReadonlyArray<string> }> = [];
        let peak = 0;
        let overSince: number | undefined;
        for (const step of timeline) {
          if (step.loaded) loaded.add(step.app);
          else loaded.delete(step.app);
          peak = Math.max(peak, loaded.size);
          if (loaded.size > 2 && overSince === undefined) overSince = step.at;
          if (loaded.size <= 2 && overSince !== undefined) {
            over.push({ from: overSince, to: step.at, apps: [] });
            overSince = undefined;
          }
        }
        if (overSince !== undefined) over.push({ from: overSince, to: endedAt, apps: [...loaded] });
        const longest = Math.max(0, ...over.map((span) => span.to - span.from));
        yield* evidence.json("loaded-timeline.json", { timeline, over, peak, final: [...loaded] });
        expect(
          peak,
          "the limit is passed by at most the one app whose start triggers a let go",
        ).toBeLessThanOrEqual(3);
        expect(
          longest,
          "and each time it is passed, an app is let go within seconds, to the end of the run",
        ).toBeLessThan(10_000);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
  it.effect(scenarios.localAppsHostCliDeploy.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence,
          fs = yield* FileSystem.FileSystem,
          path = yield* Path.Path,
          processes = yield* ChildProcessSpawner.ChildProcessSpawner;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const origin = target.metadata.origin;
        const packagedEntry = yield* Config.NonEmptyString("EXECUTOR_E2E_LOCAL_ENTRY").pipe(
          Config.option,
        );
        const entry = path.resolve(
          Option.isSome(packagedEntry) ? packagedEntry.value : "apps/local/server/src/bin.ts",
        );
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "executor-apps-host-cli-" });
        const cli = (args: ReadonlyArray<string>) =>
          evidence.step(
            `executor apps ${args.join(" ")}`,
            Effect.scoped(
              Effect.gen(function* () {
                const command = localEntryCommand(entry, ["apps", ...args]);
                const child = yield* processes.spawn(
                  ChildProcess.make(command.command, command.args, {
                    extendEnv: false,
                    env: {
                      PATH: process.env.PATH ?? "",
                      HOME: home,
                      DO_NOT_TRACK: "1",
                      EXECUTOR_API_KEY: Redacted.value(target.apiKey),
                    },
                    stdout: "pipe",
                    stderr: "pipe",
                    forceKillAfter: "3 seconds",
                  }),
                );
                const [code, stdout, stderr] = yield* Effect.all(
                  [
                    child.exitCode,
                    child.stdout.pipe(Stream.decodeText(), Stream.mkString),
                    child.stderr.pipe(Stream.decodeText(), Stream.mkString),
                  ],
                  { concurrency: 3 },
                ).pipe(Effect.timeout("120 seconds"));
                return { code: Number(code), stdout, stderr };
              }),
            ),
          );

        const author = yield* fs.makeTempDirectoryScoped({ prefix: "executor-apps-author-" });
        const source = (yield* readAppDirectory("packages/apps-next/example")).filter(
          (file) => !file.path.startsWith("ui/"),
        );
        for (const file of source) {
          yield* fs.makeDirectory(path.dirname(path.join(author, file.path)), { recursive: true });
          yield* fs.writeFileString(path.join(author, file.path), file.content);
        }
        const modules = path.join(author, "node_modules");
        yield* fs.makeDirectory(path.join(modules, ".bin"), { recursive: true });
        yield* fs.symlink(path.resolve("packages/apps-next"), path.join(modules, "apps"));
        yield* fs.symlink(
          yield* fs.realPath(path.resolve("node_modules/effect")),
          path.join(modules, "effect"),
        );
        yield* fs.symlink(author, path.join(modules, "loop"));
        yield* fs.writeFileString(path.join(modules, ".package-lock.json"), "{}\n");
        const read = yield* readAppDirectory(author);
        expect(read.map((file) => file.path)).toEqual(source.map((file) => file.path));

        yield* fs.symlink(author, path.join(author, "loop"));
        const looped = yield* cli([
          "create",
          "--host",
          origin,
          "--name",
          "Author directory with a link",
          "--files",
          author,
        ]);
        yield* evidence.json("link-refused.json", looped);
        expect(looped.code).not.toBe(0);
        expect(looped.stderr).toContain(
          "loop is a symbolic link, and the CLI does not follow links.",
        );
        expect(looped.stderr).not.toContain("ELOOP");
        yield* fs.remove(path.join(author, "loop"));
        const created = yield* cli([
          "create",
          "--host",
          origin,
          "--name",
          "Author directory",
          "--files",
          author,
        ]);
        expect(created.code, created.stderr).toBe(0);
        const app = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(Schema.Struct({ id: Schema.String })),
        )(created.stdout);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const saved = yield* cli(["source", "--host", origin, "--app", app.id]);
        expect(saved.code, saved.stderr).toBe(0);
        const workspace = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Workspace))(
          saved.stdout,
        );
        const uploaded = workspace.files.map((file) => file.path).sort();
        yield* evidence.json("uploaded.json", uploaded);
        expect(uploaded.filter((file) => file.split("/").includes("node_modules"))).toEqual([]);
        expect(uploaded).toEqual(source.map((file) => file.path).sort());

        const deployed = yield* cli([
          "deploy",
          "--host",
          origin,
          "--app",
          app.id,
          "--commit",
          workspace.revision.commit,
        ]);
        yield* evidence.json("deploy.json", deployed);
        expect(deployed.code, deployed.stderr).toBe(0);
        const migrated = yield* Effect.flatMap(
          session.send("GET", `/api/apps/${app.id}/records/calls?kind=migrate`, undefined, headers),
          (response) =>
            body(
              Schema.Struct({
                calls: Schema.Array(Schema.Struct({ kind: Schema.String, outcome: Schema.String })),
              }),
              response,
            ),
        );
        expect(migrated.calls.map((call) => call.outcome)).toContain("ok");
      }),
    ),
  );
});
