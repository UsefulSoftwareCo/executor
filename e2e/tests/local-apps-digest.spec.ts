import { expect, layer } from "@effect/vitest";
import { checkSource } from "../support/check-source.ts";
import { Effect, Redacted, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { localDigestOnSchedule } from "../support/digest-on-schedule.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Evidence } from "../support/evidence.ts";
import { recordsBreakdown } from "../support/records-breakdown.ts";
import { emulatorRequest } from "../support/emulators.ts";
import { readAppDirectory } from "../support/app-source.ts";

const Deployed = Schema.Struct({
  app: Schema.Struct({ id: Schema.String, slug: Schema.String, activeVersion: Schema.String }),
});
const Connection = Schema.Struct({ id: Schema.String });
const Instance = Schema.Struct({ providerBaseUrl: Schema.String });
const Issued = Schema.Struct({ credential: Schema.Struct({ token: Schema.String }) });
const Pull = Schema.Struct({ number: Schema.Number });
const Channels = Schema.Struct({
  channels: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
});
const Message = Schema.Struct({ ts: Schema.String, text: Schema.String });
const History = Schema.Struct({ ok: Schema.Literal(true), messages: Schema.Array(Message) });
const Run = Schema.Struct({
  run: Schema.String,
  name: Schema.String,
  status: Schema.String,
  generation: Schema.Number,
  payload: Schema.Unknown,
  updatedAt: Schema.String,
  wakeAt: Schema.NullOr(Schema.String),
  trace: Schema.NullOr(Schema.String),
});
const Runs = Schema.Struct({ runs: Schema.Array(Run) });
const Step = Schema.Struct({
  step: Schema.String,
  attempts: Schema.Number,
  replays: Schema.Number,
  status: Schema.String,
});
const RunDetail = Schema.Struct({ ...Run.fields, steps: Schema.Array(Step) });
const Span = Schema.Struct({
  name: Schema.String,
  status: Schema.String,
  replayed: Schema.Boolean,
  folded: Schema.Number,
  attributes: Schema.optional(Schema.Unknown),
});
const Trace = Schema.Struct({
  trace: Schema.String,
  spans: Schema.Array(Span),
  folded: Schema.Number,
});
const enginePlumbing =
  /^(?:WorkflowEngine\.|DurableClock\/|Workflow\/[^.]+\.(?:client\.run|client\.activity|activity|deferred)$)/u;
const SourceFiles = Schema.Struct({
  files: Schema.Array(Schema.Struct({ path: Schema.String, content: Schema.String })),
});
const Executed = <A>(value: Schema.Codec<A>) =>
  Schema.Struct({ execution: Schema.Struct({ ok: Schema.Literal(true), value }) });
const Called = <A>(value: Schema.Codec<A>) =>
  Schema.Struct({
    execution: Schema.Struct({
      ok: Schema.Literal(true),
      value: Schema.Struct({ ok: Schema.Literal(true), value }),
    }),
  });
const Zone = Schema.Struct({ timeZone: Schema.String });
const Pending = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});

const standIns = (github: string, slack: string, model: string) => `import { Provider } from "apps"
import { Effect } from "effect"
import { GitHub as GitHubCom } from "apps/providers/github"
import { OpenAI as OpenAiCom } from "apps/providers/openai"
import { Slack as SlackCom } from "apps/providers/slack"

export const GitHub = Provider.make({
  name: GitHubCom.description.name,
  auth: GitHubCom.description.auth,
  hosts: [${JSON.stringify(new URL(github).host)}],
  check: ${checkSource(`${github}/user`, { externalId: "id", username: "login" })}
})
export const Slack = Provider.make({
  name: SlackCom.description.name,
  auth: SlackCom.description.auth,
  hosts: [${JSON.stringify(new URL(slack).host)}]
})
export const OpenAI = Provider.make({
  name: OpenAiCom.description.name,
  auth: OpenAiCom.description.auth,
  hosts: [${JSON.stringify(new URL(model).host)}],
  check: ${checkSource(`${model}/v1/models`, {})}
})
`;

