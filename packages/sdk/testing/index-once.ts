import { Clock, Effect, Exit, Fiber } from "effect";
import { TestClock } from "effect/testing";
import {
  type BackgroundWork,
  declarationLimits,
  defaultToolListingPolicy,
  type DurableWrite,
} from "../src/contracts/declarations.ts";
import { makeDeclarationCache } from "../src/implementation/declarations.ts";
import { makeListings, type ToolListing } from "../src/implementation/listings.ts";

const catalog = { version: "dpl_one", accounts: { app: {}, user: {} } };
const listing = () =>
  ({
    catalog,
    routers: [],
    items: [{ app: "app_one", version: "dpl_one", name: "read", inputSchema: { type: "object" } }],
  }) as unknown as ToolListing;
const state = { app: { id: "app_one" }, version: { id: "dpl_one" } } as never;

export const sessionsSearching = (times: {
  readonly loadMs: number;
  readonly saveMs: number;
  readonly writeMs: number;
  readonly nextWriteMs?: number;
  readonly failures: number;
}) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const cache = makeDeclarationCache(declarationLimits);
    const seen = { built: 0, writes: 0, writing: 0, mostWriting: 0, saved: 0 };
    const background: BackgroundWork = (work) => Effect.as(Effect.forkIn(work, scope), true);
    const write = Effect.gen(function* () {
      seen.writes += 1;
      const failing = seen.writes <= times.failures;
      seen.writing += 1;
      seen.mostWriting = Math.max(seen.mostWriting, seen.writing);
      const first = seen.writes === 1;
      yield* Effect.sleep(first ? times.writeMs : (times.nextWriteMs ?? times.writeMs)).pipe(
        Effect.ensuring(Effect.sync(() => (seen.writing -= 1))),
      );
      if (failing) return yield* Effect.fail({ _tag: "StorageError" });
      seen.saved += 1;
    });
    const session = () =>
      makeListings({
        cache,
        background,
        resolveAccount: undefined as never,
        policy: defaultToolListingPolicy,
        search: {
          write: () => write,
          listing: () => Effect.succeed(undefined),
        } as never,
        declarations: {
          key: () => Effect.succeed("app_one"),
          authorize: () => Effect.void,
          followChanges: () => Effect.void,
          recall: () => Effect.succeed(undefined),
          persist: (_list: string, _key: string, entry: Effect.Effect<DurableWrite>) =>
            Effect.andThen(entry, Effect.sleep(times.saveMs)),
        } as unknown as Parameters<typeof makeListings>[0]["declarations"],
      });
    const build = Effect.gen(function* () {
      seen.built += 1;
      yield* Effect.sleep(times.loadMs);
      return listing();
    });
    const clock = yield* Clock.Clock;
    const stopped = { yet: false };
    const stoppable: Clock.Clock = Object.assign(Object.create(clock), {
      sleep: (duration: Parameters<Clock.Clock["sleep"]>[0]) =>
        Effect.andThen(
          clock.sleep(duration),
          Effect.suspend(() => (stopped.yet ? Effect.never : Effect.void)),
        ),
    });
    const search = Effect.gen(function* () {
      const from = yield* Clock.currentTimeMillis;
      const answer = yield* Effect.exit(
        session().searchable(state, () => build as never, { resolved: {} as never }),
      );
      const tookMs = (yield* Clock.currentTimeMillis) - from;
      return { found: Exit.isSuccess(answer), savedBefore: seen.saved, tookMs };
    });
    return {
      seen,
      search: Effect.forkIn(search, scope),
      searchThatStops: Effect.forkIn(Effect.provideService(search, Clock.Clock, stoppable), scope),
      stop: Effect.sync(() => {
        stopped.yet = true;
      }),
      finish: (fiber: Fiber.Fiber<Effect.Success<typeof search>>) =>
        Effect.gen(function* () {
          for (let passed = 0; passed < 120_000 && fiber.pollUnsafe() === undefined; passed += 50)
            yield* TestClock.adjust(50);
          return fiber.pollUnsafe() === undefined
            ? { found: false, savedBefore: seen.saved, tookMs: Number.POSITIVE_INFINITY }
            : yield* Fiber.join(fiber);
        }),
      pass: (millis: number) =>
        Effect.gen(function* () {
          for (let left = millis; left > 0; left -= 50) yield* TestClock.adjust(Math.min(50, left));
        }),
    };
  });
