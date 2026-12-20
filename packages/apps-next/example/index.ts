/**
 * An example Executor app: notes, with a reminder workflow and a scheduled job.
 * Everything here is Effect's own API under its own name; only what Effect has
 * no name for (the caller, accounts, settings, public paths, asking) comes
 * from `apps`.
 */
import { Access, Accounts, Ask, Provider, Session, Settings } from "apps";
import { Cron, DateTime, Effect, Layer, Redacted, Schema, Stream } from "effect";
import { LanguageModel, McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { OpenAiClient, OpenAiLanguageModel } from "@effect/ai-openai";
import { OpenAI, signedIn } from "apps/providers/openai";
import { ClusterCron } from "effect/cluster";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { Activity, DurableClock, Workflow, WorkflowEngine } from "effect/workflow";
import notesSkill from "./skills/notes/SKILL.md" with { type: "text" };
import { NotesHttp } from "./notes-http.ts";

const GitHub = Provider.oauth2({
  name: "GitHub",
  authorizationUrl: "https://github.com/login/oauth/authorize",
  tokenUrl: "https://github.com/login/oauth/access_token",
  scopes: ["read:user"],
  hosts: ["api.github.com"],
});
const Slack = Provider.apiKey({ name: "Slack", label: "Bot token", hosts: ["slack.com"] });

export const accounts = Accounts.declare({
  user: { github: GitHub },
  app: { slack: Slack, openai: OpenAI },
});

export const settings = Settings.declare({
  GREETING: Settings.text("Greeting", { default: "hello" }),
  WEBHOOK_SECRET: Settings.secret("Webhook signing secret"),
  OPENAI_API_URL: Settings.text("OpenAI API address", { default: "https://api.openai.com/v1" }),
});

const ModelLive = Layer.unwrap(
  Effect.gen(function* () {
    const account = yield* accounts.app.openai;
    const apiUrl = yield* settings.OPENAI_API_URL;
    return OpenAiLanguageModel.layer({ model: "gpt-5-mini" }).pipe(
      Layer.provide(OpenAiClient.layer({ apiUrl })),
      Layer.provide(signedIn(account)),
    );
  }),
);

const summarize = (text: string) =>
  Effect.map(
    LanguageModel.generateText({ prompt: `Summarize in one line: ${text}` }),
    (response) => response.text,
  );

/** Anyone may post to the webhook; everything else needs a signed-in member. */
export const access = Access.declare({ public: ["/webhooks/ping"] });

const Note = Schema.Struct({ id: Schema.Number, text: Schema.String, created_at: Schema.Number });

const record = (kind: string, detail: string, userId: string | null = null) =>
  Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
    sql`INSERT INTO runs (kind, detail, at, user_id) VALUES (${kind}, ${detail}, ${Date.now()}, ${userId})`.pipe(
      Effect.asVoid,
    ),
  );

export const Reminder = Workflow.make("Reminder", {
  payload: { id: Schema.String, seconds: Schema.Number, userId: Schema.String },
  success: Schema.String,
  idempotencyKey: ({ id }) => id,
}).annotate(Session.RunsFor, "userId");

export const Summary = Workflow.make("Summary", {
  payload: { id: Schema.String, text: Schema.String, userId: Schema.String },
  success: Schema.String,
  idempotencyKey: ({ id }) => id,
}).annotate(Session.RunsFor, "userId");

const SummaryLive = Summary.toLayer(({ id, text, userId }) =>
  Activity.make({
    name: "summarize",
    success: Schema.String,
    execute: summarize(text).pipe(
      Effect.tap((line) => record("summary", `${id}: ${line}`, userId)),
      Effect.orDie,
    ),
  }),
).pipe(Layer.provide(ModelLive));

const ReminderLive = Reminder.toLayer(({ id, seconds, userId }) =>
  Effect.gen(function* () {
    yield* Activity.make({
      name: "started",
      execute: record("reminder-started", id, userId).pipe(Effect.orDie),
    });
    yield* DurableClock.sleep({ name: "wait", duration: `${seconds} seconds` });
    yield* Activity.make({
      name: "finished",
      execute: record("reminder-finished", id, userId).pipe(Effect.orDie),
    });
    return `reminded ${id}`;
  }),
);

