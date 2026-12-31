import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { localSubscriber, operator } from "../testing/event-subscriber.ts";
import declarations from "./event-subscriber.verifies.ts";

tests(declarations, {
  "every-client-subscribes-for-the-operator": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const grant of ["local-administrator", "grant_agent"])
          expect(yield* localSubscriber(grant)).toEqual([{ member: operator, grant }]);
      }),
    { runs: 1 },
  ),
});
