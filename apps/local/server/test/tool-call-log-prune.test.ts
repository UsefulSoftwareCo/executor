import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { agingLog, databaseLayer } from "../testing/tool-call-log-prune.ts";
import declarations from "./tool-call-log-prune.verifies.ts";

const Calls = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 450 }));

tests(declarations, {
  "deletes-only-expired-calls": property(
    { old: Calls, newer: Calls },
    ({ old, newer }) =>
      Effect.gen(function* () {
        const log = yield* agingLog;
        yield* log.store("old", -5, old);
        yield* log.store("new", 5, newer);
        yield* log.prune;
        expect(yield* log.left).toEqual([{ kind: "new", calls: newer, accounts: newer }]);
      }).pipe(Effect.provide(databaseLayer)),
    { runs: 2, regressions: { "several batches at one moment": { old: 450, newer: 300 } } },
  ),
});
