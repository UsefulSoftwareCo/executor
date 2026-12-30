import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { comparison, largestStored } from "../testing/source-comparison.ts";
import declarations from "./source-comparison.verifies.ts";

const Size = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4_000 }));

tests(declarations, {
  "reads-only-what-fits": property(
    { saved: Size, running: Size, next: Size },
    ({ saved, running, next }) =>
      Effect.gen(function* () {
        const sizes = { saved, running, next };
        const all = saved + running + next;
        const deploy = { deploys: "files", replaces: "unsaved version", sizes } as const;
        expect(yield* comparison({ ...deploy, limit: all })).toEqual({
          answered: true,
          read: ["running", "saved"],
        });
        expect(yield* comparison({ ...deploy, limit: next - 1 })).toEqual({
          answered: "too-large",
          read: [],
        });
        expect(yield* comparison({ ...deploy, limit: next + running - 1 })).toEqual({
          answered: "too-large",
          read: ["running"],
        });
        expect(yield* comparison({ ...deploy, limit: all, builtPage: 1_000_000 })).toEqual({
          answered: true,
          read: ["running", "saved"],
        });
        expect(yield* comparison({ ...deploy, limit: all, builtPage: largestStored })).toEqual({
          answered: "too-large",
          read: [],
        });
        const short = yield* comparison({ ...deploy, limit: next + running + saved - 1 });
        expect(short.answered).toBe("too-large");
        expect(short.read).not.toContain("saved");
        expect(yield* comparison({ ...deploy, deploys: "other commit", limit: all })).toEqual({
          answered: true,
          read: ["running", "saved", "deployed commit"],
        });
      }),
  ),
  "reads-nothing-it-does-not-need": property({ size: Size }, ({ size }) =>
    Effect.gen(function* () {
      const sizes = { saved: size, running: size, next: size };
      const limit = 3 * size + 300_000;
      expect(
        yield* comparison({ deploys: "other commit", replaces: "saved version", sizes, limit: 0 }),
      ).toEqual({ answered: true, read: [] });
      const unsaved = { deploys: "files", replaces: "unsaved version", sizes, limit } as const;
      expect((yield* comparison(unsaved)).answered).toBe(true);
      expect(yield* comparison({ ...unsaved, room: "taken" })).toEqual({
        answered: "no-room",
        read: [],
      });
    }),
  ),
});
