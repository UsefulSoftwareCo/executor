import { Effect, Exit, FileSystem, Option, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { leaveToClearing, makeRunCopy } from "./run-copies.ts";

export class PatchedCopyFailed extends Schema.TaggedError<PatchedCopyFailed>()(
  "PatchedCopyFailed",
  { step: Schema.String, detail: Schema.String },
) {
  override get message() {
    return `Building the patched copy failed at ${this.step}:\n${this.detail}`;
  }
}

export type CommandResult = {
  readonly exitCode: number;
  readonly output: string;
};

export const runCommand = (
  command: string,
  args: ReadonlyArray<string>,
  options: { readonly cwd: string; readonly env?: Readonly<Record<string, string>> },
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const child = yield* spawner.spawn(
        ChildProcess.make(command, [...args], {
          cwd: options.cwd,
          extendEnv: true,
          env: { ...options.env },
          stdin: "ignore",
        }),
      );
      const [output, exitCode] = yield* Effect.all(
        [child.all.pipe(Stream.decodeText(), Stream.mkString), child.exitCode],
        { concurrency: "unbounded" },
      );
      return { exitCode: Number(exitCode), output } satisfies CommandResult;
    }),
  );

const must = (step: string, result: CommandResult) =>
  result.exitCode === 0
    ? Effect.succeed(result)
    : Effect.fail(new PatchedCopyFailed({ step, detail: result.output.trimEnd() }));

export const patchedFiles = (patch: string): ReadonlyArray<string> => [
  ...new Set(
    patch.split("\n").flatMap((line) => {
      const match = /^(?:\+\+\+|---) (?:[ab]\/)?(\S+)/u.exec(line);
      return match === null || match[1] === undefined || match[1] === "/dev/null" ? [] : [match[1]];
    }),
  ),
];

export const patchApplies = (root: string, patchFile: string) =>
  runCommand("git", ["apply", "--check", patchFile], { cwd: root }).pipe(
    Effect.map((result) => result.exitCode === 0),
  );

export const inCopy = (
  directory: string,
  step: string,
  command: string,
  args: ReadonlyArray<string>,
  env?: Readonly<Record<string, string>>,
) =>
  runCommand(command, args, { cwd: directory, ...(env === undefined ? {} : { env }) }).pipe(
    Effect.flatMap((result) => must(step, result)),
  );

export const downloadedByInstallScripts = ["node_modules/dugite/git"] as const;

export const offlineInstallScripts = ["@embedded-postgres/"] as const;

const PostInstall = Schema.Struct({
  name: Schema.String,
  scripts: Schema.optional(Schema.Struct({ postinstall: Schema.optional(Schema.String) })),
});

const installedPackages = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const modules = path.join(directory, "node_modules");
    const candidates: Array<string> = [];
    const scoped = (parent: string) =>
      Effect.gen(function* () {
        for (const entry of yield* fs.readDirectory(parent).pipe(Effect.orElseSucceed(() => [])))
          if (entry.startsWith("@"))
            for (const name of yield* fs
              .readDirectory(path.join(parent, entry))
              .pipe(Effect.orElseSucceed(() => [])))
              candidates.push(path.join(parent, entry, name));
      });
    yield* scoped(modules);
    for (const store of yield* fs
      .readDirectory(path.join(modules, ".bun"))
      .pipe(Effect.orElseSucceed(() => [])))
      yield* scoped(path.join(modules, ".bun", store, "node_modules"));
    const found = new Map<string, string>();
    for (const candidate of candidates) {
      const manifest = yield* fs
        .readFileString(path.join(candidate, "package.json"))
        .pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(PostInstall))),
          Effect.option,
        );
      if (Option.isNone(manifest)) continue;
      const script = manifest.value.scripts?.postinstall;
      if (
        script !== undefined &&
        offlineInstallScripts.some((prefix) => manifest.value.name.startsWith(prefix))
      )
        found.set(yield* fs.realPath(candidate), script);
    }
    return found;
  });

