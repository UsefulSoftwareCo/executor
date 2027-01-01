import { CurrentMcpExecution } from "@executor-js/mcp";
import { TelemetryDrainScope } from "@executor-js/telemetry";
import { makeDurableObjectBridge } from "alchemy/Cloudflare/Bridge";
import { DurableObjectEventScope } from "alchemy/Cloudflare";
import { Clock, Context, Effect, Fiber, Layer, Logger, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import { HttpServerError, HttpServerRequest, HttpServerResponse } from "effect/http";
import { openingWhileQuiet } from "../../../../packages/mcp/src/implementation/keep-alive.ts";
import { answersBeforeItEnds } from "../src/infrastructure/after-answer.ts";
import {
  CurrentRequest,
  ObjectRequests,
  objectRequest,
  ServedRequest,
} from "../src/infrastructure/served-request.ts";

export interface SessionAnswer {
  readonly body: "empty" | "text" | "refused" | "stream";
  readonly text: string;
  readonly breaks: boolean;
}

const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const within = async (turns: number, reached: () => boolean) => {
  for (let left = turns; left > 0 && !reached(); left -= 1) await turn();
  return reached();
};

const signal = () => {
  let send = () => {};
  const sent = new Promise<void>((resolve) => {
    send = resolve;
  });
  return { send, sent };
};

const respond = ({ body, text }: SessionAnswer) =>
  Effect.gen(function* () {
    if (body === "refused")
      return yield* new HttpServerError.HttpServerError({
        reason: new HttpServerError.RouteNotFound({
          request: yield* HttpServerRequest.HttpServerRequest,
        }),
      });
    if (body === "empty") return HttpServerResponse.empty();
    return body === "text"
      ? HttpServerResponse.text(text)
      : HttpServerResponse.stream(Stream.succeed(new TextEncoder().encode(text)), {
          contentType: "text/event-stream",
        });
  });

const startSession = (asked: SessionAnswer) => {
  const steps: Array<string> = [];
  const logged: Array<string> = [];
  const refreshed: Array<true> = [];
  const step = (name: string) => Effect.sync(() => void steps.push(name));
  const records: Array<ReturnType<typeof signal>> = [];
  const finished = signal();
  const served: Array<ServedRequest> = [];
  const requests = new ObjectRequests();
  const handler = Effect.gen(function* () {
    yield* Effect.addFinalizer(() => step("connections released"));
    yield* Effect.addFinalizer(() =>
      Effect.andThen(
        Effect.promise(() => finished.sent),
        asked.breaks ? Effect.die(new Error("background work broke")) : step("work ended"),
      ),
    );
    const drain = yield* TelemetryDrainScope;
    if (drain !== undefined) yield* Scope.addFinalizer(drain, step("analytics sent"));
    const request = yield* CurrentRequest;
    if (request !== undefined) {
      const recorded = signal();
      records.push(recorded);
      served.push(request);
      const program = served[0] ?? request;
      yield* program.answerAfter(Effect.promise(() => recorded.sent));
      yield* Effect.forkDetach(
        Effect.andThen(
          program.untilAnswered(),
          Effect.sync(() => void refreshed.push(true)),
        ),
      );
    }
    return yield* respond(asked);
  }).pipe(
    objectRequest(requests, DurableObjectEventScope),
    Effect.provide(
      Logger.layer([Logger.make(({ message }) => void logged.push(String([message].flat()[0])))]),
    ),
  );
  const waits: Array<Promise<boolean>> = [];
  const context = {
    storage: { sql: {} },
    waitUntil: (promise: Promise<unknown>) => {
      waits.push(
        promise.then(
          () => false,
          () => true,
        ),
      );
    },
    blockConcurrencyWhile: (run: () => unknown) => run(),
  };
  const Host = makeDurableObjectBridge(
    class {
      readonly ctx = context;
    } as never,
    {
      stack: { name: "session-answers", stage: "test" },
      entrypoint: Effect.succeed({
        RuntimeContext: {
          shape: () => ({}),
          telemetry: Layer.effectDiscard(Effect.addFinalizer(() => step("telemetry exported"))),
          exports: Effect.succeed({
            Session: {
              services: Context.empty(),
              constructor: Effect.succeed(Effect.succeed({ fetch: handler })),
            },
          }),
        },
      }),
    },
  )("Session");
  const host = new Host(context, {}) as never as { fetch: (request: Request) => Promise<Response> };
  const ask = () => host.fetch(new Request("http://session.test/"));
  return { ask, steps, logged, refreshed, records, finished, waits };
};

const quietly = async <A>(run: () => Promise<A>) => {
  const { log } = console;
  console.log = () => {};
  try {
    return await run();
  } finally {
    console.log = log;
  }
};

export const answerWithWorkLeft = (asked: SessionAnswer) =>
  quietly(async () => {
    const { ask, steps, logged, refreshed, records, finished, waits } = startSession(asked);
    let read: { readonly status: number; readonly text: string } | undefined;
    let opened = false;
    const reading = ask().then(async (response) => {
      opened = true;
      read = { status: response.status, text: await response.text() };
    });
    await within(50, () => opened && refreshed.length > 0);
    const beforeRecord = { opened, refreshing: refreshed.length > 0 };
    records[0]?.send();
    const beforeWork = await within(200, () => read !== undefined);
    const refreshing = await within(50, () => refreshed.length === 1);
    const early = [...steps];
    finished.send();
    await reading;
    await within(200, () => steps.includes("telemetry exported"));
    return {
      beforeRecord,
      beforeWork,
      refreshing,
      early,
      ...read,
      steps,
      logged,
      broke: (await Promise.all(waits)).includes(true),
    };
  });

const plain: SessionAnswer = { body: "text", text: "{}", breaks: false };

const asking = ({ ask, records }: ReturnType<typeof startSession>) => {
  const at = records.length;
  const state = { sent: false };
  const answer = ask().then(() => {
    state.sent = true;
  });
  return { answer, state, record: () => records[at]?.send() };
};

export const answerWhileAnEarlierProgramRecords = () =>
  quietly(async () => {
    const session = startSession(plain);
    const first = asking(session);
    await within(50, () => session.records.length === 1);
    first.record();
    await first.answer;
    const second = asking(session);
    const beforeRecord = await within(50, () => second.state.sent);
    second.record();
    const beforeWork = await within(200, () => second.state.sent);
    session.finished.send();
    await second.answer;
    await Promise.all(session.waits);
    return { beforeRecord, beforeWork };
  });

export const answerAfterLeaving = (unfinished: number) =>
  quietly(async () => {
    const session = startSession(plain);
    const next = async () => {
      const at = session.records.length;
      const asked = asking(session);
      await within(50, () => session.records.length > at);
      asked.record();
      return asked;
    };
    for (let left = unfinished; left > 0; left -= 1) await (await next()).answer;
    const last = await next();
    const beforeWork = await within(200, () => last.state.sent);
    session.finished.send();
    await last.answer;
    await turn();
    await Promise.all(session.waits);
    return { beforeWork };
  });

export const leavesForAfterTheAnswer = (from: "program" | "direct call", served: "chat" | "page") =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const request =
      served === "chat" ? new ObjectRequests().serve(scope) : new ServedRequest(scope, undefined);
    const applies = answersBeforeItEnds.pipe(
      Effect.provideService(CurrentMcpExecution, from === "program" ? "program" : undefined),
      Effect.provideService(CurrentRequest, request),
    );
    const before = yield* applies;
    yield* request.answered;
    return { before, after: yield* applies };
  }).pipe(Effect.scoped);

