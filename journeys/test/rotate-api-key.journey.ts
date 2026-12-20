import { expect } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { cli } from "../src/journeys/rotate-api-key.ts";

journey(cli, ({ cli, service }) =>
  Effect.gen(function* () {
    yield* cli.run(["service", "start"]);
    const before = Redacted.value(yield* service.apiKey);
    const as = (url: string, key: string) => ({
      environment: { EXECUTOR_HOST: url, EXECUTOR_API_KEY: key },
    });
    const first = yield* service.registration;
    const served = yield* cli.run(["apps", "list"], {
      ...as(first.url, before),
      unorderedBy: "slug",
    });
    expect(served.exitCode).toBe(0);
    const rotated = yield* cli.run(["service", "rotate-key"]);
    expect(rotated.exitCode).toBe(0);
    expect(rotated.stdout).toContain("Run `executor service restart` to use it");
    const after = Redacted.value(yield* service.apiKey);
    expect(after).not.toBe(before);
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
