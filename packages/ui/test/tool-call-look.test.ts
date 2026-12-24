import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Cursor } from "@executor-js/sdk";
import { Effect, Schema } from "effect";
import {
  type Look,
  lookedAt,
  lookIsOver,
  nextLook,
  resumeLook,
  startLook,
  stopLook,
} from "../src/contracts/tool-call-look.ts";
import declarations from "./tool-call-look.verifies.ts";

const Answer = Schema.Struct({
  matches: Schema.Literals([0, 0, 1, 20, 50]),
  took: Schema.Literals([10, 4_000, 70_000, 130_000]),
  stoppedAfter: Schema.Boolean,
});

const page = (place: number, matches: number, last: boolean): Look["last"] => ({
  items: Array.from({ length: matches }) as Look["last"]["items"],
  ...(last ? {} : { next: Cursor.make(`after-${place}`), searchedTo: new Date(place) }),
  total: matches,
  totalCapped: !last,
  apps: [],
});

tests(declarations, {
  "looks-on-within-limits": property(
    { answers: Schema.Array(Answer).check(Schema.isBetweenLength(1, 12)) },
    ({ answers }) =>
      Effect.sync(() => {
        const pages = answers.map(({ matches }, place) =>
          page(place + 1, matches, place === answers.length - 1),
        );
        let now = 1_000;
        let runStarted = now;
        let runFound = 0;
        let look = startLook(page(0, 3, false), 3, now);
        for (const [place, answer] of answers.entries()) {
          expect(nextLook(look)).toBe(`after-${place}`);
          expect(lookIsOver(look)).toBe(false);
          now += answer.took;
          runFound += answer.matches;
          look = lookedAt(look, pages[place]!, now);
          expect(look.pages).toEqual(pages.slice(0, place + 1));
          if (place === answers.length - 1) break;
          const rest =
            runFound >= 50 ? "enough" : now - runStarted >= 120_000 ? "out-of-time" : undefined;
          expect(look.resting).toBe(rest);
          if (answer.stoppedAfter) {
            look = stopLook(look);
            expect(look.resting).toBe("stopped");
          }
          if (look.resting === undefined) continue;
          expect(nextLook(look)).toBeUndefined();
          now += 500_000;
          look = resumeLook(look, now);
          runStarted = now;
          runFound = 0;
        }
        expect(lookIsOver(look)).toBe(true);
        expect(nextLook(look)).toBeUndefined();
        expect(look.found).toBe(3 + answers.reduce((sum, { matches }) => sum + matches, 0));
      }),
  ),
});
