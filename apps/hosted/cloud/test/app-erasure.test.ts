import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import {
  erasing,
  erasureDatabase,
  heldFiles,
  situations,
  storedFor,
} from "../testing/app-erasure.ts";
import declarations from "./app-erasure.verifies.ts";

const everyone = ["listed", "unlisted", "live"] as const;
const others = ["unlisted", "live"] as const;

tests(declarations, {
  "erases-only-what-is-listed-and-unused": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const situation of situations) {
          const [inspected, held, erased] = yield* erasing(situation, ["inspect", "hold", "erase"]);
          if (situation === "gone" || situation === "account-was-being-added") {
            expect(inspected).toEqual({ done: "inspect", kept: null, stored: storedFor(everyone) });
            expect(erased).toEqual({ done: "erase", kept: null, stored: storedFor(others) });
            continue;
          }
          expect(held).toEqual({ failed: "ErasureListUnknown", stored: storedFor(everyone) });
          const inUse = situation === "called-since" || situation === "account-being-added";
          const kept = inUse ? "app-in-use" : situation;
          expect(inspected).toEqual({ done: null, kept, stored: storedFor(everyone) });
          expect(erased).toEqual({ failed: "ErasureListUnknown", stored: storedFor(everyone) });
        }
        const [, returned, afterwards] = yield* erasing("gone", ["inspect", "hold", "erase"], {
          after: "database app_listed",
          to: "app returns",
        });
        expect(returned).toEqual({
          done: null,
          kept: "app-exists",
          stored: { ...storedFor(everyone), databases: storedFor(others).databases },
        });
        expect(afterwards).toEqual(returned);
        for (const to of ["file appears", "file is replaced", "database grows"] as const) {
          const [, changed] = yield* erasing("gone", ["inspect", "hold"], {
            after: "save list",
            to,
          });
          expect(changed).toMatchObject({
            done: null,
            kept: "data-changed",
            stored: { databases: storedFor(everyone).databases },
          });
        }
        const [, second] = yield* erasing("gone", ["inspect", "hold"], {
          after: "save list",
          to: "another run starts",
        });
        expect(second).toEqual({ failed: "ErasureAlreadyRunning", stored: storedFor(everyone) });
        const [, overtaken] = yield* erasing("gone", ["inspect", "hold"], {
          after: "begin app_listed",
          to: "another run starts",
        });
        expect(overtaken).toEqual({ failed: "ErasureStoreFailed", stored: storedFor(everyone) });
      }).pipe(Effect.provide(erasureDatabase)),
    { runs: 1 },
  ),
  "held-data-comes-back": property(
    {},
    () =>
      Effect.gen(function* () {
        const outcomes = yield* erasing("gone", [
          "inspect",
          "erase",
          "restore",
          "hold",
          "hold",
          "restore",
          "hold",
          "erase",
          "restore",
        ]);
        const all = storedFor(everyone);
        const whileHeld = {
          done: "hold",
          kept: null,
          stored: { ...all, ...storedFor(others), repositories: all.repositories, held: heldFiles },
        };
        const gone = storedFor(others);
        expect(outcomes).toEqual([
          { done: "inspect", kept: null, stored: all },
          { done: null, kept: "not-held", stored: all },
          { done: null, kept: "no-restore-point", stored: all },
          whileHeld,
          whileHeld,
          { done: "restore", kept: null, stored: all },
          whileHeld,
          { done: "erase", kept: null, stored: gone },
          { done: null, kept: "data-changed", stored: gone },
        ]);
        const [, stopped, , erased, restored] = yield* erasing(
          "gone",
          ["inspect", "hold", "15 minutes", "erase", "restore"],
          { after: "database app_listed", to: "storage fails after two files" },
        );
        expect(stopped).toMatchObject({ failed: "ErasureStoreFailed" });
        expect(stopped?.stored.held).toHaveLength(2);
        expect(erased).toEqual({ done: null, kept: "not-held", stored: stopped?.stored });
        expect(restored).toEqual({ done: "restore", kept: null, stored: all });
        const [, halfMoved, , returned] = yield* erasing(
          "gone",
          ["inspect", "hold", "15 minutes", "restore"],
          { after: "database app_listed", to: "storage fails between copy and delete" },
        );
        expect(halfMoved).toMatchObject({ failed: "ErasureStoreFailed" });
        expect(halfMoved?.stored).toMatchObject({ files: all.files, held: [expect.any(String)] });
        expect(returned).toEqual({ done: "restore", kept: null, stored: all });
      }).pipe(Effect.provide(erasureDatabase)),
    { runs: 1 },
  ),
  "a-failed-run-keeps-its-place-for-a-while": property(
    {},
    () =>
      Effect.gen(function* () {
        const [, failed, atOnce, , early, , later] = yield* erasing(
          "gone",
          ["inspect", "hold", "restore", "14 minutes", "restore", "1 minutes", "restore"],
          { after: "database app_listed", to: "storage fails after two files" },
        );
        expect(failed).toMatchObject({ failed: "ErasureStoreFailed" });
        const refused = { failed: "ErasureAlreadyRunning", stored: failed?.stored };
        expect(atOnce).toEqual(refused);
        expect(early).toEqual(refused);
        expect(later).toEqual({ done: "restore", kept: null, stored: storedFor(everyone) });
      }).pipe(Effect.provide(erasureDatabase)),
    { runs: 1 },
  ),
  "a-run-that-lost-its-place-moves-nothing-more": property(
    {},
    () =>
      Effect.gen(function* () {
        const [, overtaken, , restored] = yield* erasing(
          "gone",
          ["inspect", "hold", "15 minutes", "restore"],
          { after: "database app_listed", to: "another run starts after two files" },
        );
        expect(overtaken).toMatchObject({ failed: "ErasureStoreFailed" });
        expect(overtaken?.stored.held).toHaveLength(2);
        expect(restored).toEqual({ done: "restore", kept: null, stored: storedFor(everyone) });
        const [, , whileAnotherRuns] = yield* erasing("gone", ["inspect", "hold", "restore"], {
          after: "files app_listed",
          to: "another run starts",
        });
        expect(whileAnotherRuns).toMatchObject({ failed: "ErasureAlreadyRunning" });
      }).pipe(Effect.provide(erasureDatabase)),
    { runs: 1 },
  ),
});
