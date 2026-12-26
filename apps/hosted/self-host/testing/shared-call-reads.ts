import { callLine, makeSharedReads, type SharedReads } from "@executor-js/hosted-server";
import type { AppId } from "@executor-js/sdk/core";
import { Data, Deferred, Effect, Exit, Fiber, Tracer } from "effect";
import { TestClock } from "effect/testing";
import {
  cloudConnections,
  rememberedApps,
  type Policy,
  type SignIn,
  type Slots,
} from "./remembered-apps.ts";

export { cloudConnections };
export type { AppId, SharedReads, SignIn };

export const one: Slots = { service: { scope: "user", cardinality: "one" } };
export const many: Slots = { service: { scope: "user", cardinality: "many" } };
export const only = (pins: ReadonlyArray<string> | undefined, ...apps: ReadonlyArray<AppId>) =>
  ({
    kind: "tools",
    approval: "client",
    apps: apps.map((app, index) => ({
      app,
      tools: { kind: "all" },
      ...(pins === undefined || index > 0
        ? {}
        : { targets: pins.map((id) => ({ kind: "account", id })) }),
    })),
  }) as unknown as Policy;
export const times = (count: number, path = "notes.find") =>
  Array.from({ length: count }, () => path);
export const together = (count: number) =>
  `return await Promise.all(Array.from({ length: ${count} }, () => tools.notes.find({})));`;
export const successes = (answer: string) =>
  (
    JSON.parse(answer) as {
      readonly structuredContent?: {
        readonly execution: { readonly toolCalls: ReadonlyArray<{ readonly outcome: string }> };
      };
    } | null
  )?.structuredContent?.execution.toolCalls.filter(({ outcome }) => outcome === "success").length;
export const outcomeOf = (answer: string) => {
  const { toolCalls, ...program } = (
    JSON.parse(answer) as {
      readonly structuredContent: {
        readonly execution: { readonly toolCalls: ReadonlyArray<object> };
      };
    }
  ).structuredContent.execution;
  return { program, calls: toolCalls.map((call) => JSON.stringify(call)).toSorted() };
};
export const without = (what: RegExp, statements: ReadonlyArray<string>) =>
  statements.filter((text) => !what.test(text));
export const callRecord = /hosted_tool_calls/u;

export const start = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.forkChild(work, { startImmediately: true });

export const watchedLine = () => {
  const line = makeSharedReads(callLine(cloudConnections));
  const seen = {
    arrived: 0,
    expected: [] as Array<{ readonly count: number; readonly arrived: Deferred.Deferred<void> }>,
    sharedReads: 0,
    firstRuns: false,
    afterRead: Effect.void as Effect.Effect<void>,
  };
  const reads: SharedReads = {
    share: (key, alone, together) =>
      Effect.gen(function* () {
        const inLine = yield* start(
          line.share(
            key,
            alone,
            Effect.suspend(() => {
              const { afterRead } = seen;
              seen.afterRead = Effect.void;
              seen.firstRuns = ++seen.sharedReads === 1;
              return together.pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    seen.firstRuns = false;
                  }),
                ),
                Effect.tap(() => afterRead),
              );
            }),
          ),
        );
        seen.arrived += 1;
        for (const { count, arrived } of seen.expected)
          if (seen.arrived >= count) Deferred.doneUnsafe(arrived, Exit.void);
        return yield* Fiber.join(inLine);
      }),
  };
  const holds = Array.from({ length: cloudConnections }, () => Deferred.makeUnsafe<void>());
  return {
    reads,
    firstReadRuns: () => seen.firstRuns,
    afterNextRead: (work: Effect.Effect<void>) => {
      seen.afterRead = work;
    },
    fill: Effect.forEach(
      holds,
      (hold, index) => start(line.share(`held ${index}`, Deferred.await(hold), Effect.void)),
      { discard: true },
    ),
    free: (count: number) =>
      Effect.forEach(holds.splice(0, count), (hold) => Deferred.succeed(hold, undefined), {
        discard: true,
      }),
    arrivals: (count: number) => {
      const arrived = Deferred.makeUnsafe<void>();
      seen.expected.push({ count: seen.arrived + count, arrived });
      return Deferred.await(arrived);
    },
  };
};

