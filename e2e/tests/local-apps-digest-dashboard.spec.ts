import { expect, layer } from "@effect/vitest";
import { checkSource } from "../support/check-source.ts";
import { Effect, Redacted, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Browser } from "../support/browser.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { emulatorRequest } from "../support/emulators.ts";
import { readAppDirectory } from "../support/app-source.ts";

const Deployed = Schema.Struct({
  app: Schema.Struct({ id: Schema.String, slug: Schema.String }),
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
const RunError = Schema.Struct({ tag: Schema.NullOr(Schema.String), message: Schema.String });
const Run = Schema.Struct({
  run: Schema.String,
  name: Schema.String,
  status: Schema.String,
  generation: Schema.Number,
  payload: Schema.Unknown,
});
const Runs = Schema.Struct({ runs: Schema.Array(Run) });
const RunDetail = Schema.Struct({
  ...Run.fields,
  forUser: Schema.NullOr(Schema.String),
  error: Schema.NullOr(RunError),
  steps: Schema.Array(
    Schema.Struct({
      step: Schema.String,
      status: Schema.String,
      error: Schema.NullOr(RunError),
    }),
  ),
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

const zone = "America/New_York";

layer(TestLive, { excludeTestServices: true })(
  "Local app: a failed digest in the dashboard",
  (it) => {
    it.effect(
      scenarios.localAppsDigestDashboard.title,
      (context) =>
        withCase(
          context,
          Effect.gen(function* () {
            const api = yield* Api,
              target = yield* Target,
              browser = yield* Browser,
              evidence = yield* Evidence;
            const session = yield* api.session();
            const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
            const send = (
              method: "GET" | "POST" | "PUT" | "DELETE",
              path: string,
              payload?: unknown,
            ) => session.send(method, path, payload, headers);

            const instance = `executor-digest-page-${randomUUID()}`;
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
            yield* merge("dark-mode", "Dark mode", "The dashboard follows the system theme.");
            yield* merge("quiet-fix", "Quiet fix", null);
            const channel = (yield* Effect.flatMap(
              emulatorRequest(slack, "/api/conversations.list", {}, slackToken),
              Schema.decodeUnknownEffect(Channels),
            )).channels.find((entry) => entry.name === "shipped");
            if (channel === undefined)
              return yield* Effect.die("The Slack stand-in has no #shipped");
            const posted = Effect.flatMap(
              emulatorRequest(
                slack,
                "/api/conversations.history",
                { channel: channel.id },
                slackToken,
              ),
              Schema.decodeUnknownEffect(History),
            );

            const files = (yield* readAppDirectory(
              "packages/apps-next/test-apps/friday-digest",
            )).map((file) =>
              file.path === "providers.ts"
                ? { ...file, content: standIns(github, `${slack}/api`, openai) }
                : file,
            );
            const deploy = (payload: Record<string, unknown>, deployed: typeof files) =>
              Effect.gen(function* () {
                const response = yield* send("POST", "/v1/apps/deploy", {
                  owner: "local",
                  files: deployed,
                  ...payload,
                });
                expect(response.status, JSON.stringify(response.body)).toBe(200);
                return (yield* body(Deployed, response)).app;
              });
            const app = yield* deploy({ name: "Friday digest" }, files);
            yield* Effect.addFinalizer(() =>
              send("DELETE", `/v1/apps/${app.id}`).pipe(Effect.orDie),
            );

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
            yield* set("DEFAULT_TIME_ZONE", zone);
            const postAhead = (seconds: number) =>
              set("POST_AT", wallClock(Math.ceil(Date.now() / 1000) * 1000 + seconds * 1000, zone));
            const records = <A>(label: string, path: string, schema: Schema.Codec<A>) =>
              Effect.gen(function* () {
                const value = yield* body(schema, yield* send("GET", `/api/apps/${app.id}${path}`));
                yield* evidence.json(`${label}.json`, value);
                return value;
              });

            yield* postAhead(30);
            const started = yield* send("POST", `/api/apps/${app.id}/jobs/friday-digest/run`);
            expect(started.status, JSON.stringify(started.body)).toBe(200);
            const broken = yield* until(
              Effect.flatMap(records("digest-runs", "/runs?name=Digest", Runs), (page) => {
                const run = page.runs.find((entry) => entry.status === "failed");
                return run === undefined ? Effect.fail("not failed yet") : Effect.succeed(run);
              }),
            );
            const detail = yield* records(
              "failed-run",
              `/runs/${encodeURIComponent(broken.run)}`,
              RunDetail,
            );
            const failedStep = detail.steps.find((step) => step.status === "error");
            expect(failedStep?.step, "the step that failed").toBe("gather");
            expect(detail.forUser, "the run says whose digest it is").toBe("local");
            const reason = detail.error?.message ?? failedStep?.error?.message ?? "";
            expect(reason, "the records name a reason").not.toBe("");

            const pairing = yield* send("POST", "/auth/pair");
            const pairUrl = (pairing.body as { readonly url: string }).url;
            yield* browser.use("The person opens the dashboard", (page) => page.goto(pairUrl));
            yield* browser.use("The dashboard is open", (page) =>
              page.getByRole("heading", { name: /^Apps/u }).waitFor(),
            );
            yield* browser.use("The person opens the digest's runs", (page) =>
              page.goto(`/apps/${app.id}?view=runs`),
            );
            yield* browser.use("They open the failed digest", (page) =>
              page
                .getByRole("button", { name: "View Digest run: Failed", exact: true })
                .first()
                .click(),
            );
            const shown = yield* browser.use("The page says why it failed", (page) =>
              page
                .getByRole("region", { name: "Run details" })
                .getByText("Failure reason:", { exact: false })
                .first()
                .waitFor()
                .then(() => page.getByRole("region", { name: "Run details" }).innerText()),
            );
            yield* browser.checkpoint("the failed digest's details");
            yield* evidence.json("what-the-page-shows.json", { shown, reason });
            expect(
              shown.replaceAll(/\s+/gu, " "),
              "the page shows the reason the records hold",
            ).toContain(reason.replaceAll(/\s+/gu, " "));
            expect(shown, "the page names the failed step").toContain("gather");
            expect(shown, "the details say whose digest it is").toContain("For: You");
            const forYou = yield* browser.use("The failed digest's row says it is yours", (page) =>
              page
                .getByRole("button", { name: "View Digest run: Failed", exact: true })
                .filter({ hasText: "For You" })
                .count(),
            );
            expect(forYou, "the failed run's row reads For You").toBeGreaterThan(0);

            const fixed = files.map((file) =>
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
            yield* deploy({ app: app.id }, fixed);
            yield* postAhead(30);

            yield* browser.use("The person reloads the digest's runs", (page) => page.reload());
            yield* browser.use("The person opens the failed digest again", (page) =>
              page
                .getByRole("button", { name: "View Digest run: Failed", exact: true })
                .first()
                .click(),
            );
            yield* browser.use("They run it again from the page", (page) =>
              page
                .getByRole("region", { name: "Run details" })
                .getByRole("button", { name: "Run again", exact: true })
                .click(),
            );
            const rerun = yield* until(
              Effect.flatMap(
                records("rerun", `/runs/${encodeURIComponent(broken.run)}`, RunDetail),
                (run) =>
                  run.generation === 2 && run.status === "completed"
                    ? Effect.succeed(run)
                    : Effect.fail(run.status),
              ),
            );
            expect(rerun.generation).toBe(2);
            const message = yield* until(
              Effect.flatMap(posted, (history) => {
                const found = history.messages.find((entry) => entry.text.includes("Quiet fix"));
                return found === undefined ? Effect.fail("not posted yet") : Effect.succeed(found);
              }),
            );
            yield* evidence.json("posted.json", message);
            yield* browser.use("The page shows the digest completed", (page) =>
              page
                .reload()
                .then(() =>
                  page
                    .getByRole("button", { name: "View Digest run: Complete", exact: true })
                    .first()
                    .waitFor(),
                ),
            );
            yield* browser.checkpoint("the digest after running it again");
          }),
        ),
      600_000,
    );
  },
);
