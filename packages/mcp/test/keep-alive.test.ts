import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { readWithKeepAlives } from "../testing/keep-alive.ts";
import declarations from "./keep-alive.verifies.ts";

const comment = ": keep-alive\n\n";
const Part = Schema.Struct({
  text: Schema.Literals([
    "data: a",
    "\n",
    "\n\n",
    "data: b\n\n",
    "data: c\n\ndata: d",
    ": note\n\n",
  ]),
  after: Schema.Literals([0, 1_000, 4_000, 5_000, 12_000]),
});

tests(declarations, {
  "only-between-messages": property(
    {
      parts: Schema.Array(Part).check(Schema.isBetweenLength(1, 8)),
      type: Schema.Literals([
        "text/event-stream",
        "text/event-stream; charset=utf-8",
        "text/plain",
      ]),
    },
    ({ parts, type }) =>
      Effect.gen(function* () {
        const { seen, sent, quiet, afterLeaving } = yield* readWithKeepAlives(type, parts);
        for (const { after, sent: before, beats } of quiet) {
          const between = /\n\r?\n$/u.test(`\n\n${before}`);
          expect(beats.every((beat) => beat === comment)).toBe(true);
          if (type === "text/plain" || !between) expect(beats).toEqual([]);
          else expect(Math.abs(beats.length - after / 5_000)).toBeLessThanOrEqual(1);
        }
        expect(seen.filter((piece) => piece !== comment).join("")).toBe(sent);
        expect(afterLeaving).toBe(0);
      }),
    { runs: 150 },
  ),
});
