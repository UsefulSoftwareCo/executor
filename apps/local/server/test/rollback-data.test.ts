import { expect } from "@effect/vitest";
import { checkoutCli, npmRelease, scriptInstall, tests, unfinishedData } from "@executor-js/lab";
import { Effect } from "effect";
import declarations from "./rollback-data.verifies.ts";

const current = "2.0.0-beta.999";

const upgradedFrom = (previous: string, serving = current) =>
  Effect.gen(function* () {
    const cli = yield* checkoutCli({ host: "http://127.0.0.1" });
    const install = yield* scriptInstall({ current, previous });
    const { unfinish, finish } = yield* unfinishedData(cli);
    const run = (
      args: ReadonlyArray<string>,
      executable?: string,
      environment: Readonly<Record<string, string>> = {},
    ) =>
      cli.run(args, {
        host: "none",
        environment: { EXECUTOR_BUILD_VERSION: current, ...environment },
        ...(executable === undefined ? {} : { executable }),
      });
    const started = yield* run(["service", "start"], undefined, {
      EXECUTOR_BUILD_VERSION: serving,
    });
    expect(started.exitCode, started.stderr).toBe(0);
    return {
      run,
      upgrade: (...args: ReadonlyArray<string>) =>
        run(["upgrade", ...args, "--yes"], install.executable),
      installed: install.current,
      unfinish,
      finish,
    };
  });

tests(declarations, {
  "a-version-that-cannot-open-the-data-is-refused": () =>
    Effect.gen(function* () {
      const { run, upgrade, installed } = yield* upgradedFrom("2.0.0-beta.85");
      const before = yield* run(["service", "status"]);
      expect(before.stdout).toContain(current);
      for (const args of [["--rollback"], ["2.0.0-beta.99"]]) {
        const refused = yield* upgrade(...args);
        expect(refused.exitCode, args.join(" ")).toBe(1);
        expect(refused.stderr).toContain("can't open your data");
        expect(refused.stderr).toContain("only v2.0.0-beta.100 and later can open it");
        expect(refused.stderr).toContain("Nothing was changed");
        expect(yield* installed, "the installed version").toBe(current);
        expect((yield* run(["service", "status"])).stdout, "the background server").toBe(
          before.stdout,
        );
      }
    }),
  "a-first-start-is-not-taken-for-no-data": () =>
    Effect.gen(function* () {
      const { run, upgrade, installed, unfinish } = yield* upgradedFrom("2.0.0-beta.85");
      yield* unfinish;
      const before = yield* run(["service", "status"]);
      const refused = yield* upgrade("--rollback");
      expect(refused.exitCode, "a rollback during a first start").toBe(1);
      expect(refused.stderr).toContain("can't tell whether v2.0.0-beta.85 can open your data");
      expect(yield* installed, "the installed version").toBe(current);
      expect((yield* run(["service", "status"])).stdout, "the background server").toBe(
        before.stdout,
      );
      yield* run(["service", "stop"]);
      const switched = yield* upgrade("--rollback");
      expect(switched.exitCode, switched.stderr).toBe(0);
      expect(yield* installed, "the installed version").toBe("2.0.0-beta.85");
    }),
  "an-early-server-may-have-data-left-to-convert": () =>
    Effect.gen(function* () {
      const { run, upgrade, installed } = yield* upgradedFrom("2.0.0-beta.100", "2.0.0-beta.85");
      const refused = yield* upgrade("--rollback");
      expect(refused.exitCode, "a rollback while beta 85 runs").toBe(1);
      expect(refused.stderr).toContain("can't tell whether v2.0.0-beta.100 can open your data");
      expect(refused.stderr).toContain("then run this command again");
      expect(refused.stderr, "advice to start the older version").not.toContain(" serve`");
      expect(yield* installed, "the installed version").toBe(current);
      yield* run(["service", "stop"]);
      const switched = yield* upgrade("--rollback");
      expect(switched.exitCode, switched.stderr).toBe(0);
      expect(yield* installed, "the installed version").toBe("2.0.0-beta.100");
    }),
  "data-that-appears-meanwhile-is-checked": () =>
    Effect.gen(function* () {
      const { run, unfinish, finish } = yield* upgradedFrom("2.0.0-beta.85");
      yield* run(["service", "stop"]);
      yield* unfinish;
      const release = yield* npmRelease({
        installed: current,
        version: "2.0.0-beta.85",
        download: finish.pipe(Effect.as("the archive" as const)),
      });
      const refused = yield* run(
        ["upgrade", "2.0.0-beta.85", "--method", "npm", "--yes"],
        undefined,
        release.environment,
      );
      expect(refused.exitCode, refused.stdout).toBe(1);
      expect(refused.stderr).toContain("Executor v2.0.0-beta.85 can't open your data");
      expect(refused.stderr).toContain("Nothing was changed");
      expect(yield* release.installed, "the installed version").toBe(current);
    }),
  "a-version-that-can-open-the-data-is-switched-to": () =>
    Effect.gen(function* () {
      const { run, upgrade, installed } = yield* upgradedFrom("2.0.0-beta.100");
      yield* run(["service", "stop"]);
      const switched = yield* upgrade("--rollback");
      expect(switched.exitCode, switched.stderr).toBe(0);
      expect(switched.stdout).toContain(`from v${current} back to v2.0.0-beta.100`);
      expect(yield* installed, "the installed version").toBe("2.0.0-beta.100");
    }),
});
