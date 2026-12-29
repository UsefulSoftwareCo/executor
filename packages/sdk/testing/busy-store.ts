import type { CacheCommand } from "@executor-js/app-cache/contracts";
import { Clock, Effect, Fiber, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { makeCacheSlots } from "../src/implementation/cache-slots.ts";

const writeMs = 100;
const longestQueueMs = 400;

const key = "a".repeat(64);
const write: CacheCommand = { operation: "write", entries: [] };
const read: CacheCommand = { operation: "read", keys: [key] };

export const saveCatalogs = (slots: Parameters<typeof makeCacheSlots>[0], catalogs: number) =>
  Effect.gen(function* () {
    const working = yield* Semaphore.make(1);
    let refusing = false;
    const store = (command: CacheCommand) =>
      Effect.gen(function* () {
        const arrived = yield* Clock.currentTimeMillis;
        return yield* working.withPermits(1)(
          Effect.gen(function* () {
            if ((yield* Clock.currentTimeMillis) - arrived > longestQueueMs) refusing = true;
            if (refusing) return "overloaded";
            if (command.operation === "write") yield* Effect.sleep(writeMs);
            return "done";
          }),
        );
      });
    const slot = makeCacheSlots(slots);
    const send = (command: CacheCommand) => slot(command, store(command));
    const saving = yield* Effect.forEach(
      Array.from({ length: catalogs * 11 }, () => write),
      send,
      { concurrency: catalogs * 4 },
    ).pipe(Effect.forkChild);
    yield* TestClock.adjust(writeMs / 2);
    const asked = yield* Clock.currentTimeMillis;
    const reading = yield* send(read).pipe(
      Effect.flatMap((answer) =>
        Effect.map(Clock.currentTimeMillis, (now) => ({ answer, waited: now - asked })),
      ),
      Effect.forkChild,
    );
    yield* TestClock.adjust(catalogs * 11 * writeMs);
    return {
      writes: yield* Fiber.join(saving),
      read: yield* Fiber.join(reading),
    };
  });
