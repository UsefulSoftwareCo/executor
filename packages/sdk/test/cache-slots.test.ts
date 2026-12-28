import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { saveCatalogs } from "../testing/busy-store.ts";
import declarations from "./cache-slots.verifies.ts";

tests(declarations, {
  "large-saves-do-not-overload": property(
    { catalogs: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 8 })) },
    ({ catalogs }) =>
      Effect.gen(function* () {
        const crowded = yield* saveCatalogs({ all: 8 }, catalogs);
        expect(crowded.writes).toContain("overloaded");
        const limited = yield* saveCatalogs({ all: 8, writes: 2 }, catalogs);
        expect(limited.writes).toEqual(limited.writes.map(() => "done"));
        expect(limited.read.answer).toBe("done");
        expect(limited.read.waited).toBeLessThanOrEqual(200);
      }),
  ),
});
