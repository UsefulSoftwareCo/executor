import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { openedByRunner } from "../src/implementation/handles.ts";
import declarations from "./handles.verifies.ts";

const frames = {
  node: "    at new Timeout (node:internal/timers:259:5)",
  nodeTimers: "    at setTimeout (node:timers:125:19)",
  tracker: "    at deepStack (file:///repo/lab/src/implementation/handles.ts:39:17)",
  runner:
    "    at call (file:///repo/node_modules/.bun/vitest@5.0.1/node_modules/vitest/dist/chunks/run.js:3792:19)",
  runnerScoped:
    "    at runTest (file:///repo/node_modules/.bun/@vitest+runner@5.0.1/node_modules/@vitest/runner/dist/index.js:12:3)",
  test: "    at file:///repo/apps/local/server/test/auth-api.test.ts:12:3",
  product: "    at listen (file:///repo/apps/local/server/src/implementation/server.ts:40:9)",
  dependency:
    "    at connect (file:///repo/node_modules/.bun/undici@7.0.0/node_modules/undici/index.js:8:1)",
} as const;
type Frame = keyof typeof frames;
const ignored: ReadonlyArray<Frame> = ["node", "nodeTimers", "tracker"];
const runnerFrames: ReadonlyArray<Frame> = ["runner", "runnerScoped"];

tests(declarations, {
  "counts-only-the-tests-handles": property(
    {
      stack: Schema.Array(Schema.Literals(Object.keys(frames) as ReadonlyArray<Frame>)).check(
        Schema.isBetweenLength(0, 8),
      ),
    },
    ({ stack }) =>
      Effect.sync(() => {
        const text = ["Error", ...stack.map((frame) => frames[frame])].join("\n");
        const first = stack.find((frame) => !ignored.includes(frame));
        expect(openedByRunner(text)).toBe(first !== undefined && runnerFrames.includes(first));
      }),
  ),
});