const Tick = ClusterCron.make({
  name: "tick",
  cron: Cron.parseUnsafe("*/10 * * * * *", "UTC"),
  execute: Effect.gen(function* () {
    const slot = yield* ClusterCron.CurrentScheduledTime;
    yield* record("tick", DateTime.formatIso(slot));
  }).pipe(Effect.orDie),
});

const AddNote = Tool.make("add_note", {
  description: "Add a note for the caller",
  parameters: Schema.Struct({ text: Schema.String }),
  success: Note,
  failure: Session.NoSession,
});

const ListNotes = Tool.make("list_notes", {
  description: "List the caller's notes",
  success: Schema.Array(Note),
  failure: Session.NoSession,
});

const WhoAmI = Tool.make("whoami", {
  description: "Who is calling",
  success: Schema.Struct({ userId: Schema.String, organizationId: Schema.String }),
  failure: Session.NoSession,
});

const StartReminder = Tool.make("start_reminder", {
  description: "Start a reminder that waits durably for some seconds",
  parameters: Schema.Struct({ id: Schema.String, seconds: Schema.Number }),
  success: Schema.Struct({ executionId: Schema.String }),
  dependencies: [WorkflowEngine.WorkflowEngine],
});

/** Asks before it acts: the handler runs again from the top once the answer arrives. */
const ClearNotes = Tool.make("clear_notes", {
  description: "Delete all of the caller's notes, after asking",
  success: Schema.String,
  failure: Session.NoSession,
});

const Summarize = Tool.make("summarize", {
  description: "Summarize some text with the app's model",
  parameters: Schema.Struct({ text: Schema.String }),
  success: Schema.String,
  dependencies: [LanguageModel.LanguageModel],
});

const QueueSummary = Tool.make("queue_summary", {
  description: "Summarize some text in a durable workflow step",
  parameters: Schema.Struct({ id: Schema.String, text: Schema.String }),
  success: Schema.Struct({ executionId: Schema.String }),
  dependencies: [WorkflowEngine.WorkflowEngine],
});

const NotesTools = Toolkit.make(
  AddNote,
  ListNotes,
  WhoAmI,
  StartReminder,
  ClearNotes,
  Summarize,
  QueueSummary,
);

const NotesToolsLive = NotesTools.toLayer(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return {
      add_note: ({ text }) =>
        Effect.gen(function* () {
          const { user } = yield* Session.current;
          const rows = yield* sql<typeof Note.Type>`
          INSERT INTO notes (user_id, text, created_at) VALUES (${user.id}, ${text}, ${Date.now()})
          RETURNING id, text, created_at`.pipe(Effect.orDie);
          return rows[0]!;
        }),
      list_notes: () =>
        Effect.gen(function* () {
          const { user } = yield* Session.current;
          return yield* sql<typeof Note.Type>`
          SELECT id, text, created_at FROM notes WHERE user_id = ${user.id} ORDER BY id`.pipe(
            Effect.orDie,
          );
        }),
      whoami: () =>
        Effect.map(Session.current, (session) => ({
          userId: session.user.id,
          organizationId: session.organization.id,
        })),
      clear_notes: () =>
        Effect.gen(function* () {
          const { user } = yield* Session.current;
          const { confirm } = yield* Ask.ask({
            message: "Delete all your notes?",
            schema: Schema.Struct({ confirm: Schema.Boolean }),
          });
          if (!confirm) return "Kept your notes";
          const deleted =
            yield* sql`DELETE FROM notes WHERE user_id = ${user.id} RETURNING id`.pipe(
              Effect.orDie,
            );
          return `Deleted ${deleted.length} notes`;
        }).pipe(Effect.catchTag("ElicitationDeclined", () => Effect.succeed("Kept your notes"))),
      start_reminder: ({ id, seconds }) =>
        Effect.gen(function* () {
          const { user } = yield* Session.current;
          const executionId = yield* Reminder.execute(
            { id, seconds, userId: user.id },
            { discard: true },
          );
          return { executionId };
        }).pipe(Effect.orDie),
      summarize: ({ text }) => summarize(text).pipe(Effect.orDie),
      queue_summary: ({ id, text }) =>
        Effect.gen(function* () {
          const { user } = yield* Session.current;
          const executionId = yield* Summary.execute(
            { id, text, userId: user.id },
            { discard: true },
          );
          return { executionId };
        }).pipe(Effect.orDie),
    };
  }),
);

