import { expect } from "@effect/vitest";
import {
  commandApp,
  shellWithProgram,
  startDuringLookup,
  tests,
  withVariables,
} from "@executor-js/lab";
import { Effect, Schema } from "effect";
import declarations from "./command-variables.verifies.ts";

const server = "packages/apps-next/test-apps/mcp-client/variables.mjs";
const value = "value-that-stays-here";
const Names = Schema.fromJsonString(Schema.Array(Schema.String));
const extended = `, { extendEnv: true, env: { APP_OWN: "own", NO_PROXY: "app.example" } }`;

const longNames = Object.fromEntries(
  ["A", "B", "C", "D"].map((letter) => [`COMMAND_TEST_${letter.repeat(900)}`, value]),
);
const noProxies = Object.fromEntries(
  ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"].flatMap((name) => [
    [name, undefined],
    [name.toLowerCase(), undefined],
  ]),
);

type App = Effect.Success<ReturnType<typeof commandApp>>;

const names = (app: App) =>
  Effect.flatMap(app.call("names"), (answer) =>
    Schema.decodeUnknownEffect(Schema.Struct({ value: Names }))(answer),
  ).pipe(Effect.map((answer) => answer.value));

const failure = (app: App, tool: string) =>
  Effect.map(Effect.flip(app.call(tool)), (error) => JSON.stringify(error));

tests(declarations, {
  "short-list-and-named-in-errors": () =>
    Effect.gen(function* () {
      yield* withVariables({
        ...noProxies,
        ...longNames,
        COMMAND_TEST_TOKEN: value,
        COMMAND_TEST_OTHER: value,
        EXECUTOR_COMMAND_TEST: value,
        HTTPS_PROXY: "http://proxy.example:3128",
      });
      const plain = yield* commandApp({ server });
      const passed = yield* names(plain);
      expect(passed).toEqual(expect.arrayContaining(["PATH", "HTTPS_PROXY"]));
      expect(passed.filter((name) => /^(?:COMMAND_|EXECUTOR_)/u.test(name))).toEqual([]);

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
        yield* commandApp({
          server,
          parts: { local: ["COMMAND_TEST_OTHER", ...Object.keys(longNames)] },
        }),
        "fails",
      );
      expect(asked).toContain("Out of paper");
      expect(asked).toContain("Executor did not pass COMMAND_TEST_OTHER to the command");
    }).pipe(Effect.scoped),
  "a-left-out-proxy-is-named": () =>
    Effect.gen(function* () {
      yield* withVariables({
        ...noProxies,
        HTTPS_PROXY: `http://name:${value}@proxy.example:3128`,
      });
      const plain = yield* commandApp({ server });
      expect(yield* names(plain)).not.toContain("HTTPS_PROXY");
      const { unlisted } = yield* commandApp({ server, parts: { local: ["stops"] } });
      for (const failed of [yield* failure(plain, "fails"), (yield* unlisted).join()]) {
        expect(failed).toContain(
          "Executor did not pass HTTPS_PROXY to the command this app started. HTTPS_PROXY holds a proxy address with a login.",
        );
        expect(failed).toContain("executor service set env EXECUTOR_COMMAND_VARIABLES HTTPS_PROXY");
        expect(failed).not.toContain(value);
      }

      const allowed = yield* commandApp({ server, variables: ["HTTPS_PROXY"] });
      expect(yield* names(allowed)).toContain("HTTPS_PROXY");
      const path = JSON.stringify(process.env.PATH);
      const set = yield* commandApp({
        server,
        environment: `, { extendEnv: true, env: { HTTPS_PROXY: "http://app.example" } }`,
      });
      const alone = yield* commandApp({ server, environment: `, { env: { PATH: ${path} } }` });
      for (const app of [allowed, set, alone]) {
        const failed = yield* failure(app, "fails");
        expect(failed).toContain("Out of paper");
        expect(failed).not.toContain("Executor did not pass");
      }
    }).pipe(Effect.scoped),
  "programs-of-the-login-shell-are-found": () =>
    Effect.gen(function* () {
      const program = "program-of-this-test";
      const { shell } = yield* shellWithProgram(program);
      const found = yield* commandApp({ server, program, shell });
      expect(yield* found.unlisted).toEqual([]);
      expect(yield* names(found)).toContain("PATH");
      const extended = `, { extendEnv: true, env: { APP_OWN: "own" } }`;
      expect(
        yield* names(yield* commandApp({ server, program, shell, environment: extended })),
      ).toContain("APP_OWN");

      const path = `env: { PATH: ${JSON.stringify(process.env.PATH)} }`;
      for (const options of [
        {},
        { shell, environment: `, { extendEnv: true, ${path} }` },
        { shell, environment: `, { ${path} }` },
      ]) {
        const { unlisted } = yield* commandApp({ server, program, ...options });
        expect(yield* unlisted).toEqual([expect.stringContaining("Cannot spawn MCP server")]);
      }

      const unasked = yield* commandApp({ server, shell: "" });
      expect(yield* names(unasked)).toContain("PATH");
    }).pipe(Effect.scoped),
  "nothing-starts-for-a-caller-that-left": () =>
    Effect.gen(function* () {
      expect(yield* startDuringLookup("waits")).toBe(true);
      expect(yield* startDuringLookup("leaves")).toBe(false);
      expect(yield* startDuringLookup("stops")).toBe(false);
    }),
});
