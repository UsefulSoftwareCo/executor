import { expect } from "@effect/vitest";
import { Effect, Redacted, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { Api, body } from "./api.ts";
import { readAppDirectory } from "./app-source.ts";
import { emulatorRequest } from "./emulators.ts";
import { Evidence } from "./evidence.ts";
import { Target } from "./platform.ts";
import { selfHostAppsHostSetup } from "./self-host-apps.ts";

export const theAppsCronLine = '  cron: Cron.parseUnsafe("0 0 6 * * 5", "UTC"),';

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
  kind: Schema.String,
  name: Schema.String,
  status: Schema.String,
  payload: Schema.Unknown,
  caller: Schema.optional(Schema.NullOr(Schema.String)),
  forUser: Schema.optional(Schema.NullOr(Schema.String)),
});
const Runs = Schema.Struct({ runs: Schema.Array(Run) });
const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String }) });
const Connection = Schema.Struct({ id: Schema.String });
const HostedConnection = Schema.Struct({ connection: Schema.String });

const standIns = (github: string, slack: string, model: string) => `import { Provider } from "apps"
import { GitHub as GitHubCom } from "apps/providers/github"
import { OpenAI as OpenAiCom } from "apps/providers/openai"
import { Slack as SlackCom } from "apps/providers/slack"

export const GitHub = Provider.make({
  name: GitHubCom.description.name,
  auth: GitHubCom.description.auth,
  hosts: [${JSON.stringify(new URL(github).host)}],
  profile: { url: ${JSON.stringify(`${github}/user`)}, map: { externalId: "id", username: "login" } }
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
  profile: { url: ${JSON.stringify(`${model}/v1/models`)}, map: {} }
})
`;

const until = <A, E, R>(check: Effect.Effect<A, E, R>, seconds: number) =>
  check.pipe(
    Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: Math.ceil(seconds / 2) }),
  );

const utcClock = (at: number) => new Date(at).toISOString().slice(11, 19);

export const onTheMinute = (at: number) => {
  const when = new Date(at);
  return `  cron: Cron.parseUnsafe("0 ${when.getUTCMinutes()} ${when.getUTCHours()} * * *", "UTC"),`;
};

const digestFiles = (github: string, slack: string, openai: string, occurrence: number) =>
  Effect.gen(function* () {
    const files = yield* readAppDirectory("packages/apps-next/test-apps/friday-digest");
    const job = files.find((file) => file.path === "job.ts");
    if (job === undefined) return yield* Effect.die("The digest app has no job.ts");
    const cronLines = job.content.split("\n").filter((line) => line.includes("cron:"));
    expect(cronLines, "the app declares one schedule").toHaveLength(1);
    expect(cronLines[0], "the line the scenario replaces is the app's real schedule").toBe(
      theAppsCronLine,
    );
    const rewritten = job.content.replace(theAppsCronLine, onTheMinute(occurrence));
    expect(
      rewritten.split("\n").filter((line, index) => line !== job.content.split("\n")[index]),
      "exactly the one cron line is changed",
    ).toEqual([onTheMinute(occurrence)]);
    return files.map((file) =>
      file.path === "providers.ts"
        ? { ...file, content: standIns(github, `${slack}/api`, openai) }
        : file.path === "job.ts"
          ? { ...file, content: rewritten }
          : file,
    );
  });

