import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { listStorm } from "../testing/shared-lists.ts";
import declarations from "./mcp-list-storm.verifies.ts";

tests(declarations, {
  "everyone-is-answered": property(
    { requests: Schema.Literals([600, 700, 900]) },
    ({ requests }) =>
      Effect.gen(function* () {
        const storm = yield* listStorm(requests, true);
        expect(storm).toMatchObject({ answered: requests, refused: 0 });
        expect(storm.reads).toBeLessThan(requests / 10);
        expect((yield* listStorm(requests, false)).refused).toBeGreaterThan(0);
      }),
    { runs: 3 },
  ),
});
