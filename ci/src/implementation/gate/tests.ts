import { Effect, FileSystem, Option, Schema } from "effect";
import type { TestFailure, TestSummary } from "../../contracts/gate.ts";

const LabRun = Schema.Struct({
  seed: Schema.Int,
  timeZone: Schema.String,
  locale: Schema.String,
  breaches: Schema.Array(Schema.String),
  unhandledErrors: Schema.Array(Schema.String),
  tests: Schema.Array(
    Schema.Struct({
      file: Schema.String,
      name: Schema.String,
      state: Schema.String,
      durationMs: Schema.Number,
      errors: Schema.Array(Schema.String),
    }),
  ),
  modulesFailed: Schema.Array(
    Schema.Struct({ file: Schema.String, errors: Schema.Array(Schema.String) }),
  ),
});
const LabRunJson = Schema.fromJsonString(LabRun);

const maxErrorCharacters = 1500;
const maxFailures = 20;
const timeLimit = /^(?:Test|Hook) timed out in \d+ms/u;

export const replayCommand = (
  run: { readonly seed: number; readonly timeZone: string; readonly locale: string },
  file?: string,
  suite = "bun run test",
) =>
  `LAB_SEED=${run.seed} LAB_TZ=${run.timeZone} LAB_LANG=${run.locale} ${suite}${file === undefined ? "" : ` ${file}`}`;

export const summarizeTests = (text: string, suite = "bun run test"): Option.Option<TestSummary> =>
  Schema.decodeUnknownOption(LabRunJson)(text).pipe(
    Option.map((run) => {
      const files = new Map<
        string,
        { tests: number; passed: number; failed: number; durationMs: number }
      >();
      for (const test of run.tests) {
        const entry = files.get(test.file) ?? { tests: 0, passed: 0, failed: 0, durationMs: 0 };
        entry.tests += 1;
        if (test.state === "passed") entry.passed += 1;
        if (test.state === "failed") entry.failed += 1;
        entry.durationMs += test.durationMs;
        files.set(test.file, entry);
      }
      const failures: Array<TestFailure> = [
        ...run.tests
          .filter((test) => test.state !== "passed")
          .map((test) => ({
            file: test.file,
            name: test.name,
            errors: test.errors.map((error) => error.slice(0, maxErrorCharacters)),
            replay: replayCommand(run, test.file, suite),
          })),
        ...run.modulesFailed.map((module) => ({
          file: module.file,
          name: "(the file failed to load or a hook failed)",
          errors: module.errors.map((error) => error.slice(0, maxErrorCharacters)),
          replay: replayCommand(run, module.file, suite),
        })),
      ];
      const onlyTimedOut =
        failures.length > 0 &&
        run.breaches.length === 0 &&
        run.unhandledErrors.length === 0 &&
        failures.every(
          ({ errors }) => errors.length > 0 && errors.every((error) => timeLimit.test(error)),
        );
      return {
        seed: run.seed,
        timeZone: run.timeZone,
        locale: run.locale,
        passed: run.tests.filter((test) => test.state === "passed").length,
        failed: failures.length,
        breaches: run.breaches,
        unhandledErrors: run.unhandledErrors.map((error) => error.slice(0, maxErrorCharacters)),
        files: [...files.entries()]
          .map(([file, entry]) => ({ file, ...entry }))
          .sort((left, right) => right.durationMs - left.durationMs),
        failures: failures.slice(0, maxFailures),
        ...(onlyTimedOut ? { onlyTimedOut } : {}),
        replay: replayCommand(run, undefined, suite),
      } satisfies TestSummary;
    }),
  );

export const readTestSummary = (file: string, suite = "bun run test") =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(file))) return Option.none<TestSummary>();
    return summarizeTests(yield* fs.readFileString(file), suite);
  });

const firstErrorLine = (errors: ReadonlyArray<string>) =>
  errors
    .flatMap((error) => error.split("\n"))
    .map((line) => line.trim())
    .find((line) => line !== "") ?? "it failed with no error";

export const failuresTail = (summary: TestSummary, logTail: string | undefined) =>
  [
    ...summary.failures.flatMap((failure) => [
      `✗ ${failure.file} › ${failure.name}`,
      `  ${firstErrorLine(failure.errors).slice(0, 300)}`,
      `  replay: ${failure.replay}`,
    ]),
    ...(summary.failed > summary.failures.length
      ? [
          `and ${summary.failed - summary.failures.length} more failures; replay all: ${summary.replay}`,
        ]
      : []),
    ...(logTail === undefined ? [] : ["", logTail]),
  ].join("\n");