const services = (logins: ReadonlyArray<"asha" | "bo">) =>
  Effect.gen(function* () {
    const instance = `executor-digest-schedule-${randomUUID()}`;
    const create = (service: string) =>
      Effect.flatMap(
        emulatorRequest(`https://${service}.emulators.dev`, "/_emulate/instances", { instance }),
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
      users: logins.map((login) => ({ login, name: login })),
      repos: [{ owner: "asha", name: "web" }],
    });
    const tokens: Record<string, string> = {};
    for (const login of logins) {
      tokens[login] = (yield* Effect.flatMap(
        emulatorRequest(github, "/_emulate/credentials", { type: "api-key", login }),
        Schema.decodeUnknownEffect(Issued),
      )).credential.token;
    }
    const shipped: Record<string, string> = { asha: "Faster search", bo: "Dark mode" };
    for (const login of logins) {
      const opened = yield* Effect.flatMap(
        emulatorRequest(
          github,
          "/repos/asha/web/pulls",
          { title: shipped[login], head: `branch-${login}`, base: "main", body: "Shipped." },
          tokens[login],
        ),
        Schema.decodeUnknownEffect(Pull),
      );
      yield* emulatorRequest(
        github,
        `/repos/asha/web/pulls/${opened.number}/merge`,
        {},
        tokens["asha"],
        "PUT",
      );
    }
    const slackToken = `xoxb-digest-${randomUUID()}`;
    yield* emulatorRequest(slack, "/_emulate/seed", {
      users: [{ name: "digest", real_name: "Digest" }],
      channels: [{ name: "shipped" }],
      tokens: [{ token: slackToken, type: "bot", user: "digest" }],
    });
    const channel = (yield* Effect.flatMap(
      emulatorRequest(slack, "/api/conversations.list", {}, slackToken),
      Schema.decodeUnknownEffect(Channels),
    )).channels.find((entry) => entry.name === "shipped");
    if (channel === undefined) return yield* Effect.die("The Slack stand-in has no #shipped");
    const posts = Effect.map(
      Effect.flatMap(
        emulatorRequest(slack, "/api/conversations.history", { channel: channel.id }, slackToken),
        Schema.decodeUnknownEffect(History),
      ),
      (history) => history.messages.map((message) => message.text),
    );
    return { github, slack, openai, modelKey, tokens, slackToken, posts, shipped };
  });

const occurrenceAhead = () => Math.ceil((Date.now() + 150_000) / 60_000) * 60_000;

const checkTheSchedule = (
  read: (path: string) => Effect.Effect<typeof Runs.Type, unknown>,
  occurrence: number,
  members: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const evidence = yield* Evidence;
    const scheduled = yield* read("/runs?kind=scheduled&name=friday-digest");
    const digests = yield* read("/runs?name=Digest");
    yield* evidence.json("runs-the-schedule-started.json", { occurrence, scheduled, digests });
    const slot = new Date(occurrence).toISOString();
    expect(
      scheduled.runs.map((run) => [run.kind, run.caller ?? null]),
      "the job ran once, at its scheduled time, started by no one",
    ).toEqual([["scheduled", null]]);
    expect(JSON.stringify(scheduled.runs[0])).toContain(slot.slice(0, 16));
    expect(
      digests.runs
        .map((run) => [
          run.caller ?? null,
          run.forUser ?? null,
          (run.payload as { slot?: string }).slot,
        ])
        .sort(),
      "one digest for each linked member, for the scheduled slot, started by no one",
    ).toEqual(members.map((member) => [null, member, slot]).sort());
  });

