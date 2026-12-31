import { expect } from "@effect/vitest";
import { checkoutCli, launcherVersions, npmRelease, pnpmInstall, tests } from "@executor-js/lab";
import { Effect, Ref } from "effect";
import declarations from "./npm-upgrade.verifies.ts";

const running = "2.0.0-beta.998";
const installed = "2.0.0-beta.999";
const target = "2.0.0-beta.1000";

const served = Effect.gen(function* () {
  const cli = yield* checkoutCli({ host: "http://127.0.0.1" });
  const run = (args: ReadonlyArray<string>, environment: Readonly<Record<string, string>>) =>
    cli.run(args, { host: "none", environment });
  const started = yield* run(["service", "start"], { EXECUTOR_BUILD_VERSION: running });
  expect(started.exitCode, started.stderr).toBe(0);
  const status = run(["service", "status"], { EXECUTOR_BUILD_VERSION: installed }).pipe(
    Effect.map((result) => result.stdout),
  );
  const before = yield* status;
  expect(before).toContain(running);
  return {
    before,
    status,
    versions: yield* launcherVersions(cli),
    upgrade: (environment: Readonly<Record<string, string>>) =>
      run(["upgrade", target, "--method", "npm", "--yes"], environment),
  };
});

tests(declarations, {
  "the-server-answers-until-the-new-version-is-there": () =>
    Effect.gen(function* () {
      const { before, status, upgrade } = yield* served;
      const meanwhile = yield* Ref.make("");
      const release = yield* npmRelease({
        installed,
        version: target,
        download: status.pipe(
          Effect.flatMap((seen) => Ref.set(meanwhile, seen)),
          Effect.as("the archive" as const),
          Effect.orDie,
        ),
      });
      const upgraded = yield* upgrade(release.environment);
      expect(upgraded.exitCode, upgraded.stderr).toBe(0);
      expect(yield* Ref.get(meanwhile), "the server during the download").toBe(before);
      expect(yield* release.servedWhileInstalling, "a server while npm installs").toBe(true);
      expect(yield* release.installed, "the installed version").toBe(target);
      expect(upgraded.stdout).toContain(`Starting the background Executor on v${target}...`);
      expect(upgraded.stdout).toContain(`Restarted the background Executor on v${target}.`);
      expect(yield* status, "the server afterwards").toContain(target);
    }),
  "a-failed-download-changes-nothing": () =>
    Effect.gen(function* () {
      const { before, status, upgrade } = yield* served;
      for (const answer of ["an error", "other bytes"] as const) {
        const release = yield* npmRelease({
          installed,
          version: target,
          download: Effect.succeed(answer),
        });
        const refused = yield* upgrade({ ...release.environment, npm_config_global: "true" });
        expect(refused.exitCode, answer).toBe(1);
        expect(refused.stderr).toContain(
          `Nothing was changed: Executor v${installed} is still installed`,
        );
        expect(yield* release.installed, `the installed version after ${answer}`).toBe(installed);
        expect(yield* status, `the server after ${answer}`).toBe(before);
      }
    }),
  "the-running-and-the-replaced-version-stay": () =>
    Effect.gen(function* () {
      const { upgrade, versions } = yield* served;
      for (const version of [running, installed, "2.0.0-beta.990", "2.0.0-beta.991"])
        yield* versions.keep(version);
      const before = yield* versions.kept;
      const archive = {
        installed,
        version: target,
        download: Effect.succeed("the archive" as const),
      };
      const older = yield* npmRelease({
        ...archive,
        launcher: "from before it kept named versions",
      });
      const refused = yield* upgrade(older.environment);
      expect(refused.exitCode, refused.stdout).toBe(1);
      expect(refused.stderr).toContain("executor service restart");
      expect(yield* versions.kept, "after a launcher that keeps only one other").toEqual(before);
      const release = yield* npmRelease(archive);
      const upgraded = yield* upgrade(release.environment);
      expect(upgraded.exitCode, upgraded.stderr).toBe(0);
      expect(yield* versions.kept).toEqual([target, running, installed]);
    }),
  "pnpm-is-recognised": () =>
    Effect.gen(function* () {
      const upgradeOf = (started: Parameters<typeof pnpmInstall>[1]["started"]) =>
        Effect.gen(function* () {
          const cli = yield* checkoutCli({ host: "http://127.0.0.1" });
          const release = yield* npmRelease({
            installed,
            version: target,
            download: Effect.succeed("the archive" as const),
          });
          const upgraded = yield* cli.run(["upgrade", target, "--yes"], {
            host: "none",
            environment: release.environment,
            executable: yield* pnpmInstall(cli, { version: installed, started }),
          });
          return { ...upgraded, installed: yield* release.installed };
        });
      for (const started of ["pnpm 10", "pnpm 11"] as const) {
        const upgraded = yield* upgradeOf(started);
        expect(upgraded.exitCode, `${started}: ${upgraded.stderr}`).toBe(0);
        expect(upgraded.stdout, started).toContain(`pnpm add -g executor@${target}`);
        expect(upgraded.installed, started).toBe(target);
      }
      for (const started of [
        "pnpm 11 dlx",
        "a project",
        "a pnpm project",
        "a pnpm project with .pnpm beside it",
        "a pnpm project with a shared store",
      ] as const) {
        const refused = yield* upgradeOf(started);
        expect(refused.exitCode, `${started}: ${refused.stdout}`).toBe(1);
        expect(refused.stderr).toContain("could not tell which package manager installed it");
        for (const command of ["npm install -g", "pnpm add -g", "bun add -g", "yarn global add"])
          expect(refused.stderr, started).toContain(`  ${command} executor@${target}\n`);
        expect(refused.installed, started).toBe(installed);
      }
    }),
});
