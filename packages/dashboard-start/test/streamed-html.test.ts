import { expect } from "@effect/vitest";
import { property, settledSelector, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { openStreamedPanels } from "./streamed-html-page.ts";
import declarations from "./streamed-html.verifies.ts";

const Place = Schema.Literals(["html", "svg", "math", "table", "rows", "columns"]);

tests(declarations, {
  "a-page-with-parked-html-is-not-settled": property(
    {
      places: Schema.Array(Place).check(Schema.isBetweenLength(1, 3)),
      pageDrawsFirst: Schema.Boolean,
      identifierPrefix: Schema.Literals(["", "app-"]),
    },
    ({ places, pageDrawsFirst, identifierPrefix }) =>
      Effect.gen(function* () {
        const page = yield* Effect.acquireRelease(
          Effect.promise(() => openStreamedPanels(places, identifierPrefix)),
          (opened) => Effect.sync(opened.close),
        );
        const names = places.map((place, index) => `${index} ${place}`);

        expect(page.placed()).toEqual([]);
        expect(page.parked()).toEqual(names);
        expect(page.matches(settledSelector)).toBe(false);
        if (pageDrawsFirst) {
          page.drawAll();
          expect(page.placed()).toEqual(names);
          expect(page.parked()).toEqual(names);
          expect(page.matches(settledSelector)).toBe(false);
        }
        yield* Effect.promise(page.nextReveal);
        expect(page.placed()).toEqual(names);
        expect(page.parked()).toEqual([]);
        expect(page.matches(settledSelector)).toBe(true);
      }),
    { runs: 60 },
  ),
});
