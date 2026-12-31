import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, Effect, Schema } from "effect";
import {
  comparisonMillis,
  deployed,
  slowDeploy,
  slowLookup,
  tooLarge,
} from "../testing/deploy-source-warnings.ts";
import declarations from "./deploy-source-warnings.verifies.ts";

const saved = [
  "export const load = (id: string) => database.find(id);",
  "export const total = (rows: Rows) => rows.length;",
  'export const title = "Invoices";',
];
const why = {
  "lookup fails": ["unreadable", "an earlier source could not be read"],
  "lookup never ends": ["took-too-long", "reading the earlier sources took too long"],
  fails: ["unreadable", "an earlier source could not be read"],
  "never ends": ["took-too-long", "reading the earlier sources took too long"],
  answers: ["too-large", "the sources are too large to compare"],
} as const;
const lines = (...all: ReadonlyArray<string>) => all.join("\n");
const word = Schema.Literals(["customer", "amount", "due", "city", "parcel", "owner"]);

tests(declarations, {
  "a-failed-comparison-costs-no-deploy": property(
    {
      read: Schema.Literals([
        "lookup fails",
        "lookup never ends",
        "fails",
        "never ends",
        "answers",
      ]),
    },
    ({ read }) =>
      Effect.gen(function* () {
        const running = read === "answers" ? tooLarge : lines(...saved);
        const clock = yield* makeControlledClock(0);
        const answer = yield* Effect.raceFirst(
          deployed({ saved: lines(...saved), running, next: lines("changed"), read }).pipe(
            Effect.provideService(Clock.Clock, clock.clock),
          ),
          clock
            .sleeping(2_000)
            .pipe(Effect.andThen(clock.advance(2_000)), Effect.andThen(Effect.never)),
        );
        expect(answer.version).toBe("dpl_next");
        expect(answer.codes[0]).toBe("SourceNotCompared");
        const [reason, said] = why[read];
        expect(answer.said).toContain(`the version it replaced: ${said}.`);
        expect(answer.traced).toBe(reason);

        const slow = yield* makeControlledClock(0);
        const compared = yield* Effect.raceFirst(
          deployed({
            saved: lines(...saved),
            running: lines(...saved),
            next: lines("changed"),
            read: "answers during the deploy",
          }).pipe(Effect.provideService(Clock.Clock, slow.clock)),
          slow
            .sleeping(slowDeploy)
            .pipe(Effect.andThen(slow.advance(slowDeploy)), Effect.andThen(Effect.never)),
        );
        expect(compared.codes).toEqual(["SourceNotSaved"]);
        expect(compared.traced).toBeUndefined();
      }),
  ),
  "a-deploy-is-judged-by-the-version-it-replaced": property({ change: word }, ({ change }) =>
    Effect.gen(function* () {
      const clock = yield* makeControlledClock(0);
      const { codes } = yield* Effect.raceFirst(
        deployed({
          saved: lines(...saved),
          running: lines(...saved, `export const ${change}Of = (row: Row) => row.${change};`),
          next: lines(...saved, "export const pageSize = 50;"),
          read: "lookup is slow",
        }).pipe(Effect.provideService(Clock.Clock, clock.clock)),
        clock
          .sleeping(slowLookup)
          .pipe(Effect.andThen(clock.advance(slowLookup)), Effect.andThen(Effect.never)),
      );
      expect(codes).toEqual(["RunningChangesLeftOut", "SourceNotSaved"]);
    }),
  ),
  "long-lines-cost-no-more-than-code": property(
    {
      shape: Schema.Literals([
        "lost lines of 7,400 characters",
        "lost lines of 100,000 characters",
      ]),
    },
    ({ shape }) =>
      Effect.sync(() => {
        expect(comparisonMillis(shape)).toBeLessThan(3 * comparisonMillis("lines of code"));
      }),
    { runs: 4 },
  ),
  "a-version-with-the-change-is-not-warned-about": property(
    {
      first: word,
      second: word,
      at: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
    },
    ({ first, second, at }) =>
      Effect.gen(function* () {
        const change = `export const ${first}Of = (row: Row, fallback: string) => row.${first} ?? fallback;`;
        const other = `const ${second}Rows = await store.list("${second}", { limit: 50 });`;
        const put = (into: ReadonlyArray<string>, line: string) => into.toSpliced(at, 0, line);
        const left = (next: ReadonlyArray<string>, running = put(saved, change)) =>
          Effect.map(
            deployed({ saved: lines(...saved), running: lines(...running), next: lines(...next) }),
            ({ codes }) => codes.includes("RunningChangesLeftOut"),
          );
        expect(yield* left(put(saved, change))).toBe(false);
        expect(yield* left(put(put(saved, change), other))).toBe(false);
        expect(yield* left(put(saved, change.replace("?? fallback", "|| fallback")))).toBe(false);
        expect(yield* left(put(saved, other))).toBe(true);
        expect(yield* left(saved)).toBe(true);

        const without = saved.toSpliced(1, 1);
        expect(yield* left(put(without, other), without)).toBe(false);
        expect(yield* left(put(saved, other), without)).toBe(true);
      }),
  ),
});