const wallClock = (at: number, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(new Date(at));

const until = <A, E, R>(check: Effect.Effect<A, E, R>, times = 240) =>
  check.pipe(Effect.retry({ schedule: Schedule.spaced("1 second"), times }));

const firstSeen = <A, E, R>(
  check: Effect.Effect<A, E, R>,
  changedAt: (value: A) => string,
  times = 240,
) =>
  Effect.gen(function* () {
    let asks = 0;
    let askedAt = 0;
    const value = yield* until(
      Effect.suspend(() => {
        asks += 1;
        askedAt = Date.now();
        return check;
      }),
      times,
    );
    return { value, asks, lagMs: askedAt - Date.parse(changedAt(value)) };
  });

const memberZone = "Asia/Kolkata";
const organisationZone = "America/New_York";

layer(TestLive, { excludeTestServices: true })("Local app: Friday digest", (it) => {
  it.effect(
    scenarios.localAppsDigestOnSchedule.title,
    (context) => withCase(context, localDigestOnSchedule.pipe(Effect.provide(McpClient.layer))),
    600_000,
  );
  it.effect(
    scenarios.localAppsDigest.title,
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
          const send = (
            method: "GET" | "POST" | "PUT" | "DELETE",
            path: string,
            payload?: unknown,
          ) => session.send(method, path, payload, headers);

          const instance = `executor-digest-${randomUUID()}`;
          const create = (service: string) =>
            Effect.flatMap(
              emulatorRequest(`https://${service}.emulators.dev`, "/_emulate/instances", {
                instance,
              }),
              Schema.decodeUnknownEffect(Instance),
            );
          const github = (yield* create("github")).providerBaseUrl;
          const slack = (yield* create("slack")).providerBaseUrl;
          const openai = (yield* create("openai")).providerBaseUrl;
          const modelKey = (yield* Effect.flatMap(
            emulatorRequest(openai, "/_emulate/credentials", { type: "api-key" }),
            Schema.decodeUnknownEffect(Issued),
          )).credential.token;
          yield* emulatorRequest(github, "/_emulate/seed", {
            users: [{ login: "asha", name: "Asha" }],
            repos: [{ owner: "asha", name: "web" }],
          });
          const ashaToken = (yield* Effect.flatMap(
            emulatorRequest(github, "/_emulate/credentials", { type: "api-key", login: "asha" }),
            Schema.decodeUnknownEffect(Issued),
          )).credential.token;
          const slackToken = `xoxb-digest-${randomUUID()}`;
          yield* emulatorRequest(slack, "/_emulate/seed", {
            users: [{ name: "digest", real_name: "Digest" }],
            channels: [{ name: "shipped" }],
            tokens: [{ token: slackToken, type: "bot", user: "digest" }],
          });
          const merge = (branch: string, title: string, text: string | null) =>
            Effect.gen(function* () {
              const opened = yield* Effect.flatMap(
                emulatorRequest(
                  github,
                  "/repos/asha/web/pulls",
                  { title, head: branch, base: "main", body: text },
                  ashaToken,
                ),
                Schema.decodeUnknownEffect(Pull),
              );
              yield* emulatorRequest(
                github,
                `/repos/asha/web/pulls/${opened.number}/merge`,
                {},
                ashaToken,
                "PUT",
              );
            });
          yield* merge("faster-search", "Faster search", "Search answers in half the time.");
          yield* merge("dark-mode", "Dark mode", "The dashboard follows the system theme.");
          const channel = (yield* Effect.flatMap(
            emulatorRequest(slack, "/api/conversations.list", {}, slackToken),
            Schema.decodeUnknownEffect(Channels),
          )).channels.find((entry) => entry.name === "shipped");
          if (channel === undefined) return yield* Effect.die("The Slack stand-in has no #shipped");
          const posted = Effect.flatMap(
            emulatorRequest(
              slack,
              "/api/conversations.history",
              { channel: channel.id },
              slackToken,
            ),
            Schema.decodeUnknownEffect(History),
          );

          const files = (yield* readAppDirectory("packages/apps-next/test-apps/friday-digest")).map(
            (file) =>
              file.path === "providers.ts"
                ? { ...file, content: standIns(github, `${slack}/api`, openai) }
                : file,
          );
          const deploy = (
            payload: Record<string, unknown>,
            extra: ReadonlyArray<(typeof files)[number]> = [],
          ) =>
            Effect.gen(function* () {
              const response = yield* send("POST", "/v1/apps/deploy", {
                owner: "local",
                files: [...files, ...extra],
                ...payload,
              });
              expect(response.status, JSON.stringify(response.body)).toBe(200);
              return (yield* body(Deployed, response)).app;
            });
          const app = yield* deploy({ name: "Friday digest" });
          yield* Effect.addFinalizer(() => send("DELETE", `/v1/apps/${app.id}`).pipe(Effect.orDie));

          const link = (
            requirement: string,
            scope: "user" | "app",
            method: string,
            token: string,
          ) =>
            Effect.gen(function* () {
              const started = yield* body(
                Connection,
                yield* send("POST", "/v1/account-connections", {
                  owner: "local",
                  target: { app: app.id, requirement, scope },
                }),
              );
              const linked = yield* send("POST", "/v1/account-connections/submit", {
                connection: started.id,
                owner: "local",
                method,
                label: requirement,
                fields: { token },
              });
              expect(linked.status, `${requirement}: ${JSON.stringify(linked.body)}`).toBe(200);
            });
          yield* link("github", "user", "token", ashaToken);
          yield* link("slack", "app", "token", slackToken);
          yield* link("openai", "app", "apiKey", modelKey);
          const set = (name: string, value: string) =>
            Effect.gen(function* () {
              const response = yield* send(
                "PUT",
                `/dashboard/api/apps-host/apps/${app.id}/settings/${name}`,
                { value },
              );
              expect(response.status, `${name}: ${JSON.stringify(response.body)}`).toBe(200);
            });
          yield* set("GITHUB_API_URL", github);
          yield* set("SLACK_API_URL", `${slack}/api`);
          yield* set("OPENAI_API_URL", `${openai}/v1`);
          yield* set("SLACK_CHANNEL", "shipped");
          yield* set("DEFAULT_TIME_ZONE", organisationZone);

          const client = yield* mcp.connect(target.apiKey, "local-apps-digest");
          const transcript: Array<{ tool: string; arguments: unknown; response: unknown }> = [];
          const agent = <A>(name: string, args: Record<string, unknown>, schema: Schema.Codec<A>) =>
            Effect.gen(function* () {
              const result = yield* client.use(name, (client, signal) =>
                client.callTool({ name, arguments: args }, undefined, { signal }),
              );
              transcript.push({ tool: name, arguments: args, response: result.structuredContent });
              yield* evidence.json("transcript.json", transcript);
              const pending = Schema.decodeUnknownOption(Pending)(result.structuredContent);
              if (pending._tag === "None")
                return yield* Schema.decodeUnknownEffect(schema)(result.structuredContent);
              const resume = {
                requestId: pending.value.requestId,
                response: { action: "accept", content: {} },
              };
              const approved = yield* client.use(`${name}: approve`, (client, signal) =>
                client.callTool({ name: "resume", arguments: resume }, undefined, { signal }),
              );
              transcript.push({
                tool: "resume",
                arguments: resume,
                response: approved.structuredContent,
              });
              yield* evidence.json("transcript.json", transcript);
              return yield* Schema.decodeUnknownEffect(schema)(approved.structuredContent);
            });
          const appTool = <A>(name: string, input: unknown, schema: Schema.Codec<A>) =>
            Effect.map(
              agent(
                "call",
                { calls: { path: `tools[${JSON.stringify(app.slug)}].${name}`, input } },
                Called(schema),
              ),
              (called) => called.execution.value.value,
            );
          const executor = <A>(code: string, schema: Schema.Codec<A>) =>
            Effect.map(
              agent("execute", { code }, Executed(schema)),
              (done) => done.execution.value,
            );
          const records = <A>(label: string, path: string, schema: Schema.Codec<A>) =>
            Effect.gen(function* () {
              const value = yield* body(schema, yield* send("GET", `/api/apps/${app.id}${path}`));
              yield* evidence.json(`${label}.json`, value);
              return value;
            });
          const digestRuns = records("digest-runs", "/runs?name=Digest", Runs);

          expect(yield* appTool("time_zone", {}, Zone)).toEqual({ timeZone: organisationZone });
          expect(yield* appTool("set_time_zone", { timeZone: memberZone }, Zone)).toEqual({
            timeZone: memberZone,
          });
          expect(yield* appTool("time_zone", {}, Zone)).toEqual({ timeZone: memberZone });

          const postAhead = (seconds: number) =>
            Effect.gen(function* () {
              const at = Math.ceil(Date.now() / 1000) * 1000 + seconds * 1000;
              yield* set("POST_AT", wallClock(at, memberZone));
              return at;
            });
          const firstPostAt = yield* postAhead(150);
          const started = yield* send("POST", `/api/apps/${app.id}/jobs/friday-digest/run`);
          expect(started.status, JSON.stringify(started.body)).toBe(200);
          const asleep = yield* firstSeen(
            Effect.flatMap(digestRuns, (page) => {
              const run = page.runs.find((entry) => entry.status === "sleeping");
              return run === undefined ? Effect.fail("not asleep yet") : Effect.succeed(run);
            }),
            (run) => run.updatedAt,
          );
          const sleeping = asleep.value;
          if (asleep.asks > 1)
            expect(asleep.lagMs, "a read is no staler than the app: sleeping").toBeLessThan(2_000);
          const wakeAt = Date.parse(sleeping.wakeAt ?? "");
          expect(wakeAt).toBeGreaterThanOrEqual(firstPostAt);
          expect(wakeAt - firstPostAt, "wakes within the second it was set for").toBeLessThan(
            1_000,
          );

          for (const n of [1, 2]) {
            yield* deploy({ app: app.id }, [{ path: "redeploy.txt", content: `redeploy ${n}` }]);
            const still = yield* records(
              `after-redeploy-${n}`,
              `/runs/${encodeURIComponent(sleeping.run)}`,
              RunDetail,
            );
            expect(still.status, `after redeploy ${n}`).toBe("sleeping");
          }
          expect(Date.now(), "both redeploys fit inside the wait").toBeLessThan(firstPostAt);

          const first = yield* until(
            Effect.flatMap(posted, (history) => {
              const message = history.messages.find((entry) => entry.text.includes("Dark mode"));
              return message === undefined
                ? Effect.fail("not posted yet")
                : Effect.succeed(message);
            }),
          );
          yield* evidence.json("first-post.json", first);
          expect(Number(first.ts) * 1000).toBeGreaterThanOrEqual(firstPostAt);
          expect(first.text).toContain("Emulated response from gpt-5-mini");
          expect(first.text).toContain(memberZone);
          const done = yield* until(
            Effect.flatMap(
              records("first-run", `/runs/${encodeURIComponent(sleeping.run)}`, RunDetail),
              (run) => (run.status === "completed" ? Effect.succeed(run) : Effect.fail(run.status)),
            ),
          );
          expect(done.steps.map((step) => step.step)).toEqual(
            expect.arrayContaining(["gather", "summarise", "post-time", "post"]),
          );

          yield* merge("quiet-fix", "Quiet fix", null);
          const again = yield* send("POST", `/api/apps/${app.id}/jobs/friday-digest/run`);
          expect(again.status, JSON.stringify(again.body)).toBe(200);
          yield* until(
            Effect.flatMap(digestRuns, (page) =>
              page.runs.some((entry) => entry.status === "failed")
                ? Effect.succeed(page)
                : Effect.fail("not failed yet"),
            ),
          );

          const failed = yield* executor(
            `return await tools.executor.appRuns.list({ path: { app: ${JSON.stringify(app.id)} }, query: { name: "Digest", status: "failed" } })`,
            Runs,
          );
          const broken = failed.runs.find(
            (run) => (run.payload as { userId?: string } | null)?.userId === "local",
          );
          expect(broken, "the member's failed run").toBeDefined();
          const detail = yield* executor(
            `return await tools.executor.appRuns.get({ path: { app: ${JSON.stringify(app.id)}, run: ${JSON.stringify(broken?.run)} } })`,
            RunDetail,
          );
          expect(detail.steps.find((step) => step.step === "gather")).toMatchObject({
            status: "error",
            attempts: 3,
          });
          const trace = yield* executor(
            `return await tools.executor.appRecords.trace({ path: { app: ${JSON.stringify(app.id)}, trace: ${JSON.stringify(detail.trace)} } })`,
            Trace,
          );
          const failing = trace.spans.find((span) => span.status === "error");
          expect(failing, "a failing span").toBeDefined();
          expect(
            trace.spans.filter((span) => enginePlumbing.test(span.name)).map((span) => span.name),
            "the plain trace folds the engine's own spans",
          ).toEqual([]);
          expect(trace.folded).toBeGreaterThan(0);
          expect(
            trace.spans.length,
            "the plain view of a three-attempt failure stays short (43 spans, 26 folded, on 2026-11-26)",
          ).toBeLessThanOrEqual(17);
          const gather = detail.steps.find((step) => step.step === "gather");
          expect(
            trace.spans.filter((span) => span.name === "gather" && span.replayed).length,
            "each replayed gather is marked",
          ).toBe(gather?.replays);
          const everything = yield* executor(
            `return await tools.executor.appRecords.trace({ path: { app: ${JSON.stringify(app.id)}, trace: ${JSON.stringify(detail.trace)} }, query: { full: "true" } })`,
            Trace,
          );
          expect(everything.folded).toBe(0);
          expect(everything.spans.length, "nothing is removed, only folded").toBe(
            trace.spans.length + trace.folded,
          );
          yield* evidence.json("trace-sizes.json", {
            plain: trace.spans.length,
            folded: trace.folded,
            full: everything.spans.length,
          });
          const focused = yield* executor(
            `return await tools.executor.appRecords.trace({ path: { app: ${JSON.stringify(app.id)}, trace: ${JSON.stringify(detail.trace)} }, query: { span: ${JSON.stringify(failing?.name)} } })`,
            Trace,
          );
          const why = focused.spans.find((span) => span.status === "error")?.attributes;
          expect(why, "the failing step's span says why").toMatchObject({
            "error.type": "DigestFailed",
            "exception.message": expect.stringContaining('["body"]'),
          });

          const source = yield* executor(
            `return await tools.executor.appManagement.source({ path: { app: ${JSON.stringify(app.id)} } })`,
            SourceFiles,
          );
          const module = source.files.find((file) => file.path === "github.ts");
          expect(module?.content).toContain("body: Schema.String,");
          const fixed = source.files.map((file) =>
            file.path === "github.ts"
              ? {
                  ...file,
                  content: file.content
                    .replace(
                      "      body: Schema.String,\n      closed_at",
                      "      body: Schema.NullOr(Schema.String),\n      closed_at",
                    )
                    .replace("body: item.body }", 'body: item.body ?? "" }'),
                }
              : file,
          );
          expect(fixed.find((file) => file.path === "github.ts")?.content).toContain(
            "Schema.NullOr(Schema.String)",
          );
          yield* executor(
            `return await tools.executor.apps.deploy({ body: { owner: "local", app: ${JSON.stringify(app.id)}, files: ${JSON.stringify(fixed)} } })`,
            Schema.Unknown,
          );
          const secondPostAt = yield* postAhead(45);
          yield* executor(
            `return await tools.executor.appRuns.rerun({ path: { app: ${JSON.stringify(app.id)}, run: ${JSON.stringify(broken?.run)} } })`,
            Schema.Unknown,
          );
          const rerunAsleep = yield* firstSeen(
            Effect.flatMap(
              executor(
                `return await tools.executor.appRuns.get({ path: { app: ${JSON.stringify(app.id)}, run: ${JSON.stringify(broken?.run)} } })`,
                RunDetail,
              ),
              (run) =>
                run.generation === 2 && run.status === "sleeping"
                  ? Effect.succeed(run)
                  : Effect.fail(run.status),
            ),
            (run) => run.updatedAt,
            60,
          );
          if (rerunAsleep.asks > 1)
            expect(
              rerunAsleep.lagMs,
              "a read is no staler than the app: the rerun sleeping",
            ).toBeLessThan(2_000);
          const finished = yield* firstSeen(
            Effect.flatMap(
              executor(
                `return await tools.executor.appRuns.get({ path: { app: ${JSON.stringify(app.id)}, run: ${JSON.stringify(broken?.run)} } })`,
                RunDetail,
              ),
              (run) => (run.status === "completed" ? Effect.succeed(run) : Effect.fail(run.status)),
            ),
            (run) => run.updatedAt,
            120,
          );
          const rerun = finished.value;
          expect(finished.lagMs, "a read is no staler than the app: completed").toBeLessThan(2_000);
          expect(rerun.generation).toBe(2);
          const second = yield* until(
            Effect.flatMap(posted, (history) => {
              const message = history.messages.find((entry) => entry.text.includes("Quiet fix"));
              return message === undefined
                ? Effect.fail("not posted yet")
                : Effect.succeed(message);
            }),
          );
          yield* evidence.json("second-post.json", second);
          expect(Number(second.ts) * 1000).toBeGreaterThanOrEqual(secondPostAt);
          const others = (yield* digestRuns).runs.filter(
            (run) => run.run !== broken?.run && run.generation > 1,
          );
          expect(others, "only that member's digest ran again").toEqual([]);
          yield* evidence.json(
            "records-breakdown.json",
            yield* recordsBreakdown((sql) =>
              Effect.flatMap(
                send("POST", `/api/apps/${app.id}/records/query`, { sql }),
                (response) => Effect.succeed(response.body),
              ),
            ),
          );
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    600_000,
  );
});
