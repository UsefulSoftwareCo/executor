import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit } from "effect";
import { chosen, heldAfterTheJob } from "../testing/organization-erase-setting.ts";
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
          expect(yield* heldAfterTheJob(mode), mode).toEqual(["kept"]);
        expect(yield* heldAfterTheJob("paused")).toEqual(["due", "kept", "without-owner"]);
      }),
    { runs: 1 },
  ),
});
