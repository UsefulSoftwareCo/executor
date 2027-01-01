import { expect } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { cli } from "../src/journeys/rotate-api-key.ts";
import { initializeExecutorRepository } from "./support/api-apps.ts";

journey(cli, ({ cli, service }) =>
  Effect.gen(function* () {
    yield* cli.run(["service", "start"]);
    const before = yield* service.apiKey;
    const as = (url: string, key: Redacted.Redacted<string>) => ({
      environment: { EXECUTOR_HOST: url, EXECUTOR_API_KEY: Redacted.value(key) },
    });
    const first = yield* service.registration;
    yield* initializeExecutorRepository(first.url, before);
    const served = yield* cli.run(["apps", "list"], {
      ...as(first.url, before),
      unorderedBy: "slug",
    });
    expect(served.exitCode).toBe(0);
    const rotated = yield* cli.run(["service", "rotate-key"]);
    expect(rotated.exitCode).toBe(0);
    expect(rotated.stdout).toContain("Run `executor service restart` to use it");
    const after = yield* service.apiKey;
    expect(Redacted.value(after)).not.toBe(Redacted.value(before));
    const restarted = yield* cli.run(["service", "restart"]);
    expect(restarted.exitCode).toBe(0);
    const second = yield* service.registration;
    const old = yield* cli.run(["apps", "list"], as(second.url, before));
    expect(old.exitCode).toBe(1);
    expect(old.stderr).not.toBe("");
    const fresh = yield* cli.run(["apps", "list"], {
      ...as(second.url, after),
      unorderedBy: "slug",
    });
    expect(fresh.exitCode).toBe(0);
  }),
);