const Mcp = Layer.mergeAll(
  McpServer.toolkit(NotesTools).pipe(Layer.provide(NotesToolsLive), Layer.provide(ModelLive)),
  Ask.layer,
  McpServer.skill({ uri: "skill://notes/SKILL.md", files: { "SKILL.md": notesSkill } }),
).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "notes",
      version: "1.0.0",
      instructions:
        "Notes for each member. Use add_note and list_notes; start_reminder waits durably.",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
      cacheHints: { tools: { ttl: "1 hour", cacheScope: "private" } },
    }),
  ),
);

const encoder = new TextEncoder();

const Routes = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    "/stream",
    Effect.succeed(
      HttpServerResponse.stream(
        Stream.fromIterable([1, 2, 3]).pipe(
          Stream.mapEffect((n) =>
            Effect.as(
              Effect.sleep(n === 1 ? 0 : 300),
              encoder.encode(`chunk ${n} ${Date.now()}\n`),
            ),
          ),
        ),
        { contentType: "text/plain" },
      ),
    ),
  ),
  HttpRouter.add(
    "GET",
    "/long",
    Effect.gen(function* () {
      const url = new URL((yield* HttpServerRequest.HttpServerRequest).url, "http://app");
      const seconds = Number(url.searchParams.get("seconds") ?? "5");
      const kib = Number(url.searchParams.get("kib") ?? "64");
      const block = new Uint8Array(kib * 1024).fill(120);
      return HttpServerResponse.stream(
        Stream.fromIterable(Array.from({ length: seconds }, (_, i) => i)).pipe(
          Stream.mapEffect((i) => Effect.as(Effect.sleep(i === 0 ? 0 : 1000), block)),
        ),
        { contentType: "application/octet-stream" },
      );
    }),
  ),
  HttpRouter.add(
    "POST",
    "/webhooks/ping",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = yield* request.text;
      yield* record("webhook", body);
      return HttpServerResponse.text("received");
    }).pipe(Effect.orDie),
  ),
  HttpRouter.add(
    "GET",
    "/me",
    Session.current.pipe(
      Effect.map((session) => HttpServerResponse.jsonUnsafe(session)),
      Effect.catchTag("NoSession", (error) =>
        Effect.succeed(HttpServerResponse.jsonUnsafe(error, { status: 401 })),
      ),
    ),
  ),
  HttpRouter.add(
    "GET",
    "/webhook-secret",
    Effect.match(settings.WEBHOOK_SECRET, {
      onFailure: (error) =>
        HttpServerResponse.jsonUnsafe({ set: false, message: String(error) }, { status: 409 }),
      onSuccess: (secret) =>
        HttpServerResponse.jsonUnsafe({ set: true, length: Redacted.value(secret).length }),
    }),
  ),
  HttpRouter.add(
    "GET",
    "/runs",
    Effect.gen(function* () {
      const { user } = yield* Session.current;
      const sql = yield* SqlClient.SqlClient;
      const rows =
        yield* sql`SELECT kind, detail, at FROM runs WHERE user_id = ${user.id} OR user_id IS NULL ORDER BY id`;
      return HttpServerResponse.jsonUnsafe(rows);
    }).pipe(
      Effect.catchTag("NoSession", (error) =>
        Effect.succeed(HttpServerResponse.jsonUnsafe(error, { status: 401 })),
      ),
      Effect.orDie,
    ),
  ),
  HttpRouter.add(
    "GET",
    "/reminder/:id",
    Effect.gen(function* () {
      const { id } = yield* HttpRouter.params;
      const executionId = yield* Reminder.executionId({ id: id!, seconds: 0, userId: "" });
      const result = yield* Reminder.poll(executionId);
      return HttpServerResponse.jsonUnsafe(
        result._tag === "None"
          ? { state: "unknown" }
          : result.value._tag === "Suspended"
            ? { state: "suspended" }
            : { state: "complete", exit: String(result.value.exit) },
      );
    }).pipe(Effect.orDie),
  ),
);

export const app = Layer.mergeAll(Mcp, Routes, NotesHttp, ReminderLive, SummaryLive, Tick);
