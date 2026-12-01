import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Context, Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { json, now, packageDir, request, serve, type Server } from "../support/apps-next.ts";

class First extends Context.Service<First, Server>()("e2e/apps-next-many/First") {
  static readonly layer = Layer.effect(First, serve(`${packageDir}/example`)).pipe(
    Layer.provide(NodeServices.layer),
    Layer.provideMerge(FetchHttpClient.layer),
  );
}
class Second extends Context.Service<Second, Server>()("e2e/apps-next-many/Second") {
  static readonly layer = Layer.effect(Second, serve(`${packageDir}/example`)).pipe(
    Layer.provide(NodeServices.layer),
    Layer.provideMerge(FetchHttpClient.layer),
  );
}

interface HostLook {
  readonly alarm: number | null;
  readonly inAlarm: boolean;
  readonly open: number;
  readonly wake: number | null;
  readonly recheck: number | null;
  readonly log: ReadonlyArray<{
    readonly event: string;
    readonly detail: unknown;
    readonly at: number;
  }>;
}

const settled = (state: HostLook) =>
  !state.inAlarm && state.open === 0 && state.alarm !== null && state.wake !== null;

const perProcess = 150;
const batch = 10;

const appsOn = (server: Server, prefix: string) =>
  Effect.gen(function* () {
    const names = Array.from({ length: perProcess }, (_, i) => `${prefix}${i}`);
    const as = (name: string) => ({ headers: { "x-test-app": name } });
    yield* Effect.forEach(
      names,
      (name) =>
        Effect.andThen(
          request(`${server.origin}/__host/migrate`, as(name)),
          request(`${server.origin}/__host/wake`, as(name)),
        ),
      { concurrency: batch, discard: true },
    );
    const look = (name: string) =>
      json(`${server.origin}/__host/state`, as(name)) as Effect.Effect<
        HostLook,
        never,
        HttpClient.HttpClient
      >;
    const unsettled = (names: ReadonlyArray<string>) =>
      Effect.map(
        Effect.forEach(names, (name) => Effect.map(look(name), (state) => [name, state] as const), {
          concurrency: batch,
        }),
        (looks) => looks.filter(([, state]) => !settled(state)).map(([name]) => name),
      );
    const watch = (names: ReadonlyArray<string>, ms: number) =>
      Effect.gen(function* () {
        const deadline = (yield* now) + ms;
        let left = names;
        while (left.length > 0 && (yield* now) < deadline) {
          yield* Effect.sleep("1 second");
          left = yield* unsettled(left);
        }
        return left;
      });
    const late = yield* watch(names, 120_000);
    const lost = yield* watch(late, 60_000);
    const evidence = yield* Effect.forEach(lost, (name) =>
      Effect.map(look(name), (state) => ({
        name,
        alarm: state.alarm,
        inAlarm: state.inAlarm,
        open: state.open,
        wake: state.wake,
        recheck: state.recheck,
        log: state.log.slice(-12),
      })),
    );
    const settledNames = names.filter((name) => !lost.includes(name));
    const unscheduled = yield* Effect.forEach(
      settledNames,
      (name) =>
        Effect.map(
          json(`${server.origin}/__host/status`, as(name)) as Effect.Effect<
            { value: { next: number | null } },
            never,
            HttpClient.HttpClient
          >,
          (status) => [name, status.value.next] as const,
        ),
      { concurrency: batch },
    );
    return {
      late: late.filter((name) => !lost.includes(name)),
      lost: evidence,
      unscheduled: unscheduled.filter(([, next]) => next === null).map(([name]) => name),
    };
  });

layer(Layer.mergeAll(First.layer, Second.layer), {
  excludeTestServices: true,
  timeout: "600 seconds",
})("many apps under the idle rule", (it) => {
  it.effect(
    "keeps every app's next scheduled run stored and its alarm armed",
    () =>
      Effect.gen(function* () {
        const [first, second] = yield* Effect.all(
          [appsOn(yield* First, "a"), appsOn(yield* Second, "b")],
          { concurrency: 2 },
        );
        const late = [...first.late, ...second.late];
        if (late.length > 0)
          yield* Effect.log(
            `settled after 120 s, without any request touching them: ${late.join(", ")}`,
          );
        expect({ lost: [...first.lost, ...second.lost] }).toEqual({ lost: [] });
        expect([...first.unscheduled, ...second.unscheduled]).toEqual([]);
      }),
    600_000,
  );
});
