import { BuildId } from "@executor-js/sdk/core";
import type { RetainedFramework, RetainedWorkerBuild } from "@executor-js/sdk/workerd";
import { Clock, Effect, FiberSet, Tracer } from "effect";
import { TestClock } from "effect/testing";
import {
  cachedRuntimeBuilds,
  cacheRuntimeBuild,
} from "../src/implementation/runtime-build-cache.ts";

export type Answer = "answers" | "never-opens" | "never-matches" | "never-sends-the-body" | "fails";

const never = <A>() => new Promise<A>(() => undefined);

const dataCenterCache = Effect.gen(function* () {
  const entries = new Map<string, string>();
  const writes: Array<string> = [];
  const state: { answer: Answer } = { answer: "answers" };
  const cache = {
    match: async (url: string) => {
      if (state.answer === "never-matches") return never<Response>();
      if (state.answer === "fails") throw new Error("Cache API failed");
      if (state.answer === "never-sends-the-body") return new Response(new ReadableStream());
      const body = entries.get(url);
      return body === undefined ? undefined : new Response(body);
    },
    put: async (url: string, response: Response) => {
      writes.push(url);
      entries.set(url, await response.text());
    },
  };
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const real = Object.getOwnPropertyDescriptor(globalThis, "caches");
      Object.defineProperty(globalThis, "caches", {
        configurable: true,
        value: { open: async () => (state.answer === "never-opens" ? never() : cache) },
      });
      return real;
    }),
    (real) =>
      Effect.sync(() => {
        if (real === undefined) Reflect.deleteProperty(globalThis, "caches");
        else Object.defineProperty(globalThis, "caches", real);
      }),
  );
  return { entries, writes, state };
});

const newBuild = () => {
  const identity = {
    version: "1.0.0",
    sha256: `${crypto.randomUUID()}${crypto.randomUUID()}`.replaceAll("-", ""),
  };
  const framework: RetainedFramework = { ...identity, modules: { "apps.js": "framework" } };
  const record: RetainedWorkerBuild = {
    format: 2,
    mainModule: "app.js",
    modules: { "app.js": "app" },
    framework: identity,
    database: false,
    protocol: 14,
  };
  return { id: BuildId.make(`bld_${crypto.randomUUID()}`), record, framework };
};

const timed = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const from = yield* Clock.currentTimeMillis;
    const running = yield* work.pipe(
      Effect.exit,
      Effect.flatMap((exit) =>
        Effect.map(Clock.currentTimeMillis, (to) => ({ exit, millis: to - from })),
      ),
      Effect.forkChild,
    );
    yield* TestClock.adjust("1 minute");
    const ended = running.pollUnsafe();
    return ended === undefined
      ? { exit: undefined, millis: Number.POSITIVE_INFINITY }
      : yield* ended;
  });

export const buildCaches = Effect.gen(function* () {
  const cache = yield* dataCenterCache;
  const build = newBuild();
  const origin = "https://cloud.test";
  const storage = { reads: new Array<"record" | "framework">(), millis: 0 };
  const read = <A>(part: "record" | "framework", value: A) =>
    Effect.suspend(() => {
      storage.reads.push(part);
      return Effect.sleep(storage.millis).pipe(Effect.as(value));
    });
  const spans: Array<Tracer.NativeSpan> = [];
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });
  const background = yield* FiberSet.make();
  const load = cachedRuntimeBuilds(
    origin,
    {
      record: () => read("record", build.record),
      framework: () => read("framework", build.framework),
    },
    (write) => FiberSet.run(background, write).pipe(Effect.asVoid),
  );
  return {
    cache,
    storage,
    parts: { app: build.record.modules, framework: build.framework.modules },
    load: timed(load(build.id)).pipe(
      Effect.withTracer(tracer),
      Effect.map((loaded) => ({
        ...loaded,
        recorded: Object.fromEntries(
          spans.findLast(({ name }) => name === "runtime.cloud.build.cached")?.attributes ?? [],
        ),
      })),
    ),
    saveAtDeploy: timed(cacheRuntimeBuild(background, origin, build.id, build)),
  };
});
