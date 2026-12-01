import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body, type Session } from "../support/api.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { googleEmulator, type GoogleEmulator } from "../support/google-emulator.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { freeSeat } from "../support/seats.ts";

const holdSeconds = 12;

const watcherApp = (emulator: GoogleEmulator, topic: string | null) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "departure-cleanup",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Accounts, Provider } from "apps"
import { Gmail as RealGmail } from "apps/providers/google"
import { Cron, Effect, Layer, Schema } from "effect"
import { ClusterCron } from "effect/cluster"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { HttpClientRequest, HttpClientResponse } from "effect/http"
import { SqlClient } from "effect/sql"

const { discover: _discover, ...realOAuth } = RealGmail.description.auth["oauth"]!
const Mailbox = Provider.make({
  name: "Gmail",
  auth: { oauth: {
    ...realOAuth,
    issuer: ${JSON.stringify(emulator.base)},
    authorizationUrl: ${JSON.stringify(`${emulator.base}/o/oauth2/v2/auth`)},
    tokenUrl: ${JSON.stringify(`${emulator.base}/oauth2/token`)},
    revocationUrl: ${JSON.stringify(`${emulator.base}/oauth2/revoke`)},
    tokenEndpointAuthMethod: "client_secret_post"
  } },
  hosts: [${JSON.stringify(emulator.host)}]
})
export const accounts = Accounts.declare({ user: { mailbox: Mailbox } })

const gmail = ${JSON.stringify(emulator.gmailApi)}
const topic = ${JSON.stringify(topic)}

const table = Effect.flatMap(SqlClient.SqlClient, (sql) => sql\`CREATE TABLE IF NOT EXISTS log (kind TEXT, who TEXT, outcome TEXT, at INTEGER)\`)
const write = (kind: string, who: string, outcome: string) =>
  Effect.gen(function*() {
    yield* table
    const sql = yield* SqlClient.SqlClient
    yield* sql\`INSERT INTO log VALUES (\${kind}, \${who}, \${outcome}, \${Date.now()})\`
  })
const outcomeOf = (effect: Effect.Effect<unknown, unknown>) =>
  effect.pipe(
    Effect.as("works"),
    Effect.catch((error: any) => Effect.succeed("error:" + String(error._tag ?? error.reason ?? "failed")))
  )
const post = (account: Accounts.Account, path: string, payload?: unknown) =>
  account.http.execute(
    payload === undefined
      ? HttpClientRequest.post(gmail + path)
      : HttpClientRequest.post(gmail + path).pipe(HttpClientRequest.bodyJsonUnsafe(payload))
  ).pipe(Effect.flatMap(HttpClientResponse.filterStatusOk))

export const hooks = Accounts.hooks(accounts, {
  onLink: ({ account }) =>
    Effect.gen(function*() {
      const watched = topic === null ? "none" : yield* outcomeOf(post(account, "/watch", { topicName: topic, labelIds: ["INBOX"] }))
      yield* write("link", account.userId ?? "", watched)
    }),
  onUnlink: ({ account }) =>
    Effect.gen(function*() {
      const token = yield* outcomeOf(account.credential)
      const stopped = topic === null ? "none" : yield* outcomeOf(post(account, "/stop"))
      yield* write("unlink", account.userId ?? "", token + " " + stopped)
      yield* Effect.sleep("${holdSeconds} seconds")
      yield* write("unlink-done", account.userId ?? "", "")
    })
})

const latestMember = Effect.gen(function*() {
  yield* table
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql<{ who: string }>\`SELECT who FROM log WHERE kind = 'link' ORDER BY at DESC LIMIT 1\`
  return rows[0]?.who
})
const credentialOf = (userId: string) => outcomeOf(Effect.flatMap(accounts.user.mailbox.of(userId), (account) => account.credential))

const Tick = ClusterCron.make({
  name: "tick",
  cron: Cron.parseUnsafe("* * * * * *", "UTC"),
  execute: Effect.gen(function*() {
    const who = yield* latestMember
    if (who !== undefined) yield* write("job", who, yield* credentialOf(who))
  }).pipe(Effect.orDie)
})

const Row = Schema.Struct({ kind: Schema.String, who: Schema.String, outcome: Schema.String, at: Schema.Number })
const LogTool = Tool.make("log", { success: Schema.Array(Row) }).annotate(Tool.Readonly, true)
const OfTool = Tool.make("of", { parameters: Schema.Struct({ userId: Schema.String }), success: Schema.String }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(LogTool, OfTool)
const ToolsLive = Tools.toLayer(Effect.succeed({
  log: () =>
    Effect.gen(function*() {
      yield* table
      const sql = yield* SqlClient.SqlClient
      return (yield* sql\`SELECT kind, who, outcome, at FROM log ORDER BY at\`) as any
    }).pipe(Effect.orDie),
  of: ({ userId }) => credentialOf(userId)
}))

const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "departure-cleanup",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)

export const app = Layer.mergeAll(Mcp, Tick)
`,
  },
];

