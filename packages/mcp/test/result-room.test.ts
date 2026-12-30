import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Option, Result, Schema, Tracer } from "effect";
import { makeResultRoom, resultSize } from "../src/implementation/result-room.ts";
import declarations from "./result-room.verifies.ts";

const million = 1_000_000;
const limits = {
  singleBytes: 4 * million,
  memoryBytes: 12 * million,
  copiesWhileAnswering: 2,
};
const Large = Schema.Struct({
  megabytes: Schema.Literals([0.1, 0.9, 1.1, 2, 3.9, 4.1, 6]),
  shape: Schema.Literals(["file", "text"]),
});

tests(declarations, {
  "refuses-only-what-cannot-fit": property(
    { results: Schema.Array(Large).check(Schema.isBetweenLength(1, 8)) },
    ({ results }) =>
      Effect.gen(function* () {
        const roomFor = makeResultRoom(limits);
        const unbounded = makeResultRoom(undefined);
        const kept: Array<unknown> = [];
        let held = 0;
        for (const { megabytes, shape } of results) {
          const blob = "x".repeat(megabytes * million);
          const completed = {
            value: shape === "file" ? { file: { type: "resource", blob } } : blob,
          };
          const { text: bytes, memory } = resultSize(completed.value);
          expect(Math.abs(bytes - blob.length)).toBeLessThan(100);
          expect(Math.abs(memory - blob.length)).toBeLessThan(200);
          const recorded = new Map<string, unknown>();
          const tracer = Tracer.make({
            span: (options) => {
              const span = new Tracer.NativeSpan(options);
              const attribute = span.attribute.bind(span);
              span.attribute = (key, attributeValue) => {
                recorded.set(key, attributeValue);
                attribute(key, attributeValue);
              };
              return span;
            },
          });
          const arrived: Array<number> = [];
          const answer = yield* Effect.result(
            roomFor(completed, (size) => arrived.push(size)),
          ).pipe(Effect.withSpan("call"), Effect.withTracer(tracer));
          const large = Math.max(bytes, memory) >= million;
          const alone = bytes > limits.singleBytes;
          const fits =
            !large ||
            (!alone &&
              memory + bytes * (limits.copiesWhileAnswering - 1) + held <= limits.memoryBytes);
          expect(Result.isSuccess(answer)).toBe(fits);
          expect(arrived).toEqual(fits ? [memory] : []);
          expect(recorded.get("executor.tool.result_bytes")).toBe(large ? bytes : undefined);
          for (const recordedValue of recorded.values())
            expect(String(recordedValue).length).toBeLessThan(20);
          const refusal = Option.getOrUndefined(Result.getFailure(answer));
          if (refusal !== undefined) {
            expect(refusal.alone).toBe(alone);
            expect(refusal.message).toContain(`${Math.ceil(bytes / million)} MB`);
          }
          if (fits && large) {
            held += memory;
            kept.push(completed);
          }
          expect(Result.isSuccess(yield* Effect.result(unbounded(completed)))).toBe(true);
        }
        expect(kept.length).toBeLessThanOrEqual(results.length);
        const empty = { value: Array.from({ length: 200_000 }, () => ({})) };
        expect(resultSize(empty.value).memory).toBeGreaterThan(200_000 * 32);
        expect(resultSize({ ["x".repeat(million)]: "" }).memory).toBeGreaterThan(million);
        expect(resultSize("€€").text - resultSize("éé").text).toBe(2);
        const crowded = makeResultRoom(limits);
        yield* crowded(empty);
        expect(Result.isFailure(yield* Effect.result(crowded(empty)))).toBe(true);
      }),
    { runs: 40 },
  ),
});
