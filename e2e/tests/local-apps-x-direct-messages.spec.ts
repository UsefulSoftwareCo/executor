import { expect, layer } from "@effect/vitest";
import { Clock, Effect, FileSystem, Layer, Redacted, Schedule, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { request as httpRequest } from "node:http";
import { scenarios } from "../test-plan.ts";
import { expectProgressWhileXSends, sentFnv1a } from "../support/x-media-checks.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Browser } from "../support/browser.ts";
import { Evidence } from "../support/evidence.ts";
import { emulatorRequest } from "../support/emulators.ts";

const appDirectory = "packages/apps-next/test-apps/x-direct-messages";
const MiB = 1024 * 1024;
const owner = { username: "owner", user_id: "1001", name: "Owner" };
const friend = { username: "friend", user_id: "2002", name: "Friend" };
const other = { username: "other", user_id: "3003", name: "Other" };
const clientId = "x-dms-client";
const clientSecret = "x-dms-secret";
const history = 1_050;
const readWindow = { limit: 3, window_seconds: 5 };

const Deployed = Schema.Struct({
  app: Schema.Struct({ id: Schema.String, slug: Schema.String, activeVersion: Schema.String }),
});
const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});
const Pending = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});
const Instance = Schema.Struct({ providerBaseUrl: Schema.String });
const Token = Schema.Struct({ access_token: Schema.String });
const Webhooks = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({ id: Schema.String, url: Schema.String, valid: Schema.Boolean }),
  ),
});
const Challenge = Schema.Struct({
  crc_token: Schema.String,
  expected_response_tokens: Schema.Array(Schema.String),
});
const Arrived = Schema.Struct({
  dm_event_id: Schema.String,
  media_keys: Schema.Array(Schema.String),
});
const Previewed = Schema.Struct({
  deliveries: Schema.Array(
    Schema.Struct({
      event_type: Schema.String,
      headers: Schema.Record(Schema.String, Schema.String),
      body: Schema.String,
    }),
  ),
});
const LedgerEntry = Schema.Struct({
  timestamp: Schema.String,
  method: Schema.String,
  path: Schema.String,
  query: Schema.String,
  operationId: Schema.optional(Schema.String),
  response: Schema.Struct({
    status: Schema.Number,
    headers: Schema.Record(Schema.String, Schema.String),
    body: Schema.optional(Schema.Unknown),
  }),
});
const Ledger = Schema.Struct({ entries: Schema.Array(LedgerEntry) });
const Conversation = Schema.Struct({
  conversation_id: Schema.String,
  messages: Schema.Number,
  last_text: Schema.NullOr(Schema.String),
});
const Message = Schema.Struct({ id: Schema.String, text: Schema.NullOr(Schema.String) });
const WithAttachments = Schema.Struct({
  attachments: Schema.Array(
    Schema.Struct({
      media_key: Schema.String,
      stored: Schema.Boolean,
      size: Schema.NullOr(Schema.Number),
      received: Schema.NullOr(Schema.Number),
      fnv1a: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
});
const Arrival = Schema.Struct({
  mode: Schema.String,
  reason: Schema.NullOr(Schema.String),
  every: Schema.NullOr(Schema.String),
  last_polled_at: Schema.NullOr(Schema.String),
  last_poll_error: Schema.NullOr(Schema.String),
});
const Status = Schema.Struct({
  generation: Schema.NullOr(Schema.Number),
  state: Schema.String,
  pages: Schema.Number,
  events: Schema.Number,
  complete: Schema.Boolean,
});
const Answer = Schema.Struct({ rows: Schema.Array(Schema.Array(Schema.Unknown)) });
const Started = Schema.Struct({ authorizationUrl: Schema.String });
const Created = Schema.Struct({ id: Schema.String });

interface Reply {
  readonly status: number;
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
  } = {},
) =>
  Effect.callback<Reply, Error>((resume) => {
    const server = new URL(origin);
    const chunks: Array<Buffer> = [];
    const sent = httpRequest(
      {
        host: server.hostname,
        port: server.port,
        path,
        method: init.method ?? "GET",
        headers: {
          ...init.headers,
          host: `${app.replace(/^app_/u, "app-")}.localhost:${server.port}`,
        },
      },
      (response) => {
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resume(
            Effect.succeed({
              status: response.statusCode ?? 0,
              text: Buffer.concat(chunks).toString("utf8"),
            }),
          ),
        );
      },
    );
    sent.on("error", (error) => resume(Effect.fail(error)));
    sent.end(init.body);
  });

const until = <A, E, R>(check: Effect.Effect<A, E, R>, times = 240) =>
  check.pipe(Effect.retry({ schedule: Schedule.spaced("500 millis"), times }));

const seed = (origin: string, challenge: "control" | "outbound") => ({
  users: [owner, friend, other],
  oauth_clients: [
    {
      client_id: clientId,
      client_secret: clientSecret,
      client_type: "confidential",
      name: "X messages",
      redirect_uris: [`${origin}/api/oauth/callback`],
    },
  ],
  dm_conversations: [
    {
      participants: [owner.username, friend.username],
      generate: {
        count: history,
        interval_seconds: 60,
        attachment_every: 100,
        attachment_bytes: 30_000,
        attachment_media_type: "image/png",
        text_prefix: "history",
      },
    },
  ],
  rate_limits: { endpoints: { getDirectMessagesEvents: readWindow } },
  webhook_crc_delivery: challenge,
});

const listeningInodes = (port: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const inodes = new Set<string>();
    for (const table of ["/proc/net/tcp", "/proc/net/tcp6"]) {
      const text = yield* fs.readFileString(table).pipe(Effect.orElseSucceed(() => ""));
      for (const line of text.split("\n").slice(1)) {
        const fields = line.trim().split(/\s+/u);
        const local = fields[1]?.split(":")[1];
        if (local !== undefined && Number.parseInt(local, 16) === port && fields[3] === "0A")
          inodes.add(fields[9]!);
      }
    }
    return inodes;
  });

