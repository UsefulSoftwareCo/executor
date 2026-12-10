import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { named, statelessHost } from "../testing/stateless-host.ts";
import declarations from "./subrequest-freedom.verifies.ts";

const promise = <A>(run: () => Promise<A>) => Effect.promise(run);

const CALLS = 3;
const FETCHES_PER_CALL = 3_400;

tests(declarations, {
  "more-than-ten-thousand-requests-across-calls": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* statelessHost;
        const answers = yield* Effect.forEach(Array.from({ length: CALLS }), () =>
          promise(() =>
            host.json<{
              readonly ok: number;
              readonly failed: number;
              readonly failures: ReadonlyArray<string>;
            }>("GET", `/fetch?count=${FETCHES_PER_CALL}`),
          ),
        );
        expect(answers, host.output()).toEqual(
          Array(CALLS).fill({ ok: FETCHES_PER_CALL, failed: 0, failures: [] }),
        );
        expect(host.observed().hits).toBe(CALLS * FETCHES_PER_CALL);
        const records = yield* promise(() => host.records());
        const fetches = named(records, `GET /fetch`);
        expect(fetches.map((row) => row.outcome)).toEqual(Array(CALLS).fill("ok"));
        expect(
          records
            .filter((row) => row.name === "starting" || row.outcome !== "ok")
            .map((row) => `${row.name}: ${row.errorTag} ${row.errorMessage}`),
        ).toEqual([]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