const Row = Schema.Struct({
  kind: Schema.String,
  who: Schema.String,
  outcome: Schema.String,
  at: Schema.Number,
});
const Called = <A>(schema: Schema.Codec<A>) =>
  Schema.Struct({ execution: Schema.Struct({ value: Schema.Struct({ value: schema }) }) });
const Inventory = Schema.Struct({ accountSetup: Schema.Struct({ redirectUri: Schema.String }) });
const Created = Schema.Struct({ id: Schema.String });
const Started = Schema.Struct({ authorizationUrl: Schema.String });
const HookFailures = Schema.Struct({
  hookFailures: Schema.Array(
    Schema.Struct({
      hook: Schema.String,
      userId: Schema.NullOr(Schema.String),
      error: Schema.NullOr(Schema.String),
    }),
  ),
});

const until = <A, E, R>(read: Effect.Effect<A, E, R>, ready: (value: A) => boolean, what: string) =>
  read.pipe(
    Effect.filterOrFail(ready, () => new Error(`not yet: ${what}`)),
    Effect.retry({ schedule: Schedule.spaced("1 second"), times: 180 }),
  );

const departure = (late: boolean) =>
  Effect.gen(function* () {
    const { api, actors, prefix, deploy, setAudience, userOf, agent, startConnection } =
      yield* selfHostAppsHostSetup;
    const member = yield* userOf(actors.member);
    const inventory = yield* body(
      Inventory,
      yield* api.request(actors.owner, "GET", `${prefix}/inventory`),
    );
    const emulator = yield* googleEmulator({
      name: `departure-${randomUUID().slice(0, 8)}`,
      redirectUri: inventory.accountSetup.redirectUri,
    });
    const email = `member-${randomUUID().slice(0, 8)}@example.com`;
    yield* emulator.addUser({ email, name: "Departing member" });
    const client = yield* body(
      Schema.Struct({ client: Created }),
      yield* api.request(actors.owner, "POST", `${prefix}/oauth-clients`, {
        issuer: emulator.base,
        clientId: emulator.client.clientId,
        clientSecret: Redacted.value(emulator.client.clientSecret),
      }),
    );
    const topic = `projects/departure/topics/watch-${randomUUID().slice(0, 8)}`;
    const watcher = yield* deploy(
      actors.owner,
      `Departure watcher ${randomUUID().slice(0, 8)}`,
      watcherApp(emulator, topic),
    );
    const other = yield* deploy(
      actors.owner,
      `Departure other ${randomUUID().slice(0, 8)}`,
      watcherApp(emulator, null),
    );
    for (const app of [watcher, other]) yield* setAudience(app.id, { kind: "everyone" });
    const linkByOAuth = (actor: Session, app: string) =>
      Effect.gen(function* () {
        const { connection } = yield* startConnection(actor, app, "mailbox");
        const started = yield* body(
          Started,
          yield* api.request(actor, "POST", `${prefix}/connections/${connection}/oauth/start`, {
            method: "oauth",
            client: { id: client.client.id },
          }),
        );
        const completed = yield* api.request(
          actor,
          "POST",
          `${prefix}/connections/${connection}/oauth/complete`,
          { callbackUrl: yield* emulator.consent(started.authorizationUrl, email) },
        );
        expect(completed.status, JSON.stringify(completed.body)).toBe(200);
      });
    yield* linkByOAuth(actors.member, watcher.id);
    yield* linkByOAuth(actors.member, other.id);

    const asOwner = yield* agent(actors.owner, "owner");
    const call = <A>(
      step: string,
      slug: string,
      tool: string,
      schema: Schema.Codec<A>,
      input = {},
    ) =>
      Effect.map(
        asOwner.tool(
          step,
          "call",
          { calls: { path: `tools[${JSON.stringify(slug)}].${tool}`, input } },
          Called(schema),
        ),
        (called) => called.execution.value.value,
      );
    const log = (step: string) => call(step, watcher.slug, "log", Schema.Array(Row));

    const linked = yield* until(
      log("The member's link hook registered the watch"),
      (rows) => rows.some((row) => row.kind === "link" && row.who === member.id),
      "the link hook",
    );
    expect(linked.find((row) => row.kind === "link")?.outcome).toBe("works");
    expect(yield* emulator.watching(email), "the link hook registered a watch").toBe(topic);

    const seat = yield* freeSeat;
    yield* Effect.addFinalizer(() => seat.rejoin.pipe(Effect.orDie));

    const inFlight = yield* until(
      log("The departed member's unlink hook has run its provider call"),
      (rows) => rows.some((row) => row.kind === "unlink" && row.who === member.id),
      "the unlink hook",
    );
    const unlinkSeen = Date.now();
    const unlinkRow = inFlight.find((row) => row.kind === "unlink")!;

    if (late) {
      expect(
        unlinkRow.outcome,
        "after the window, the departed member's unlink hook is refused their credential and its provider call",
      ).toBe("error:NotLinked error:NotLinked");
      expect(
        yield* emulator.watching(email),
        "the watch the hook could not remove is still registered",
      ).toBe(topic);
      const read = yield* until(
        Effect.flatMap(
          api.request(actors.owner, "GET", `/dashboard/api/apps-host/apps/${watcher.id}/accounts`),
          (response) => body(HookFailures, response),
        ),
        (page) => page.hookFailures.some((failure) => failure.hook === "unlink"),
        "the record of the withheld credential",
      );
      expect(
        read.hookFailures.find((failure) => failure.hook === "unlink")?.error,
        "the record says the provider-side cleanup may not have happened",
      ).toContain(
        "anything the app registered at the provider with that account may still be there",
      );
      return;
    }

    expect(
      unlinkRow.outcome,
      "the departed member's unlink hook got their credential and its provider call succeeded",
    ).toBe("works works");
    const toolNow = yield* call(
      "A tool asks for the departed member's credential while their unlink hook runs",
      watcher.slug,
      "of",
      Schema.String,
      { userId: member.id },
    );
    const otherApp = yield* call(
      "A second app asks for the departed member's credential while the first's unlink hook runs",
      other.slug,
      "of",
      Schema.String,
      { userId: member.id },
    );
    const jobs = yield* until(
      log("The job asked for the departed member's credential after the unlink hook began"),
      (rows) => rows.some((row) => row.kind === "job" && row.at > unlinkRow.at),
      "a job run during the unlink hook",
    );
    expect(
      Date.now() - unlinkSeen,
      "the three requests were made while the unlink hook was still in flight",
    ).toBeLessThan((holdSeconds - 2) * 1000);
    expect(toolNow, "a tool call is refused the departed member's credential").toBe(
      "error:NotLinked",
    );
    expect(otherApp, "a second app is refused the departed member's credential").toBe(
      "error:NotLinked",
    );
    expect(
      jobs.filter((row) => row.kind === "job" && row.at > unlinkRow.at).map((row) => row.outcome),
      "every job run after the departure is refused the departed member's credential",
    ).toEqual(
      jobs
        .filter((row) => row.kind === "job" && row.at > unlinkRow.at)
        .map(() => "error:NotLinked"),
    );
    yield* until(
      emulator.watching(email),
      (watched) => watched === undefined,
      "the watch removed at the provider",
    );
    yield* until(
      log("The unlink hook finished"),
      (rows) => rows.some((row) => row.kind === "unlink-done"),
      "the unlink hook's end",
    );
  });

layer(HostedLive, { excludeTestServices: true })("Departure cleanup", (it) => {
  it.effect(
    scenarios.selfHostAppsDepartureCleanup.title,
    (context) => withHostedCase(context, departure(false).pipe(Effect.provide(McpClient.layer))),
    300_000,
  );
  it.effect(
    scenarios.selfHostAppsDepartureCleanupLate.title,
    (context) => withHostedCase(context, departure(true).pipe(Effect.provide(McpClient.layer))),
    300_000,
  );
  it.effect(
    scenarios.cloudAppsDepartureCleanup.title,
    (context) => withHostedCase(context, departure(false).pipe(Effect.provide(McpClient.layer))),
    420_000,
  );
});