const parentOf = (pid: string) =>
  Effect.flatMap(Effect.service(FileSystem.FileSystem), (fs) =>
    fs.readFileString(`/proc/${pid}/status`),
  ).pipe(
    Effect.map((status) => /PPid:\s+(\d+)/u.exec(status)?.[1] ?? "0"),
    Effect.orElseSucceed(() => "0"),
  );

const appHostProcesses = (origin: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const port = Number(new URL(origin).port);
    const inodes = yield* listeningInodes(port);
    const pids = (yield* fs
      .readDirectory("/proc")
      .pipe(Effect.orElseSucceed(() => [] as Array<string>))).filter((pid) => /^\d+$/u.test(pid));
    const servers = new Set<string>();
    for (const pid of pids) {
      const fds = yield* fs
        .readDirectory(`/proc/${pid}/fd`)
        .pipe(Effect.orElseSucceed(() => [] as Array<string>));
      for (const fd of fds) {
        const link = yield* fs
          .readLink(`/proc/${pid}/fd/${fd}`)
          .pipe(Effect.orElseSucceed(() => ""));
        if (inodes.has(/^socket:\[(\d+)\]$/u.exec(link)?.[1] ?? "")) servers.add(pid);
      }
    }
    const found: Array<string> = [];
    for (const pid of pids) {
      const command = yield* fs
        .readFileString(`/proc/${pid}/cmdline`)
        .pipe(Effect.orElseSucceed(() => ""));
      if (!(command.includes("workerd") && command.includes("serve"))) continue;
      let ancestor = yield* parentOf(pid);
      while (ancestor !== "0" && ancestor !== "1" && !servers.has(ancestor))
        ancestor = yield* parentOf(ancestor);
      if (servers.has(ancestor)) found.push(pid);
    }
    return { port, servers: [...servers], found };
  });

const peaks = (pids: ReadonlyArray<string>) =>
  Effect.forEach(pids, (pid) =>
    Effect.flatMap(Effect.service(FileSystem.FileSystem), (fs) =>
      fs.readFileString(`/proc/${pid}/status`),
    ).pipe(
      Effect.map((status) => Number(/VmHWM:\s+(\d+)/u.exec(status)?.[1] ?? 0) * 1024),
      Effect.orElseSucceed(() => 0),
    ),
  );

const resetPeaks = (pids: ReadonlyArray<string>) =>
  Effect.forEach(pids, (pid) =>
    Effect.flatMap(Effect.service(FileSystem.FileSystem), (fs) =>
      fs.writeFileString(`/proc/${pid}/clear_refs`, "5"),
    ).pipe(Effect.ignore),
  );

const unredirected = Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" });

const outbound = (request: HttpClientRequest.HttpClientRequest) =>
  Effect.flatMap(Effect.service(HttpClient.HttpClient), (client) => client.execute(request)).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.provide(unredirected),
  );