export const hostedDigestOnSchedule = Effect.gen(function* () {
  const { api, actors, prefix, deploy, startConnection, setSetting, setAudience, userOf } =
    yield* selfHostAppsHostSetup;
  const evidence = yield* Evidence;
  const service = yield* services(["asha", "bo"]);
  const occurrence = occurrenceAhead();
  const files = yield* digestFiles(service.github, service.slack, service.openai, occurrence);
  const app = yield* deploy(
    actors.owner,
    `Friday digest on schedule ${randomUUID().slice(0, 8)}`,
    files,
  );
  yield* setAudience(app.id, { kind: "everyone" });
  const link = (actor: typeof actors.owner, name: string, method: string, token: string) =>
    Effect.gen(function* () {
      const started = yield* startConnection(actor, app.id, name);
      const connection = (yield* Schema.decodeUnknownEffect(HostedConnection)(started)).connection;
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
  yield* link(actors.owner, "github", "token", service.tokens["asha"]!);
  yield* link(actors.member, "github", "token", service.tokens["bo"]!);
  yield* link(actors.owner, "slack", "token", service.slackToken);
  yield* link(actors.owner, "openai", "apiKey", service.modelKey);
  const set = (name: string, value: string) => setSetting(actors.owner, app.id, name, value);
  yield* set("GITHUB_API_URL", service.github);
  yield* set("SLACK_API_URL", `${service.slack}/api`);
  yield* set("OPENAI_API_URL", `${service.openai}/v1`);
  yield* set("SLACK_CHANNEL", "shipped");
  yield* set("DEFAULT_TIME_ZONE", "UTC");
  yield* set("POST_AT", utcClock(occurrence + 60_000));
  const ownerId = (yield* userOf(actors.owner)).id;
  const memberId = (yield* userOf(actors.member)).id;
  expect(Date.now(), "everything is set before the occurrence").toBeLessThan(occurrence);
  const posted = yield* until(
    Effect.flatMap(service.posts, (texts) =>
      ["Faster search", "Dark mode"].every((title) => texts.some((text) => text.includes(title)))
        ? Effect.succeed(texts)
        : Effect.fail("not every member's digest is posted yet" as const),
    ),
    360,
  );
  yield* evidence.json("posted-on-schedule.json", { occurrence, posted });
  expect(
    posted.filter((text) => text.includes("Faster search") || text.includes("Dark mode")),
    "one post for each linked member",
  ).toHaveLength(2);
  yield* checkTheSchedule(
    (path) =>
      Effect.flatMap(
        api.request(actors.owner, "GET", `${prefix}/apps/${app.id}${path}`),
        (response) => body(Runs, response),
      ),
    occurrence,
    [ownerId, memberId],
  );
});

export const localDigestOnSchedule = Effect.gen(function* () {
  const api = yield* Api,
    target = yield* Target,
    evidence = yield* Evidence;
  const session = yield* api.session();
  const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
  const send = (method: "GET" | "POST" | "PUT" | "DELETE", path: string, payload?: unknown) =>
    session.send(method, path, payload, headers);
  const service = yield* services(["asha"]);
  const occurrence = occurrenceAhead();
  const files = yield* digestFiles(service.github, service.slack, service.openai, occurrence);
  const deployed = yield* send("POST", "/v1/apps/deploy", {
    owner: "local",
    files,
    name: "Friday digest on schedule",
  });
  expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
  const app = (yield* body(Deployed, deployed)).app;
  yield* Effect.addFinalizer(() => send("DELETE", `/v1/apps/${app.id}`).pipe(Effect.orDie));
  const link = (requirement: string, scope: "user" | "app", method: string, token: string) =>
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
  yield* link("github", "user", "token", service.tokens["asha"]!);
  yield* link("slack", "app", "token", service.slackToken);
  yield* link("openai", "app", "apiKey", service.modelKey);
  const set = (name: string, value: string) =>
    Effect.gen(function* () {
      const response = yield* send(
        "PUT",
        `/dashboard/api/apps-host/apps/${app.id}/settings/${name}`,
        {
          value,
        },
      );
      expect(response.status, `${name}: ${JSON.stringify(response.body)}`).toBe(200);
    });
  yield* set("GITHUB_API_URL", service.github);
  yield* set("SLACK_API_URL", `${service.slack}/api`);
  yield* set("OPENAI_API_URL", `${service.openai}/v1`);
  yield* set("SLACK_CHANNEL", "shipped");
  yield* set("DEFAULT_TIME_ZONE", "UTC");
  yield* set("POST_AT", utcClock(occurrence + 60_000));
  expect(Date.now(), "everything is set before the occurrence").toBeLessThan(occurrence);
  const posted = yield* until(
    Effect.flatMap(service.posts, (texts) =>
      texts.some((text) => text.includes("Faster search"))
        ? Effect.succeed(texts)
        : Effect.fail("the digest is not posted yet" as const),
    ),
    360,
  );
  yield* evidence.json("posted-on-schedule.json", { occurrence, posted });
  expect(
    posted.filter((text) => text.includes("Faster search")),
    "one post for the member",
  ).toHaveLength(1);
  yield* checkTheSchedule(
    (path) =>
      Effect.flatMap(send("GET", `/api/apps/${app.id}${path}`), (response) => body(Runs, response)),
    occurrence,
    ["local"],
  );
});
