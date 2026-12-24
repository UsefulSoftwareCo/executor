import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { makeHeldResults } from "../src/implementation/held-results.ts";
import { resultSize } from "../src/implementation/result-room.ts";
import { memoryInUse } from "../testing/held-input.ts";
import { heldWhileRunning } from "../testing/held-results.ts";
import declarations from "./held-results.verifies.ts";

const rows = {
  rows: Array.from({ length: 10_000 }, (_, at) => ({ id: at, name: `Seller ${at}`, tags: ["a"] })),
};
const results = 12;
const note = () => ({ text: "note", tags: Array.from({ length: 90 }, (_, at) => `tag ${at}`) });
const page = { text: "x".repeat(1_000_000) };

tests(declarations, {
  "follow-what-programs-keep": property(
    {},
    () =>
      Effect.gen(function* () {
        const small = makeHeldResults();
        const kept = [];
        for (let at = 0; at < 1_000; at += 1) {
          const got = note();
          small.add(got, resultSize(got));
          if (at < 100) kept.push(got);
        }
        const { memory } = resultSize(note());
        yield* memoryInUse;
        const followed = small.bytes().alive / memory;
        expect(followed).toBeGreaterThanOrEqual(kept.length);
        expect(followed).toBeLessThanOrEqual(kept.length + 1);

        const cases = [
          { value: page, keeps: "got.text.length", alive: false, text: true },
          { value: rows, keeps: "got", alive: true, text: false },
          { value: rows, keeps: "got.rows", alive: true, text: false },
          { value: rows, keeps: "got.rows.length", alive: false, text: false },
        ];
        for (const { value, keeps, alive, text } of cases) {
          const all = resultSize(value).memory * results;
          const seen = yield* heldWhileRunning(value, keeps, results);
          expect(seen.answer).toContain(String(results));
          expect(seen.received, keeps).toBeGreaterThanOrEqual(all);
          expect(seen.received, keeps).toBeLessThan(all * 1.01);
          const [least, most] = alive ? [0.99, 1.01] : [0, 0.2];
          expect(seen.alive / all, keeps).toBeGreaterThanOrEqual(least);
          expect(seen.alive / all, keeps).toBeLessThan(most);
          if (text) expect(seen.text / all, keeps).toBeGreaterThan(0.8);
          else expect(seen.text, keeps).toBe(0);
          expect(seen).toMatchObject({ left: { alive: 0, text: 0 }, leftReceived: 0 });
        }
      }),
    { runs: 1 },
  ),
});
