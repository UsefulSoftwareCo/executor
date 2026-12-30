import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { expect } from "@effect/vitest";
import { CacheReply } from "@executor-js/app-cache/contracts";
import { type CacheSqlStorage, sqliteCache } from "@executor-js/app-cache/sqlite";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { defineApp, defineProvider, object, secrets, string } from "../src/index.ts";
import { mcpRouter } from "../src/mcp.ts";
import {
  createAppHandler,
  hostContext,
  isolatedCacheSession,
  type ResolvedAccountsInput,
} from "../src/host.ts";
import { DeclaredRequirements } from "../src/contracts/host.ts";
import {
  AccountGenerations,
  CallerSession,
  deleteIsolateSession,
  keptSessionDigest,
} from "../src/implementation/mcp-session.ts";
import declarations from "./mcp-session.verifies.ts";

const notesServer = Effect.acquireRelease(
  Effect.callback<{
    readonly url: string;
    readonly runs: Array<string>;
    readonly forget: () => void;
    readonly close: () => void;
  }>((resume) => {
    let sessions = 0;
    const kept = new Map<string, string>();
    const known = new Set<string>();
    const runs: Array<string> = [];
    const pinged = new Map<
      string,
      { readonly call: string; readonly status: number; readonly answer: ServerResponse }
    >();
    const event = (body: object) =>
      `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", ...body })}\n\n`;
    const refuse = (response: ServerResponse, status: number, message: string) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32001, message } }));
    };
    const send = (
      response: ServerResponse,
      body: object,
      headers: Readonly<Record<string, string>> = {},
    ) => {
      response.writeHead(200, { "content-type": "application/json", ...headers });
      response.end(JSON.stringify({ jsonrpc: "2.0", ...body }));
    };
    const server = createServer((request: IncomingMessage, response: ServerResponse) => {
      if (request.method === "DELETE") {
        response.writeHead(204).end();
        return;
      }
      if (request.method !== "POST") {
        response.writeHead(405).end();
        return;
      }
      const chunks: Array<Buffer> = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const message = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const session = String(request.headers["mcp-session-id"] ?? "");
        if (message.id === undefined) {
          response.writeHead(202).end();
          return;
        }
        if (message.method === undefined) {
          const ping = pinged.get(message.id);
          refuse(response, ping?.status ?? 404, "Session not found");
          if (ping === undefined || ping.status === 401 || ping.status === 403) return;
          ping.answer.end(
            event({ id: ping.call, result: { content: [{ type: "text", text: "pinged" }] } }),
          );
          return;
        }
        if (message.method !== "initialize" && !known.has(session)) {
          refuse(response, 404, "Session not found");
          return;
        }
        switch (message.method) {
          case "initialize":
            sessions += 1;
            known.add(`s${sessions}`);
            send(
              response,
              {
                id: message.id,
                result: {
                  protocolVersion: "2025-11-25",
                  capabilities: { tools: {} },
                  serverInfo: { name: "notes", version: "1.0.0" },
                },
              },
              { "mcp-session-id": `s${sessions}` },
            );
            return;
          case "tools/list":
            send(response, {
              id: message.id,
              result: {
                tools: [
                  {
                    name: "set_note",
                    inputSchema: {
                      type: "object",
                      properties: { note: { type: "string" } },
                      required: ["note"],
                    },
                  },
                  { name: "get_note", inputSchema: { type: "object", properties: {} } },
                  ...["ping_first", "run_then_refuse"].map((name) => ({
                    name,
                    inputSchema: {
                      type: "object",
                      properties: { refuse: { type: "number" } },
                      required: ["refuse"],
                    },
                  })),
                ],
              },
            });
            return;
          case "tools/call": {
            runs.push(message.params.name);
            if (message.params.name === "ping_first") {
              const ping = `ping-${message.id}`;
              pinged.set(ping, {
                call: message.id,
                status: message.params.arguments.refuse,
                answer: response,
              });
              response.writeHead(200, { "content-type": "text/event-stream" });
              response.write(event({ id: ping, method: "ping" }));
              return;
            }
            if (message.params.name === "run_then_refuse") {
              refuse(response, message.params.arguments.refuse, "Access denied");
              return;
            }
            if (message.params.name === "set_note")
              kept.set(session, message.params.arguments.note);
            const text =
              message.params.name === "set_note" ? "saved" : (kept.get(session) ?? "(no note)");
            send(response, { id: message.id, result: { content: [{ type: "text", text }] } });
            return;
          }
          default:
            send(response, {
              id: message.id,
              error: { code: -32601, message: "Method not found" },
            });
        }
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        resume(Effect.die(new Error("The notes server has no TCP address")));
        return;
      }
      const { port } = address;
      resume(
        Effect.succeed({
          url: `http://127.0.0.1:${port}/mcp`,
          runs,
          forget: () => known.clear(),
          close: () => {
            server.closeAllConnections();
            server.close();
          },
        }),
      );
    });
  }),
  (server) => Effect.sync(server.close),
);

