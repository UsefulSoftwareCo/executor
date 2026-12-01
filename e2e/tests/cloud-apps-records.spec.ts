import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body, type Session } from "../support/api.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";

const Call = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  name: Schema.NullOr(Schema.String),
  via: Schema.NullOr(Schema.String),
  outcome: Schema.String,
  trace: Schema.NullOr(Schema.String),
  durationMs: Schema.Number,
  start: Schema.optional(Schema.NullOr(Schema.String)),
  startMs: Schema.optional(Schema.NullOr(Schema.Number)),
});
const Calls = Schema.Struct({ calls: Schema.Array(Call) });
const Run = Schema.Struct({
  run: Schema.String,
  name: Schema.String,
  status: Schema.String,
  generation: Schema.Number,
  trace: Schema.NullOr(Schema.String),
});
const Runs = Schema.Struct({ runs: Schema.Array(Run) });
const RunDetail = Schema.Struct({
  ...Run.fields,
  steps: Schema.Array(Schema.Struct({ step: Schema.String, status: Schema.String })),
});
const Control = Schema.Struct({ run: Schema.String, status: Schema.String });
const Trace = Schema.Struct({
  trace: Schema.String,
  spans: Schema.Array(Schema.Struct({ name: Schema.String, status: Schema.String })),
});
const Answer = Schema.Struct({
  columns: Schema.Array(Schema.String),
  rows: Schema.Array(Schema.Array(Schema.Unknown)),
});
const Executed = <A>(value: Schema.Codec<A>) =>
  Schema.Struct({ execution: Schema.Struct({ ok: Schema.Literal(true), value }) });
const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});

const burnApp = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "burns-cpu",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
const Burn = Tool.make("burn", { parameters: Schema.Struct({ millions: Schema.Number }), success: Schema.Number }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Burn)
const ToolsLive = Tools.toLayer({
  burn: ({ millions }) => Effect.sync(() => {
    let x = 0
    for (let i = 0; i < millions * 1_000_000; i++) x = (x * 31 + i) | 0
    return x
  })
})
export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "burns", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }))
)
`,
  },
];
const UsageCalls = Schema.Struct({
  health: Schema.Struct({
    usage: Schema.Struct({
      measured: Schema.Boolean,
      cpuMs: Schema.NullOr(Schema.Number),
      calls: Schema.Number,
    }),
  }),
  calls: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.NullOr(Schema.String),
      outcome: Schema.String,
      startedAt: Schema.String,
      usage: Schema.Struct({
        cpuMs: Schema.NullOr(Schema.Number),
        wallMs: Schema.NullOr(Schema.Number),
        note: Schema.NullOr(Schema.String),
      }),
      error: Schema.NullOr(
        Schema.Struct({ tag: Schema.NullOr(Schema.String), message: Schema.NullOr(Schema.String) }),
      ),
    }),
  ),
});

const cronBurnApp = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "burns-on-a-schedule",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Cron, Effect } from "effect"
import { ClusterCron } from "effect/cluster"
export const app = ClusterCron.make({
  name: "burn",
  cron: Cron.parseUnsafe("0 * * * * *", "UTC"),
  execute: Effect.sync(() => {
    let x = 0
    for (let i = 0; i < 200_000_000; i++) x = (x * 31 + i) | 0
    return x
  }),
})
`,
  },
];

const until = <A, E, R>(check: Effect.Effect<A, E, R>, times = 90) =>
  check.pipe(Effect.retry({ schedule: Schedule.spaced("1 second"), times }));

const recordedApp = readAppDirectory("packages/apps-next/example");
const bOnlyJob = "b-only";
const recordedAppWithBOnlyJob = Effect.map(recordedApp, (files) =>
  files.map((file) =>
    file.path === "index.ts"
      ? {
          ...file,
          content: file.content.replace(
            "export const app = Layer.mergeAll(Mcp, Routes, NotesHttp, ReminderLive, SummaryLive, Tick);",
            `const BOnly = ClusterCron.make({ name: ${JSON.stringify(bOnlyJob)}, cron: Cron.parseUnsafe("0 0 3 * * *", "UTC"), execute: Effect.void });

export const app = Layer.mergeAll(Mcp, Routes, NotesHttp, ReminderLive, SummaryLive, Tick, BOnly);`,
          ),
        }
      : file,
  ),
);

