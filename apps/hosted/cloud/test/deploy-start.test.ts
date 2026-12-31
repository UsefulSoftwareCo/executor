import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { startTag } from "../src/contracts/release.ts";
import { productionStartedByHand } from "../testing/production-workers.ts";
import declarations from "./deploy-start.verifies.ts";

const bundledWithoutReporting = [
  "AppCards",
  "AppPages",
  "AppPagesApps",
  "InvocationTelemetry",
  "McpServer",
  "McpServerApps",
];

tests(declarations, {
  "every-bundled-worker-carries-it": property(
    { start: Schema.Literals(["8.1", "8.2"]) },
    ({ start }, { reached }) =>
      Effect.gen(function* () {
        reached(start);
        const workers = yield* productionStartedByHand(start);
        const bundled = workers.filter((worker) => worker.bundled);
        expect(bundled.map(({ id }) => id)).toEqual(
          expect.arrayContaining(bundledWithoutReporting),
        );
        for (const { id, bundled, tags } of workers)
          expect({ id, tags }).toEqual({ id, tags: bundled ? [startTag(start)] : undefined });
      }),
    { runs: 4, mustReach: ["8.1", "8.2"] },
  ),
});
