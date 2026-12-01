import { expect, layer } from "@effect/vitest";
import { checkSource } from "../support/check-source.ts";
import { Effect, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body, type Session } from "../support/api.ts";
import { Browser } from "../support/browser.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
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
const Started = Schema.Struct({ connection: Schema.String });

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

layer(HostedLive, { excludeTestServices: true })(
  "Self-host app: a failed digest in the dashboard",
  (it) => {
    it.effect(
      scenarios.selfHostAppsDigestDashboard.title,
      (context) =>
        withHostedCase(
          context,
          Effect.gen(function* () {
            const evidence = yield* Evidence,
              browser = yield* Browser;
            const {
              api,
              actors,
              prefix,
              deploy,
              startConnection,
              setSetting,
              setAudience,
              userOf,
            } = yield* selfHostAppsHostSetup;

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
            yield* merge("bo", "quiet-fix", "Quiet fix", null);
            const channel = (yield* Effect.flatMap(
              emulatorRequest(slack, "/api/conversations.list", {}, slackToken),
              Schema.decodeUnknownEffect(Channels),
            )).channels.find((entry) => entry.name === "shipped");
            if (channel === undefined)
              return yield* Effect.die("The Slack stand-in has no #shipped");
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

            const files = (yield* readAppDirectory(
              "packages/apps-next/test-apps/friday-digest",
            )).map((file) =>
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

            const link = (actor: Session, name: string, method: string, token: string) =>
              Effect.gen(function* () {
                const { connection } = yield* Schema.decodeUnknownEffect(Started)(
                  yield* startConnection(actor, app.id, name),
                );
                const linked = yield* api.request(
                  actor,
                  "POST",
                  `${prefix}/connections/${connection}/submit`,
                  { method, label: name, fields: { token } },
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
            yield* set("DEFAULT_TIME_ZONE", zone);
            const postAhead = (seconds: number) =>
              set("POST_AT", wallClock(Math.ceil(Date.now() / 1000) * 1000 + seconds * 1000, zone));
            const records = <A>(label: string, path: string, schema: Schema.Codec<A>) =>
              Effect.gen(function* () {
                const value = yield* body(
                  schema,
                  yield* api.request(actors.owner, "GET", `${prefix}/apps/${app.id}${path}`),
                );
                yield* evidence.json(`${label}.json`, value);
                return value;
              });
            const memberId = (yield* userOf(actors.member)).id;
            const ofMember = (run: typeof Run.Type) =>
              (run.payload as { readonly userId?: string } | null)?.userId === memberId;

            yield* postAhead(30);
            const started = yield* api.request(
              actors.owner,
              "POST",
              `${prefix}/apps/${app.id}/jobs/friday-digest/run`,
            );
            expect(started.status, JSON.stringify(started.body)).toBe(200);
            const broken = yield* until(
              Effect.flatMap(records("digest-runs", "/runs?name=Digest", Runs), (page) => {
                const run = page.runs.find((entry) => entry.status === "failed" && ofMember(entry));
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
            expect(detail.forUser, "the run says whose digest it is").toBe(memberId);
            const reason = detail.error?.message ?? failedStep?.error?.message ?? "";
            expect(reason, "the records name a reason").not.toBe("");

            const appRuns = `/org/${actors.organization.slug}/apps/${app.id}?view=runs`;
            yield* browser.login(actors.owner);
            yield* browser.use("The manager opens the digest's runs", (page) => page.goto(appRuns));
            yield* browser.use("They open the member's failed digest", (page) =>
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
            yield* browser.checkpoint("the member's failed digest");
            yield* evidence.json("what-the-page-shows.json", { shown, reason });
            expect(
              shown.replaceAll(/\s+/gu, " "),
              "the page shows the reason the records hold",
            ).toContain(reason.replaceAll(/\s+/gu, " "));
            expect(shown, "the page names the failed step").toContain("gather");
            const nameOf = (actor: Session) =>
              Effect.map(userOf(actor), (user) => user.name || user.email);
            const memberName = yield* nameOf(actors.member);
            const ownerName = yield* nameOf(actors.owner);
            expect(shown, "the details say whose digest it is").toContain(`For: ${memberName}`);
            const rowsFor = (name: string) =>
              browser.use(`The rows for ${name}`, (page) =>
                page
                  .getByRole("button", { name: /^View Digest run:/u })
                  .filter({ hasText: `For ${name}` })
                  .count(),
              );
            expect(
              yield* rowsFor(memberName),
              "the member's digest is shown as theirs",
            ).toBeGreaterThan(0);
            expect(
              yield* rowsFor(ownerName),
              "the manager's own digest is shown as theirs",
            ).toBeGreaterThan(0);
            yield* browser.use("The manager keeps only the member's runs", (page) =>
              page.getByRole("combobox", { name: "For", exact: true }).selectOption(memberId),
            );
            const kept = yield* until(
              Effect.flatMap(
                Effect.all({ owner: rowsFor(ownerName), member: rowsFor(memberName) }),
                (counts) =>
                  counts.owner === 0 && counts.member > 0
                    ? Effect.succeed(counts)
                    : Effect.fail("the filtered list has not settled"),
              ),
              30,
            );
            expect(kept.owner, "the manager's own runs are hidden").toBe(0);
            expect(kept.member, "the member's runs stay").toBeGreaterThan(0);
            yield* browser.checkpoint("the manager's runs for the member");
            yield* browser.use("The manager shows everyone's runs again", (page) =>
              page.getByRole("combobox", { name: "For", exact: true }).selectOption(""),
            );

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
            const redeployed = yield* api.request(
              actors.owner,
              "POST",
              `${prefix}/apps/${app.id}/deploy`,
              { files: fixed },
            );
            expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);
            yield* postAhead(30);

            yield* browser.use("The manager reloads the digest's runs", (page) => page.reload());
            yield* browser.use("The manager opens the failed digest again", (page) =>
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
            yield* evidence.json("posted.json", yield* postedWith("Quiet fix"));
            const others = (yield* records("after", "/runs?name=Digest", Runs)).runs.filter(
              (run) => run.run !== broken.run && run.generation > 1,
            );
            expect(others, "only the member's digest ran again").toEqual([]);
            yield* browser.checkpoint("the digest after running it again");
            yield* browser.login(actors.member);
            yield* browser.use("The member opens the digest's runs", (page) => page.goto(appRuns));
            yield* browser.use("Their runs list has loaded", (page) =>
              page
                .getByRole("region", { name: "App runs" })
                .getByRole("button", { name: /^View Digest run:/u })
                .or(page.getByText("No runs yet", { exact: true }))
                .first()
                .waitFor(),
            );
            const emptyView = yield* browser.use(
              "A member sees the runs that are for them, read-only, though the app started them",
              (page) =>
                page
                  .getByRole("region", { name: "App runs" })
                  .getByText("No runs yet", { exact: true })
                  .count(),
            );
            const seen = {
              emptyView,
              forThemselves: yield* rowsFor(memberName),
              forTheOwner: yield* rowsFor(ownerName),
            };
            yield* evidence.json("what-the-member-sees.json", seen);
            expect(seen.emptyView, "a member's runs view lists their digest").toBe(0);
            expect(
              seen.forThemselves,
              "a member sees a run that is for them when the app started it",
            ).toBeGreaterThan(0);
            expect(seen.forTheOwner, "a member does not see another member's digest").toBe(0);
            const theirs = yield* browser.use("The member opens their own digest", (page) =>
              page
                .getByRole("button", { name: /^View Digest run:/u })
                .filter({ hasText: `For ${memberName}` })
                .first()
                .click()
                .then(() =>
                  page
                    .getByRole("region", { name: "Run details" })
                    .getByText("For:", { exact: false })
                    .first()
                    .waitFor(),
                )
                .then(() => page.getByRole("region", { name: "Run details" }).innerText()),
            );
            const rerunFor = yield* browser.use("Whether the member can run it again", (page) =>
              page
                .getByRole("region", { name: "Run details" })
                .getByRole("button", { name: "Run again", exact: true })
                .count(),
            );
            yield* evidence.json("what-the-member-reads.json", { theirs, rerunFor });
            expect(theirs, "the member reads whose digest it is").toContain(`For: ${memberName}`);
            expect(rerunFor, "the member reads their run but cannot run it again").toBe(0);
            yield* browser.checkpoint("the member's own runs view");
          }).pipe(Effect.provide(McpClient.layer)),
        ),
      600_000,
    );
  },
);
