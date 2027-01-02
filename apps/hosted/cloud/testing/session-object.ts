import { randomUUID } from "node:crypto";
import type { Socket } from "node:net";
import { makeControlledClock } from "@executor-js/lab";
import { defaultMcpLimits, makeMcp, type McpBackend } from "@executor-js/mcp";
import type {
  AppId,
  AppSlug,
  ApprovalRequestId,
  OwnerId,
  ToolName,
  ToolSearchListing,
  VersionId,
} from "@executor-js/sdk/core";
import { Clock, Deferred, Effect, Exit, Fiber, Redacted, Scope } from "effect";
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { mcpInteractionStore } from "../src/infrastructure/mcp-interaction-store.ts";
import { holdPrograms } from "../src/implementation/mcp-program-hold.ts";
import { mcpSessionStore } from "../src/infrastructure/mcp-session-store.ts";
import { cloudObjectDatabase } from "../src/infrastructure/object-database.ts";
import { listening, recordingPostgres } from "./recording-postgres.ts";
import { settledSockets } from "./settled-sockets.ts";

const hibernatesAfter = 10_000;
const evictedAfter = 70_000;
const heldByConnection = 15 * 60_000;
const approvalLasts = 15 * 60_000;

const protocol = "2025-06-18";
const version = "dpl_notes" as VersionId;
const accounts = { app: {} };
const notes = {
  id: "app_notes" as AppId,
  slug: "notes" as AppSlug,
  name: "Notes",
  activeVersion: version,
};
const backendOf = (slow: {
  readonly started: Deferred.Deferred<void>;
  readonly finish: Deferred.Deferred<void>;
}): McpBackend<Error> => {
  const unused = Effect.die("not used by this test");
  let asked = 0;
  return {
    listApps: () => Effect.succeed([notes]),
    hintAppBySlug: () => Effect.succeed(notes),
    listAccounts: () => Effect.succeed({}),
    listTools: () => Effect.succeed({ version, accounts, items: [], routers: [] }),
    searchableTools: () =>
      Effect.succeed({
        listing: "listing_notes" as ToolSearchListing,
        version,
        accounts,
        routers: [],
      }),
    searchTools: () => Effect.succeed({ items: [], remaining: 0, missing: [] }),
    listSkills: () => unused,
    bundleSkills: () => unused,
    readSkill: () => unused,
    openSkill: () => unused,
    authorizeElicitation: () => Effect.void,
    findEventSubscription: () => Effect.succeed(null),
    subscribeEvent: () => unused,
    unsubscribeEvent: () => unused,
    callTool: ({ app, tool, input }) =>
      Effect.gen(function* () {
        if (tool === "read") return { status: "completed", value: "read" };
        if (tool === "slow") {
          yield* Deferred.succeed(slow.started, undefined);
          yield* Deferred.await(slow.finish);
          return { status: "completed", value: "slow" };
        }
        asked += 1;
        return {
          status: "approval-required",
          requestId:
            `apr_6f1c4a52-8d2e-4f6b-9a3e-${String(asked).padStart(12, "0")}` as ApprovalRequestId,
          invocation: {
            app,
            owner: "owner" as OwnerId,
            version,
            tool: "save" as ToolName,
            kind: "mutation",
            input: input ?? null,
            accounts,
          },
          elicitation: {
            mode: "form",
            message: "Allow save?",
            requestedSchema: { type: "object", properties: {} },
          },
          expiresAt: (yield* Clock.currentTimeMillis) + approvalLasts,
        };
      }),
    resumeInvocation: ({ requestId }, { action }) => {
      if (action === "accept") return Effect.succeed({ status: "completed", value: "saved" });
      return Effect.succeed({ status: action === "decline" ? "denied" : "cancelled", requestId });
    },
  };
};

const callOf = (tool: string) => ({ calls: { path: `tools.notes.${tool}`, input: {} } });

type Storage = Parameters<typeof mcpSessionStore>[0];

const storageOf = (
  rows: Map<string, unknown>,
  object: { alarm: number | undefined },
  owner: { alive: boolean },
) =>
  ({
    getAlarm: () => Effect.sync(() => object.alarm ?? null),
    setAlarm: (at: number) =>
      Effect.sync(() => {
        if (owner.alive) object.alarm = at;
      }),
    kv: {
      get: (key: string) => rows.get(key),
      put: (key: string, value: unknown) => void (owner.alive && rows.set(key, value)),
      delete: (key: string) => owner.alive && rows.delete(key),
      list: ({ prefix }: { readonly prefix: string }) =>
        [...rows].filter(([key]) => key.startsWith(prefix)),
    },
  }) as unknown as Storage;