const setupWith = (challenge: "control" | "outbound") =>
  Effect.gen(function* () {
    const api = yield* Api,
      target = yield* Target,
      mcp = yield* McpClient,
      evidence = yield* Evidence;
    const session = yield* api.session();
    const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
    const origin = target.metadata.origin;

    const instance = yield* emulatorRequest("https://x.emulators.dev", "/_emulate/instances", {
      instance: `executor-x-dms-${(yield* Clock.currentTimeMillis).toString(36)}-${Math.random().toString(36).slice(2)}`,
    }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Instance)));
    const x = instance.providerBaseUrl;
    yield* emulatorRequest(x, "/_emulate/seed", seed(origin, challenge));
    const emulator = <A>(schema: Schema.Codec<A>, path: string, payload?: unknown) =>
      emulatorRequest(x, path, payload).pipe(Effect.flatMap(Schema.decodeUnknownEffect(schema)));
    const ledger = emulator(Ledger, "/_emulate/ledger?limit=1000").pipe(
      Effect.map((page) => [...page.entries].sort((a, b) => (a.timestamp < b.timestamp ? -1 : 1))),
    );

    const source = yield* readAppDirectory(appDirectory);
    const files = source
      .filter((file) => !file.path.startsWith("test/"))
      .map((file) =>
        file.path === "x-endpoint.ts"
          ? {
              ...file,
              content: `export const xApi = ${JSON.stringify(x)};\nexport const xAuthorize = ${JSON.stringify(`${x}/2/oauth2/authorize`)};\n`,
            }
          : file,
      );
    const deploy = Effect.flatMap(
      session.send(
        "POST",
        "/v1/apps/deploy",
        { owner: "local", name: "X messages", files },
        headers,
      ),
      (response) => {
        expect(response.status, JSON.stringify(response.body)).toBe(200);
        return body(Deployed, response);
      },
    );
    const { app } = yield* deploy;
    yield* Effect.addFinalizer(() =>
      session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
    );
    const post = (path: string, payload: unknown) => session.send("POST", path, payload, headers);

    expect(
      (yield* session.send(
        "PUT",
        `/dashboard/api/apps-host/apps/${app.id}/settings/X_CLIENT_SECRET`,
        { value: clientSecret },
        headers,
      )).status,
    ).toBe(200);

    const appToken = yield* outbound(
      HttpClientRequest.post(`${x}/2/oauth2/token`).pipe(
        HttpClientRequest.basicAuth(clientId, clientSecret),
        HttpClientRequest.bodyUrlParams({ grant_type: "client_credentials" }),
      ),
    ).pipe(
      Effect.flatMap((response) => response.json),
      Effect.flatMap(Schema.decodeUnknownEffect(Token)),
    );
    const appConnection = yield* Effect.flatMap(
      post("/v1/account-connections", {
        owner: "local",
        target: { app: app.id, requirement: "xApp", scope: "app" },
      }),
      (response) => body(Created, response),
    );
    expect(
      (yield* post("/v1/account-connections/submit", {
        connection: appConnection.id,
        owner: "local",
        method: "key",
        label: "X app",
        fields: { api_key: appToken.access_token },
      })).status,
    ).toBe(200);

    const client = yield* Effect.flatMap(
      post("/v1/oauth-clients", {
        owner: "local",
        issuer: `${x}/2/oauth2/token`,
        clientId,
        clientSecret,
      }),
      (response) => body(Created, response),
    );
    const memberConnection = yield* Effect.flatMap(
      post("/v1/account-connections", {
        owner: "local",
        target: { app: app.id, requirement: "x", scope: "user" },
      }),
      (response) => body(Created, response),
    );
    const started = yield* Effect.flatMap(
      post("/v1/account-connections/oauth/start", {
        connection: memberConnection.id,
        owner: "local",
        method: "oauth",
        redirectUri: `${origin}/api/oauth/callback`,
        client: { id: client.id },
      }),
      (response) => body(Started, response),
    );
    const authorize = new URL(started.authorizationUrl);
    const consent = new URLSearchParams({ user_id: owner.user_id });
    for (const name of [
      "redirect_uri",
      "scope",
      "state",
      "client_id",
      "code_challenge",
      "code_challenge_method",
    ])
      consent.set(name, authorize.searchParams.get(name) ?? "");
    const callbackUrl = yield* outbound(
      HttpClientRequest.post(`${x}/2/oauth2/authorize/consent`).pipe(
        HttpClientRequest.bodyUrlParams(consent),
      ),
    ).pipe(Effect.map((response) => response.headers["location"] ?? ""));
    expect(
      (yield* post("/v1/account-connections/oauth/complete", {
        connection: memberConnection.id,
        owner: "local",
        callbackUrl,
      })).status,
    ).toBe(200);

    const hooks = yield* until(
      Effect.flatMap(ledger, (entries) => {
        const subscribed = entries.filter(
          (entry) => entry.operationId === "createActivitySubscription",
        );
        const refused = entries.some(
          (entry) => entry.operationId === "createWebhooks" && entry.response.status === 400,
        );
        return (challenge === "control" ? subscribed.length === 2 : refused)
          ? Effect.succeed(entries)
          : Effect.fail("the link hook has not finished with X yet");
      }),
    );
    yield* evidence.json(
      "link-hook.json",
      hooks.map((entry) => ({
        call: `${entry.method} ${entry.path} ${entry.response.status}`,
        body: entry.response.body ?? null,
      })),
    );
    const webhook = yield* outbound(
      HttpClientRequest.get(`${x}/2/webhooks`).pipe(
        HttpClientRequest.bearerToken(appToken.access_token),
      ),
    ).pipe(
      Effect.flatMap((response) => response.json),
      Effect.flatMap(Schema.decodeUnknownEffect(Webhooks)),
    );
    expect(webhook.data).toHaveLength(challenge === "control" ? 1 : 0);
    const webhookId = webhook.data[0]?.id ?? "";

    const caller = yield* mcp.connect(target.apiKey, "local-apps-x-direct-messages");
    const call = (name: string, path: string, input: unknown) =>
      Effect.gen(function* () {
        const called = yield* caller.use(name, (client, signal) =>
          client.callTool(
            {
              name: "call",
              arguments: { calls: { path, input } },
            },
            undefined,
            {
              signal,
            },
          ),
        );
        const pending = Schema.decodeUnknownOption(Pending)(called.structuredContent);
        const result =
          pending._tag === "None"
            ? called
            : yield* caller.use(`${name}: approve`, (client, signal) =>
                client.callTool(
                  {
                    name: "resume",
                    arguments: {
                      requestId: pending.value.requestId,
                      response: { action: "accept", content: {} },
                    },
                  },
                  undefined,
                  { signal },
                ),
              );
        const decoded = Schema.decodeUnknownOption(Called)(result.structuredContent);
        if (decoded._tag === "None")
          return yield* Effect.die(
            new Error(
              `${name} did not succeed: ${JSON.stringify(result.structuredContent ?? result).slice(0, 2_000)}`,
            ),
          );
        return { asked: pending._tag === "Some", value: decoded.value.execution.value.value };
      });
    const tool = (name: string, input: unknown = {}) =>
      call(name, `tools[${JSON.stringify(app.slug)}].${name}`, input);
    const deployOverMcp = (deployed: ReadonlyArray<unknown>) =>
      call("Deploy the app through Executor's MCP tools", "tools.executor.apps.deploy", {
        body: { owner: "local", app: app.id, files: deployed },
      });
    const records = (sql: string) =>
      Effect.flatMap(post(`/api/apps/${app.id}/records/query`, { sql }), (response) =>
        body(Answer, response),
      );
    const database = (sql: string) =>
      Effect.flatMap(post(`/api/apps/${app.id}/database/query`, { sql }), (response) =>
        body(Answer, response),
      );
    const atApp = (path: string, init?: Parameters<typeof appAddress>[3]) =>
      appAddress(origin, app.id, path, init);
    const arrive = (payload: unknown) => emulator(Arrived, "/_emulate/x/dm/arrive", payload);
    const deliver = (dmEventId: string) =>
      Effect.gen(function* () {
        const preview = yield* emulator(Previewed, "/_emulate/x/dm/preview-delivery", {
          dm_event_id: dmEventId,
          for_user_id: owner.user_id,
        });
        return yield* Effect.forEach(preview.deliveries, (delivery) =>
          atApp("/webhooks/x", { method: "POST", headers: delivery.headers, body: delivery.body }),
        );
      });

    return {
      app,
      x,
      origin,
      files,
      webhookId,
      deploy: Effect.flatMap(
        session.send("POST", "/v1/apps/deploy", { owner: "local", app: app.id, files }, headers),
        (response) => body(Deployed, response),
      ),
      ledger,
      emulator,
      tool,
      deployOverMcp,
      records,
      database,
      atApp,
      arrive,
      deliver,
      evidence,
    };
  });

