import { expect } from "@effect/vitest";
import { tests } from "@executor-js/lab";
import { runCheck } from "@executor-js/test-policy";
import { Effect } from "effect";
import declarations from "./typecheck-scripts.verifies.ts";

tests(declarations, {
  "each-script-once": () =>
    Effect.gen(function* () {
      const broken = 'export const count: number = "three";\n';
      const run = yield* runCheck("typecheck", {
        links: [
          "node_modules",
          "ci/src/implementation/reuse",
          "scripts/reuse.ts",
          "scripts/typecheck.ts",
        ],
        copies: ["tsconfig.json", "scripts/releases/tsconfig.json"],
        files: {
          "apps/hosted/cloud/scripts/build-framework.ts": "export {};\n",
          "scripts/check-example.ts": broken,
          "scripts/releases/example.ts": broken,
        },
      });
      expect(run.exitCode).not.toBe(0);
      for (const file of ["scripts/check-example.ts", "scripts/releases/example.ts"]) {
        const message = `${file}(1,14): error TS2322`;
        expect(run.output.split(message)).toHaveLength(2);
      }
    }),
});
