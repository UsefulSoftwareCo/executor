import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { deployCalls } from "../testing/deploy-routing.ts";
import declarations from "./deploy-routing.verifies.ts";

tests(declarations, {
  "apps-2-skips-todays-deploy": property({ versioned: Schema.Boolean }, ({ versioned }) =>
    Effect.gen(function* () {
      expect(yield* deployCalls(versioned ? "dpl_1" : null)).toEqual(
        versioned ? ["deployChecked"] : [],
      );
    }),
  ),
});