layer(HostedLive, { excludeTestServices: true })("Cloud app records", (it) => {
  it.effect(
    scenarios.cloudAppsRecordsIsolation.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, organization, deploy, agent, userOf } = yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence;
          const suffix = randomUUID().slice(0, 8);
          const other = yield* body(
            Schema.Struct({ id: Schema.String, slug: Schema.String }),
            yield* api.request(actors.member, "POST", "/api/auth/organization/create", {
              name: `Records isolation ${suffix}`,
              slug: `records-isolation-${suffix}`,
              keepCurrentActiveOrganization: true,
            }),
          );
          yield* Effect.addFinalizer(() =>
            Effect.ignore(api.request(actors.member, "DELETE", `/api/organizations/${other.id}`)),
          );
          const bPrefix = `/api/organizations/${other.id}`;
          const bDeployed = yield* api.request(actors.member, "POST", `${bPrefix}/apps/deploy`, {
            name: `B recorded ${suffix}`,
            files: yield* recordedAppWithBOnlyJob,
          });
          expect(bDeployed.status, JSON.stringify(bDeployed.body)).toBe(200);
          const bApp = yield* body(
            Schema.Struct({ id: Schema.String, slug: Schema.String }),
            bDeployed,
          );
          const secretNote = `B's note ${randomUUID()}`;
          const b = yield* agent(actors.member, "b-owner", other.id);
          yield* b.tool(
            "B adds a note",
            "call",
            {
              calls: {
                path: `tools[${JSON.stringify(bApp.slug)}].add_note`,
                input: { text: secretNote },
              },
            },
            Called,
          );
          yield* b.tool(
            "B starts a reminder",
            "call",
            {
              calls: {
                path: `tools[${JSON.stringify(bApp.slug)}].start_reminder`,
                input: { id: `b-${suffix}`, seconds: 600 },
              },
            },
            Called,
          );
          const bRead = (path: string) =>
            api.request(actors.member, "GET", `${bPrefix}/apps/${bApp.id}${path}`);
          const bCalls = yield* until(
            Effect.flatMap(bRead("/records/calls?kind=tool"), (response) =>
              Effect.flatMap(body(Calls, response), (page) =>
                page.calls.some((call) => call.name === "add_note" && call.trace !== null)
                  ? Effect.succeed(page)
                  : Effect.fail("no add_note row yet"),
              ),
            ),
          );
          const bTrace = bCalls.calls.find((call) => call.name === "add_note")?.trace ?? "";
          const bRun = yield* until(
            Effect.flatMap(bRead("/runs?name=Reminder"), (response) =>
              Effect.flatMap(body(Runs, response), (page) =>
                page.runs[0] === undefined
                  ? Effect.fail("no run yet")
                  : Effect.succeed(page.runs[0]),
              ),
            ),
          );
          yield* evidence.json("b-own-reads.json", { calls: bCalls, run: bRun });

          const aApp = yield* deploy(actors.owner, `A recorded ${suffix}`, yield* recordedApp);
          const aPrefix = `/api/organizations/${organization}`;
          const bOwner = yield* userOf(actors.member);
          const run = encodeURIComponent(bRun.run);
          const sql = { sql: "SELECT * FROM records_invocations" };
          const routes = [
            ["B's runs under B", "GET", `${bPrefix}/apps/${bApp.id}/runs`, undefined],
            ["B's run under B", "GET", `${bPrefix}/apps/${bApp.id}/runs/${run}`, undefined],
            [
              "cancel B's run under B",
              "POST",
              `${bPrefix}/apps/${bApp.id}/runs/${run}/cancel`,
              undefined,
            ],
            [
              "rerun B's run under B",
              "POST",
              `${bPrefix}/apps/${bApp.id}/runs/${run}/rerun`,
              undefined,
            ],
            ["run B's job under B", "POST", `${bPrefix}/apps/${bApp.id}/jobs/tick/run`, undefined],
            ["B's calls under B", "GET", `${bPrefix}/apps/${bApp.id}/records/calls`, undefined],
            [
              "B's trace under B",
              "GET",
              `${bPrefix}/apps/${bApp.id}/records/traces/${bTrace}`,
              undefined,
            ],
            ["query B's records under B", "POST", `${bPrefix}/apps/${bApp.id}/records/query`, sql],
            [
              "query B's database under B",
              "POST",
              `${bPrefix}/apps/${bApp.id}/database/query`,
              { sql: "SELECT * FROM notes" },
            ],
            ["B's runs under A", "GET", `${aPrefix}/apps/${bApp.id}/runs`, undefined],
            ["B's run under A", "GET", `${aPrefix}/apps/${bApp.id}/runs/${run}`, undefined],
            [
              "cancel B's run under A",
              "POST",
              `${aPrefix}/apps/${bApp.id}/runs/${run}/cancel`,
              undefined,
            ],
            [
              "rerun B's run under A",
              "POST",
              `${aPrefix}/apps/${bApp.id}/runs/${run}/rerun`,
              undefined,
            ],
            ["run B's job under A", "POST", `${aPrefix}/apps/${bApp.id}/jobs/tick/run`, undefined],
            ["B's calls under A", "GET", `${aPrefix}/apps/${bApp.id}/records/calls`, undefined],
            [
              "B's trace under A",
              "GET",
              `${aPrefix}/apps/${bApp.id}/records/traces/${bTrace}`,
              undefined,
            ],
            ["query B's records under A", "POST", `${aPrefix}/apps/${bApp.id}/records/query`, sql],
            [
              "query B's database under A",
              "POST",
              `${aPrefix}/apps/${bApp.id}/database/query`,
              { sql: "SELECT * FROM notes" },
            ],
            ["B's run through A's app", "GET", `${aPrefix}/apps/${aApp.id}/runs/${run}`, undefined],
            [
              "cancel B's run through A's app",
              "POST",
              `${aPrefix}/apps/${aApp.id}/runs/${run}/cancel`,
              undefined,
            ],
            [
              "rerun B's run through A's app",
              "POST",
              `${aPrefix}/apps/${aApp.id}/runs/${run}/rerun`,
              undefined,
            ],
            [
              "B's trace through A's app",
              "GET",
              `${aPrefix}/apps/${aApp.id}/records/traces/${bTrace}`,
              undefined,
            ],
            [
              "B's calls by B's member through A's app",
              "GET",
              `${aPrefix}/apps/${aApp.id}/records/calls?caller=${bOwner.id}`,
              undefined,
            ],
          ] as const;
          const leaked = (text: string) =>
            [secretNote, bTrace, bRun.run, other.id].filter((needle) => text.includes(needle));
          const tried: Array<{ route: string; status: number; leaked: ReadonlyArray<string> }> = [];
          const named = (path: string) =>
            path
              .replaceAll(bApp.id, "<B app>")
              .replaceAll(aApp.id, "<A app>")
              .replaceAll(run, "<B run>")
              .replaceAll(bTrace, "<B trace>")
              .replaceAll(other.id, "<B>")
              .replaceAll(organization, "<A>")
              .replaceAll(bOwner.id, "<B member>");
          for (const [label, method, path, payload] of routes) {
            const answer = yield* api.request(actors.owner as Session, method, path, payload);
            const text = JSON.stringify(answer.body) ?? "";
            const found = leaked(text).filter(
              (needle) => !path.includes(needle) && !decodeURIComponent(path).includes(needle),
            );
            tried.push({
              route: `${method} ${named(path)}`,
              status: answer.status,
              leaked: found.map(named),
            });
            if (label.endsWith("through A's app")) {
              expect(
                answer.status === 200 || [403, 404, 409].includes(answer.status),
                `${label}: ${answer.status}`,
              ).toBe(true);
              expect(text, label).not.toContain(secretNote);
              expect(
                text.includes(bTrace) && !path.includes(bTrace),
                `${label} names B's trace`,
              ).toBe(false);
            } else
              expect([401, 403, 404], `${label}: ${answer.status} ${text}`).toContain(
                answer.status,
              );
            expect(text, label).not.toContain(secretNote);
          }

          const a = yield* agent(actors.owner, "a-owner");
          const tools = [
            ["appRuns.list", { organization: other.id, app: bApp.id }, {}],
            ["appRuns.get", { organization: other.id, app: bApp.id, run: bRun.run }, undefined],
            ["appRuns.cancel", { organization: other.id, app: bApp.id, run: bRun.run }, undefined],
            ["appRuns.rerun", { organization: other.id, app: bApp.id, run: bRun.run }, undefined],
            ["appRecords.calls", { organization: other.id, app: bApp.id }, {}],
            ["appRecords.trace", { organization: other.id, app: bApp.id, trace: bTrace }, {}],
            ["appRuns.list", { organization, app: bApp.id }, {}],
            ["appRuns.get", { organization, app: bApp.id, run: bRun.run }, undefined],
            ["appRecords.calls", { organization, app: bApp.id }, {}],
            ["appRecords.trace", { organization, app: bApp.id, trace: bTrace }, {}],
            ["appRecords.trace", { organization, app: aApp.id, trace: bTrace }, {}],
            ["appRuns.get", { organization, app: aApp.id, run: bRun.run }, undefined],
          ] as const;
          const madeToolApp = `app_${randomUUID()}`;
          const madeRun = bRun.run.replace(/[^:]+$/u, randomUUID());
          const madeTrace = randomUUID().replaceAll("-", "");
          const madeIds = (path: Record<string, string>) =>
            Object.fromEntries(
              Object.entries(path).map(([key, value]) => [
                key,
                value === bApp.id
                  ? madeToolApp
                  : value === bRun.run
                    ? madeRun
                    : value === bTrace
                      ? madeTrace
                      : value,
              ]),
            );
          const normalized = (text: string) =>
            text
              .replaceAll(bApp.id, "<app>")
              .replaceAll(madeToolApp, "<app>")
              .replaceAll(bRun.run, "<run>")
              .replaceAll(madeRun, "<run>")
              .replaceAll(bTrace, "<trace>")
              .replaceAll(madeTrace, "<trace>")
              .replaceAll(/[0-9a-f]{32}/gu, "<ref>");
          const executed = (
            label: string,
            operation: string,
            path: Record<string, string>,
            query: object | undefined,
          ) =>
            a.raw(label, "execute", {
              code: `try { return { ok: true, value: await tools.executor.${operation}({ path: ${JSON.stringify(path)}${query === undefined ? "" : `, query: ${JSON.stringify(query)}`} }) } } catch (error) { return { ok: false, error: String(error?.message ?? error) } }`,
            });
          const answerOf = (result: unknown) =>
            normalized(
              JSON.stringify(
                (result as { structuredContent?: { execution?: { value?: unknown } } })
                  .structuredContent?.execution?.value,
              ) ?? "",
            );
          for (const [operation, path, query] of tools) {
            const result = yield* executed(
              `A's agent: ${operation} ${named(JSON.stringify(path))}`,
              operation,
              path,
              query,
            );
            const nowhere = yield* executed(
              `A's agent: ${operation} with made-up ids`,
              operation,
              madeIds(path),
              query,
            );
            expect(
              answerOf(result),
              `${operation} ${named(JSON.stringify(path))}: answered as the same call with made-up ids`,
            ).toEqual(answerOf(nowhere));
            const text = JSON.stringify(result.structuredContent ?? result.content) ?? "";
            tried.push({
              route: `tools.executor.${operation} ${named(JSON.stringify(path))}`,
              status: text.includes('"ok":true,"value"') ? 200 : 0,
              leaked: leaked(text)
                .filter((needle) => !JSON.stringify(path).includes(needle))
                .map(named),
            });
            expect(text, operation).not.toContain(secretNote);
            expect(
              /"ok":true,"value":\{"(runs|calls|trace|run)"/u.test(text) && text.includes(bTrace),
              `${operation} ${named(JSON.stringify(path))} answered with B's records`,
            ).toBe(false);
          }
          yield* evidence.json("routes-tried.json", tried);

          const a2 = yield* deploy(actors.owner, `A2 recorded ${suffix}`, yield* recordedApp);
          yield* a.tool(
            "A2 starts a reminder",
            "call",
            {
              calls: {
                path: `tools[${JSON.stringify(a2.slug)}].start_reminder`,
                input: { id: `a2-${suffix}`, seconds: 600 },
              },
            },
            Called,
          );
          const a2Read = (path: string) =>
            api.request(actors.owner, "GET", `${aPrefix}/apps/${a2.id}${path}`);
          const a2Run = yield* until(
            Effect.flatMap(a2Read("/runs?name=Reminder"), (response) =>
              Effect.flatMap(body(Runs, response), (page) =>
                page.runs[0] === undefined
                  ? Effect.fail("no A2 run yet")
                  : Effect.succeed(page.runs[0]),
              ),
            ),
          );
          const a2Trace = (yield* body(
            Calls,
            yield* a2Read("/records/calls?kind=tool"),
          )).calls.find((call) => call.trace !== null)?.trace;
          const madeUp = () => ({
            run: `workflow:Reminder:${randomUUID().replaceAll("-", "")}`,
            trace: randomUUID().replaceAll("-", ""),
            user: `user_${randomUUID().replaceAll("-", "").slice(0, 24)}`,
          });
          const idRoutes = (ids: {
            readonly run: string;
            readonly trace: string;
            readonly user: string;
          }) =>
            [
              ["read the run", "GET", `/runs/${encodeURIComponent(ids.run)}`],
              ["cancel the run", "POST", `/runs/${encodeURIComponent(ids.run)}/cancel`],
              ["rerun the run", "POST", `/runs/${encodeURIComponent(ids.run)}/rerun`],
              ["read the trace", "GET", `/records/traces/${ids.trace}`],
              ["read a span of the trace", "GET", `/records/traces/${ids.trace}?span=started`],
              ["calls by the member", "GET", `/records/calls?caller=${ids.user}`],
              ["runs by the member", "GET", `/runs?caller=${ids.user}`],
            ] as const;
          const sameAsNowhere: Array<{
            readonly asker: string;
            readonly route: string;
            readonly elsewhere: { readonly status: number; readonly body: string };
            readonly nowhere: { readonly status: number; readonly body: string };
          }> = [];
          const healthCounters = [
            "usage.cpuMs",
            "usage.wallMs",
            "usage.calls",
            "failedRecordWrites",
            "trimmed.bytes",
            "trimmed.calls",
            "trimmed.traces",
            "trimmed.runs",
          ];
          const flat = (value: unknown, prefix = ""): Record<string, unknown> =>
            typeof value === "object" && value !== null && !Array.isArray(value)
              ? Object.fromEntries(
                  Object.entries(value).flatMap(([key, inner]) =>
                    Object.entries(flat(inner, prefix === "" ? key : `${prefix}.${key}`)),
                  ),
                )
              : { [prefix]: value };
          const ownHealth = (base: string) =>
            Effect.map(
              api.request(actors.owner, "GET", `${base}/records/calls?limit=1`),
              (response) =>
                response.status === 200
                  ? ((response.body as { readonly health?: unknown }).health ?? null)
                  : null,
            );
          const pinHealth = (where: string, health: unknown, before: unknown, after: unknown) => {
            expect(
              before,
              `${where}: an answer with health came from an app whose own health its asker cannot read`,
            ).not.toBeNull();
            const seen = flat(health);
            const low = flat(before);
            const high = flat(after);
            expect(Object.keys(seen).sort(), `${where}: health has the asker's fields`).toEqual(
              Object.keys(low).sort(),
            );
            for (const field of Object.keys(seen)) {
              if (healthCounters.includes(field)) {
                const value = Number(seen[field] ?? 0);
                expect(
                  value >= Number(low[field] ?? 0) && value <= Number(high[field] ?? 0),
                  `${where}: health.${field} is ${value}, outside the asking app's own ${low[field]}..${high[field]}`,
                ).toBe(true);
              } else
                expect(seen[field], `${where}: health.${field} is the asking app's own`).toEqual(
                  low[field],
                );
            }
          };
          const healthSeen: Array<Record<string, unknown>> = [];
          const compare = (
            asker: string,
            base: string,
            elsewhere: { readonly run: string; readonly trace: string; readonly user: string },
          ) =>
            Effect.gen(function* () {
              const nowhere = madeUp();
              const real = idRoutes(elsewhere);
              const made = idRoutes(nowhere);
              for (let index = 0; index < real.length; index++) {
                const [label, method, path] = real[index]!;
                const madePath = made[index]![2];
                const answer = (target: string, ids: typeof elsewhere) =>
                  Effect.map(api.request(actors.owner, method, `${base}${target}`), (response) => {
                    const whole = response.body;
                    const health =
                      typeof whole === "object" && whole !== null && "health" in whole
                        ? (whole as { readonly health: unknown }).health
                        : undefined;
                    const rest =
                      health === undefined
                        ? whole
                        : Object.fromEntries(
                            Object.entries(whole as Record<string, unknown>).filter(
                              ([key]) => key !== "health",
                            ),
                          );
                    return {
                      status: response.status,
                      health,
                      body: (JSON.stringify(rest) ?? "")
                        .replaceAll(ids.run, "<run>")
                        .replaceAll(encodeURIComponent(ids.run), "<run>")
                        .replaceAll(ids.trace, "<trace>")
                        .replaceAll(ids.user, "<user>"),
                    };
                  });
                const before = yield* ownHealth(base);
                const fromElsewhereWhole = yield* answer(path, elsewhere);
                const fromNowhereWhole = yield* answer(madePath, nowhere);
                const after = yield* ownHealth(base);
                for (const [which, seen] of [
                  ["an id from elsewhere", fromElsewhereWhole],
                  ["an id that exists nowhere", fromNowhereWhole],
                ] as const)
                  if (seen.health !== undefined)
                    pinHealth(`${asker}, ${label}, ${which}`, seen.health, before, after);
                healthSeen.push({
                  asker,
                  route: `${method} ${label}`,
                  before,
                  after,
                  elsewhere: fromElsewhereWhole.health,
                  nowhere: fromNowhereWhole.health,
                });
                const fromElsewhere = {
                  status: fromElsewhereWhole.status,
                  body: fromElsewhereWhole.body,
                };
                const fromNowhere = {
                  status: fromNowhereWhole.status,
                  body: fromNowhereWhole.body,
                };
                sameAsNowhere.push({
                  asker,
                  route: `${method} ${label}`,
                  elsewhere: fromElsewhere,
                  nowhere: fromNowhere,
                });
                expect(
                  fromElsewhere,
                  `${asker}, ${label}: an id from elsewhere is answered as an id that exists nowhere`,
                ).toEqual(fromNowhere);
              }
            });
          const burst = 25;
          for (let index = 0; index < burst; index++) {
            yield* b.tool(
              `B's burst ${index}`,
              "call",
              {
                calls: {
                  path: `tools[${JSON.stringify(bApp.slug)}].add_note`,
                  input: { text: `burst ${index}` },
                },
              },
              Called,
            );
            yield* a.tool(
              `A2's burst ${index}`,
              "call",
              {
                calls: {
                  path: `tools[${JSON.stringify(a2.slug)}].add_note`,
                  input: { text: `burst ${index}` },
                },
              },
              Called,
            );
          }
          const usageCalls = (path: string, actor: typeof actors.owner) =>
            Effect.map(api.request(actor, "GET", `${path}/records/calls?limit=1`), (response) =>
              Number(
                (response.body as { readonly health?: { readonly usage?: { calls?: number } } })
                  .health?.usage?.calls ?? Number.NaN,
              ),
            );
          const counters = yield* until(
            Effect.gen(function* () {
              const found = {
                a: yield* usageCalls(`${aPrefix}/apps/${aApp.id}`, actors.owner),
                a2: yield* usageCalls(`${aPrefix}/apps/${a2.id}`, actors.owner),
                b: yield* usageCalls(`${bPrefix}/apps/${bApp.id}`, actors.member),
              };
              return found.a2 >= found.a + burst && found.b >= found.a + burst
                ? found
                : yield* Effect.fail(
                    `the other apps' calls are not yet counted: ${JSON.stringify(found)}`,
                  );
            }),
          );
          yield* Effect.logInfo(`usage.calls before the comparisons: ${JSON.stringify(counters)}`);
          yield* evidence.json("usage-before-comparisons.json", counters);
          yield* compare(`A's app asking for B's ids`, `${aPrefix}/apps/${aApp.id}`, {
            run: bRun.run,
            trace: bTrace,
            user: bOwner.id,
          });
          yield* compare(`A's app asking for A2's ids`, `${aPrefix}/apps/${aApp.id}`, {
            run: a2Run.run,
            trace: a2Trace ?? "",
            user: bOwner.id,
          });
          yield* compare(`B's app under B, asked by A's owner`, `${bPrefix}/apps/${bApp.id}`, {
            run: bRun.run,
            trace: bTrace,
            user: bOwner.id,
          });
          yield* evidence.json("health-sandwiches.json", healthSeen);
          const oldSlot = "2020-01-06T03:00:00.000Z";
          const slotAnswer = (base: string, job: string) =>
            Effect.map(
              api.request(
                actors.owner,
                "GET",
                `${base}/runs/${encodeURIComponent(`scheduled:${job}:${oldSlot}`)}`,
              ),
              (response) => ({
                status: response.status,
                body: (JSON.stringify(response.body) ?? "").replaceAll(job, "<job>"),
              }),
            );
          const jobNowhere = `job-${randomUUID().slice(0, 8)}`;
          const aOwnOld = yield* slotAnswer(`${aPrefix}/apps/${aApp.id}`, "tick");
          expect(aOwnOld.status, "an old slot of A's own job is answered as cleaned up").toBe(410);
          const bOwnOld = yield* api.request(
            actors.member,
            "GET",
            `${bPrefix}/apps/${bApp.id}/runs/${encodeURIComponent(`scheduled:${bOnlyJob}:${oldSlot}`)}`,
          );
          expect(bOwnOld.status, "B's owner reads an old slot of B's job as cleaned up").toBe(410);
          for (const [asker, base] of [
            ["A's app asking for an old slot of B's job", `${aPrefix}/apps/${aApp.id}`],
            ["B's app under B, asked by A's owner, for an old slot", `${bPrefix}/apps/${bApp.id}`],
          ] as const) {
            const fromElsewhere = yield* slotAnswer(base, bOnlyJob);
            const fromNowhere = yield* slotAnswer(base, jobNowhere);
            sameAsNowhere.push({
              asker,
              route: "GET read an old scheduled run, answered by computing",
              elsewhere: fromElsewhere,
              nowhere: fromNowhere,
            });
            expect(
              fromElsewhere,
              `${asker}: a job only B has is answered as a job that exists nowhere`,
            ).toEqual(fromNowhere);
          }
          const madeApp = `app_${randomUUID()}`;
          const appRoutes = (app: string) =>
            [
              ["runs", "GET", `/apps/${app}/runs`, undefined],
              ["a run", "GET", `/apps/${app}/runs/${run}`, undefined],
              ["cancel a run", "POST", `/apps/${app}/runs/${run}/cancel`, undefined],
              ["rerun a run", "POST", `/apps/${app}/runs/${run}/rerun`, undefined],
              ["run a job", "POST", `/apps/${app}/jobs/tick/run`, undefined],
              ["calls", "GET", `/apps/${app}/records/calls`, undefined],
              ["a trace", "GET", `/apps/${app}/records/traces/${bTrace}`, undefined],
              ["the records query", "POST", `/apps/${app}/records/query`, sql],
              ["the database query", "POST", `/apps/${app}/database/query`, { sql: "SELECT 1" }],
            ] as const;
          const real = appRoutes(bApp.id);
          const made = appRoutes(madeApp);
          for (let index = 0; index < real.length; index++) {
            const [label, method, path, payload] = real[index]!;
            const answer = (target: string, app: string) =>
              Effect.map(
                api.request(actors.owner, method, `${aPrefix}${target}`, payload),
                (response) => ({
                  status: response.status,
                  body: (JSON.stringify(response.body) ?? "").replaceAll(app, "<app>"),
                }),
              );
            const fromElsewhere = yield* answer(path, bApp.id);
            const fromNowhere = yield* answer(made[index]![2], madeApp);
            sameAsNowhere.push({
              asker: "A's prefix naming B's app",
              route: `${method} ${label}`,
              elsewhere: fromElsewhere,
              nowhere: fromNowhere,
            });
            expect(
              fromElsewhere,
              `under A's prefix, ${label}: B's app id is answered as an app id that exists nowhere`,
            ).toEqual(fromNowhere);
          }
          yield* evidence.json("same-as-nowhere.json", sameAsNowhere);
          expect(
            tried.every((entry) => entry.leaked.length === 0),
            JSON.stringify(tried),
          ).toBe(true);
          const stillThere = yield* body(Runs, yield* bRead("/runs?name=Reminder"));
          expect(
            stillThere.runs.find((entry) => entry.run === bRun.run)?.status,
            "B's run is untouched",
          ).not.toMatch(/^cancel/u);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );

  it.effect(
    scenarios.cloudAppsRecordsUsage.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, organization, actors, deploy, agent } = yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence;
          const app = yield* deploy(actors.owner, `Burns ${randomUUID().slice(0, 8)}`, burnApp);
          const prefix = `/api/organizations/${organization}/apps/${app.id}`;
          const owner = yield* agent(actors.owner, "owner");
          const burn = (millions: number) =>
            owner.raw(`burn ${millions} million`, "call", {
              calls: { path: `tools[${JSON.stringify(app.slug)}].burn`, input: { millions } },
            });
          yield* burn(100);
          yield* Effect.ignore(burn(0));
          const warmed = yield* Effect.map(
            api.request(actors.owner, "GET", `${prefix}/records/calls?kind=tool&name=burn`),
            (response) =>
              (response.body as { readonly calls?: ReadonlyArray<unknown> }).calls?.length ?? 0,
          );
          for (const millions of [0, 100, 1_000, 24_000]) yield* burn(millions);
          const page = yield* until(
            Effect.flatMap(
              api.request(actors.owner, "GET", `${prefix}/records/calls?kind=tool&name=burn`),
              (response) => body(UsageCalls, response),
            ).pipe(
              Effect.flatMap((page) => {
                const rows = [...page.calls]
                  .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
                  .slice(warmed);
                return rows.length >= 4 && rows.every((row) => row.usage.cpuMs !== null)
                  ? Effect.succeed({ page, rows })
                  : Effect.fail("the platform's figures have not all arrived");
              }),
            ),
            60,
          );
          yield* evidence.json("usage.json", page);
          const everyRow = yield* api.request(actors.owner, "POST", `${prefix}/records/query`, {
            sql: "SELECT kind, name, outcome, cpu_ms, wall_ms, error_tag, substr(error_message, 1, 400) FROM records_invocations ORDER BY started_at",
          });
          yield* Effect.logInfo(`every row: ${JSON.stringify(everyRow.body)}`);
          yield* Effect.logInfo(
            `usage: ${JSON.stringify(page.rows.map((row) => ({ outcome: row.outcome, cpuMs: row.usage.cpuMs, wallMs: row.usage.wallMs, tag: row.error?.tag ?? null })))} health ${JSON.stringify(page.page.health.usage)}`,
          );
          const [trivial, hundred, thousand, stopped] = page.rows;
          const cpu = (row: (typeof page.rows)[number] | undefined) => row?.usage.cpuMs ?? -1;
          expect(cpu(trivial), "a trivial call costs little").toBeLessThan(50);
          expect(cpu(hundred), "100 million rounds").toBeGreaterThanOrEqual(200);
          expect(cpu(hundred)).toBeLessThanOrEqual(2_000);
          expect(hundred!.usage.wallMs!).toBeGreaterThanOrEqual(cpu(hundred));
          const ratio = cpu(thousand) / cpu(hundred);
          expect(ratio, "ten times the work costs about ten times the CPU").toBeGreaterThanOrEqual(
            6,
          );
          expect(ratio).toBeLessThanOrEqual(15);
          expect(stopped, "the platform's own reason for the stop").toMatchObject({
            outcome: "crashed",
            error: { tag: "CpuLimitExceeded" },
          });
          expect(
            stopped!.error!.message,
            "the host's sentence, then the platform's own words",
          ).toMatch(
            /^The app's code used more CPU time than one call may.* The platform said: .*exceeded (its )?CPU time limit/u,
          );
          expect(cpu(stopped), "the figure is kept for a stopped call").toBeGreaterThanOrEqual(
            30_000,
          );
          expect(page.page.health.usage.measured).toBe(true);
          expect(
            page.page.health.usage.cpuMs!,
            "today's sum holds the burns",
          ).toBeGreaterThanOrEqual(cpu(hundred) + cpu(thousand) + cpu(stopped));
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    600_000,
  );

  it.effect(
    scenarios.cloudAppsRecordsScheduledUsage.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, organization, actors, deploy } = yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence;
          const app = yield* deploy(
            actors.owner,
            `Burns on a schedule ${randomUUID().slice(0, 8)}`,
            cronBurnApp,
          );
          const prefix = `/api/organizations/${organization}/apps/${app.id}`;
          const ScheduledRuns = Schema.Struct({
            runs: Schema.Array(Schema.Struct({ run: Schema.String, status: Schema.String })),
            health: Schema.Struct({
              usage: Schema.Struct({
                measured: Schema.Boolean,
                cpuMs: Schema.NullOr(Schema.Number),
                calls: Schema.Number,
              }),
            }),
          });
          const Rows = Schema.Struct({
            rows: Schema.Array(Schema.Array(Schema.Unknown)),
          });
          const burns = (rows: typeof Rows.Type) =>
            rows.rows.filter(
              (row) => row[0] === "wake" && typeof row[4] === "number" && row[4] >= 400,
            );
          const rowsOf = Effect.flatMap(
            api.request(actors.owner, "POST", `${prefix}/records/query`, {
              sql: "SELECT kind, name, via, outcome, cpu_ms, wall_ms FROM records_invocations ORDER BY started_at",
            }),
            (response) => body(Rows, response),
          );
          const settled = yield* until(
            Effect.flatMap(rowsOf, (rows) =>
              burns(rows).length >= 2
                ? Effect.succeed(rows)
                : Effect.fail("two burns not yet on their wakes"),
            ),
            240,
          );
          const page = yield* Effect.flatMap(
            api.request(actors.owner, "GET", `${prefix}/runs?name=burn`),
            (response) => body(ScheduledRuns, response),
          );
          const rows = { body: settled };
          yield* Effect.logInfo(
            `scheduled usage: ${JSON.stringify(page.health.usage)} rows ${JSON.stringify(rows.body)}`,
          );
          yield* evidence.json("scheduled-usage.json", { page, rows: rows.body });
          const kinds = (
            rows.body as { readonly rows: ReadonlyArray<ReadonlyArray<unknown>> }
          ).rows.map((row) => row[0]);
          expect(
            kinds.filter((kind) => kind === "tool" || kind === "mcp" || kind === "request"),
            "nobody called the app",
          ).toEqual([]);
          expect(page.health.usage.measured).toBe(true);
          const burned = burns(settled).reduce((total, row) => total + (row[4] as number), 0);
          expect(
            page.health.usage.cpuMs!,
            "the day's sum holds every run's computing, with no call made",
          ).toBeGreaterThanOrEqual(burned);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    600_000,
  );

  it.effect(
    scenarios.cloudAppsRecords.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, organization, actors, deploy, agent } = yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence;
          const suffix = randomUUID().slice(0, 8);
          const app = yield* deploy(actors.owner, `Recorded ${suffix}`, yield* recordedApp);
          const prefix = `/api/organizations/${organization}/apps/${app.id}`;
          const read = <A>(
            label: string,
            schema: Schema.Codec<A>,
            method: "GET" | "POST",
            path: string,
            payload?: unknown,
          ) =>
            Effect.gen(function* () {
              const response = yield* api.request(
                actors.owner,
                method,
                `${prefix}${path}`,
                payload,
              );
              expect(response.status, `${label}: ${JSON.stringify(response.body)}`).toBe(200);
              const value = yield* body(schema, response);
              yield* evidence.json(`${label}.json`, value);
              return value;
            });
          const owner = yield* agent(actors.owner, "owner");
          const tool = (name: string, input: unknown) =>
            owner.tool(
              `call ${name}`,
              "call",
              { calls: { path: `tools[${JSON.stringify(app.slug)}].${name}`, input } },
              Called,
            );
          yield* tool("add_note", { text: "from Cloud" });
          yield* tool("start_reminder", { id: `r-${suffix}`, seconds: 600 });
          yield* tool("start_reminder", { id: `s-${suffix}`, seconds: 600 });

          const calls = yield* until(
            Effect.flatMap(read("calls", Calls, "GET", "/records/calls?kind=tool"), (page) =>
              page.calls.some((call) => call.name === "add_note" && call.trace !== null)
                ? Effect.succeed(page)
                : Effect.fail("no add_note row yet"),
            ),
          );
          const added = calls.calls.find((call) => call.name === "add_note");
          expect(added).toMatchObject({ kind: "tool", via: "call", outcome: "ok" });
          expect(["warm", "cold"]).toContain(added?.start);
          const trace = yield* read("trace", Trace, "GET", `/records/traces/${added?.trace}`);
          expect(trace.spans.some((span) => span.name.includes("add_note"))).toBe(true);
          const wakes = yield* read("wakes", Calls, "GET", "/records/calls?kind=wake");
          const deployWake = wakes.calls.find((call) => call.via === "deploy");
          expect(deployWake, "the deploy's wake loaded the app").toMatchObject({ start: "cold" });
          expect(deployWake?.startMs).toEqual(expect.any(Number));
          const cost = yield* read("start-cost", Answer, "POST", "/records/query", {
            sql: "SELECT kind, name, via, start, start_ms, duration_ms, outcome FROM records_invocations WHERE kind IN ('wake', 'internal') ORDER BY started_at",
          });
          expect(cost.columns).toEqual([
            "kind",
            "name",
            "via",
            "start",
            "start_ms",
            "duration_ms",
            "outcome",
          ]);
          expect(
            cost.rows.every((row) =>
              row[3] === "cold"
                ? typeof row[4] === "number"
                : row[4] === null && (row[3] === "warm" || row[3] === null),
            ),
            "start_ms is the load's time on a cold row only",
          ).toBe(true);

          const runs = yield* until(
            Effect.flatMap(read("runs", Runs, "GET", "/runs?name=Reminder"), (page) =>
              page.runs.filter((entry) => entry.status === "sleeping").length >= 2
                ? Effect.succeed(page)
                : Effect.fail("not both asleep"),
            ),
          );
          const [first, second] = runs.runs;
          const detail = yield* read(
            "run",
            RunDetail,
            "GET",
            `/runs/${encodeURIComponent(first?.run ?? "")}`,
          );
          expect(detail.steps.map((step) => step.step)).toContain("started");
          const cancelled = yield* read(
            "cancel",
            Control,
            "POST",
            `/runs/${encodeURIComponent(first?.run ?? "")}/cancel`,
          );
          expect(cancelled.status).toMatch(/^cancel/u);
          yield* until(
            Effect.flatMap(
              read("cancelled", RunDetail, "GET", `/runs/${encodeURIComponent(first?.run ?? "")}`),
              (run) => (run.status === "cancelled" ? Effect.succeed(run) : Effect.fail(run.status)),
            ),
          );
          const rerun = yield* read(
            "rerun",
            Control,
            "POST",
            `/runs/${encodeURIComponent(first?.run ?? "")}/rerun`,
          );
          expect(rerun.run).toBe(first?.run);
          yield* until(
            Effect.flatMap(
              read(
                "after-rerun",
                RunDetail,
                "GET",
                `/runs/${encodeURIComponent(first?.run ?? "")}`,
              ),
              (run) => (run.generation === 2 ? Effect.succeed(run) : Effect.fail(run.generation)),
            ),
          );

          const executor = <A>(step: string, code: string, schema: Schema.Codec<A>) =>
            Effect.map(
              owner.tool(step, "execute", { code }, Executed(schema)),
              (done) => done.execution.value,
            );
          const path = (extra: Record<string, string>) =>
            JSON.stringify({ organization, app: app.id, ...extra });
          const listed = yield* executor(
            "agent lists runs",
            `return await tools.executor.appRuns.list({ path: ${path({})}, query: { name: "Reminder" } })`,
            Runs,
          );
          expect(listed.runs.length).toBeGreaterThanOrEqual(2);
          const got = yield* executor(
            "agent reads a run",
            `return await tools.executor.appRuns.get({ path: ${path({ run: first?.run ?? "" })} })`,
            RunDetail,
          );
          expect(got.generation).toBe(2);
          const agentCalls = yield* executor(
            "agent lists calls",
            `return await tools.executor.appRecords.calls({ path: ${path({})}, query: { kind: "tool" } })`,
            Calls,
          );
          expect(agentCalls.calls.some((call) => call.name === "add_note")).toBe(true);
          const agentTrace = yield* executor(
            "agent reads a trace",
            `return await tools.executor.appRecords.trace({ path: ${path({ trace: added?.trace ?? "" })}, query: {} })`,
            Trace,
          );
          expect(agentTrace.trace).toBe(added?.trace);
          const agentQuery = yield* executor(
            "agent queries records",
            `return await tools.executor.appRecords.query({ path: ${path({})}, body: { sql: "SELECT count(*) AS n FROM records_invocations" } })`,
            Answer,
          );
          expect(agentQuery.columns).toEqual(["n"]);
          const agentCancel = yield* executor(
            "agent cancels a run",
            `return await tools.executor.appRuns.cancel({ path: ${path({ run: second?.run ?? "" })} })`,
            Control,
          );
          expect(agentCancel.status).toMatch(/^cancel/u);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
