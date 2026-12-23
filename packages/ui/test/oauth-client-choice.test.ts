import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { initialClientChoice } from "../src/contracts/credentials.ts";
import declarations from "./oauth-client-choice.verifies.ts";

const first = { kind: "registered", id: "oac_first" };
const second = { kind: "registered", id: "oac_second" };
const current = { kind: "current" };
const automatic = { kind: "automatic" };
const manual = { kind: "manual" };

tests(declarations, {
  "several-saved-clients-need-a-choice": property(
    {},
    () =>
      Effect.sync(() => {
        expect(initialClientChoice([first, second, manual])).toBeUndefined();
        expect(initialClientChoice([first, second, automatic, manual])).toBeUndefined();
        expect(initialClientChoice([first, manual])).toEqual(first);
        expect(initialClientChoice([first, automatic, manual])).toEqual(first);
        expect(initialClientChoice([automatic, manual])).toEqual(automatic);
        expect(initialClientChoice([manual])).toEqual(manual);
        expect(initialClientChoice([current, first, second, manual])).toEqual(current);
      }),
    { runs: 1 },
  ),
});
