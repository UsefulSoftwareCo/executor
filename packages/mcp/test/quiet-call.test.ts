import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { brokenAnswer, quietCall, slowInitialize } from "../testing/quiet-call.ts";
import declarations from "./quiet-call.verifies.ts";

const comment = ": keep-alive\n\n";
const answerOf = (text: string): unknown =>
  JSON.parse(text.replaceAll(/durationMs(\\*)":\d+/gu, 'durationMs$1":0'));

tests(declarations, {
  "opens-before-its-result": property(
    {
      fast: Schema.Literals([0, 1, 4]),
      quiet: Schema.Literals([6, 8, 30, 100]),
      leavesAfter: Schema.Literals([0, 3, 6, 21]),
    },
    ({ fast, quiet, leavesAfter }) =>
      Effect.gen(function* () {
        const quick = yield* quietCall(fast);
        expect(quick.head).toMatchObject({
          status: 200,
          type: "application/json",
          protocol: "2025-06-18",
          after: fast,
        });
        expect(quick.pieces.length).toBe(1);

        const slow = yield* quietCall(quiet);
        expect(slow.head).toMatchObject({
          status: 200,
          type: "text/event-stream",
          protocol: "2025-06-18",
          after: 5,
        });
        const times = [0, ...slow.pieces.map(({ after }) => after)];
        for (const [at, after] of times.slice(1).entries())
          expect(after - (times[at] ?? 0)).toBeLessThanOrEqual(5);
        const messages = slow.pieces.filter(({ text }) => text !== comment);
        expect(messages.map(({ after }) => after)).toEqual(messages.map(() => quiet));
        const answer = messages.map(({ text }) => text).join("");
        expect(answer).toMatch(/^data: [^\n]*\n\n+$/u);
        expect(answerOf(answer.slice("data: ".length))).toEqual(
          answerOf(quick.pieces.map(({ text }) => text).join("")),
        );

        const asking = yield* quietCall(quiet, { asks: true });
        expect(asking.head).toMatchObject({ type: "text/event-stream", after: 5 });
        const prompts = asking.pieces.filter(({ text }) => text !== comment);
        expect(prompts.map(({ text }) => text).join("")).toMatch(
          /^data: [^\n]*"method":"elicitation\/create"[^\n]*\n\n$/u,
        );

        const left = yield* quietCall(100, { leavesAfter });
        expect(left.tool).toBe("cancelled");
        expect(left.head?.type).toBe(leavesAfter < 5 ? undefined : "text/event-stream");

        const opened = yield* slowInitialize(quiet);
        expect(opened.head).toMatchObject({ status: 200, after: quiet });
        expect(opened.head?.session).toMatch(/./u);
      }),
    { runs: 24 },
  ),
  "a-broken-answer-ends-with-an-error": property(
    {
      takes: Schema.Literals([6, 30]),
      broken: Schema.Literals(["stops", "answers 500"]),
      ids: Schema.Literals(["one", "two"]),
    },
    ({ takes, broken, ids }) =>
      Effect.gen(function* () {
        const asked = ids === "one" ? [7] : [7, "eight"];
        const { status, text, reports } = yield* brokenAnswer(takes, broken, asked);
        expect(status).toBe(200);
        const messages = text.split("\n\n").filter((part) => part.startsWith("data: "));
        expect(messages.map((part) => JSON.parse(part.slice("data: ".length)))).toEqual(
          asked.map((id) => ({
            jsonrpc: "2.0",
            id,
            error: { code: -32603, message: expect.stringContaining("may have finished") },
          })),
        );
        expect(reports).toBe(broken === "stops" ? 1 : 0);
      }),
    { runs: 8 },
  ),
});
