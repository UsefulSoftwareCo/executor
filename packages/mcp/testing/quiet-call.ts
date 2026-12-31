import { Clock, Deferred, Effect, ErrorReporter, Fiber, Stream } from "effect";
import { HttpBody, HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { approvalFor } from "./approved-result.ts";
import { openingWhileQuiet } from "../src/implementation/keep-alive.ts";
import { notesSession } from "./notes-session.ts";

const protocol = "2025-06-18";

const post = (method: string, params: unknown, session?: string) =>
  HttpServerRequest.fromWeb(
    new Request("http://mcp.test/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(session === undefined
          ? {}
          : { "mcp-session-id": session, "mcp-protocol-version": protocol }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
const initialize = () =>
  post("initialize", {
    protocolVersion: protocol,
    capabilities: { elicitation: {} },
    clientInfo: { name: "test", version: "1" },
  });

interface Seen {
  head:
    | {
        readonly status: number;
        readonly type: string | undefined;
        readonly session: string | undefined;
        readonly protocol: string | undefined;
        readonly after: number;
      }
    | undefined;
  readonly pieces: Array<{ readonly text: string; readonly after: number }>;
}

const send = (
  http: Effect.Success<ReturnType<typeof notesSession>>["http"],
  request: HttpServerRequest.HttpServerRequest,
) =>
  Effect.gen(function* () {
    const began = yield* Clock.currentTimeMillis;
    const seconds = Effect.map(Clock.currentTimeMillis, (now) => (now - began) / 1_000);
    const opened = yield* Deferred.make<HttpServerResponse.HttpServerResponse>();
    const seen: Seen = { head: undefined, pieces: [] };
    const read = (piece: Uint8Array) =>
      Effect.map(seconds, (after) => {
        seen.pieces.push({ text: new TextDecoder().decode(piece), after });
      });
    const handling = yield* Effect.forkScoped(
      HttpEffect.toHandled(http, (_request, response) =>
        Effect.suspend(() => Deferred.succeed(opened, HttpEffect.scopeTransferToStream(response))),
      ).pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, request)),
      { startImmediately: true },
    );
    const reading = yield* Effect.forkScoped(
      Effect.gen(function* () {
        const { status, headers, body } = yield* Deferred.await(opened);
        seen.head = {
          status,
          type: headers["content-type"],
          session: headers["mcp-session-id"],
          protocol: headers["mcp-protocol-version"],
          after: yield* seconds,
        };
        if (body instanceof HttpBody.Stream) yield* Stream.runForEach(body.stream, read);
        else if (body instanceof HttpBody.Uint8Array) yield* read(body.body);
      }),
      { startImmediately: true },
    );
    return {
      seen,
      ended: Fiber.join(reading),
      leave: Effect.suspend(() => Fiber.interrupt(seen.head === undefined ? handling : reading)),
    };
  });

const pass = (seconds: number) =>
  Effect.gen(function* () {
    for (let passed = 0; passed < seconds; passed += 1) yield* TestClock.adjust("1 second");
  });

const prompted = ({ pieces }: Seen) =>
  Effect.gen(function* () {
    for (let turn = 0; turn < 1_000; turn += 1) {
      if (pieces.some(({ text }) => text.includes("elicitation/create"))) return;
      yield* Effect.promise(() => new Promise<void>((done) => setImmediate(done)));
    }
  });

export const quietCall = (
  takes: number,
  { asks = false, leavesAfter }: { readonly asks?: boolean; readonly leavesAfter?: number } = {},
) =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const stopped = yield* Deferred.make<"finished" | "cancelled">();
    const { http } = yield* notesSession(
      {
        callTool: ({ app, input }) =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Effect.sleep(takes * 1_000)),
            Effect.as(
              asks
                ? approvalFor(app, input)
                : { status: "completed" as const, value: "the answer" },
            ),
            Effect.onExit((exit) =>
              Deferred.succeed(stopped, exit._tag === "Success" ? "finished" : "cancelled"),
            ),
          ),
        resumeInvocation: () => Effect.die("nobody answers the approval"),
      },
      asks ? "native" : "model",
    );
    const opening = yield* send(http, initialize());
    yield* opening.ended;
    const { seen, ended, leave } = yield* send(
      http,
      post(
        "tools/call",
        { name: "execute", arguments: { code: "return await tools.notes.read({});" } },
        opening.seen.head?.session,
      ),
    );
    yield* Deferred.await(started);
    yield* pass(leavesAfter ?? takes);
    if (asks) yield* prompted(seen);
    yield* asks || leavesAfter !== undefined ? leave : ended;
    return { ...seen, tool: yield* Deferred.await(stopped) };
  }).pipe(Effect.scoped);

export const slowInitialize = (takes: number) =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const listing: { wait: Effect.Effect<void> } = { wait: Effect.void };
    const { http } = yield* notesSession(
      {
        listApps: () =>
          Effect.as(
            Effect.suspend(() => listing.wait),
            [],
          ),
        callTool: () => Effect.die("nobody calls a tool"),
        resumeInvocation: () => Effect.die("nobody asks for approval"),
      },
      "model",
      {},
      "optimized",
    );
    listing.wait = Effect.andThen(
      Deferred.succeed(started, undefined),
      Effect.sleep(takes * 1_000),
    );
    const { seen, ended } = yield* send(http, initialize());
    yield* Deferred.await(started);
    yield* pass(takes);
    yield* ended;
    return seen;
  }).pipe(Effect.scoped);

export const brokenAnswer = (
  takes: number,
  broken: "stops" | "answers 500",
  ids: ReadonlyArray<string | number>,
) =>
  Effect.gen(function* () {
    const reports = { count: 0 };
    const answer = Effect.andThen(
      Effect.sleep(takes * 1_000),
      broken === "stops"
        ? Effect.die(new Error("the handler broke"))
        : Effect.succeed(HttpServerResponse.empty({ status: 500 })),
    );
    const reading = yield* Effect.forkScoped(
      Effect.gen(function* () {
        const { status, body } = yield* openingWhileQuiet(answer, ids).pipe(
          Effect.provide(
            ErrorReporter.layer([
              ErrorReporter.make(() => {
                reports.count += 1;
              }),
            ]),
          ),
        );
        const text =
          body instanceof HttpBody.Stream
            ? yield* Stream.mkString(Stream.decodeText(body.stream))
            : "";
        return { status, text };
      }),
      { startImmediately: true },
    );
    yield* pass(takes);
    return { ...(yield* Fiber.join(reading)), reports: reports.count };
  }).pipe(Effect.scoped);
