import { expect } from "@effect/vitest";
import { commandApp, tests, withVariables } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import declarations from "./command-variables.verifies.ts";

const server = "packages/apps-next/test-apps/mcp-client/variables.mjs";
const value = "value-that-stays-here";
const Names = Schema.fromJsonString(Schema.Array(Schema.String));
const extended = `, { extendEnv: true, env: { APP_OWN: "own", NO_PROXY: "app.example" } }`;

tests(declarations, {
  "short-list-and-named-in-errors": () =>
    Effect.gen(function* () {
      yield* withVariables({
        COMMAND_TEST_TOKEN: value,
        COMMAND_TEST_OTHER: value,
        EXECUTOR_COMMAND_TEST: value,
        HTTPS_PROXY: "http://proxy.example:3128",
        ALL_PROXY: "http://name:word@proxy.example:3128",
      });
      const names = (app: Effect.Success<ReturnType<typeof commandApp>>) =>
        Effect.flatMap(app.call("names"), (answer) =>
          Schema.decodeUnknownEffect(Schema.Struct({ value: Names }))(answer),
        ).pipe(Effect.map((answer) => answer.value));
      const failure = (app: Effect.Success<ReturnType<typeof commandApp>>, tool: string) =>
        Effect.map(Effect.flip(app.call(tool)), (error) => JSON.stringify(error));

      const plain = yield* commandApp({ server });
      const passed = yield* names(plain);
      expect(passed).toEqual(expect.arrayContaining(["PATH", "HTTPS_PROXY"]));
      expect(passed.filter((name) => /^(?:ALL_|COMMAND_|EXECUTOR_)/u.test(name))).toEqual([]);

      const needs = yield* failure(plain, "needs");
      expect(needs).toContain(". Executor did not pass COMMAND_TEST_TOKEN to the command");
      expect(needs).toContain(
        "executor service set env EXECUTOR_COMMAND_VARIABLES COMMAND_TEST_TOKEN",
      );
      expect(needs).not.toContain(value);
      expect(needs).not.toContain("COMMAND_TEST_OTHER");
      expect(needs).not.toContain("EXECUTOR_COMMAND_TEST");
      const unrelated = yield* failure(plain, "fails");
      expect(unrelated).toContain("Out of paper");
      expect(unrelated).not.toContain("Executor did not pass");

      const own = yield* names(yield* commandApp({ server, environment: extended }));
      expect(own).toContain("APP_OWN");
      expect(own).not.toContain("COMMAND_TEST_TOKEN");

      const allowed = yield* commandApp({
        server,
        environment: extended,
        variables: ["COMMAND_TEST_TOKEN"],
      });
      expect(yield* names(allowed)).toContain("COMMAND_TEST_TOKEN");
      expect(yield* allowed.call("needs")).toMatchObject({ value: "ready" });

      for (const parts of [{ local: ["stops"] }, { local: [], other: ["stops"] }]) {
        const unlisted = yield* (yield* commandApp({ server, parts })).unlisted;
        expect(unlisted).toEqual([
          expect.stringContaining("Executor did not pass COMMAND_TEST_TOKEN to the command"),
        ]);
        expect(unlisted.join()).not.toContain(value);
      }

      const asked = yield* failure(
        yield* commandApp({ server, parts: { local: ["COMMAND_TEST_OTHER"] } }),
        "fails",
      );
      expect(asked).toContain("Executor did not pass COMMAND_TEST_OTHER to the command");
    }).pipe(Effect.scoped),
});
