import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { searchIndexWrites, type IndexedListing } from "../testing/search-index-writes.ts";
import declarations from "./search-index-writes.verifies.ts";

const Tools = Schema.Literals(["read", "send"]);
const Write = Schema.Struct({
  app: Schema.Literals(["desk", "post"]),
  target: Schema.Literals(["work", "home"]),
  version: Schema.Literals(["first", "second", "third"]),
  at: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 6 })),
  tools: Tools,
});
const Step = Schema.Union([Write, Schema.Literal("retention passes")]);
const Steps = Schema.Array(Step).check(Schema.isMaxLength(12));

const listingOf = ({ app, target, version }: typeof Write.Type) => `${app}-${target}-${version}`;

const written = (steps: typeof Steps.Type) => {
  const kept = new Map<string, IndexedListing & { readonly shares: string; expired: boolean }>();
  for (const step of steps) {
    if (step === "retention passes") {
      for (const [key, row] of kept) kept.set(key, { ...row, expired: row.superseded });
      continue;
    }
    const listing = listingOf(step);
    const shares = `${step.app}-${step.target}`;
    const before = kept.get(listing);
    if (before !== undefined && before.at >= step.at) {
      kept.set(listing, { ...before, superseded: false, expired: false });
      continue;
    }
    const { at, tools } = step;
    kept.set(listing, { listing, at, tools, superseded: false, shares, expired: false });
    for (const [key, row] of kept) {
      if (key === listing || row.shares !== shares) continue;
      if (row.expired) kept.delete(key);
      else if (row.at < at) kept.set(key, { ...row, superseded: true });
    }
  }
  return [...kept.values()]
    .map(({ listing, at, tools, superseded }) => ({ listing, at, tools, superseded }))
    .toSorted((left, right) => (left.listing < right.listing ? -1 : 1));
};

tests(declarations, {
  "same-tools-take-one-statement": property(
    { tools: Tools },
    ({ tools }, { setup: index }) =>
      Effect.gen(function* () {
        yield* index.clear;
        const list = { app: "desk", target: "work", tools };
        yield* index.write({ ...list, listing: "first", at: 1 });
        yield* index.write({ ...list, listing: "second", at: 2 });
        expect(yield* index.statements({ ...list, listing: "second", at: 3 })).toBe(1);
        expect(yield* index.statements({ ...list, listing: "first", at: 4 })).toBe(1);
        expect(yield* index.statements({ ...list, listing: "second", at: 3 })).toBe(1);
        expect(yield* index.listings).toEqual([
          { listing: "first", at: 4, tools, superseded: false },
          { listing: "second", at: 3, tools, superseded: false },
        ]);
      }),
    { runs: 10, setup: searchIndexWrites },
  ),
  "writes-keep-the-newest-list": property(
    { steps: Steps },
    ({ steps }, { setup: index }) =>
      Effect.gen(function* () {
        yield* index.clear;
        for (const step of steps)
          yield* step === "retention passes"
            ? index.passRetention
            : index.write({ ...step, listing: listingOf(step) });
        const expected = written(steps);
        expect(yield* index.listings).toEqual(expected);
        expect(yield* index.toolRows).toEqual(expected.map(({ listing }) => listing));
      }),
    { runs: 100, setup: searchIndexWrites },
  ),
});
