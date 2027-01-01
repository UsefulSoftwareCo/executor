import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { listTwoApps } from "../testing/unlistable-skills.ts";
import declarations from "./unlistable-skills.verifies.ts";

const good = { name: "guide", description: "Reads." };

tests(declarations, {
  "one-app-never-fails-the-listing": property(
    {
      broken: Schema.Literals(["first", "second"]),
      skill: Schema.Literals(["no description", "long description", "name not allowed"]),
    },
    ({ broken, skill }) =>
      Effect.gen(function* () {
        const bad = {
          "no description": { ...good, description: "" },
          "long description": { ...good, description: "d".repeat(1_025) },
          "name not allowed": { ...good, name: "Not Allowed" },
        }[skill];
        const other = broken === "first" ? "second" : "first";
        expect(yield* listTwoApps({ first: good, second: good, [broken]: bad })).toEqual({
          skills: [other],
          unavailable: [broken],
        });
      }),
  ),
});
