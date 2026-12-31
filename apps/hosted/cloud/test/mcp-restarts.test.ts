import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit, Option, Schema, Stream } from "effect";
import { McpProtocol, McpServer } from "effect/ai";
import { HttpBody, HttpRouter, HttpServerResponse } from "effect/http";
import { answerRestart, labelRestart } from "../src/implementation/mcp-forward.ts";
import { startGateway } from "../testing/client-left/workerd.ts";
import { productionFlags } from "../testing/production-workers.ts";
import { startSessionServer } from "../testing/client-left/session-server.ts";
import declarations from "./mcp-restarts.verifies.ts";

const setup = Effect.gen(function* () {
  const flags = yield* productionFlags("Api");
  const server = yield* Effect.acquireRelease(
    Effect.promise(() => startSessionServer()),
    ({ stop }) => Effect.promise(stop),
  );
  return yield* Effect.acquireRelease(
    Effect.promise(() => startGateway(flags, server.port)),
    (gateway) => Effect.promise(() => gateway.stop()),
  );
});

const failures = {
  memory: "Durable Object's isolate exceeded its memory limit and was reset.",
  update: "Durable Object reset because its code was updated.",
  busy: "Durable Object is overloaded. Requests queued for too long.",
  inactive:
    "Connection closed: this Durable Object instance is no longer active. Reconnect or retry the request.",
  lost: "Network connection lost.",
  other: "Durable Object reset because it broke.",
} as const;
const explains = {
  memory: "ran out of memory",
  update: "Executor was updated",
  inactive: "was interrupted",
  lost: "was interrupted",
} as const;
const Answers = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({ id: Schema.Number, error: Schema.Struct({ message: Schema.String }) }),
    Schema.Array(
      Schema.Struct({ id: Schema.Number, error: Schema.Struct({ message: Schema.String }) }),
    ),
  ]),
);
const answeredBySession = (
  broken: Effect.Effect<HttpServerResponse.HttpServerResponse, never, never>,
) =>
  labelRestart(broken).pipe(
    Effect.catchCause(() => Effect.succeed(HttpServerResponse.empty({ status: 500 }))),
  );
const Message = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.optional(Schema.String),
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.Struct({ code: Schema.Number, message: Schema.String })),
});
const Messages = Schema.fromJsonString(Schema.Union([Schema.Array(Message), Message]));
const messagesIn = (text: string) =>
  text
    .split("\n\n")
    .filter((part) => part.startsWith("data: "))
    .flatMap((part) =>
      Schema.decodeOption(Messages)(part.slice("data: ".length)).pipe(Option.toArray),
    )
    .flat();
const RequestId = Schema.Union([
  Schema.Int.check(Schema.isGreaterThan(0)),
  Schema.String.check(Schema.isMaxLength(12)),
]);
const writtenAnswer = (id: string | number) =>
  Effect.acquireUseRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        McpServer.layerHttp({
          name: "Executor",
          version: "0.1.0",
          path: "/mcp",
          protocols: [McpProtocol.v2025_06_18],
        }),
        { disableLogger: true },
      ),
    ),
    ({ handler }) =>
      Effect.promise(async () => {
        const response = await handler(
          new Request("http://localhost/mcp", {
            method: "POST",
            headers: {
              accept: "application/json, text/event-stream",
              "content-type": "application/json",
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id,
              method: "initialize",
              params: {
                protocolVersion: "2025-06-18",
                capabilities: {},
                clientInfo: { name: "test", version: "1" },
              },
            }),
          }),
        );
        return `data: ${(await response.text()).trim()}\n\n`;
      }),
    ({ dispose }) => Effect.promise(dispose),
  );
const brokenAfter = (bytes: Uint8Array, size: number) => {
  const chunks = Array.from({ length: Math.ceil(bytes.length / size) }, (_, index) =>
    bytes.slice(index * size, (index + 1) * size),
  );
  return HttpServerResponse.stream(
    Stream.fromIterable(chunks).pipe(Stream.concat(Stream.die(new Error(failures.lost)))),
    { contentType: "text/event-stream" },
  );
};
const event = "data: {}\n\n";
const comment = ": waiting";
const opened = ": keep-alive\n\n";

