import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import { storedFiles } from "../testing/stored-files.ts";
import declarations from "./stored-files-purge.verifies.ts";

const app = "app_00000000-0000-4000-8000-000000000001";
const beside = "app_00000000-0000-4000-8000-000000000002";
const between = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));

tests(declarations, {
  "deletes-in-batches": property(
    {},
    () =>
      Effect.gen(function* () {
        const files = storedFiles();
        files.put(app, 62_345);
        files.put(beside, 12);
        const first = yield* files.purge(app);
        expect(first).toEqual({ ok: true, left: true });
        expect(files.count(app)).toBeGreaterThan(0);
        expect(files.count(app)).toBeLessThan(62_345);
        expect(yield* files.purge(app)).toEqual({ ok: true, left: false });
        expect(files.count(app)).toBe(0);
        expect(files.mostNamesHeld()).toBeLessThanOrEqual(4_000);
        expect(files.startedOver()).toBe(3);
        files.put(app, 62_345);
        expect(yield* files.purge(app, "whole")).toEqual({ ok: true, left: false });
        expect(files.count(app)).toBe(0);
        expect(files.count(beside)).toBe(12);
      }),
    { runs: 1 },
  ),
  "answers-in-time": property(
    { count: between(9_000, 30_000), seconds: between(8, 40) },
    ({ count, seconds }) =>
      Effect.gen(function* () {
        const files = storedFiles();
        files.put(app, count);
        files.deletesTake(seconds * 1_000);
        expect(yield* files.purge(app)).toEqual({ ok: true, left: true });
        const deleted = count - files.count(app);
        expect(deleted).toBeGreaterThan(0);
        expect(deleted * seconds).toBeLessThan((60 + 4 * seconds) * 1_000);
        files.deletesTake(0);
        expect(yield* files.purge(app)).toEqual({ ok: true, left: false });
        expect(files.count(app)).toBe(0);
      }),
    { runs: 10 },
  ),
  "keeps-what-it-deleted": property(
    { count: between(3_001, 9_000), deletes: between(0, 2) },
    ({ count, deletes }) =>
      Effect.gen(function* () {
        const files = storedFiles();
        files.put(app, count);
        files.put(beside, 7);
        files.failAfter(deletes);
        expect((yield* files.purge(app)).ok).toBe(false);
        expect(files.count(app)).toBe(count - deletes * 1_000);
        files.failAfter(undefined);
        expect(yield* files.purge(app)).toEqual({ ok: true, left: false });
        expect(files.count(app)).toBe(0);
        expect(files.count(beside)).toBe(7);
      }),
    { runs: 10 },
  ),
});
