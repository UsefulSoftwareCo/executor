import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { startAuthWorker } from "../testing/auth-start/workerd.ts";
import { productionFlags } from "../testing/production-workers.ts";
import declarations from "./auth-start.verifies.ts";

const setup = Effect.acquireRelease(
  Effect.flatMap(productionFlags("Api"), (flags) => Effect.promise(() => startAuthWorker(flags))),
  (worker) => Effect.promise(() => worker.stop()),
);

tests(declarations, {
  "shared-once-started": property(
    {},
    (_, { setup: worker }) =>
      Effect.gen(function* () {
        const ask = (route: "starts" | "asks") => Effect.promise(() => worker.ask(route));
        expect(yield* ask("starts")).toEqual({ status: 200, answer: "started" });
        for (const _request of ["next", "later"])
          expect(yield* ask("asks")).toEqual({ status: 200, answer: '{"ok":true}' });
      }),
    { setup, runs: 1 },
  ),
});
