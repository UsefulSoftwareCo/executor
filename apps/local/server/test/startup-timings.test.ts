import { expect } from "@effect/vitest";
import { checkoutCli, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import declarations from "./startup-timings.verifies.ts";

const ms = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const diagnostics = Schema.fromJsonString(
  Schema.Struct({
    message: Schema.Literal("Local server diagnostics ready"),
    annotations: Schema.Struct({
      "startup.cli_ms": ms,
      "startup.server_load_ms": ms,
      "startup.settings_ms": ms,
      "startup.services_ms": ms,
      "startup.elapsed_ms": ms,
    }),
  }),
);
const locked = Schema.fromJsonString(
  Schema.Struct({
    message: Schema.Literal("Local server data directory locked"),
    annotations: Schema.Struct({
      "startup.server_check_ms": ms,
      "startup.listen_ms": ms,
      "startup.lock_ms": ms,
      "startup.elapsed_ms": ms,
    }),
  }),
);

tests(declarations, {
  "before-collector": () =>
    Effect.gen(function* () {
      const cli = yield* checkoutCli({ host: "http://127.0.0.1" });
      const supplied = "startup-test-supplied-key";
      const result = yield* cli.run(["serve"], {
        host: "none",
        environment: { EXECUTOR_API_KEY: supplied, EXECUTOR_KEY_STORAGE: "file" },
      });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("EXECUTOR_KEY_STORAGE cannot apply");
      expect(result.stderr).not.toContain(supplied);
      expect(result.stdout).toBe("");
      const lines = result.stderr.split("\n");
      const first = lines.findIndex((line) => line.includes("Local server diagnostics ready"));
      const second = lines.findIndex((line) => line.includes("Local server data directory locked"));
      expect(first).toBeGreaterThanOrEqual(0);
      expect(second).toBeGreaterThan(first);
      expect(lines.slice(0, second).join("\n")).not.toContain("Local telemetry collector ready");
      const early = Schema.decodeUnknownSync(diagnostics)(lines[first]).annotations;
      const bound = Schema.decodeUnknownSync(locked)(lines[second]).annotations;
      expect(early["startup.cli_ms"]).toBeGreaterThan(0);
      expect(early["startup.server_load_ms"]).toBeGreaterThan(0);
      expect(early["startup.elapsed_ms"]).toBe(
        early["startup.cli_ms"] +
          early["startup.server_load_ms"] +
          early["startup.settings_ms"] +
          early["startup.services_ms"],
      );
      expect(bound["startup.elapsed_ms"]).toBe(
        early["startup.elapsed_ms"] +
          bound["startup.server_check_ms"] +
          bound["startup.listen_ms"] +
          bound["startup.lock_ms"],
      );
    }),
});