type OpenDatabase = Effect.Success<ReturnType<typeof cloudObjectDatabase>>;

interface Activation {
  readonly alive: { alive: boolean };
  readonly scope: Scope.Closeable;
  readonly mcp: Effect.Success<ReturnType<typeof makeMcp>>;
  readonly stored: ReturnType<typeof mcpSessionStore>;
  readonly hold: Effect.Effect<void>;
  readonly database: Effect.Success<ReturnType<OpenDatabase>>;
}

export const sessionObject = Effect.gen(function* () {
  const controlled = yield* makeControlledClock(Date.UTC(2026, 11, 24));
  const sockets = new Map<Socket, number>();
  const seen = { pools: 0, activations: 0 };
  const postgres = recordingPostgres();
  const database = { port: 0, refuses: false };
  const ports = new Set<number>();
  const ends = yield* settledSockets(sockets, (port) => ports.has(port));
  const connected = (socket: Socket) => {
    if (database.refuses) return void socket.destroy();
    sockets.set(socket, controlled.clock.currentTimeMillisUnsafe());
    socket.on("close", () => {
      sockets.delete(socket);
      ends.changed();
    });
    postgres.serve(socket);
    ends.changed();
  };
  const disconnect = () => {
    for (const socket of sockets.keys()) socket.destroy();
  };
  const slow = {
    started: yield* Deferred.make<void>(),
    finish: yield* Deferred.make<void>(),
  };
  const route = Effect.succeed({
    connectionString: Effect.sync(() => {
      seen.pools += 1;
      return Redacted.make(`postgres://user:password@127.0.0.1:${database.port}/db`);
    }),
    route: "hyperdrive",
  }) as unknown as Parameters<typeof cloudObjectDatabase>[0];
  const objectDatabase = yield* cloudObjectDatabase(route) as Effect.Effect<OpenDatabase>;
  const rows = new Map<string, unknown>();
  const object = {
    active: undefined as Activation | undefined,
    alarm: undefined as number | undefined,
    alarmsLateBy: 0,
    lastEvent: 0,
    running: 0,
  };

  const activate = Effect.gen(function* () {
    if (object.active !== undefined) return object.active;
    seen.activations += 1;
    const alive = { alive: true };
    const storage = storageOf(rows, object, alive);
    const scope = yield* Scope.make();
    database.port = yield* listening(connected).pipe(Scope.provide(scope));
    ports.add(database.port);
    const stored = mcpSessionStore(storage);
    const mcp = yield* makeMcp({
      backend: backendOf(slow),
      caller: Effect.succeed("test"),
      mode: Effect.succeed("model"),
      instructions: "# Executor",
      limits: { ...defaultMcpLimits, keepsAlive: false },
      annotateSkillRead: () => Effect.void,
      sessions: stored.sessions,
      interactions: mcpInteractionStore(storage.kv, () =>
        controlled.clock.currentTimeMillisUnsafe(),
      ),
    }).pipe(Scope.provide(scope));
    const hold = holdPrograms(storage, mcp.programs) as Effect.Effect<void>;
    return (object.active = {
      alive,
      scope,
      mcp,
      stored,
      hold,
      database: yield* objectDatabase(mcp.programs),
    });
  });

  const evict = (active: Activation) =>
    Effect.suspend(() => {
      active.alive.alive = false;
      object.active = undefined;
      disconnect();
      return Scope.close(active.scope, Exit.void);
    });

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      if (object.active !== undefined) yield* evict(object.active);
    }),
  );

  const second = Effect.gen(function* () {
    yield* controlled.advance("1 second");
    yield* ends.settle;
    const now = yield* controlled.now;
    if (object.alarm !== undefined && object.alarm + object.alarmsLateBy <= now) {
      object.alarm = undefined;
      object.lastEvent = now;
      yield* (yield* activate).hold;
    }
    if (object.active === undefined || object.running > 0) return;
    if ([...sockets.values()].some((openedAt) => now - openedAt < heldByConnection)) return;
    const waiting = (yield* controlled.pending).length > 0;
    if (now - object.lastEvent >= (waiting ? evictedAfter : hibernatesAfter))
      yield* evict(object.active);
  });

  const running = Effect.acquireRelease(
    Effect.sync(() => {
      object.running += 1;
    }),
    () =>
      Effect.sync(() => {
        object.running -= 1;
      }),
  );

  const send = (method: string, params: unknown, headers: Record<string, string>) =>
    Effect.gen(function* () {
      yield* running;
      const active = yield* activate;
      const used = headers["mcp-session-id"];
      if (used !== undefined) yield* active.stored.inUse(used);
      const services = yield* active.database.sql;
      const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(services));
      yield* sql`select 1`;
      const answered = { status: 0, session: "", text: "" };
      yield* HttpEffect.toHandled(active.mcp.http, (_request, response) =>
        Effect.gen(function* () {
          const web = HttpServerResponse.toWeb(response, {
            context: yield* Effect.context<never>(),
          });
          answered.status = web.status;
          answered.session = web.headers.get("mcp-session-id") ?? "";
          answered.text = yield* Effect.promise(() => web.text());
        }),
      ).pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(
            new Request("http://mcp.test/mcp", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                accept: "application/json, text/event-stream",
                ...headers,
              },
              body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
            }),
          ),
        ),
      );
      yield* sql`select 1`;
      object.lastEvent = yield* controlled.now;
      yield* active.hold;
      return answered;
    }).pipe(Effect.scoped, Effect.provideService(Clock.Clock, controlled.clock));

  const open = send(
    "initialize",
    {
      protocolVersion: protocol,
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    },
    {},
  );
  const { session } = yield* open;
  const call = (name: string, args: unknown) =>
    send(
      "tools/call",
      { name, arguments: args },
      { "mcp-session-id": session, "mcp-protocol-version": protocol },
    );
  const idle = (seconds: number) =>
    Effect.repeat(second, { times: seconds - 1 }).pipe(
      Effect.provideService(Clock.Clock, controlled.clock),
    );
  const answer = (requestId: string, action: "accept" | "decline" | "cancel" = "accept") =>
    call("resume", { requestId, response: { action } });
  return {
    call,
    ask: (
      code = 'const before = "kept"; const after = await tools.notes.save({}); return `${before} and ${after}`;',
    ) =>
      Effect.map(call("execute", { code }), ({ text }) => {
        const requestId = /"requestId":\s*"([^"]+)"/u.exec(text)?.[1];
        if (requestId === undefined) throw new Error(`The program did not wait: ${text}`);
        return requestId;
      }),
    answer,
    leaveWhileAnswering: (requestId: string) =>
      Effect.gen(function* () {
        const running = yield* Effect.forkChild(answer(requestId));
        yield* Deferred.await(slow.started);
        yield* Fiber.interrupt(running);
      }),
    alarmsLateBy: (seconds: number) =>
      Effect.sync(() => {
        object.alarmsLateBy = seconds * 1000;
      }),
    databaseRefuses: (refuses: boolean) =>
      Effect.sync(() => {
        database.refuses = refuses;
        if (refuses) disconnect();
      }),
    loseConnections: Effect.sync(disconnect),
    read: call("call", callOf("read")),
    readEvery: (seconds: number, times: number) =>
      Effect.repeat(Effect.andThen(call("call", callOf("read")), idle(seconds)), {
        times: times - 1,
      }),
    callLasting: (seconds: number) =>
      Effect.gen(function* () {
        const running = yield* Effect.forkChild(call("call", callOf("slow")));
        yield* Deferred.await(slow.started);
        yield* idle(seconds);
        yield* Deferred.succeed(slow.finish, undefined);
        return yield* Fiber.join(running);
      }),
    openSession: open,
    setLogLevel: send(
      "logging/setLevel",
      { level: "info" },
      { "mcp-session-id": session, "mcp-protocol-version": protocol },
    ),
    openSessions: (count: number) =>
      Effect.gen(function* () {
        yield* idle(1);
        const { save } = (yield* activate).stored.sessions("model");
        const opened = {
          initialize: {
            protocolVersion: protocol,
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          },
        };
        for (let index = 0; index < count; index += 1) yield* save(randomUUID(), opened);
      }).pipe(Effect.provideService(Clock.Clock, controlled.clock)),
    storedSessions: Effect.sync(
      () => [...rows.keys()].filter((key) => key.startsWith("mcp-session:")).length,
    ),
    restart: Effect.suspend(() =>
      object.active === undefined ? Effect.void : evict(object.active),
    ),
    restartDuringCall: <A, E>(before: Effect.Effect<A, E>) =>
      Effect.gen(function* () {
        const running = yield* Effect.forkChild(call("call", callOf("slow")));
        yield* Deferred.await(slow.started);
        yield* before;
        const active = yield* activate;
        active.alive.alive = false;
        object.active = undefined;
        yield* Fiber.interrupt(running);
        yield* Scope.close(active.scope, Exit.void);
      }),
    idle,
    now: Effect.sync(() => ({
      connected: sockets.size > 0,
      inMemory: object.active !== undefined,
      ...seen,
    })),
  };
});
