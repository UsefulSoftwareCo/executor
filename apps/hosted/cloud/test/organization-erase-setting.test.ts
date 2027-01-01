import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit } from "effect";
import { afterTheJob, chosen } from "../testing/organization-erase-setting.ts";
import { overtakenWhileWrittenAgain, stopsAndReleases } from "../testing/erase-brake.ts";
import declarations from "./organization-erase-setting.verifies.ts";

tests(declarations, {
  "only-known-choices": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* chosen(undefined)).toBe("records");
        for (const setting of ["records", "held", "all", "paused"])
          expect(yield* chosen(setting)).toBe(setting);
        for (const setting of ["pause", "Paused", "on", "off", "held "])
          expect(Exit.isFailure(yield* Effect.exit(chosen(setting))), setting).toBe(true);
      }),
    { runs: 1 },
  ),
  "a-pause-keeps-every-hold": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const mode of ["records", "held", "all"] as const)
          expect((yield* afterTheJob({ mode })).held, mode).toEqual(["kept"]);
        expect((yield* afterTheJob({ mode: "paused" })).held).toEqual([
          "due",
          "kept",
          "without-owner",
        ]);
      }),
    { runs: 1 },
  ),
  "too-many-in-an-hour-stop-by-themselves": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const [asked, stopped, held] of [
          [{ mode: "all", due: 8 }, false, 1],
          [{ mode: "all", due: 9 }, true, 12],
          [{ mode: "held", due: 9 }, true, 12],
          [{ mode: "all", begun: 9 }, true, 3],
          [{ mode: "all", due: 9, releasedUpTo: 11 }, false, 1],
          [{ mode: "all", due: 10, releasedUpTo: 11 }, true, 13],
          [{ mode: "records", due: 9 }, false, 1],
        ] as const) {
          const after = yield* afterTheJob(asked);
          expect({ asked, stopped: after.stopped, held: after.held.length }).toEqual({
            asked,
            stopped,
            held,
          });
        }
      }),
    { runs: 1 },
  ),
  "a-release-ends-only-the-stop-it-names": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* stopsAndReleases).toEqual({
          late: { released: false, on: true },
          right: { released: true, on: false },
          third: { released: false, on: true },
          unreadable: true,
        });
        expect(yield* overtakenWhileWrittenAgain).toEqual({ released: [false, true], on: true });
      }),
    { runs: 1 },
  ),
});
