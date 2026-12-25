import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { threeInvocations, threeRuns } from "../testing/invocation-phases.ts";
import declarations from "./invocation-phases.verifies.ts";

const Milliseconds = Schema.Literals([0, 0, 1, 40]);

const attributes = {
  "alchemy.runtime.initialize": "executor.initialize_ms",
  "alchemy.runtime.wait": "executor.runtime_wait_ms",
  "alchemy.response": "executor.response_ready_ms",
  "alchemy.do.initialize": "executor.do_initialize_ms",
  "alchemy.do.wait": "executor.do_wait_ms",
  "alchemy.do.response": "executor.do_response_ready_ms",
} as const;
type Phase = readonly [name: keyof typeof attributes, durationMs: number];

tests(declarations, {
  "idle-waits-cost-no-line": property(
    {
      host: Schema.Literals(["worker", "object"]),
      beforeSecond: Milliseconds,
      afterSecond: Milliseconds,
      handling: Milliseconds,
      responds: Schema.Boolean,
    },
    (times) =>
      Effect.gen(function* () {
        const { host, beforeSecond, afterSecond, handling, responds } = times;
        const worker = host === "worker";
        const starting = beforeSecond + afterSecond;
        const expected = [starting, afterSecond, 0].map((wait, index) => {
          const starts = index === 0;
          const initialized: ReadonlyArray<Phase> = [
            ...(starts ? ([["alchemy.runtime.initialize", starting]] as const) : []),
            ...(starts && !worker ? ([["alchemy.do.initialize", starting]] as const) : []),
          ];
          const waited: Phase = [worker ? "alchemy.runtime.wait" : "alchemy.do.wait", wait];
          const responded: ReadonlyArray<Phase> = !responds
            ? []
            : worker
              ? [["alchemy.response", wait + handling]]
              : [["alchemy.do.response", handling]];
          const logged = [...initialized, ...(wait > 0 ? [waited] : []), ...responded];
          const reported = responds ? [...logged, waited] : logged;
          return {
            logged: logged.map(([name, durationMs]) => ({
              type: "alchemy.phase",
              name,
              durationMs,
            })),
            attributes: {
              ...Object.fromEntries(reported.map(([name, ms]) => [attributes[name], ms])),
              ...(logged.length > 0 ? { "executor.phase_clock": "cloudflare-io" } : {}),
              ...(starts ? { "executor.initialization_observed": true } : {}),
              ...(starts && !worker ? { "executor.do_initialization_observed": true } : {}),
            },
          };
        });
        expect(yield* Effect.promise(() => threeInvocations(times))).toEqual(expected);
      }),
    {
      runs: 60,
      regressions: {
        "a start that takes no time": {
          host: "worker",
          beforeSecond: 0,
          afterSecond: 0,
          handling: 0,
          responds: true,
        },
        "an object that is waited for and never responds": {
          host: "object",
          beforeSecond: 1,
          afterSecond: 40,
          handling: 0,
          responds: false,
        },
      },
    },
  ),
  "tail-runs-log-no-timing": property(
    {
      host: Schema.Literals(["tail", "worker", "scheduled", "rpc"]),
      beforeSecond: Milliseconds,
      afterSecond: Milliseconds,
      handling: Milliseconds,
      cleaning: Milliseconds,
      fails: Schema.Boolean,
    },
    (times) =>
      Effect.gen(function* () {
        const { host, beforeSecond, afterSecond, handling, cleaning, fails } = times;
        const starting = beforeSecond + afterSecond;
        const expected = [starting, afterSecond, 0].map((wait, index) => {
          const logged: ReadonlyArray<readonly [name: string, durationMs: number]> = [
            ...(index === 0 ? ([["alchemy.runtime.initialize", starting]] as const) : []),
            ...(wait > 0 ? ([["alchemy.runtime.wait", wait]] as const) : []),
            ...(host !== "tail"
              ? ([
                  ["alchemy.response", wait + handling],
                  ["alchemy.cleanup", cleaning],
                ] as const)
              : []),
          ];
          return {
            logged: logged.map(([name, durationMs]) => ({
              type: "alchemy.phase",
              name,
              durationMs,
            })),
            rejected: fails,
            cleanedUp: true,
          };
        });
        expect(yield* Effect.promise(() => threeRuns({ ...times, responds: true }))).toEqual(
          expected,
        );
      }),
    {
      runs: 60,
      regressions: {
        "a tail run that fails": {
          host: "tail",
          beforeSecond: 0,
          afterSecond: 0,
          handling: 1,
          cleaning: 40,
          fails: true,
        },
        "a scheduled run": {
          host: "scheduled",
          beforeSecond: 0,
          afterSecond: 1,
          handling: 1,
          cleaning: 40,
          fails: false,
        },
        "a call from another Worker": {
          host: "rpc",
          beforeSecond: 1,
          afterSecond: 0,
          handling: 40,
          cleaning: 1,
          fails: false,
        },
        "a fetch that takes no time": {
          host: "worker",
          beforeSecond: 0,
          afterSecond: 0,
          handling: 0,
          cleaning: 0,
          fails: false,
        },
      },
    },
  ),
});
