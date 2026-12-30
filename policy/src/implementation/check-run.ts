import * as NodeServices from "@effect/platform-node/NodeServices";
import { runCommand } from "@executor-js/lab/patched-copy";
import { Effect, FileSystem, Path } from "effect";
import { fileURLToPath } from "node:url";
import { checkSteps } from "../../../ci/src/contracts/checks.ts";
import type { CheckId } from "../contracts/test.ts";

export const repositoryRoot = fileURLToPath(new URL("../../..", import.meta.url)).replace(
  /\/$/u,
  "",
);

export type CheckRun = {
  readonly exitCode: number;
  readonly output: string;
};

export type CheckInput = {
  readonly files?: Readonly<Record<string, string>>;
  readonly links?: ReadonlyArray<string>;
  readonly copies?: ReadonlyArray<string>;
  readonly edits?: Readonly<Record<string, (text: string) => string>>;
  readonly symlinks?: Readonly<Record<string, string>>;
};

const lintStep = "lint";

const fixedEnvironment = ["TZ=UTC", "LANG=C.UTF-8", "NO_COLOR=1"] as const;

const keptVariables = [
  "HOME",
  "TMPDIR",
  "BUN_INSTALL",
  "BUN_INSTALL_CACHE_DIR",
  "XDG_CACHE_HOME",
  "GIT_NO_LAZY_FETCH",
  "npm_config_offline",
  "npm_config_update_notifier",
] as const;

export const commandOf = (check: CheckId, scripts: Readonly<Record<string, string>>) => {
  const stepId = check.includes("/") ? lintStep : check;
  const step = checkSteps.find((candidate) => candidate.id === stepId);
  if (step === undefined) return undefined;
  const script = /^bun run ([\w:.-]+)$/u.exec(step.command)?.[1];
  return script === undefined ? step.command : scripts[script];
};

export const runCheck = (check: CheckId, input: CheckInput) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const manifest = JSON.parse(
        yield* fs.readFileString(path.join(repositoryRoot, "package.json")),
      ) as { readonly scripts: Readonly<Record<string, string>> };
      const command = commandOf(check, manifest.scripts);
      if (command === undefined) return yield* Effect.die(`${check} has no command`);
      const directory = yield* fs.makeTempDirectoryScoped({
        prefix: `check-${check.replaceAll("/", "-")}-`,
      });
      const links = input.links ?? [];
      const scripts = links.some((link) => link.startsWith("scripts/")) ? [] : ["scripts"];
      for (const link of [...scripts, ...links]) {
        const target = path.join(directory, link);
        yield* fs.makeDirectory(path.dirname(target), { recursive: true });
        yield* fs.symlink(path.join(repositoryRoot, link), target);
      }
      for (const copy of input.copies ?? []) {
        const target = path.join(directory, copy);
        yield* fs.makeDirectory(path.dirname(target), { recursive: true });
        yield* fs.copy(path.join(repositoryRoot, copy), target);
      }
      for (const [file, content] of Object.entries(input.files ?? {})) {
        const target = path.join(directory, file);
        yield* fs.makeDirectory(path.dirname(target), { recursive: true });
        yield* fs.writeFileString(target, content);
      }
      for (const [file, edit] of Object.entries(input.edits ?? {})) {
        const target = path.join(directory, file);
        yield* fs.writeFileString(target, edit(yield* fs.readFileString(target)));
      }
      for (const [link, target] of Object.entries(input.symlinks ?? {})) {
        const at = path.join(directory, link);
        yield* fs.makeDirectory(path.dirname(at), { recursive: true });
        yield* fs.symlink(path.join(directory, target), at);
      }
      const git = (args: ReadonlyArray<string>) => runCommand("git", args, { cwd: directory });
      yield* git(["init", "-q"]);
      yield* git(["add", "-A"]);
      const run: CheckRun = yield* runCommand(
        "env",
        [
          "-i",
          `PATH=${path.join(repositoryRoot, "node_modules", ".bin")}:${process.env.PATH ?? ""}`,
          ...fixedEnvironment,
          ...keptVariables.flatMap((name) => {
            const value = process.env[name];
            return value === undefined ? [] : [`${name}=${value}`];
          }),
          "sh",
          "-c",
          command,
        ],
        { cwd: directory },
      );
      return run;
    }),
  ).pipe(Effect.provide(NodeServices.layer));