const linkWorkerd = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const command = path.join(directory, "node_modules", ".bin", "workerd");
    if (!(yield* fs.exists(command))) return;
    const script = yield* fs.realPath(command);
    const beside = path.join(path.dirname(script), "..", "..", "@cloudflare");
    const programs = (yield* fs.readDirectory(beside).pipe(Effect.orElseSucceed(() => [])))
      .filter((name) => name.startsWith("workerd-"))
      .map((name) => path.join(beside, name, "bin", "workerd"));
    const program = programs[0];
    if (program === undefined || programs.length > 1 || !(yield* fs.exists(program)))
      return yield* new PatchedCopyFailed({
        step: "linking workerd",
        detail: `The copy needs workerd's program for this platform in ${beside}; found ${programs.join(", ") || "none"}.`,
      });
    yield* fs.remove(script);
    yield* fs.symlink(yield* fs.realPath(program), script);
  });

export const offlineInstall = (options: { readonly root: string; readonly directory: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* inCopy(options.directory, "bun install", "bun", [
      "install",
      "--frozen-lockfile",
      "--ignore-scripts",
    ]);
    yield* Effect.forEach(
      downloadedByInstallScripts,
      (relative) =>
        Effect.gen(function* () {
          const source = path.join(options.root, relative);
          if (!(yield* fs.exists(source))) return;
          const target = path.join(
            yield* fs.realPath(path.join(options.directory, path.dirname(relative))),
            path.basename(relative),
          );
          yield* fs.remove(target, { recursive: true, force: true });
          yield* inCopy(options.directory, `copying ${relative} from the checkout`, "cp", [
            "-a",
            yield* fs.realPath(source),
            target,
          ]);
        }),
      { discard: true },
    );
    for (const [directory, script] of yield* installedPackages(options.directory))
      yield* inCopy(directory, `running ${path.basename(directory)}'s install script`, "sh", [
        "-c",
        script,
      ]);
    yield* linkWorkerd(options.directory);
  });

const stopOnHangUp = () => process.kill(process.pid, "SIGTERM");

export const runCopy = (label: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      process.on("SIGHUP", stopOnHangUp);
      return makeRunCopy(`break-${label}-`);
    }),
    (directory, exit) =>
      (Exit.hasInterrupts(exit)
        ? Effect.sync(() => leaveToClearing(directory))
        : FileSystem.FileSystem.pipe(
            Effect.flatMap((fs) => fs.remove(directory, { recursive: true, force: true })),
            Effect.catch(() => Effect.sync(() => leaveToClearing(directory))),
          )
      ).pipe(Effect.ensuring(Effect.sync(() => process.off("SIGHUP", stopOnHangUp)))),
  );

export const patchedCopy = (options: {
  readonly root: string;
  readonly patchFile: string;
  readonly label: string;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* runCopy(options.label);
    const listed = yield* inCopy(options.root, "listing the checkout's files", "git", [
      "ls-files",
      "-co",
      "--exclude-standard",
      "-z",
    ]);
    const files = listed.output.split("\0").filter((file) => file !== "");
    yield* Effect.forEach(
      files,
      (file) =>
        Effect.gen(function* () {
          const source = path.join(options.root, file);
          if (!(yield* fs.exists(source))) return;
          const target = path.join(directory, file);
          yield* fs.makeDirectory(path.dirname(target), { recursive: true });
          const info = yield* fs.lstat(source);
          if (info.type === "SymbolicLink") yield* fs.symlink(yield* fs.readLink(source), target);
          else yield* fs.copyFile(source, target);
        }),
      { concurrency: 32, discard: true },
    );
    yield* inCopy(directory, `applying ${options.patchFile}`, "git", [
      "apply",
      "--whitespace=nowarn",
      options.patchFile,
    ]);
    yield* offlineInstall({ root: options.root, directory });
    return { directory, files: files.length };
  });