export const startsAfter = (answeredAt: number) =>
  Effect.gen(function* () {
    const request = new ObjectRequests().serve(yield* Effect.scope);
    const began = yield* Clock.currentTimeMillis;
    const waiting = yield* Effect.forkChild(
      Effect.andThen(request.untilAnswered(), Clock.currentTimeMillis),
    );
    yield* TestClock.adjust(answeredAt);
    yield* request.answered;
    yield* TestClock.adjust(60_000);
    return (yield* Fiber.join(waiting)) - began;
  }).pipe(Effect.scoped);

export const answersWhileRecording = (finishedAt: number) =>
  Effect.gen(function* () {
    const event = yield* Effect.scope;
    const call = Effect.gen(function* () {
      yield* (yield* CurrentRequest)?.answerAfter(Effect.never) ?? Effect.void;
      yield* Effect.sleep(finishedAt);
      return HttpServerResponse.text("{}");
    });
    const began = yield* Clock.currentTimeMillis;
    const answering = yield* Effect.forkChild(
      openingWhileQuiet(call, [1]).pipe(
        objectRequest(new ObjectRequests(), Effect.succeed(event)),
        Effect.flatMap(({ body }) =>
          Effect.map(Clock.currentTimeMillis, (now) => ({ body: body._tag, after: now - began })),
        ),
      ),
    );
    yield* TestClock.adjust(60_000);
    return yield* Fiber.join(answering);
  }).pipe(Effect.scoped);
