import { expect, layer } from "@effect/vitest";
import { checkSource } from "../support/check-source.ts";
import { Effect, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { hostedDigestOnSchedule } from "../support/digest-on-schedule.ts";
import { body, type Session } from "../support/api.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { emulatorRequest } from "../support/emulators.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";

const Instance = Schema.Struct({ providerBaseUrl: Schema.String });
const Issued = Schema.Struct({ credential: Schema.Struct({ token: Schema.String }) });
const Pull = Schema.Struct({ number: Schema.Number });
const Channels = Schema.Struct({
  channels: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
});
const History = Schema.Struct({
  ok: Schema.Literal(true),
  messages: Schema.Array(Schema.Struct({ ts: Schema.String, text: Schema.String })),
});
const Run = Schema.Struct({
  run: Schema.String,
  name: Schema.String,
  status: Schema.String,
  generation: Schema.Number,
  payload: Schema.Unknown,
  caller: Schema.optional(Schema.NullOr(Schema.String)),
  forUser: Schema.optional(Schema.NullOr(Schema.String)),
  updatedAt: Schema.String,
  wakeAt: Schema.NullOr(Schema.String),
  trace: Schema.NullOr(Schema.String),
  error: Schema.optional(Schema.Unknown),
});
const Runs = Schema.Struct({ runs: Schema.Array(Run) });
const Step = Schema.Struct({
  step: Schema.String,
  attempts: Schema.Number,
  status: Schema.String,
  error: Schema.optional(Schema.Unknown),
  trace: Schema.optional(Schema.NullOr(Schema.String)),
});
const RunDetail = Schema.Struct({
  ...Run.fields,
  steps: Schema.Array(Step),
  actions: Schema.optional(Schema.Array(Schema.String)),
});
const Trace = Schema.Struct({
  spans: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      status: Schema.String,
      attributes: Schema.optional(Schema.Unknown),
    }),
  ),
});
const SourceFiles = Schema.Struct({
  files: Schema.Array(Schema.Struct({ path: Schema.String, content: Schema.String })),
});
const Connection = Schema.Struct({ connection: Schema.String });
const Executed = <A>(value: Schema.Codec<A>) =>
  Schema.Struct({ execution: Schema.Struct({ ok: Schema.Literal(true), value }) });
const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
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

const until = <A, E, R>(check: Effect.Effect<A, E, R>, times = 300) =>
  check.pipe(Effect.retry({ schedule: Schedule.spaced("1 second"), times }));

const ownerZone = "Pacific/Tarawa";
const organisationZone = "Etc/GMT+12";

