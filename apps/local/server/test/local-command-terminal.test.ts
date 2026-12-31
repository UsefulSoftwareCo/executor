import { expect } from "@effect/vitest";
import { commandServer, localHostWith, reviewCommandsIn, tests } from "@executor-js/lab";
import { Effect, Redacted } from "effect";
import { HttpClientRequest as Request } from "effect/http";
import declarations from "./local-command-terminal.verifies.ts";

const password = "p".repeat(64);
const { program, script } = commandServer;

const asked = Effect.gen(function* () {
  const host = yield* localHostWith({ password: Redacted.make(password) });
  const agent = yield* host.http();
  const outside = yield* host.http({ credential: "none" });
  const text = (client: typeof agent, request: Request.HttpClientRequest) =>
    Effect.scoped(Effect.flatMap(client.execute(request), (response) => response.text));
  const added = yield* text(
    agent,
    Request.bodyJsonUnsafe(Request.post("/v1/local-commands"), {
      name: "Counter",
      command: program,
      args: [script, "--region", "eu"],
      env: { LOG_LEVEL: "info" },
    }),
  );
  const app = /"app":"(app_[^"]+)"/u.exec(added)?.[1];
  expect(app, added).toBeDefined();
  const count = text(
    agent,
    Request.bodyJsonUnsafe(Request.post("/v1/tools/call"), { app, tool: "count", input: {} }),
  );
  const stillOpen = Effect.gen(function* () {
    expect(
      yield* text(
        outside,
        Request.get("/api/local-commands/questions").pipe(Request.bearerToken(password)),
      ),
    ).toContain('"refused":false');
    expect(yield* count).toContain("has not run");
  });
  yield* stillOpen;
  return { directory: host.dataDirectory, count, stillOpen };
});

tests(declarations, {
  "needs-a-terminal": () =>
    Effect.gen(function* () {
      const { directory, stillOpen } = yield* asked;
      const result = yield* reviewCommandsIn({
        dataDirectory: directory,
        terminal: false,
        typed: "allow",
      });
      expect(result.output).toContain("this is not a terminal");
      expect(result.exitCode).not.toBe(0);
      yield* stillOpen;
    }),
  "refuses-an-agents-terminal": () =>
    Effect.gen(function* () {
      const { directory, stillOpen } = yield* asked;
      const result = yield* reviewCommandsIn({
        dataDirectory: directory,
        terminal: true,
        typed: "allow",
        environment: { CLAUDECODE: "1" },
      });
      expect(result.output).toContain("this terminal was started by an agent");
      expect(result.output).toContain("Open a terminal yourself and run this command there.");
      expect(result.output).not.toContain("CLAUDECODE");
      expect(result.exitCode).not.toBe(0);
      yield* stillOpen;
    }),
  "takes-the-persons-answer": () =>
    Effect.gen(function* () {
      const { directory, count } = yield* asked;
      const result = yield* reviewCommandsIn({
        dataDirectory: directory,
        terminal: true,
        typed: "allow",
      });
      for (const shown of [program, script, "--region", "eu", "home folder", "LOG_LEVEL", "info"])
        expect(result.output).toContain(shown);
      expect(result.output).toContain("Allowed.");
      expect(result.exitCode).toBe(0);
      expect(yield* count).toMatch(/\d+:1/u);
    }),
});