export const hosted = Effect.gen(function* () {
  const host = yield* rememberedApps;
  const scope = yield* Effect.scope;
  const [a, b] = [yield* host.ownAccount, yield* host.ownAccount];
  const startHere = <A, E, R>(work: Effect.Effect<A, E, R>) =>
    Effect.forkIn(work, scope, { startImmediately: true });
  const appWith = (slots: Slots, ...linked: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const app = yield* host.addApp("notes");
      yield* host.make([...host.deploy(app, slots), ...host.links(app, { service: linked })]);
      return app;
    });
  const ready = (asks: SignIn, line: SharedReads | undefined) =>
    Effect.gen(function* () {
      const client = yield* host.signIn(asks, line);
      for (const _ of [1, 2]) yield* host.ask(client, "call", "notes.find");
      return client;
    });
  const counting = <A, E, R>(work: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const before = host.counts();
      const result = yield* work;
      const after = host.counts();
      return {
        result,
        batches: after.batches - before.batches,
        shared: after.shared - before.shared,
        missed: after.missed - before.missed,
        ran: after.ran - before.ran,
      };
    });
  return { ...host, a, b, start: startHere, appWith, ready, counting };
});
export type Host = Effect.Success<typeof hosted>;

export const twoWaves = (
  host: Host,
  client: string,
  line: ReturnType<typeof watchedLine>,
  change: Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    const ask = host.ask(client, "call", ...times(5));
    const arrive = Effect.gen(function* () {
      const arrived = line.arrivals(5);
      const fiber = yield* host.start(ask);
      yield* arrived;
      return fiber;
    });
    yield* line.fill;
    const first = yield* arrive;
    const second = yield* Deferred.make<typeof first>();
    line.afterNextRead(
      Effect.gen(function* () {
        yield* Deferred.succeed(second, yield* arrive);
        yield* change;
      }),
    );
    yield* line.free(1);
    const asked = {
      first: yield* Fiber.join(first),
      second: yield* Fiber.join(yield* Deferred.await(second)),
    };
    yield* line.free(cloudConnections);
    return asked;
  });

export const readMillis = 28;
export const pass = (millis: number) => TestClock.adjust(millis);
class ReadFailed extends Data.TaggedError("ReadFailed") {}

export const lineOfReads = () => {
  const world = {
    changes: 0,
    failing: false,
    failed: false,
    lasts: readMillis,
    running: 0,
    most: 0,
  };
  const line = makeSharedReads(callLine(cloudConnections));
  const read = (key: string) =>
    Effect.gen(function* () {
      world.running += 1;
      if (!world.failed) world.most = Math.max(world.most, world.running);
      const { changes, failing, lasts } = world;
      yield* Effect.sleep(lasts);
      if (failing) {
        world.failed = true;
        return yield* new ReadFailed();
      }
      return { key, changes };
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          world.running -= 1;
        }),
      ),
    );
  return { world, ask: (key: string) => start(line.share(key, read(key), read(key))) };
};

export const readsWithSilentOnes = (
  connections: number,
  callers: number,
  silent: ReadonlyArray<number>,
) =>
  Effect.gen(function* () {
    const line = makeSharedReads(callLine(connections));
    let reads = 0;
    const read = Effect.suspend(() => {
      const number = ++reads;
      return silent.includes(number)
        ? Effect.never
        : Effect.as(Effect.sleep(readMillis), `read ${number}`);
    });
    const spans: Array<Tracer.NativeSpan> = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    });
    const before = yield* Effect.forEach(Array.from({ length: connections }), (_, index) =>
      start(line.share(`before ${index}`, Effect.sleep(readMillis), Effect.void)),
    );
    const calls = yield* Effect.forEach(Array.from({ length: callers }), () =>
      start(line.share("a", read, read).pipe(Effect.withSpan("call"), Effect.withTracer(tracer))),
    );
    yield* pass(readMillis);
    yield* Effect.forEach(before, Fiber.join);
    return {
      reads: () => reads,
      answers: Effect.forEach(calls, (call) =>
        Effect.map(
          Effect.sync(() => call.pollUnsafe()),
          (exit) => (exit !== undefined && Exit.isSuccess(exit) ? exit.value : undefined),
        ),
      ),
      marks: () => spans.map((span) => span.attributes.get("executor.mcp.call.shared_read_missed")),
      end: Effect.forEach(calls, Fiber.interrupt, { discard: true }),
    };
  });
