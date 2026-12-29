import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { databaseRegion, productionCallersOf } from "../testing/production-workers.ts";
import { sessionsAskedFor } from "../testing/session-gateway.ts";
import declarations from "./session-location.verifies.ts";

tests(declarations, {
  "callers-run-beside-the-database": property(
    {},
    () =>
      Effect.gen(function* () {
        const callers = yield* productionCallersOf("McpSession");
        expect(callers.map(({ id }) => id)).toEqual(expect.arrayContaining(["Api", "ApiApps"]));
        for (const { id, placement } of callers)
          expect({ id, placement }).toEqual({ id, placement: { region: databaseRegion } });
      }),
    { runs: 1 },
  ),
  "no-location-hint": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* sessionsAskedFor({ EXECUTOR_DO_LOCATION_HINT: "enam" })).toStrictEqual([
          { binding: "McpSession", options: undefined },
          { binding: "McpSessionApps", options: undefined },
        ]);
      }),
    { runs: 1 },
  ),
});