tests(declarations, {
  "say-what-happened": property(
    {
      failure: Schema.Literals(["memory", "update", "busy", "inactive", "lost", "other", "none"]),
      seen: Schema.Literals(["in the session", "at the gateway", "while streaming"]),
      sent: Schema.Literals([event, comment]),
      count: Schema.Literals([0, 1, 2]),
    },
    ({ failure, seen, sent, count }) =>
      Effect.gen(function* () {
        const ids = Array.from({ length: count }, (_, index) => index + 7);
        const fails = failure === "none" ? undefined : new Error(failures[failure]);
        const streamed = HttpServerResponse.fromWeb(
          new Response(null, { status: 200, headers: { "content-type": "text/event-stream" } }),
        ).pipe(
          HttpServerResponse.setBody(
            HttpBody.stream(
              Stream.make(new TextEncoder().encode(sent)).pipe(
                Stream.concat(fails === undefined ? Stream.empty : Stream.die(fails)),
              ),
              "text/event-stream",
            ),
          ),
        );
        const broken =
          fails === undefined || seen === "while streaming"
            ? Effect.succeed(streamed)
            : Effect.die(fails);
        const answered = yield* (
          seen === "in the session" ? answeredBySession(broken) : broken
        ).pipe(answerRestart({ batch: count > 1, ids }), Effect.exit);
        const unknown = failure === "other" || (failure === "lost" && seen === "in the session");
        const explained = unknown || failure === "busy" || failure === "none" ? undefined : failure;
        if (failure === "busy" && seen !== "while streaming") {
          const text = Exit.isSuccess(answered)
            ? yield* Effect.promise(() => HttpServerResponse.toWeb(answered.value).text())
            : undefined;
          if (seen === "in the session") {
            expect(Exit.isSuccess(answered) && answered.value.status).toBe(500);
            expect(text).toBe("");
            return;
          }
          if (count === 0) {
            expect(text).toBe(undefined);
            return;
          }
          const answers = [Schema.decodeUnknownSync(Answers)(text)].flat();
          expect(answers.map(({ id }) => id)).toEqual(ids);
          for (const { error } of answers) {
            expect(error.message).toContain("refused before it started");
            expect(error.message).toContain("try again");
          }
          return;
        }

        if (unknown && seen === "in the session") {
          expect(Exit.isSuccess(answered) && answered.value.status).toBe(500);
          const text = Exit.isSuccess(answered)
            ? yield* Effect.promise(() => HttpServerResponse.toWeb(answered.value).text())
            : undefined;
          expect(text).toBe("");
          return;
        }
        if (Exit.isFailure(answered)) {
          expect(seen).not.toBe("while streaming");
          expect(unknown || (count === 0 && seen === "at the gateway")).toBe(true);
          return;
        }
        expect(answered.value.headers["x-executor-session-restarted"]).toBe(undefined);
        const read = yield* Effect.exit(
          Effect.promise(() => HttpServerResponse.toWeb(answered.value).text()),
        );
        if (seen === "while streaming" && fails !== undefined && (count === 0 || !explained)) {
          expect(Exit.isFailure(read)).toBe(true);
          return;
        }
        const text = Exit.isSuccess(read) ? read.value : "";
        if (explained === undefined) {
          expect(text).toBe(sent);
          return;
        }
        if (count === 0) {
          expect(answered.value.status).toBe(500);
          return;
        }
        expect(answered.value.status).toBe(200);
        expect(text.startsWith(seen === "while streaming" ? sent : "")).toBe(true);
        const messages =
          seen === "while streaming"
            ? text
                .split("\n\n")
                .filter((part) => part.startsWith("data: ") && part !== event.trim())
                .map((part) => Schema.decodeSync(Answers)(part.slice("data: ".length)))
            : [Schema.decodeSync(Answers)(text)];
        const answers = messages.flat();
        expect(answers.map(({ id }) => id)).toEqual(ids);
        for (const { error } of answers) {
          expect(error.message).toContain(explains[explained]);
          expect(error.message).toContain("check current state before running the same work again");
        }
      }),
    { runs: 160 },
  ),
  "one-answer-per-request": property(
    {
      ids: Schema.Array(RequestId).check(Schema.isBetweenLength(1, 3), Schema.isUnique()),
      outcome: Schema.Literals(["result", "error"]),
      together: Schema.Boolean,
      size: Schema.Literals([1, 7, 100_000]),
    },
    ({ ids, outcome, together, size }) =>
      Effect.gen(function* () {
        const own = {
          result: { result: { rows: [{ text: '{"id":1}\n\n' }, {}] } },
          error: { error: { code: -32000, message: "The app failed." } },
        }[outcome];
        const line = (message: unknown) => `data: ${JSON.stringify(message)}\n\n`;
        const answers = ids.map((id) => ({ jsonrpc: "2.0", id, ...own }));
        const lines = [
          line({ jsonrpc: "2.0", method: "notifications/progress", params: {} }),
          line({ jsonrpc: "2.0", id: ids[0], method: "elicitation/create", params: {} }),
          ...(together ? [line(answers)] : answers.map(line)),
        ];
        const bytes = new TextEncoder().encode(lines.join(""));
        const cutAt = (cut: number) =>
          Effect.gen(function* () {
            const sent = bytes.subarray(0, cut);
            const text = yield* Effect.succeed(brokenAfter(sent, size)).pipe(
              answerRestart({ batch: ids.length > 1, ids }),
              Effect.flatMap((response) =>
                Effect.promise(() => HttpServerResponse.toWeb(response).text()),
              ),
            );
            const passed = new TextDecoder().decode(sent).split("\n").length - 1;
            const whole = Math.floor((passed + 1) / 2) - 2;
            const answered = Math.max(0, together && whole > 0 ? ids.length : whole);
            const received = messagesIn(text).filter(({ method }) => method === undefined);
            expect(received.map(({ id }) => id)).toEqual(ids);
            for (const [index, message] of received.entries())
              if (index < answered) expect(message).toMatchObject(own);
              else expect(message.error?.message).toContain("was interrupted");
            if (cut === bytes.length) expect(text).toBe(lines.join(""));
          });
        yield* Effect.forEach(
          Array.from({ length: bytes.length + 1 }, (_, cut) => cut),
          cutAt,
          { discard: true },
        );
      }),
    { runs: 10 },
  ),
  "the-servers-own-answer-counts": property(
    { id: RequestId },
    ({ id }) =>
      Effect.gen(function* () {
        const answer = yield* writtenAnswer(id);
        const text = yield* Effect.succeed(brokenAfter(new TextEncoder().encode(answer), 64)).pipe(
          answerRestart({ batch: false, ids: [id] }),
          Effect.flatMap((response) =>
            Effect.promise(() => HttpServerResponse.toWeb(response).text()),
          ),
        );
        expect(messagesIn(answer)).toMatchObject([{ id, result: {} }]);
        expect(text).toBe(answer);
      }),
    { runs: 5 },
  ),
  "a-session-server-that-dies-says-so": property(
    {},
    (_, { setup: gateway }) =>
      Effect.gen(function* () {
        const ask = (name: string, ids: ReadonlyArray<number>) => {
          const requests = ids.map((id) => ({
            jsonrpc: "2.0",
            id,
            method: "tools/call",
            params: { name },
          }));
          return Effect.promise(() => gateway.served(requests.length > 1 ? requests : requests[0]));
        };
        expect((yield* ask("lookup", [7])).text).toContain('"result"');
        for (const ids of [[7], [7, 8]]) {
          const waiting = yield* ask("dies", ids);
          expect(waiting.status).toBe(200);
          const answers = [Schema.decodeSync(Answers)(waiting.text)].flat();
          const streaming = yield* ask("dies while streaming", ids);
          expect(streaming.text.startsWith(event)).toBe(true);
          const streamed = streaming.text
            .slice(event.length)
            .trim()
            .split("\n\n")
            .map((part) => Schema.decodeSync(Answers)(part.slice("data: ".length)))
            .flat();
          for (const answered of [answers, streamed]) {
            expect(answered.map(({ id }) => id)).toEqual(ids);
            for (const { error } of answered) {
              expect(error.message).toContain("was interrupted");
              expect(error.message).toContain(
                "check current state before running the same work again",
              );
            }
          }
        }
      }),
    { setup, runs: 1 },
  ),
  "an-opened-call-ends-as-what-happened": property(
    {},
    (_, { setup: gateway }) =>
      Effect.gen(function* () {
        const ask = (name: string, method = "tools/call") => ({
          jsonrpc: "2.0",
          id: 7,
          method,
          params: { name },
        });
        const explained = (text: string) => {
          expect(text.startsWith(opened)).toBe(true);
          const answer = Schema.decodeSync(Answers)(
            text.slice(opened.length).trim().slice("data: ".length),
          );
          expect(answer).toMatchObject({ id: 7 });
          expect(JSON.stringify(answer)).toContain("was interrupted");
          expect(JSON.stringify(answer)).toContain(
            "check current state before running the same work again",
          );
        };
        for (const method of ["tools/call", "subscriptions/listen"]) {
          const died = yield* Effect.promise(() => gateway.served(ask("dies while quiet", method)));
          explained(died.text);
          expect((yield* Effect.promise(() => gateway.closed())).at(-1)).toMatchObject({
            "rpc.method": method,
            "executor.mcp.stream.phase": "gateway",
            "executor.mcp.stream.outcome": "failed",
            "executor.mcp.stream.failure": "disconnected",
          });
        }

        const before = (yield* Effect.promise(() => gateway.closed())).length;
        const inactive = yield* Effect.promise(() =>
          gateway.served(ask("inactive while quiet"), "session"),
        );
        explained(inactive.text);
        const since = (yield* Effect.promise(() => gateway.closed())).slice(before);
        expect(since.filter(({ span }) => span === "mcp.answer.lost")).toEqual([
          {
            span: "mcp.answer.lost",
            within: "mcp.session.request",
            "executor.mcp.refused": "session-interrupted",
          },
        ]);

        const left = yield* Effect.promise(() => gateway.leavesOnceOpened(ask("while quiet")));
        expect(left.opened).toBe(opened);
        expect(left.handled).toMatchObject({ status: 200 });
        expect(left.handled).not.toHaveProperty("failure");
        expect(left.closed).toMatchObject({
          "rpc.method": "tools/call",
          "executor.mcp.stream.outcome": "interrupted",
        });
      }),
    { setup, runs: 1 },
  ),
});
