import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { listWhileOneAppIsSlow } from "../testing/large-skill-listing.ts";
import declarations from "./large-skill-listing.verifies.ts";

tests(declarations, {
  "listing-lets-go-of-each-app": property(
    { files: Schema.Literals([8, 40]) },
    ({ files }) =>
      Effect.gen(function* () {
        const total = 16_000_000;
        const { held, listed } = yield* listWhileOneAppIsSlow({ files, chars: total / files });

        expect(listed).toBe(files + 2);
        expect(held).toBeLessThan(total / 4);
      }),
    { runs: 3 },
  ),
});
