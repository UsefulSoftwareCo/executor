import { Console, Duration, Effect, FileSystem, Option, Path, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { SourceError, builtPageSourcePrefix } from "@executor-js/sdk/core";
import { takesBuiltInBuild } from "@executor-js/sdk/page-route";
import { PageNotBuiltLocally } from "../client-error.ts";
import { isNewFormatSource, readSource, withinLimits, type LocalFile } from "./cli-source.ts";

const PAGE_ENTRY = "ui/index.html";
const BUILD_TIMEOUT: Duration.Input = "10 minutes";
const OUTPUT_LIMIT = 4_000;

const runners = ["bun", "node"] as const;

const onPath = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const windows = process.platform === "win32";
    const names = windows ? [`${name}.exe`, `${name}.cmd`] : [name];
    for (const directory of (process.env.PATH ?? "").split(windows ? ";" : ":")) {
      if (directory === "") continue;
      for (const file of names) {
        const candidate = path.join(directory, file);
        const info = yield* fs.stat(candidate).pipe(Effect.option);
        if (Option.isSome(info) && info.value.type === "File") return Option.some(candidate);
      }
    }
    return Option.none<string>();
  });

const tail = (text: string) => {
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/\u001b\[[0-9;]*[A-Za-z]/gu, "").trim();
  return clean.length > OUTPUT_LIMIT ? `…${clean.slice(-OUTPUT_LIMIT)}` : clean;
};

const builtFiles = (root: string, ui: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const files: LocalFile[] = [];
    for (const entry of (yield* fs.readDirectory(root, { recursive: true })).sort()) {
      const full = path.join(root, entry);
      const shown = entry.split(path.sep).join("/");
      const plain = yield* plainEntry(fs, full);
      if (plain === "link")
        return yield* new PageNotBuiltLocally({
          reason: "build",
          detail: `vite build in ${ui} left a link in its output, ${shown}; a page is plain files, and the CLI does not follow links.`,
        });
      if (plain.type !== "File") continue;
      const size = Number(plain.size);
      files.push({
        path: `${builtPageSourcePrefix}${shown}`,
        size,
        read: Effect.gen(function* () {
          const now = yield* plainEntry(fs, full);
          if (now === "link" || now.type !== "File" || Number(now.size) !== size)
            return yield* Effect.fail("changed since the build" as const);
          return yield* fs.readFile(full);
        }).pipe(Effect.mapError(() => new SourceError({ reason: "storage" }))),
      });
    }
    return files;
  });

const plainEntry = (fs: FileSystem.FileSystem, full: string) =>
  Effect.gen(function* () {
    const linked = yield* Effect.option(fs.readLink(full));
    const info = yield* fs.stat(full);
    if (
      Option.isSome(linked) ||
      (info.type === "File" && Option.getOrElse(info.nlink, () => 1n) > 1n)
    )
      return "link" as const;
    return info;
  });

const buildPage = (location: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    let runner = Option.none<string>();
    for (const name of runners) {
      runner = yield* onPath(name);
      if (Option.isSome(runner)) break;
    }
    if (Option.isNone(runner))
      return yield* new PageNotBuiltLocally({
        reason: "runner",
        detail:
          "The app has ui/index.html, and building its page needs bun or node on your PATH, which has neither: install Bun (https://bun.sh) or Node.js (https://nodejs.org), or run vite build in ui/ yourself so ui/dist/index.html is deployed as it is.",
      });
    const vite = path.join(location, "node_modules", "vite", "bin", "vite.js");
    if (!(yield* fs.exists(vite)))
      return yield* new PageNotBuiltLocally({
        reason: "dependencies",
        detail: `The app has ui/index.html, and its page is built with the app's own Vite, which is not installed in ${path.join(location, "node_modules")}: install the app's dependencies (bun install or npm install) and deploy again.`,
      });
    const output = yield* fs.makeTempDirectoryScoped({ prefix: "executor-page-" });
    const handle = yield* spawner.spawn(
      ChildProcess.make(runner.value, [vite, "build", "--outDir", output, "--emptyOutDir"], {
        cwd: path.join(location, "ui"),
        env: { NO_COLOR: "1" },
        extendEnv: true,
      }),
    );
    const [log, exitCode] = yield* Effect.all(
      [handle.all.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode],
      { concurrency: 2 },
    ).pipe(
      Effect.timeoutOrElse({
        duration: BUILD_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new PageNotBuiltLocally({
              reason: "build",
              detail: `vite build in ${path.join(location, "ui")} took longer than ${Duration.format(Duration.fromInputUnsafe(BUILD_TIMEOUT))}.`,
            }),
          ),
      }),
    );
    if (Number(exitCode) !== 0)
      return yield* new PageNotBuiltLocally({
        reason: "build",
        detail: `vite build in ${path.join(location, "ui")} failed (exit ${Number(exitCode)}):\n${tail(log)}`,
      });
    const files = yield* builtFiles(output, path.join(location, "ui"));
    if (!files.some((file) => file.path === `${builtPageSourcePrefix}index.html`))
      return yield* new PageNotBuiltLocally({
        reason: "build",
        detail: `vite build in ${path.join(location, "ui")} wrote no index.html.`,
      });
    yield* Console.error(
      `Built ui/ with ${path.basename(runner.value)} and the app's own Vite: ${files.length} files, uploaded as ${builtPageSourcePrefix}.`,
    );
    return files;
  }).pipe(
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(new PageNotBuiltLocally({ reason: "build", detail: error.message })),
    ),
  );

export const withBuiltPage = (location: string, files: ReadonlyArray<LocalFile>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if ((yield* fs.stat(location)).type !== "Directory") return files;
    if (!isNewFormatSource(files)) return files;
    if (!files.some((file) => file.path === PAGE_ENTRY)) return files;
    if (takesBuiltInBuild(files.map((file) => file.path))) {
      yield* Console.error(
        "The page has no build configuration of its own (ui/vite.config.ts), so Executor builds it at deploy.",
      );
      return files;
    }
    if (files.some((file) => file.path.startsWith(builtPageSourcePrefix))) {
      yield* Console.error(
        `Deploying the page already built in ${builtPageSourcePrefix} as it is. Delete ${builtPageSourcePrefix} to have the CLI build ui/ again.`,
      );
      return files;
    }
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const pageFiles = yield* buildPage(location);
        yield* withinLimits(true, [...files, ...pageFiles]);
        const read = yield* Effect.forEach(pageFiles, (file) =>
          Effect.map(file.read, (bytes): LocalFile => ({ ...file, read: Effect.succeed(bytes) })),
        );
        return [...files, ...read];
      }),
    );
  });

export const readAppSource = (location: string) =>
  Effect.flatMap(readSource(location), (files) => withBuiltPage(location, files));
