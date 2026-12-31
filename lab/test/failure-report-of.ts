import { rmSync } from "node:fs";
import { Arbitrary, Cause, Effect, Exit, Schema } from "effect";
import { runProperty, Violation } from "../src/implementation/property.ts";

export const target = {
  id: "a-test.that-fails-at-first",
  file: "a.test.ts",
  knownDefects: [],
};
const numbers = Arbitrary.schema(Schema.Int);

export const reportAfter = (failures: number) =>
  Effect.gen(function* () {
    const errors: Array<string> = [];
    const check = () =>
      Effect.suspend(() => {
        if (errors.length === failures) return Effect.void;
        const message = `error ${errors.length + 1} of ${failures}`;
        errors.push(message);
        return Effect.fail(new Violation({ message }));
      });
    const exit = yield* Effect.exit(runProperty(target, numbers, check, {}, undefined));
    const report = Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "passed";
    const file = /Finding: (.*)/u.exec(report)?.[1];
    if (file !== undefined) rmSync(file);
    return { report, lastError: errors.at(-1) };
  });
