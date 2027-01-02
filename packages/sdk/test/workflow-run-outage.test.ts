import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { withOutageRuns } from "../testing/workflow-outage.ts";
import declarations from "./workflow-run-outage.verifies.ts";

const failures = {
  "renewal timed out": "may pass",
  "service limits requests": "may pass",
  "renewal refused, sign-in kept": "may pass",
  "storage down": "may pass",
  "something unknown": "may pass",
  "sign-in ended": "is certain",
  "account missing": "is certain",
  "use refused": "is certain",
} as const;
const triedAgain = {
  "opening the run": 5,
  "a step with retries": 2,
  "a step without retries": 5,
  "a step that calls the app": 2,
} as const;
const keys = <K extends string>(record: Readonly<Record<K, unknown>>) =>
  Object.keys(record) as Array<K>;

tests(declarations, {
  "outlives-a-short-outage": property(
    {},
    () =>
      withOutageRuns((through) =>
        Effect.gen(function* () {
          for (const failure of keys(failures))
            for (const at of keys(triedAgain))
              for (const lasts of ["a moment", "for good"] as const) {
                const mayPass = failures[failure] === "may pass";
                const again = !mayPass ? 0 : lasts === "a moment" ? 1 : triedAgain[at];
                const goesOn = mayPass && lasts === "a moment";
                const opening = at === "opening the run";
                const { seconds, ...outcome } = yield* through({ failure, at, lasts });
                expect(outcome, `${failure} at ${at}, ${lasts}`).toEqual({
                  ok: goesOn,
                  status: goesOn ? "complete" : "errored",
                  failure: goesOn ? null : "credentials",
                  done: goesOn ? ["fetch", "send"] : opening ? [] : ["fetch"],
                  reads: goesOn ? 3 + again : (opening ? 1 : 3) + again,
                });
                if (opening && again === 5) expect(seconds).toBeGreaterThanOrEqual(31);
              }
        }),
      ),
    { runs: 1 },
  ),
});
