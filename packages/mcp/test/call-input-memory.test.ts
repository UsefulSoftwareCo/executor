import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { callWithLargeInput } from "../testing/held-input.ts";
import declarations from "./call-input-memory.verifies.ts";

const characters = 8_000_000;

tests(declarations, {
  "one-copy-while-running": property(
    {},
    () =>
      Effect.gen(function* () {
        const { copies, answer } = yield* callWithLargeInput(characters);
        expect(answer).toContain(String(characters));
        expect(copies).toBeLessThan(2);
      }),
    { runs: 1 },
  ),
});
