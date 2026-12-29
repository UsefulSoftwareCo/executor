import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { hosted, kindOf } from "../testing/recorded-kinds.ts";
import declarations from "./recorded-kinds.verifies.ts";

const Tool = Schema.Literals(["find", "write"]);
const Tools = Schema.Array(Tool).check(Schema.isBetweenLength(1, 4));
const Way = Schema.Literals(["call", "execute"]);
const callsOf = (
  records: ReadonlyArray<{ readonly tool: string | null; readonly kind: string | null }>,
) => records.map(({ tool, kind }) => `${tool} ${kind}`).toSorted();
const labelled = (tools: ReadonlyArray<keyof typeof kindOf>) =>
  tools.map((tool) => `${tool} ${kindOf[tool]}`).toSorted();
const recordInserts = (statements: ReadonlyArray<string>) =>
  statements.filter((text) => /insert into hosted_tool_calls/u.test(text)).length;

tests(declarations, {
  "a-late-lookup-still-names-the-kind": property(
    { called: Tools, by: Way },
    ({ called, by }, { setup: host }) =>
      Effect.gen(function* () {
        const { client, recorded } = yield* host.knownApp;
        const clock = yield* makeControlledClock(0);
        yield* host.whileUnlisted((list) =>
          Effect.gen(function* () {
            const asked = yield* host.asking(clock, client, by, called);
            expect(asked.held, "the call waited for its app's tools").toBe(false);
            const { ran, answer } = yield* asked.answer;
            expect(ran.length, answer).toBe(called.length);
            yield* list;
          }),
        );
        expect(callsOf(yield* recorded)).toEqual(labelled(called));
      }),
    { runs: 6, setup: hosted },
  ),
  "a-written-record-gets-its-kind-later": property(
    { tool: Tool, by: Way, ends: Schema.Literals(["answers", "fails"]) },
    ({ tool, by, ends }, { setup: host }) =>
      Effect.gen(function* () {
        const { client, recorded } = yield* host.knownApp;
        const clock = yield* makeControlledClock(0);
        const status = ends === "fails" ? "failed" : "succeeded";
        yield* host.whileUnlisted((list) =>
          Effect.gen(function* () {
            const written = yield* host.backgroundStarts(2);
            yield* host.whileToolsDo(
              ends === "fails" ? { [tool]: Effect.die(new Error("The app stopped")) } : {},
              Effect.gen(function* () {
                const asked = yield* host.asking(clock, client, by, [tool]);
                if (ends === "answers")
                  expect(asked.held, "the call waited for its app's tools").toBe(false);
                yield* asked.answer;
              }),
            );
            if (ends === "answers") {
              yield* clock.sleeping("2 seconds");
              yield* clock.advance("2 seconds");
              yield* written;
            }
            expect(yield* recorded).toMatchObject([{ tool, status, kind: null }]);
            yield* list;
          }),
        );
        expect(yield* recorded).toMatchObject([{ tool, status, kind: kindOf[tool] }]);
      }),
    { runs: 6, setup: hosted },
  ),
  "new-format-calls-name-their-kind": property(
    { called: Tools, by: Way },
    ({ called, by }, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        yield* host.addApp("notes", { newFormat: true });
        const client = yield* host.signIn({}, undefined);
        const { statements } = yield* host.ask(
          client,
          by,
          ...called.map((tool) => `notes.${tool}`),
        );
        expect(callsOf(yield* host.recorded(client))).toEqual(labelled(called));
        expect(recordInserts(statements)).toBeLessThanOrEqual(called.length);
      }),
    { runs: 6, setup: hosted },
  ),
  "an-unknown-kind-is-not-guessed": property(
    { by: Way, newFormat: Schema.Boolean, unknown: Schema.Literals(["tool", "list"]) },
    ({ by, newFormat, unknown }, { setup: host }) =>
      Effect.gen(function* () {
        yield* host.clear;
        yield* host.addApp("notes", { newFormat });
        const client = yield* host.signIn({}, undefined);
        const { answer } = yield* host.whileListing(
          unknown === "list" ? Effect.die(new Error("The app does not start")) : Effect.void,
          host
            .ask(client, by, unknown === "tool" ? "notes.fnd" : "notes.find")
            .pipe(Effect.tap(() => host.backgroundWork)),
        );
        const listedAtDeploy = unknown === "list" && newFormat;
        expect(
          (yield* host.recorded(client)).map(({ kind }) => kind),
          answer,
        ).toEqual([listedAtDeploy ? "query" : null]);
      }),
    { runs: 8, setup: hosted },
  ),
});
