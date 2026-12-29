import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { importedOperations } from "../testing/installed-executor-app.ts";
import declarations from "./installed-executor-app.verifies.ts";

tests(declarations, {
  "no-operation-left-out": property(
    {},
    () =>
      Effect.gen(function* () {
        const imported = yield* importedOperations;
        expect(imported).toHaveLength(16);
        for (const { declared, leftOut, name, tools } of imported) {
          expect(leftOut, name).toEqual([]);
          expect(declared, name).toBeGreaterThan(100);
          expect(
            tools.map(({ operation }) => operation),
            name,
          ).toContain("GET /api/context");
          expect(
            tools.filter(({ open }) => open).map(({ operation }) => operation),
            name,
          ).toEqual(["GET /health"]);
        }
      }),
    { runs: 1 },
  ),
});
