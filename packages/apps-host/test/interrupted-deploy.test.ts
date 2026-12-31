import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { interruptedDeploy } from "../testing/interrupted-deploy.ts";
import declarations from "./interrupted-deploy.verifies.ts";

tests(declarations, {
  "a-live-version-keeps-its-source": property(
    {},
    () =>
      Effect.gen(function* () {
        const { active, kept } = yield* interruptedDeploy;
        expect(active).toBeDefined();
        expect(kept.map(({ id, files }) => ({ id, files: files.map(({ path }) => path) }))).toEqual(
          [{ id: active, files: ["index.ts"] }],
        );
      }),
    { runs: 1 },
  ),
});