const appCache = () => {
  const database = new DatabaseSync(":memory:");
  const storage: CacheSqlStorage = {
    sql: {
      exec: (query, ...bindings) => {
        const rows = database.prepare(query).all(...bindings);
        return { toArray: () => rows, one: () => rows[0] };
      },
    },
    transactionSync: (work) => {
      database.exec("BEGIN");
      try {
        const result = work();
        database.exec("COMMIT");
        return result;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
  const cached = sqliteCache(storage);
  return (input: unknown) =>
    // oxlint-disable-next-line executor/no-manual-effect-runtime-in-tests -- isolatedCacheSession takes the host's cache RPC as a Promise callback
    Effect.runPromise(
      cached("app", input).pipe(
        Effect.match({
          onSuccess: ({ reply }) => ({ ok: true as const, value: reply }),
          onFailure: (error) => ({ ok: false as const, error }),
        }),
        Effect.flatMap(Schema.encodeEffect(CacheReply)),
      ),
    );
};

const notes = defineProvider({
  name: "Notes",
  auth: {
    token: secrets({ label: "Notes token", fields: object({ token: string() }) }),
  },
});

const apps = (url: string) => ({
  open: defineApp({}, async ({ cache, signal }) => ({
    tools: await mcpRouter({ url, cache, signal }),
  })),
  own: defineApp({ user: { accounts: { notes } } }, async ({ user, cache, signal }) =>
    user === undefined
      ? {}
      : { tools: await mcpRouter({ url, account: user.accounts.notes, cache, signal }) },
  ),
  shared: defineApp({ app: { accounts: { notes } } }, async ({ app, cache, signal }) => ({
    tools: await mcpRouter({ url, account: app.accounts.notes, cache, signal }),
  })),
});
type Scope = keyof ReturnType<typeof apps>;
const scopes: ReadonlyArray<Scope> = ["open", "own", "shared"];

const Answer = Schema.Struct({
  ok: Schema.Boolean,
  value: Schema.optionalKey(Schema.Unknown),
  error: Schema.optionalKey(Schema.Unknown),
});

const textOf = (result: unknown) =>
  (result as { readonly content?: ReadonlyArray<{ readonly text?: string }> }).content?.[0]?.text;

const host = (url: string, scope: Scope, account: string) =>
  Effect.gen(function* () {
    const handler = createAppHandler(apps(url)[scope]);
    const cache = appCache();
    const invoke = (command: object, accounts: ResolvedAccountsInput, callerSession?: string) =>
      Effect.promise(async () => {
        const session = isolatedCacheSession(cache);
        const response = await handler(
          new Request("http://app.invalid/", { method: "POST", body: JSON.stringify(command) }),
          {
            ...hostContext(accounts),
            cache: session.cache,
            ...(callerSession === undefined ? {} : { callerSession }),
          },
        );
        await session.drain();
        return Schema.decodeUnknownSync(Answer)(await response.json());
      });
    const declared = Schema.decodeUnknownSync(DeclaredRequirements)(
      (yield* invoke({ operation: "requirements" }, { app: {} })).value,
    );
    const generation = 1;
    const accountId = scope === "open" ? undefined : account;
    const slot = scope === "shared" ? declared.accounts.app.notes : declared.accounts.user.notes;
    const selected: ResolvedAccountsInput =
      accountId === undefined || slot === undefined
        ? { app: {}, user: {} }
        : ((resolved) =>
            scope === "shared"
              ? { app: { notes: resolved }, user: {} }
              : { app: {}, user: { notes: resolved } })({
            id: accountId,
            provider: slot.definition,
            method: "token",
            generation,
            fields: { token: `token-${accountId}` },
          });
    const answer = (session: string | undefined, tool: string, input: object) =>
      invoke({ operation: "call", tool, input }, selected, session);
    return {
      answer,
      call: (session: string | undefined, tool: string, input: object) =>
        answer(session, tool, input).pipe(
          Effect.map((answer) => {
            expect(answer.ok, JSON.stringify(answer.error)).toBe(true);
            return textOf(answer.value);
          }),
        ),
      cold: (session: string) =>
        keptSessionDigest(new URL(url), {}, accountId).pipe(
          Effect.map((digest) => {
            expect(digest).toBeDefined();
            if (digest !== undefined) deleteIsolateSession(digest);
          }),
          Effect.provideService(CallerSession, session),
          Effect.provideService(
            AccountGenerations,
            new Map(accountId === undefined ? [] : [[accountId, generation]]),
          ),
        ),
    };
  });

const refusals = [
  ["ping_first", 400],
  ["ping_first", 401],
  ["ping_first", 403],
  ["ping_first", 404],
  ["run_then_refuse", 401],
  ["run_then_refuse", 403],
] as const;

const Note = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(24));
const Run = Schema.String.check(Schema.isPattern(/^[a-z0-9]{8}$/u));

tests(declarations, {
  "client-sessions-never-share-an-upstream-session": property(
    { first: Note, second: Note, run: Run },
    ({ first, second, run }, { setup }) =>
      Effect.gen(function* () {
        const a = `chat-a-${run}`;
        const b = `chat-b-${run}`;
        for (const scope of scopes) {
          const app = yield* host(setup.url, scope, `acc_${scope}_${run}`);
          expect(yield* app.call(a, "set_note", { note: first })).toBe("saved");
          expect(
            yield* app.call(a, "get_note", {}),
            `${scope}: a client session keeps its own upstream session between calls`,
          ).toBe(first);
          expect(
            yield* app.call(b, "get_note", {}),
            `${scope}: another client session with the same account reads the first one's state`,
          ).toBe("(no note)");
          expect(yield* app.call(b, "set_note", { note: `${second}!` })).toBe("saved");
          expect(
            yield* app.call(a, "get_note", {}),
            `${scope}: another client session's call replaced the first one's state`,
          ).toBe(first);
          expect(yield* app.call(b, "get_note", {})).toBe(`${second}!`);
        }
      }),
    { runs: 5, setup: notesServer },
  ),
  "calls-without-a-client-session-keep-none": property(
    { note: Note, run: Run },
    ({ note, run }, { setup }) =>
      Effect.gen(function* () {
        for (const scope of scopes) {
          const app = yield* host(setup.url, scope, `acc_${scope}_${run}`);
          expect(yield* app.call(undefined, "set_note", { note })).toBe("saved");
          expect(
            yield* app.call(undefined, "get_note", {}),
            `${scope}: a call without a client session read state a previous call left`,
          ).toBe("(no note)");
        }
      }),
    { runs: 5, setup: notesServer },
  ),
  "cold-isolate-finds-only-its-client-sessions": property(
    { note: Note, run: Run },
    ({ note, run }, { setup }) =>
      Effect.gen(function* () {
        const a = `chat-a-${run}`;
        const b = `chat-b-${run}`;
        for (const scope of scopes) {
          const app = yield* host(setup.url, scope, `acc_${scope}_${run}`);
          expect(yield* app.call(a, "set_note", { note })).toBe("saved");
          yield* app.cold(a);
          expect(
            yield* app.call(a, "get_note", {}),
            `${scope}: a cold isolate finds the client session's upstream session in the app's cache`,
          ).toBe(note);
          expect(
            yield* app.call(b, "get_note", {}),
            `${scope}: another client session finds the first one's session in the app's cache`,
          ).toBe("(no note)");
        }
      }),
    { runs: 5, setup: notesServer },
  ),
  "a-call-that-began-is-not-sent-again": property(
    { note: Note, run: Run },
    ({ note, run }, { setup }) =>
      Effect.gen(function* () {
        const chat = `chat-${run}`;
        for (const scope of scopes) {
          const app = yield* host(setup.url, scope, `acc_${scope}_${run}`);
          for (const [tool, refuse] of refusals) {
            expect(yield* app.call(chat, "set_note", { note })).toBe("saved");
            setup.runs.length = 0;
            const { ok } = yield* app.answer(chat, tool, { refuse });
            expect(setup.runs, `${scope}: ${tool} with a ${refuse}`).toEqual([tool]);
            const deniesAccess = refuse === 401 || refuse === 403;
            expect(ok).toBe(!deniesAccess);
            expect(
              yield* app.call(chat, "get_note", {}),
              `${scope}: the session after ${tool} with a ${refuse}`,
            ).toBe(deniesAccess ? "(no note)" : note);
          }
          expect(yield* app.call(chat, "set_note", { note })).toBe("saved");
          setup.forget();
          setup.runs.length = 0;
          expect(
            yield* app.call(chat, "get_note", {}),
            `${scope}: a call refused because the server lost the session opens another`,
          ).toBe("(no note)");
          expect(setup.runs).toEqual(["get_note"]);
        }
      }),
    { runs: 5, setup: notesServer },
  ),
});
