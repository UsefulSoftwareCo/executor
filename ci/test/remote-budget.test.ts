import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  dollarsLeft,
  runsHere,
  staysInside,
  stopReason,
  unreadLimitMs,
} from "../src/implementation/remote-budget.ts";
import declarations from "./remote-budget.verifies.ts";

const whole = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

const answer = (hours: unknown, price: unknown, wallet: unknown) => ({
  planIncluded: { vmHoursRemaining: hours },
  overagePrices: { vmHourDollars: price },
  wallet: { balanceDollars: wallet },
});

tests(declarations, {
  "stops-at-the-minimum": property(
    { hours: whole(0, 400), wallet: whole(-20, 60), minimum: whole(0, 60) },
    ({ hours, wallet, minimum }) =>
      Effect.sync(() => {
        const dollars = dollarsLeft(answer(hours, 0.25, wallet));
        expect(dollars).toBe(hours / 4 + wallet);
        const may = hours / 4 + wallet > minimum;
        for (const phase of ["before", "during"] as const)
          expect(stopReason([{ at: 0, dollars }], minimum, phase) === undefined).toBe(may);
        expect(stopReason([{ at: 0, dollars: minimum }], minimum, "during")).toBeDefined();
        expect(stopReason([{ at: 0, dollars }], Number.NaN, "during")).toBeDefined();
      }),
  ),
  "one-failed-reading-stops-no-run": property(
    { minutes: whole(1, 40), every: whole(1, 5) },
    ({ minutes, every }) =>
      Effect.sync(() => {
        for (const unread of [
          undefined,
          {},
          answer("9", 0.25, 100),
          answer(-1, 0.25, 100),
          answer(9, 0, 100),
          answer(9, 0.25, undefined),
        ])
          expect(dollarsLeft(unread)).toBeUndefined();
        const readings: Array<{ at: number; dollars: number | undefined }> = [
          { at: 0, dollars: 100 },
        ];
        for (let at = every; at <= minutes; at += every)
          readings.push({ at: at * 60_000, dollars: undefined });
        const blind = readings.at(-1)!.at;
        expect(stopReason(readings, 30, "during") === undefined).toBe(blind < unreadLimitMs);
        expect(
          stopReason([...readings, { at: blind + 1, dollars: 100 }], 30, "during"),
        ).toBeUndefined();
        expect(stopReason([{ at: 0, dollars: undefined }], 30, "before")).toBeDefined();
        expect(stopReason([], 30, "before")).toBeDefined();
      }),
  ),
  "only-repeatable-suites-run-here": property(
    { extra: Schema.Array(Schema.String).check(Schema.isMaxLength(3)) },
    ({ extra }) =>
      Effect.sync(() => {
        const out = "/tmp/run/out";
        const inside = extra.filter((word) => /^[\w.-]*$/u.test(word) && word !== "..");
        const refused = (command: ReadonlyArray<string>, env: ReadonlyArray<string> = []) =>
          runsHere(command, env, out) !== undefined;
        for (const suite of ["test", "test:hosted", "check", "journeys", "typecheck"]) {
          expect(refused(["bun", "run", suite, ...inside], ["LAB_SEED=7"])).toBe(false);
          expect(refused(["bun", "run", suite, "--evidence", out])).toBe(false);
          expect(refused(["bun", "run", suite, `--evidence=${out}`])).toBe(false);
          for (const word of [
            "/tmp/other",
            "--evidence=/tmp/x",
            "../up",
            "a/../../b",
            "~/x",
            `${out}/..`,
          ])
            expect(refused(["bun", "run", suite, ...inside, word])).toBe(true);
          for (const pair of ["LAB_RESULTS_DIR=x", "LAB_SEED=/tmp", "ONLY=secret"])
            expect(refused(["bun", "run", suite], [pair])).toBe(true);
        }
        for (const command of [
          ["bash", "-c", "bun run test"],
          ["bun", "run", "hosted:cloud:deploy"],
          ["bun", "run", "tests:break"],
          ["bun", "run", "--cwd", "apps/docs", "test"],
          ["node", "scripts/test.ts"],
          ["bun", "run"],
          [],
        ])
          expect(refused([...command, ...(command.length > 2 ? inside : [])])).toBe(true);
        for (const path of ["surface", "journeys/src/generated", "./policy", ".lab/results"])
          expect(staysInside(path)).toBe(true);
        for (const path of ["", ".", "./", "/tmp", "..", "a/../..", ".git", "a/.git/config"])
          expect(staysInside(path)).toBe(false);
      }),
  ),
});
