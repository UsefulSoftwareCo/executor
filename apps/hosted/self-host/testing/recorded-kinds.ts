import type { ClockControl } from "@executor-js/lab";
import type { AppId } from "@executor-js/sdk/core";
import { Clock, Deferred, Effect, Fiber } from "effect";
import { rememberedApps, type Way } from "./remembered-apps.ts";

export type Listed = "find" | "write";
export const kindOf = { find: "query", write: "mutation" } as const;
const kindWait = "50 millis";

export const hosted = Effect.gen(function* () {
  const host = yield* rememberedApps;
  const knownApp = Effect.gen(function* () {
    yield* host.clear;
    const app: AppId = yield* host.addApp("notes");
    const client = yield* host.signIn({}, undefined);
    yield* host.ask(client, "call", "notes.find");
    yield* host.make(host.deploy(app, {}));
    const earlier = new Set((yield* host.recorded(client)).map(({ id }) => id));
    return {
      client,
      recorded: Effect.map(host.recorded(client), (all) =>
        all.filter(({ id }) => !earlier.has(id)),
      ),
    };
  });
  const whileUnlisted = <A, E, R>(work: (list: Effect.Effect<void>) => Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const listed = yield* Deferred.make<void>();
      const list = Effect.asVoid(Deferred.succeed(listed, undefined));
      return yield* host
        .whileListing(
          Deferred.await(listed),
          work(
            Effect.andThen(
              list,
              Effect.suspend(() => host.backgroundWork),
            ),
          ),
        )
        .pipe(Effect.ensuring(list));
    });
  const asking = (
    clock: ClockControl & { readonly clock: Clock.Clock },
    client: string,
    by: Way,
    tools: ReadonlyArray<Listed>,
  ) =>
    Effect.gen(function* () {
      const asked = yield* Effect.forkChild(
        host
          .ask(client, by, ...tools.map((tool) => `notes.${tool}`))
          .pipe(Effect.provideService(Clock.Clock, clock.clock)),
        { startImmediately: true },
      );
      const over = Effect.as(Fiber.await(asked), false);
      const waits = Effect.raceFirst(over, Effect.as(clock.sleeping(kindWait), true));
      const held = yield* waits;
      return {
        held,
        answer: Effect.gen(function* () {
          while (yield* waits) yield* clock.advance(kindWait);
          return yield* Fiber.join(asked);
        }),
      };
    });
  return { ...host, knownApp, whileUnlisted, asking };
});
