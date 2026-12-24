import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit, Schema, Stream } from "effect";
import { HttpBody, HttpServerResponse } from "effect/http";
import { answerRestart, labelRestart } from "../src/implementation/mcp-forward.ts";
import declarations from "./mcp-restarts.verifies.ts";

const failures = {
  memory: "Durable Object's isolate exceeded its memory limit and was reset.",
  update: "Durable Object reset because its code was updated.",
  busy: "Durable Object is overloaded. Requests queued for too long.",
  other: "Network connection lost.",
} as const;
const explains = { memory: "ran out of memory", update: "Executor was updated" } as const;
const Answers = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({ id: Schema.Number, error: Schema.Struct({ message: Schema.String }) }),
    Schema.Array(
      Schema.Struct({ id: Schema.Number, error: Schema.Struct({ message: Schema.String }) }),
    ),
  ]),
);
const event = "data: {}\n\n";
const comment = ": waiting";

tests(declarations, {
  "say-what-happened": property(
    {
      failure: Schema.Literals(["memory", "update", "busy", "other", "none"]),
      seen: Schema.Literals(["in the session", "at the gateway", "while streaming"]),
      sent: Schema.Literals([event, comment]),
      count: Schema.Literals([0, 1, 2]),
    },
    ({ failure, seen, sent, count }) =>
      Effect.gen(function* () {
        const ids = Array.from({ length: count }, (_, index) => index + 7);
        const fails = failure === "none" ? undefined : new Error(failures[failure]);
        const streamed = HttpServerResponse.fromWeb(
          new Response(null, { status: 200, headers: { "content-type": "text/event-stream" } }),
        ).pipe(
          HttpServerResponse.setBody(
            HttpBody.stream(
              Stream.make(new TextEncoder().encode(sent)).pipe(
                Stream.concat(fails === undefined ? Stream.empty : Stream.die(fails)),
              ),
              "text/event-stream",
            ),
          ),
        );
        const broken =
          fails === undefined || seen === "while streaming"
            ? Effect.succeed(streamed)
            : Effect.die(fails);
        const answered = yield* (seen === "in the session" ? labelRestart(broken) : broken).pipe(
          answerRestart({ batch: count > 1, ids }),
          Effect.exit,
        );
        const explained = failure === "memory" || failure === "update" ? failure : undefined;
        if (failure === "busy" && seen !== "while streaming") {
          const text = Exit.isSuccess(answered)
            ? yield* Effect.promise(() => HttpServerResponse.toWeb(answered.value).text())
            : undefined;
          if (seen === "in the session") {
            expect(Exit.isSuccess(answered) && answered.value.status).toBe(500);
            expect(text).toBe("");
            return;
          }
          if (count === 0) {
            expect(text).toBe(undefined);
            return;
          }
          const answers = [Schema.decodeUnknownSync(Answers)(text)].flat();
          expect(answers.map(({ id }) => id)).toEqual(ids);
          for (const { error } of answers) {
            expect(error.message).toContain("refused before it started");
            expect(error.message).toContain("try again");
          }
          return;
        }

        if (Exit.isFailure(answered)) {
          expect(seen).not.toBe("while streaming");
          expect(failure === "other" || (count === 0 && seen === "at the gateway")).toBe(true);
          return;
        }
        expect(answered.value.headers["x-executor-session-restarted"]).toBe(undefined);
        const read = yield* Effect.exit(
          Effect.promise(() => HttpServerResponse.toWeb(answered.value).text()),
        );
        if (seen === "while streaming" && fails !== undefined && (count === 0 || !explained)) {
          expect(Exit.isFailure(read)).toBe(true);
          return;
        }
        const text = Exit.isSuccess(read) ? read.value : "";
        if (explained === undefined) {
          expect(text).toBe(sent);
          return;
        }
        if (count === 0) {
          expect(answered.value.status).toBe(500);
          return;
        }
        expect(answered.value.status).toBe(200);
        expect(text.startsWith(seen === "while streaming" ? sent : "")).toBe(true);
        const messages =
          seen === "while streaming"
            ? text
                .split("\n\n")
                .filter((part) => part.startsWith("data: ") && part !== event.trim())
                .map((part) => Schema.decodeSync(Answers)(part.slice("data: ".length)))
            : [Schema.decodeSync(Answers)(text)];
        const answers = messages.flat();
        expect(answers.map(({ id }) => id)).toEqual(ids);
        for (const { error } of answers) {
          expect(error.message).toContain(explains[explained]);
          expect(error.message).toContain("check current state before running the same work again");
        }
      }),
    { runs: 120 },
  ),
});