const setup = setupWith("control");

type Setup = Effect.Success<typeof setup>;

const dmReads = (entries: ReadonlyArray<typeof LedgerEntry.Type>) =>
  entries.filter((entry) => entry.operationId === "getDirectMessagesEvents");

const answerChallenge = (x: Setup) =>
  Effect.gen(function* () {
    const challenge = yield* x.emulator(Challenge, `/_emulate/x/webhooks/${x.webhookId}/challenge`);
    const answered = yield* x.atApp(
      `/webhooks/x?crc_token=${encodeURIComponent(challenge.crc_token)}`,
    );
    expect(answered.status).toBe(200);
    const token = (JSON.parse(answered.text) as { response_token: string }).response_token;
    expect(challenge.expected_response_tokens).toContain(token);
    const reported = yield* x.emulator(
      Schema.Struct({ valid: Schema.Boolean }),
      `/_emulate/x/webhooks/${x.webhookId}/challenge`,
      { response_token: token },
    );
    expect(reported.valid).toBe(true);
  });

layer(TestLive, { excludeTestServices: true })("Local X direct messages app", (it) => {
  it.effect(scenarios.localAppsXDmCache.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const x = yield* setup;
        const first = yield* x.tool("list_conversations");
        expect(first.asked).toBe(false);
        const listed = yield* Schema.decodeUnknownEffect(Schema.Array(Conversation))(first.value);
        expect(listed.map((row) => row.conversation_id)).toEqual(["1001-2002"]);
        const afterFirst = dmReads(yield* x.ledger).length;
        expect(afterFirst).toBe(1);
        for (let round = 0; round < 3; round++) {
          yield* x.tool("list_conversations");
          yield* x.tool("read_conversation", { conversation_id: "1001-2002", limit: 20 });
        }
        const afterRepeats = yield* x.ledger;
        yield* x.evidence.json(
          "reads.json",
          dmReads(afterRepeats).map((entry) => entry.timestamp),
        );
        expect(dmReads(afterRepeats)).toHaveLength(afterFirst);

        const sent = yield* x.tool("send_message", {
          participant_id: friend.user_id,
          text: "sent through Executor",
        });
        expect(sent.asked).toBe(true);
        const sends = (yield* x.ledger).filter(
          (entry) => entry.operationId === "createDirectMessagesByParticipantId",
        );
        expect(sends.map((entry) => entry.response.status)).toEqual([201]);
        const thread = yield* Schema.decodeUnknownEffect(Schema.Array(Message))(
          (yield* x.tool("read_conversation", { conversation_id: "1001-2002", limit: 1 })).value,
        );
        expect(thread.map((message) => message.text)).toEqual(["sent through Executor"]);
        expect(dmReads(yield* x.ledger)).toHaveLength(afterFirst);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsXDmWebhook.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const x = yield* setup;
        yield* answerChallenge(x);
        yield* x.tool("list_conversations");
        const readsBefore = dmReads(yield* x.ledger).length;
        const arrived = yield* x.arrive({
          to: owner.username,
          from: friend.username,
          text: "arrived by webhook",
        });
        const delivered = yield* x.deliver(arrived.dm_event_id);
        expect(delivered.map((reply) => reply.status)).toEqual([200]);
        const thread = yield* Schema.decodeUnknownEffect(Schema.Array(Message))(
          (yield* x.tool("read_conversation", { conversation_id: "1001-2002", limit: 1 })).value,
        );
        expect(thread.map((message) => message.text)).toEqual(["arrived by webhook"]);
        expect(dmReads(yield* x.ledger)).toHaveLength(readsBefore);

        const forged = yield* x.arrive({
          to: owner.username,
          from: friend.username,
          text: "forged",
        });
        const preview = yield* x.emulator(Previewed, "/_emulate/x/dm/preview-delivery", {
          dm_event_id: forged.dm_event_id,
          for_user_id: owner.user_id,
        });
        const real = preview.deliveries[0]!;
        const refused = yield* Effect.forEach(
          [
            { headers: { "content-type": "application/json" }, body: real.body },
            {
              headers: { ...real.headers, "x-twitter-webhooks-signature-oauth2": "sha256=AAAA" },
              body: real.body,
            },
            { headers: real.headers, body: real.body.replace("forged", "altered") },
          ],
          (attempt) => x.atApp("/webhooks/x", { method: "POST", ...attempt }),
        );
        expect(refused.map((reply) => reply.status)).toEqual([401, 401, 401]);
        const after = yield* Schema.decodeUnknownEffect(Schema.Array(Message))(
          (yield* x.tool("read_conversation", { conversation_id: "1001-2002", limit: 3 })).value,
        );
        expect(after.map((message) => message.text)).not.toContain("forged");
        expect(after.map((message) => message.text)).not.toContain("altered");
        expect((yield* x.atApp("/api/conversations")).status).toBe(401);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(
    scenarios.localAppsXDmMedia.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const size = 90 * MiB;
          const paced = { chunks: 300, interval_ms: 100 };
          const x = yield* setup;
          yield* answerChallenge(x);
          yield* x.tool("list_conversations");
          const owned = yield* appHostProcesses(x.origin);
          const processes = owned.found;
          yield* resetPeaks(processes);
          const before = yield* peaks(processes);
          const arrived = yield* x.arrive({
            to: owner.username,
            from: other.username,
            text: "a big video",
            attachment: {
              media_type: "video/mp4",
              bytes: size,
              stream: { chunks: paced.chunks, interval_ms: paced.interval_ms },
            },
          });
          yield* x.deliver(arrived.dm_event_id);
          const key = arrived.media_keys[0]!;
          const progress: Array<{ readonly at: number; readonly received: number | null }> = [];
          const attachment = Effect.gen(function* () {
            const thread = yield* x.tool("read_conversation", {
              conversation_id: `${owner.user_id}-${other.user_id}`,
              limit: 5,
            });
            const found = (yield* Schema.decodeUnknownEffect(Schema.Array(WithAttachments))(
              thread.value,
            ))
              .flatMap((message) => message.attachments)
              .find((one) => one.media_key === key);
            if (found === undefined) return yield* Effect.fail("not in the app's copy yet");
            const at = yield* Clock.currentTimeMillis;
            if (progress.at(-1)?.received !== found.received)
              progress.push({ at, received: found.received });
            return found;
          });
          const stored = yield* until(
            Effect.flatMap(attachment, (found) =>
              found.stored ? Effect.succeed(found) : Effect.fail("not stored yet"),
            ),
          ).pipe(
            Effect.tapError(() =>
              Effect.gen(function* () {
                const runs = yield* x.records(
                  "SELECT r.kind, r.name, r.status, r.error, s.step, s.attempt, s.status, s.duration_ms, s.error FROM records_runs r LEFT JOIN records_steps s ON s.run = r.run ORDER BY r.started_at DESC LIMIT 30",
                );
                yield* x.evidence.json("not-stored.json", { runs, progress });
              }).pipe(Effect.ignore),
            ),
          );
          const after = yield* peaks(processes);
          yield* x.evidence.json("download.json", {
            sizeMiB: size / MiB,
            progress,
            peakGrewMiB:
              processes.length === 0
                ? "not available: this host has no /proc"
                : Math.max(...after.map((peak, index) => peak - (before[index] ?? 0))) / MiB,
            processes: owned,
            byProcess: processes.map((pid, index) => ({
              pid,
              before: before[index],
              after: after[index],
            })),
          });
          const midway = progress.filter(
            (seen) => seen.received !== null && seen.received > 0 && seen.received < size,
          );
          expect(midway.length, JSON.stringify(progress)).toBeGreaterThan(0);
          expect(stored).toMatchObject({ size, received: size });
          expect(stored.fnv1a, "the stored file is the bytes X sent").toBe(
            sentFnv1a(key, size, "video/mp4"),
          );
          const xServed = (yield* x.ledger).find(
            (entry) =>
              entry.path.startsWith("/2/dm_conversations/media/") && entry.path.includes(key),
          );
          expect(xServed, "X served the attachment once").toBeDefined();
          expectProgressWhileXSends(progress, Date.parse(xServed!.timestamp), paced, size);
          expect(
            (yield* x.ledger).filter(
              (entry) =>
                entry.path.startsWith("/2/dm_conversations/media/") && entry.path.includes(key),
            ),
          ).toHaveLength(1);
          const served = yield* x.tool("get_attachment", { media_key: key });
          expect(served.value).toMatchObject({
            attachment: { size, stored: true, received: size },
            base64: null,
          });
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 360_000 },
  );

  it.effect(scenarios.localAppsXDmBackfill.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const x = yield* setup;
        const startedAt = yield* Clock.currentTimeMillis;
        const started = yield* x.tool("start_backfill");
        expect(started.asked).toBe(true);
        const status = Effect.flatMap(x.tool("backfill_status"), (called) =>
          Schema.decodeUnknownEffect(Status)(called.value),
        );
        yield* until(
          Effect.flatMap(status, (now) =>
            now.pages >= 4 ? Effect.succeed(now) : Effect.fail("early"),
          ),
        );
        const redeployed = yield* x.deploy;
        yield* x.evidence.json("redeployed.json", redeployed.app);
        yield* until(
          Effect.flatMap(status, (now) =>
            now.pages >= 6 ? Effect.succeed(now) : Effect.fail("early"),
          ),
        );
        const cancelled = yield* Effect.flatMap(x.tool("cancel_backfill"), (called) =>
          Schema.decodeUnknownEffect(Status)(called.value),
        );
        expect(cancelled.state).toBe("cancelled");
        const readsAtCancel = dmReads(yield* x.ledger).length;
        yield* Effect.sleep("12 seconds");
        expect(dmReads(yield* x.ledger)).toHaveLength(readsAtCancel);
        yield* x.tool("start_backfill");
        const finished = yield* until(
          Effect.flatMap(status, (now) =>
            now.state === "done" ? Effect.succeed(now) : Effect.fail("running"),
          ),
        );
        expect(finished).toMatchObject({ complete: true, pages: 11, events: history });

        const reads = dmReads(yield* x.ledger);
        yield* x.evidence.json(
          "reads.json",
          reads.map((entry) => ({
            at: entry.timestamp,
            status: entry.response.status,
            remaining: entry.response.headers["x-rate-limit-remaining"],
            reset: entry.response.headers["x-rate-limit-reset"],
            token: new URLSearchParams(entry.query).get("pagination_token"),
          })),
        );
        expect(reads.map((entry) => entry.response.status).filter((code) => code !== 200)).toEqual(
          [],
        );
        const tokens = reads.map((entry) =>
          new URLSearchParams(entry.query).get("pagination_token"),
        );
        expect(new Set(tokens).size).toBe(tokens.length);
        expect(reads).toHaveLength(11);
        const byWindow = new Map<string, number>();
        for (const entry of reads) {
          const reset = entry.response.headers["x-rate-limit-reset"] ?? "";
          byWindow.set(reset, (byWindow.get(reset) ?? 0) + 1);
        }
        expect(Math.max(...byWindow.values())).toBeLessThanOrEqual(readWindow.limit);

        const wakes = yield* x.records(
          `SELECT started_at, duration_ms, via FROM records_invocations WHERE kind = 'wake' AND started_at >= ${startedAt} ORDER BY started_at`,
        );
        const work = yield* x.records(
          `SELECT kind, name, started_at, duration_ms FROM records_invocations WHERE started_at >= ${startedAt} ORDER BY started_at`,
        );
        yield* x.evidence.json("wakes.json", { wakes: wakes.rows, invocations: work.rows });
        const alarmWakes = wakes.rows.filter((row) => row[2] === "alarm");
        expect(alarmWakes.length).toBeGreaterThanOrEqual(2);
        for (const row of alarmWakes) expect(Number(row[1])).toBeLessThan(5_000);
        const listed = yield* Schema.decodeUnknownEffect(Schema.Array(Conversation))(
          (yield* x.tool("list_conversations")).value,
        );
        expect(listed.find((row) => row.conversation_id === "1001-2002")?.messages).toBe(history);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsXDmPageOverMcp.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const x = yield* setup;
        const browser = yield* Browser;
        const api = yield* Api;
        const target = yield* Target;
        const evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        yield* answerChallenge(x);
        const marker = `Built over MCP ${crypto.randomUUID().slice(0, 8)}`;
        const files = x.files.map((file) =>
          file.path === "ui/index.html"
            ? {
                ...file,
                content: file.content.replace(/<title>[^<]*<\/title>/u, `<title>${marker}</title>`),
              }
            : file,
        );
        expect(
          files.find((file) => file.path === "ui/index.html")?.content,
          "the page's title carries the marker",
        ).toContain(marker);
        expect(
          files
            .map((file) => file.path)
            .filter((path) => path.startsWith("ui/dist/") || path.endsWith("vite.config.ts")),
          "nothing is built beforehand and the page has no build configuration of its own",
        ).toEqual([]);
        const deployed = (yield* x.deployOverMcp(files)).value as {
          readonly app: { readonly activeVersion: string };
          readonly warnings?: ReadonlyArray<unknown>;
        };
        expect(deployed.warnings ?? [], "the deploy over MCP warns of nothing").toEqual([]);
        const version = deployed.app.activeVersion;
        const built = yield* session
          .send(
            "GET",
            `/api/apps/${x.app.id}/records/calls?kind=internal&name=${encodeURIComponent("page built")}`,
            undefined,
            headers,
          )
          .pipe(
            Effect.flatMap((reply) =>
              body(
                Schema.Struct({
                  calls: Schema.Array(Schema.Struct({ reference: Schema.NullOr(Schema.String) })),
                }),
                reply,
              ),
            ),
            Effect.flatMap((page) =>
              page.calls.some((call) => call.reference === version)
                ? Effect.succeed(page.calls)
                : Effect.fail("no page built record for the MCP deploy's version yet"),
            ),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 20 }),
          );
        const pairing = yield* body(
          Schema.Struct({ url: Schema.String }),
          yield* session.send("POST", "/auth/pair", undefined, headers),
        );
        yield* browser.use("Pair the browser", (page) => page.goto(pairing.url));
        yield* browser.use("Pairing finished", (page) =>
          page.getByRole("heading", { name: /^Apps/u }).waitFor(),
        );
        const appOrigin = `http://${x.app.id.replace(/^app_/u, "app-")}.localhost:${new URL(x.origin).port}`;
        yield* browser.use("Open the app's page", (page) => page.goto(appOrigin));
        const title = yield* browser.use("Read the page's title", (page) => page.title());
        yield* browser.use("The conversation is listed", (page) =>
          page.getByTestId("conversation").first().waitFor({ timeout: 30_000 }),
        );
        yield* evidence.json("x-page-over-mcp.json", { version, marker, title, built });
        expect(title, "the browser opens the page this MCP deploy built").toBe(marker);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsXDmPage.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const x = yield* setup;
        const browser = yield* Browser;
        const api = yield* Api;
        const target = yield* Target;
        const session = yield* api.session();
        yield* answerChallenge(x);
        const pairing = yield* body(
          Schema.Struct({ url: Schema.String }),
          yield* session.send("POST", "/auth/pair", undefined, {
            authorization: `Bearer ${Redacted.value(target.apiKey)}`,
          }),
        );
        yield* browser.use("Pair the browser", (page) => page.goto(pairing.url));
        yield* browser.use("Pairing finished", (page) =>
          page.getByRole("heading", { name: /^Apps/u }).waitFor(),
        );
        const appOrigin = `http://${x.app.id.replace(/^app_/u, "app-")}.localhost:${new URL(x.origin).port}`;
        yield* browser.use("Open the app's page", (page) => page.goto(appOrigin));
        yield* browser.use("The conversation is listed", (page) =>
          page.getByTestId("conversation").first().waitFor({ timeout: 30_000 }),
        );
        yield* browser.use("Its thread is shown", (page) =>
          page.getByTestId("message").first().waitFor(),
        );
        yield* browser.use("A photo from the history is shown from the app's files", (page) =>
          page.getByTestId("attachment").first().waitFor({ timeout: 30_000 }),
        );
        yield* browser.use("Mark the page, to see later whether it reloaded", (page) =>
          page.evaluate(() => {
            (window as unknown as { marker: number }).marker = 1;
          }),
        );
        yield* browser.use("Type a message", (page) =>
          page.getByLabel("Message").fill("sent from the page"),
        );
        yield* browser.use("Send it", (page) => page.getByRole("button", { name: "Send" }).click());
        yield* browser.use("The sent message is shown", (page) =>
          page.getByTestId("thread").getByText("sent from the page").waitFor(),
        );
        const arrived = yield* x.arrive({
          to: owner.username,
          from: friend.username,
          text: "arrived while the page was open",
        });
        yield* x.deliver(arrived.dm_event_id);
        yield* browser.use("The delivered message appears without a reload", (page) =>
          page
            .getByTestId("thread")
            .getByText("arrived while the page was open")
            .waitFor({ timeout: 20_000 }),
        );
        const marker = yield* browser.use("Read the mark", (page) =>
          page.evaluate(() => (window as unknown as { marker?: number }).marker),
        );
        expect(marker).toBe(1);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(
    scenarios.localAppsXDmPolling.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const x = yield* setupWith("outbound");
          const refused = (yield* x.ledger).filter(
            (entry) => entry.operationId === "createWebhooks",
          );
          yield* x.evidence.json("webhook-refused.json", refused);
          expect(refused.map((entry) => entry.response.status)).toEqual([400]);
          expect(JSON.stringify(refused[0]?.response.body ?? "")).toContain("must use https");
          expect(
            (yield* x.ledger).filter((entry) => entry.operationId === "createActivitySubscription"),
          ).toEqual([]);

          const status = yield* Schema.decodeUnknownEffect(Arrival)(
            (yield* x.tool("sync_status")).value,
          );
          expect(status).toMatchObject({ mode: "polling", every: "1 minute" });
          expect(status.reason ?? "").toContain("must use https");

          yield* x.tool("list_conversations");
          const arrived = yield* x.arrive({
            to: owner.username,
            from: friend.username,
            text: "arrived by poll",
          });
          yield* x.evidence.json("arrived.json", arrived);
          const thread = yield* until(
            Effect.flatMap(
              x.tool("read_conversation", { conversation_id: "1001-2002", limit: 1 }),
              (called) =>
                Effect.flatMap(
                  Schema.decodeUnknownEffect(Schema.Array(Message))(called.value),
                  (messages) =>
                    messages[0]?.text === "arrived by poll"
                      ? Effect.succeed(messages)
                      : Effect.fail("not polled yet"),
                ),
            ),
            180,
          );
          expect(thread.map((message) => message.text)).toEqual(["arrived by poll"]);
          const polled = yield* Schema.decodeUnknownEffect(Arrival)(
            (yield* x.tool("sync_status")).value,
          );
          expect(polled.last_polled_at).not.toBeNull();
          expect(polled.last_poll_error).toBeNull();
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 300_000 },
  );
});
