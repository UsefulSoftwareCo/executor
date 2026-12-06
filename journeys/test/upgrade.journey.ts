import { expect } from "@effect/vitest";
import { startFixedServer } from "@executor-js/lab";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { outdatedNotice, unknownRelease } from "../src/journeys/upgrade.ts";

const tags = { "/-/package/executor/dist-tags": { latest: "2.9.0", beta: "2.10.0-beta.1" } };

const released = (registry: string) => ({
  environment: {
    EXECUTOR_BUILD_VERSION: "2.1.0",
    EXECUTOR_NO_UPDATE_CHECK: "0",
    EXECUTOR_NPM_REGISTRY: registry,
  },
  masked: [{ text: registry, as: "<registry>", because: "the journey's stand-in npm registry" }],
});

journey(outdatedNotice, ({ cli }) =>
  Effect.gen(function* () {
    const registry = yield* startFixedServer(tags);
    const failed = yield* cli.run(
      ["apps", "source", "--app", "app_00000000-0000-4000-8000-000000000000"],
      released(registry.url),
    );
    expect(failed.exitCode).toBe(1);
    expect(failed.stderr).toContain("This CLI (v2.1.0) is out of date; the latest is v2.9.0.");
    expect(failed.rawStdout).toContain('"update"');
    const current = yield* cli.run(
      ["apps", "source", "--app", "app_00000000-0000-4000-8000-000000000000"],
      {
        ...released(registry.url),
        environment: { ...released(registry.url).environment, EXECUTOR_BUILD_VERSION: "2.9.0" },
      },
    );
    expect(current.exitCode).toBe(1);
    expect(current.stderr).not.toContain("out of date");
    expect(yield* registry.requested).toContain("GET /-/package/executor/dist-tags");
  }),
);

journey(unknownRelease, ({ cli }) =>
  Effect.gen(function* () {
    const registry = yield* startFixedServer(tags);
    const refused = yield* cli.run(["upgrade", "2.99.0"], released(registry.url));
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("has no Executor release v2.99.0. Nothing was changed.");
    const version = yield* cli.run(["--version"], released(registry.url));
    expect(version.stdout).toContain("2.1.0");
    expect(yield* registry.requested).toContain("GET /executor/2.99.0");
  }),
);