layer(HostedLive, { excludeTestServices: true })("Cloud app: Friday digest", (it) => {
  it.effect(
    scenarios.cloudAppsDigestOnSchedule.title,
    (context) =>
      withHostedCase(context, hostedDigestOnSchedule.pipe(Effect.provide(McpClient.layer))),
    600_000,
  );
  it.effect(
    scenarios.cloudAppsDigest.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const evidence = yield* Evidence;
          const {
            api,
            actors,
            prefix,
            organization,
            deploy,
            startConnection,
            setSetting,
            agent,
            setAudience,
            userOf,
          } = yield* selfHostAppsHostSetup;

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
            users: [
              { login: "asha", name: "Asha" },
              { login: "bo", name: "Bo" },
            ],
            repos: [{ owner: "asha", name: "web" }],
          });
          const tokenOf = (login: string) =>
            Effect.map(
              Effect.flatMap(
                emulatorRequest(github, "/_emulate/credentials", { type: "api-key", login }),
                Schema.decodeUnknownEffect(Issued),
              ),
              (issued) => issued.credential.token,
            );
          const tokens = { asha: yield* tokenOf("asha"), bo: yield* tokenOf("bo") };
          const slackToken = `xoxb-digest-${randomUUID()}`;
          yield* emulatorRequest(slack, "/_emulate/seed", {
            users: [{ name: "digest", real_name: "Digest" }],
            channels: [{ name: "shipped" }],
            tokens: [{ token: slackToken, type: "bot", user: "digest" }],
          });
          const merge = (
            login: "asha" | "bo",
            branch: string,
            title: string,
            text: string | null,
          ) =>
            Effect.gen(function* () {
              const opened = yield* Effect.flatMap(
                emulatorRequest(
                  github,
                  "/repos/asha/web/pulls",
                  { title, head: branch, base: "main", body: text },
                  tokens[login],
                ),
                Schema.decodeUnknownEffect(Pull),
              );
              yield* emulatorRequest(
                github,
                `/repos/asha/web/pulls/${opened.number}/merge`,
                {},
                tokens.asha,
                "PUT",
              );
            });
          yield* merge(
            "asha",
            "faster-search",
            "Faster search",
            "Search answers in half the time.",
          );
          yield* merge("bo", "dark-mode", "Dark mode", "The dashboard follows the system theme.");
          const channel = (yield* Effect.flatMap(
            emulatorRequest(slack, "/api/conversations.list", {}, slackToken),
            Schema.decodeUnknownEffect(Channels),
          )).channels.find((entry) => entry.name === "shipped");
          if (channel === undefined) return yield* Effect.die("The Slack stand-in has no #shipped");
          const postedWith = (needle: string) =>
            until(
              Effect.flatMap(
                Effect.flatMap(
                  emulatorRequest(
                    slack,
                    "/api/conversations.history",
                    { channel: channel.id },
                    slackToken,
                  ),
                  Schema.decodeUnknownEffect(History),
                ),
                (history) => {
                  const message = history.messages.find((entry) => entry.text.includes(needle));
                  return message === undefined
                    ? Effect.fail(`nothing posted with ${needle} yet`)
                    : Effect.succeed(message);
                },
              ),
            );

          const files = (yield* readAppDirectory("packages/apps-next/test-apps/friday-digest")).map(
            (file) =>
              file.path === "providers.ts"
                ? { ...file, content: standIns(github, `${slack}/api`, openai) }
                : file,
          );
          const app = yield* deploy(
            actors.owner,
            `Friday digest ${randomUUID().slice(0, 8)}`,
            files,
          );
          yield* setAudience(app.id, { kind: "everyone" });
          const redeploy = (n: number) =>
            Effect.gen(function* () {
              const response = yield* api.request(
                actors.owner,
                "POST",
                `${prefix}/apps/${app.id}/deploy`,
                { files: [...files, { path: "redeploy.txt", content: `redeploy ${n}` }] },
              );
              expect(response.status, JSON.stringify(response.body)).toBe(200);
            });

          const link = (actor: Session, name: string, method: string, token: string) =>
            Effect.gen(function* () {
              const started = yield* startConnection(actor, app.id, name);
              const connection = (yield* Schema.decodeUnknownEffect(Connection)(started))
                .connection;
              const linked = yield* api.request(
                actor,
                "POST",
                `${prefix}/connections/${connection}/submit`,
                {
                  method,
                  label: name,
                  fields: { token },
                },
              );
              expect(linked.status, `${name}: ${JSON.stringify(linked.body)}`).toBe(200);
            });
          yield* link(actors.owner, "github", "token", tokens.asha);
          yield* link(actors.member, "github", "token", tokens.bo);
          yield* link(actors.owner, "slack", "token", slackToken);
          yield* link(actors.owner, "openai", "apiKey", modelKey);
          const set = (name: string, value: string) =>
            setSetting(actors.owner, app.id, name, value);
          yield* set("GITHUB_API_URL", github);
          yield* set("SLACK_API_URL", `${slack}/api`);
          yield* set("OPENAI_API_URL", `${openai}/v1`);
          yield* set("SLACK_CHANNEL", "shipped");
          yield* set("DEFAULT_TIME_ZONE", organisationZone);

          const owner = yield* agent(actors.owner, "owner");
          const member = yield* agent(actors.member, "member");
          const appTool = (who: typeof owner, step: string, name: string, input: unknown) =>
            Effect.map(
              who.tool(
                step,
                "call",
                { calls: { path: `tools[${JSON.stringify(app.slug)}].${name}`, input } },
                Called,
              ),
              (called) => called.execution.value.value,
            );
          const executor = <A>(
            who: typeof owner,
            step: string,
            code: string,
            schema: Schema.Codec<A>,
          ) =>
            Effect.map(
              who.tool(step, "execute", { code }, Executed(schema)),
              (done) => done.execution.value,
            );
          expect(
            yield* appTool(owner, "Owner sets their zone", "set_time_zone", {
              timeZone: ownerZone,
            }),
          ).toEqual({ timeZone: ownerZone });
          expect(yield* appTool(member, "Member reads their zone", "time_zone", {})).toEqual({
            timeZone: organisationZone,
          });
          const ownerId = (yield* userOf(actors.owner)).id;
          const memberId = (yield* userOf(actors.member)).id;

          const postAhead = (seconds: number) =>
            Effect.gen(function* () {
              const at = Math.ceil(Date.now() / 1000) * 1000 + seconds * 1000;
              const ownerClock = wallClock(at, ownerZone);
              expect(wallClock(at, organisationZone), "both zones read the same time of day").toBe(
                ownerClock,
              );
              yield* set("POST_AT", ownerClock);
              return at;
            });
          const records = <A>(label: string, path: string, schema: Schema.Codec<A>) =>
            Effect.gen(function* () {
              const value = yield* body(
                schema,
                yield* api.request(actors.owner, "GET", `${prefix}/apps/${app.id}${path}`),
              );
              yield* evidence.json(`${label}.json`, value);
              return value;
            });
          const digestRuns = records("digest-runs", "/runs?name=Digest", Runs);
          const userOfRun = (run: typeof Run.Type) =>
            (run.payload as { readonly userId?: string } | null)?.userId;
          const runNow = Effect.gen(function* () {
            const response = yield* api.request(
              actors.owner,
              "POST",
              `${prefix}/apps/${app.id}/jobs/friday-digest/run`,
            );
            expect(response.status, JSON.stringify(response.body)).toBe(200);
          });

          const firstPostAt = yield* postAhead(180);
          yield* runNow;
          const started = yield* until(
            Effect.flatMap(digestRuns, (page) =>
              page.runs.length === 2 ? Effect.succeed(page.runs) : Effect.fail("not both started"),
            ),
          );
          for (const run of started) {
            const reached = yield* until(
              Effect.flatMap(
                records(
                  `before-the-wait-${userOfRun(run)}`,
                  `/runs/${encodeURIComponent(run.run)}`,
                  RunDetail,
                ),
                (detail) => {
                  const ended = ["gather", "summarise"].map((name) =>
                    detail.steps.find((step) => step.step === name && step.status !== "running"),
                  );
                  const failed = detail.steps.find((step) => step.status === "error");
                  return failed !== undefined || ended.every((step) => step !== undefined)
                    ? Effect.succeed({ detail, failed })
                    : Effect.fail("gather and summarise have not ended");
                },
              ),
            );
            if (reached.failed !== undefined) {
              const trace = yield* records(
                `${reached.failed.step}-trace-${userOfRun(run)}`,
                `/records/traces/${reached.detail.trace}?span=${reached.failed.step}`,
                Schema.Unknown,
              );
              return yield* Effect.die(
                `${reached.failed.step} failed for ${userOfRun(run)}: ${JSON.stringify(reached.failed.error)} ${JSON.stringify(trace).slice(0, 4000)}`,
              );
            }
          }
          const asleep = yield* until(
            Effect.flatMap(digestRuns, (page) => {
              const sleeping = page.runs.filter(
                (run) => run.status === "sleeping" && Date.parse(run.wakeAt ?? "") >= firstPostAt,
              );
              return sleeping.length === 2
                ? Effect.succeed(sleeping)
                : Effect.fail("not both asleep");
            }),
          );
          expect(new Set(asleep.map(userOfRun))).toEqual(new Set([ownerId, memberId]));
          for (const run of asleep)
            expect(
              Date.parse(run.wakeAt ?? "") - firstPostAt,
              "asleep until the set second, not in a retry pause",
            ).toBeLessThan(1_000);
          for (const n of [1, 2]) {
            yield* redeploy(n);
            const page = yield* records(`after-redeploy-${n}`, "/runs?name=Digest", Runs);
            expect(
              page.runs.filter((run) => run.status === "sleeping").length,
              `both still asleep after redeploy ${n}`,
            ).toBe(2);
          }
          expect(Date.now(), "both redeploys fit inside the wait").toBeLessThan(firstPostAt);
          const ashaPost = yield* postedWith("Faster search");
          const boPost = yield* postedWith("Dark mode");
          yield* evidence.json("first-posts.json", { ashaPost, boPost });
          for (const post of [ashaPost, boPost])
            expect(Number(post.ts) * 1000).toBeGreaterThanOrEqual(firstPostAt);
          expect(ashaPost.text).toContain(ownerZone);
          expect(boPost.text).toContain(organisationZone);
          const dayOf = (text: string) => /week to (\d{4}-\d{2}-\d{2})/u.exec(text)?.[1];
          expect(dayOf(ashaPost.text), "each member's week ends on their own day").not.toBe(
            dayOf(boPost.text),
          );

          yield* merge("bo", "quiet-fix", "Quiet fix", null);
          yield* postAhead(150);
          yield* runNow;
          yield* until(
            Effect.flatMap(digestRuns, (page) =>
              page.runs.some((run) => run.status === "failed" && userOfRun(run) === memberId)
                ? Effect.succeed(page)
                : Effect.fail("bo's digest has not failed yet"),
            ),
          );

          const own = yield* body(
            Runs,
            yield* api.request(actors.member, "GET", `${prefix}/apps/${app.id}/runs?name=Digest`),
          );
          yield* evidence.json("member-own-runs.json", own);
          expect(
            own.runs.length,
            "a member reads the digest runs the app marked as theirs",
          ).toBeGreaterThan(0);
          expect(
            own.runs.every((run) => run.forUser === memberId && userOfRun(run) === memberId),
            "and only theirs: a colleague's digest run stays invisible",
          ).toBe(true);
          expect(own.runs.map((run) => run.status)).toContain("failed");
          const managerSees = yield* digestRuns;
          expect(
            new Set(managerSees.runs.map(userOfRun)),
            "a manager still reads both members' runs",
          ).toEqual(new Set([ownerId, memberId]));
          const memberByMark = yield* body(
            Runs,
            yield* api.request(
              actors.member,
              "GET",
              `${prefix}/apps/${app.id}/runs?name=Digest&forUser=${encodeURIComponent(memberId)}`,
            ),
          );
          expect(memberByMark.runs.map((run) => run.run).sort()).toEqual(
            own.runs.map((run) => run.run).sort(),
          );
          const memberAsksForColleague = yield* body(
            Runs,
            yield* api.request(
              actors.member,
              "GET",
              `${prefix}/apps/${app.id}/runs?name=Digest&forUser=${encodeURIComponent(ownerId)}`,
            ),
          );
          expect(memberAsksForColleague.runs, "asking by a colleague's id finds nothing").toEqual(
            [],
          );
          const theirs = own.runs.find((run) => run.status === "failed") ?? own.runs[0];
          const colleagues = managerSees.runs.find((run) => userOfRun(run) === ownerId);
          const asMember = (method: "GET" | "POST", path: string) =>
            api.request(actors.member, method, `${prefix}/apps/${app.id}${path}`);
          const theirDetail = yield* asMember(
            "GET",
            `/runs/${encodeURIComponent(theirs?.run ?? "")}`,
          );
          yield* evidence.json("member-reads-their-run.json", theirDetail.body);
          expect(theirDetail.status, "the member reads their own run with its steps").toBe(200);
          const readDetail = yield* body(RunDetail, theirDetail);
          expect(readDetail.steps.length).toBeGreaterThan(0);
          expect(
            [readDetail.trace, ...readDetail.steps.map((step) => step.trace ?? null)],
            "but not the job's trace, which every member's run of that job shares",
          ).toEqual([null, ...readDetail.steps.map(() => null)]);
          expect(readDetail.actions, "and is offered no action on it").toEqual([]);
          const nowhere = `workflow:Digest:${randomUUID().replaceAll("-", "")}`;
          const madeUp = yield* asMember("GET", `/runs/${encodeURIComponent(nowhere)}`);
          const colleaguesAnswer = yield* asMember(
            "GET",
            `/runs/${encodeURIComponent(colleagues?.run ?? "")}`,
          );
          expect(
            [
              colleaguesAnswer.status,
              JSON.stringify(colleaguesAnswer.body).replaceAll(colleagues?.run ?? "", "<run>"),
            ],
            "a colleague's run answers the member as a run that exists nowhere",
          ).toEqual([madeUp.status, JSON.stringify(madeUp.body).replaceAll(nowhere, "<run>")]);
          const managerDetail = yield* body(
            RunDetail,
            yield* api.request(
              actors.owner,
              "GET",
              `${prefix}/apps/${app.id}/runs/${encodeURIComponent(theirs?.run ?? "")}`,
            ),
          );
          const jobTrace = managerDetail.trace ?? "";
          const traceNowhere = randomUUID().replaceAll("-", "");
          const traceAnswer = yield* asMember("GET", `/records/traces/${jobTrace}`);
          const traceMadeUp = yield* asMember("GET", `/records/traces/${traceNowhere}`);
          expect(
            [traceAnswer.status, JSON.stringify(traceAnswer.body).replaceAll(jobTrace, "<trace>")],
            "the job's trace answers the member as a trace that exists nowhere",
          ).toEqual([
            traceMadeUp.status,
            JSON.stringify(traceMadeUp.body).replaceAll(traceNowhere, "<trace>"),
          ]);
          for (const control of ["cancel", "rerun"] as const) {
            const tried = yield* asMember(
              "POST",
              `/runs/${encodeURIComponent(theirs?.run ?? "")}/${control}`,
            );
            expect(
              Math.floor(tried.status / 100),
              `the member cannot ${control} the run that is theirs: ${JSON.stringify(tried.body)}`,
            ).toBe(4);
          }
          const afterControls = yield* body(
            RunDetail,
            yield* api.request(
              actors.owner,
              "GET",
              `${prefix}/apps/${app.id}/runs/${encodeURIComponent(theirs?.run ?? "")}`,
            ),
          );
          expect(
            [afterControls.status, afterControls.generation],
            "and the run is as it was",
          ).toEqual([managerDetail.status, managerDetail.generation]);
          const elsewhere = yield* body(
            Schema.Struct({ id: Schema.String }),
            yield* api.request(actors.member, "POST", "/api/auth/organization/create", {
              name: `Digest elsewhere ${randomUUID().slice(0, 8)}`,
              slug: `digest-elsewhere-${randomUUID().slice(0, 8)}`,
              keepCurrentActiveOrganization: true,
            }),
          );
          yield* Effect.addFinalizer(() =>
            Effect.ignore(
              api.request(actors.member, "DELETE", `/api/organizations/${elsewhere.id}`),
            ),
          );
          const fromElsewhere = yield* api.request(
            actors.member,
            "GET",
            `/api/organizations/${elsewhere.id}/apps/${app.id}/runs?name=Digest`,
          );
          expect(
            fromElsewhere.status === 200
              ? (fromElsewhere.body as { readonly runs?: ReadonlyArray<unknown> }).runs
              : [],
            "through another organisation, the app's runs are no one's to read",
          ).toEqual([]);
          const listThroughTools = (who: typeof owner, step: string, query: object) =>
            who.tool(
              step,
              "call",
              {
                calls: {
                  path: "tools.executor.appRuns.list",
                  input: { path: { organization, app: app.id }, query },
                },
              },
              Schema.Unknown,
            );
          const memberTools = yield* listThroughTools(
            member,
            "The member's own Executor tools refuse them, as today",
            { name: "Digest" },
          );
          expect(
            JSON.stringify(memberTools),
            "the Executor app needs a key the member lacks",
          ).toContain("AppAccountRequired");
          for (const run of own.runs)
            expect(JSON.stringify(memberTools), "and no run reaches them that way").not.toContain(
              run.run,
            );
          const throughTools = yield* Effect.flatMap(
            Schema.decodeUnknownEffect(Called)(
              yield* listThroughTools(
                owner,
                "A manager lists the member's digest runs through Executor's tools",
                { name: "Digest", forUser: memberId },
              ),
            ),
            (called) => Schema.decodeUnknownEffect(Runs)(called.execution.value.value),
          );
          expect(
            throughTools.runs.map((run) => run.run).sort(),
            "the records tools name the member's runs as the member reads them",
          ).toEqual(own.runs.map((run) => run.run).sort());
          const path = (extra: Record<string, string>) =>
            JSON.stringify({ organization, app: app.id, ...extra });
          const failed = yield* executor(
            owner,
            "Find the failed digests",
            `return await tools.executor.appRuns.list({ path: ${path({})}, query: { name: "Digest", status: "failed" } })`,
            Runs,
          );
          const broken = failed.runs.find((run) => userOfRun(run) === memberId);
          expect(broken, "the member's failed run").toBeDefined();
          expect(failed.runs.some((run) => userOfRun(run) === ownerId)).toBe(false);
          const detail = yield* executor(
            owner,
            "Read the failed run",
            `return await tools.executor.appRuns.get({ path: ${path({ run: broken?.run ?? "" })} })`,
            RunDetail,
          );
          expect(detail.steps.find((step) => step.step === "gather")).toMatchObject({
            status: "error",
            attempts: 3,
          });
          const focused = yield* executor(
            owner,
            "Read the failing step's trace",
            `return await tools.executor.appRecords.trace({ path: ${path({ trace: detail.trace ?? "" })}, query: { span: "gather" } })`,
            Trace,
          );
          expect(focused.spans.find((span) => span.status === "error")?.attributes).toMatchObject({
            "error.type": "DigestFailed",
            "exception.message": expect.stringContaining('["body"]'),
          });
          const source = yield* executor(
            owner,
            "Read the app's source",
            `return await tools.executor.appManagement.source({ path: ${path({})} })`,
            SourceFiles,
          );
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
            owner,
            "Deploy the fix",
            `return await tools.executor.appManagement.deploy({ path: ${path({})}, body: { files: ${JSON.stringify(fixed)} } })`,
            Schema.Unknown,
          );
          yield* executor(
            owner,
            "Run the member's digest again",
            `return await tools.executor.appRuns.rerun({ path: ${path({ run: broken?.run ?? "" })} })`,
            Schema.Unknown,
          );
          const rerun = yield* until(
            Effect.flatMap(
              executor(
                owner,
                "Follow the rerun",
                `return await tools.executor.appRuns.get({ path: ${path({ run: broken?.run ?? "" })} })`,
                RunDetail,
              ),
              (run) => (run.status === "completed" ? Effect.succeed(run) : Effect.fail(run.status)),
            ),
            240,
          );
          expect(rerun.generation).toBe(2);
          yield* evidence.json("fixed-post.json", yield* postedWith("Quiet fix"));
          const others = (yield* digestRuns).runs.filter(
            (run) => run.run !== broken?.run && run.generation > 1,
          );
          expect(others, "only that member's digest ran again").toEqual([]);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    900_000,
  );
});
