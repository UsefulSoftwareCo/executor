import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { leftoverLimit } from "../src/infrastructure/served-request.ts";
import {
  answerAfterLeaving,
  answerWhileAnEarlierProgramRecords,
  answersWhileRecording,
  leavesForAfterTheAnswer,
  startsAfter,
  answerWithWorkLeft,
} from "../testing/session-answers.ts";
import declarations from "./session-answers.verifies.ts";

tests(declarations, {
  "records-first-then-the-answer": property(
    {
      body: Schema.Literals(["empty", "text", "refused", "stream"]),
      text: Schema.Literals(["{}", "é"]),
      breaks: Schema.Boolean,
    },
    ({ body, text, breaks }) =>
      Effect.gen(function* () {
        expect(yield* Effect.promise(() => answerWithWorkLeft({ body, text, breaks }))).toEqual({
          beforeRecord: { opened: body === "stream", refreshing: body === "stream" },
          beforeWork: body !== "stream",
          refreshing: true,
          early: [],
          status: { empty: 204, text: 200, refused: 404, stream: 200 }[body],
          text: body === "text" || body === "stream" ? text : "",
          steps: [
            ...(breaks ? [] : ["work ended"]),
            "connections released",
            "analytics sent",
            "telemetry exported",
          ],
          logged: breaks ? ["What a chat session's request left behind could not end"] : [],
          broke: false,
        });
      }),
    {
      runs: 20,
      regressions: {
        "a program's answer": { body: "text", text: "{}", breaks: false },
        "a refusal": { body: "refused", text: "{}", breaks: false },
        "a stream, which ends with its work": { body: "stream", text: "{}", breaks: false },
        "work that breaks": { body: "text", text: "{}", breaks: true },
      },
    },
  ),
  "a-quiet-call-opens-in-time": property(
    { finishedAt: Schema.Literals([0, 1_000, 4_999, 5_001, 30_000]) },
    ({ finishedAt }) =>
      Effect.gen(function* () {
        expect(yield* answersWhileRecording(finishedAt)).toEqual(
          finishedAt < 5_000
            ? { body: "Uint8Array", after: finishedAt + 5_000 }
            : { body: "Stream", after: 5_000 },
        );
      }),
    { runs: 5, regressions: { "a call that runs on": { finishedAt: 30_000 } } },
  ),
  "a-paused-programs-records-count-too": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* Effect.promise(answerWhileAnEarlierProgramRecords)).toEqual({
          beforeRecord: false,
          beforeWork: true,
        });
      }),
    { runs: 1 },
  ),
  "only-programs-leave-refreshes": property(
    {
      from: Schema.Literals(["program", "direct call"]),
      served: Schema.Literals(["chat", "page"]),
    },
    ({ from, served }) =>
      Effect.gen(function* () {
        expect(yield* leavesForAfterTheAnswer(from, served)).toEqual({
          before: from === "program" && served === "chat",
          after: false,
        });
      }),
    {
      runs: 4,
      regressions: {
        "a program": { from: "program", served: "chat" },
        "a direct search": { from: "direct call", served: "chat" },
      },
    },
  ),
  "left-work-starts-in-time": property(
    { answeredAt: Schema.Literals([0, 1_000, 4_999, 5_000, 5_001, 60_000]) },
    ({ answeredAt }) =>
      Effect.gen(function* () {
        expect(yield* startsAfter(answeredAt)).toBe(Math.min(answeredAt, 5_000));
      }),
    { runs: 6, regressions: { "a program that runs on": { answeredAt: 60_000 } } },
  ),
  "waits-when-unfinished-requests-pile-up": property(
    { unfinished: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: leftoverLimit })) },
    ({ unfinished }) =>
      Effect.gen(function* () {
        expect(yield* Effect.promise(() => answerAfterLeaving(unfinished))).toEqual({
          beforeWork: unfinished < leftoverLimit,
        });
      }),
    {
      runs: 4,
      regressions: {
        "the last answer that goes at once": { unfinished: leftoverLimit - 1 },
        "the first answer that waits": { unfinished: leftoverLimit },
      },
    },
  ),
});
