import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { callsOnAgedListings } from "../testing/per-member-read-only.ts";
import declarations from "./per-member-read-only.verifies.ts";

const lifetimes = [undefined, 0, 60_000];

tests(declarations, {
  "aged-mark-is-read-again": property(
    { calls: Schema.Literals([1, 5]) },
    ({ calls }) =>
      Effect.gen(function* () {
        const same = (readOnly: boolean) => Array.from({ length: calls }, () => readOnly);
        const reads = { before: "only reads" } as const;
        const answers = yield* callsOnAgedListings(
          lifetimes.flatMap((lifetimeMs) => [
            { lifetimeMs, ...reads, now: "only reads" },
            { lifetimeMs, ...reads, now: "makes changes" },
            { lifetimeMs, ...reads, now: "no answer" },
            { lifetimeMs, ...reads, now: "never answers" },
            { lifetimeMs, ...reads, now: "only reads, but the account changes" },
          ]),
          calls,
        );
        const marked = { perMember: true, fresh: true, listings: 1, stillListing: 0 };
        expect(answers).toEqual(
          lifetimes.flatMap(() => [
            { ...marked, aged: same(true) },
            { ...marked, aged: same(false) },
            { ...marked, aged: same(false) },
            { ...marked, aged: same(false), listings: 2, stillListing: 1 },
            { ...marked, aged: same(false) },
          ]),
        );
        const [writes] = yield* callsOnAgedListings(
          [{ lifetimeMs: undefined, before: "makes changes", now: "makes changes" }],
          calls,
        );
        expect(writes).toMatchObject({ fresh: false, aged: same(false) });
      }),
    { runs: 2 },
  ),
});
