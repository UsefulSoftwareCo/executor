import { expect } from "@effect/vitest";
import { checkoutCli, freePort, tests, unansweredService } from "@executor-js/lab";
import { Effect } from "effect";
import declarations from "./service-start-wait.verifies.ts";

const background = (options: Parameters<typeof unansweredService>[0]) =>
  Effect.gen(function* () {
    const service = yield* unansweredService(options);
    const cli = yield* checkoutCli({ host: "http://127.0.0.1" });
    const port = String(yield* freePort);
    const run = (startedBy: string) =>
      ({
        host: "none",
        environment: { ...service.environment(startedBy), EXECUTOR_PORT: port },
      }) as const;
    yield* Effect.addFinalizer(() =>
      cli.run(["service", "stop"], run("cleanup")).pipe(Effect.ignore),
    );
    return {
      service,
      begin: (startedBy: string) => cli.start(["service", "start"], run(startedBy)),
      start: (startedBy: string) => cli.run(["service", "start"], run(startedBy)),
    };
  });

tests(declarations, {
  "a-starting-server-is-kept": () =>
    Effect.gen(function* () {
      const { service, begin, start } = yield* background({
        busyUntil: { asker: "second", questions: 5 },
      });
      const first = yield* begin("first");
      const pid = yield* service.registered;
      const second = yield* start("second");
      expect(second.stderr).toContain("Waiting for the background Executor to start...");
      expect(second.stderr).not.toContain("Starting background Executor");
      expect(second.exitCode).toBe(0);
      expect((yield* first.result).exitCode).toBe(0);
      expect(yield* service.pid).toBe(pid);
      expect(
        (yield* service.questions).filter(({ asker }) => asker === "second").length,
      ).toBeGreaterThan(4);
      expect(yield* service.startedBy).not.toContain("second");
    }),
  "a-joined-start-is-not-silent": () =>
    Effect.gen(function* () {
      const { service, begin, start } = yield* background({
        busyUntil: { asker: "second", questions: 200, answers: "starting" },
      });
      const first = yield* begin("first");
      yield* service.registered;
      const second = yield* start("second");
      expect(second.stderr).toContain("Waiting for the background Executor to start...");
      expect(second.exitCode).toBe(0);
      expect((yield* first.result).exitCode).toBe(0);
    }),
  "a-server-hung-in-its-start-is-replaced": () =>
    Effect.gen(function* () {
      const { service, begin } = yield* background({
        busyUntil: { asker: "first", questions: 32 },
      });
      const first = yield* begin("first");
      const pid = yield* service.registered;
      const result = yield* first.result;
      expect(result.stderr).toContain(
        "The background Executor did not answer while it was starting. Starting it again...",
      );
      expect(result.exitCode).toBe(0);
      expect(yield* service.pid).not.toBe(pid);
      expect(
        (yield* service.questions).filter(({ server }) => server === pid).length,
      ).toBeGreaterThanOrEqual(30);
    }),
  "a-silent-server-is-replaced": () =>
    Effect.gen(function* () {
      const { service, start } = yield* background({});
      expect((yield* start("first")).exitCode).toBe(0);
      const pid = yield* service.pid;
      yield* service.silence(pid);
      const second = yield* start("second");
      expect(second.stderr).not.toContain("Timed out");
      expect(second.exitCode).toBe(0);
      expect(yield* service.pid).not.toBe(pid);
    }),
});
