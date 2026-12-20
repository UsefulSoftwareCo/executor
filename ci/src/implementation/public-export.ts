import { Effect, FileSystem, Path } from "effect";
import {
  exportProblems,
  privateDetailPrefilter,
  privateDetailProblems,
  publicExportExcludeFile,
  stampExport,
  stampedVersions,
  type ExportEntry,
} from "../contracts/public-export.ts";

export interface ExportRun<E> {
  readonly must: (
    command: string,
    args: ReadonlyArray<string>,
    options?: {
      readonly input?: string;
      readonly cwd?: string;
      readonly env?: Record<string, string>;
    },
  ) => Effect.Effect<string, E>;
}

export interface TreeEntry extends ExportEntry {
  readonly sha: string;
}

const stamped = ["apps/cli/package.json", "bun.lock"] as const;
type Stamped = (typeof stamped)[number];

export const exportExcludes = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const text = yield* fs.readFileString(path.join(root, publicExportExcludeFile));
    return text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"))
      .map((line) => new RegExp(line, "u"));
  });

export const exportedEntries = <E>(run: ExportRun<E>, root: string, commit: string) =>
  Effect.gen(function* () {
    const listed = yield* run.must("git", [
      "-C",
      root,
      "ls-tree",
      "-r",
      "-z",
      "--full-tree",
      commit,
    ]);
    const all = listed
      .split("\0")
      .filter((line) => line !== "")
      .map((line): TreeEntry => {
        const [meta = "", path = ""] = line.split("\t");
        const [mode = "", , sha = ""] = meta.split(" ");
        return { mode, sha, path };
      });
    const excludes = yield* exportExcludes(root);
    const kept = all.filter((entry) => !excludes.some((pattern) => pattern.test(entry.path)));
    return { kept, excluded: all.length - kept.length };
  });

export const exportedContentProblems = <E>(
  run: ExportRun<E>,
  root: string,
  commit: string,
  kept: ReadonlyArray<TreeEntry>,
) =>
  Effect.gen(function* () {
    const output = yield* run.must("sh", [
      "-c",
      'git -C "$1" grep -I -n -E "$2" "$3"; status=$?; [ "$status" -le 1 ]',
      "sh",
      root,
      privateDetailPrefilter,
      commit,
    ]);
    const exported = new Set(
      kept
        .filter((entry) => entry.mode === "100644" || entry.mode === "100755")
        .map((entry) => entry.path),
    );
    const lines = output
      .split("\n")
      .filter((line) => line.startsWith(`${commit}:`))
      .flatMap((line) => {
        const match = /^([^:]+):(\d+):(.*)$/u.exec(line.slice(commit.length + 1));
        return match === null || !exported.has(match[1] ?? "")
          ? []
          : [{ path: match[1] ?? "", line: Number(match[2]), text: match[3] ?? "" }];
      });
    return privateDetailProblems(lines);
  });

export interface ExportTree {
  readonly tree: string | undefined;
  readonly problems: ReadonlyArray<string>;
  readonly files: number;
  readonly excluded: number;
}

export const exportTree = <E>(
  run: ExportRun<E>,
  request: {
    readonly root: string;
    readonly commit: string;
    readonly version: string;
    readonly work: string;
  },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { kept, excluded } = yield* exportedEntries(run, request.root, request.commit);
    const refused = (problems: ReadonlyArray<string>): ExportTree => ({
      tree: undefined,
      problems,
      files: kept.length,
      excluded,
    });
    const problems = [
      ...exportProblems(kept),
      ...(yield* exportedContentProblems(run, request.root, request.commit, kept)),
    ];
    if (problems.length > 0) return refused(problems);
    const read = (file: Stamped) =>
      run.must("git", ["-C", request.root, "show", `${request.commit}:${file}`]);
    const stamp = stampExport(
      { packageJson: yield* read("apps/cli/package.json"), lock: yield* read("bun.lock") },
      request.version,
    );
    if (stamp.value === undefined) return refused(stamp.problems);
    const versions = stampedVersions(stamp.value);
    if (versions.packageJson !== request.version || versions.lock !== request.version)
      return refused([
        `the stamped source names ${versions.packageJson} and ${versions.lock}, not ${request.version}`,
      ]);
    const write = (content: string) =>
      run
        .must("git", ["-C", request.root, "hash-object", "-w", "--stdin"], { input: content })
        .pipe(Effect.map((sha) => sha.trim()));
    const replaced = new Map<string, string>([
      ["apps/cli/package.json", yield* write(stamp.value.packageJson)],
      ["bun.lock", yield* write(stamp.value.lock)],
    ]);
    const index = path.join(request.work, "export.index");
    yield* fs.makeDirectory(request.work, { recursive: true });
    yield* fs.remove(index, { force: true });
    const env = { GIT_INDEX_FILE: index };
    yield* run.must("git", ["-C", request.root, "update-index", "--add", "--index-info"], {
      env,
      input: kept
        .map((entry) => `${entry.mode} ${replaced.get(entry.path) ?? entry.sha}\t${entry.path}\n`)
        .join(""),
    });
    const tree = (yield* run.must("git", ["-C", request.root, "write-tree"], { env })).trim();
    return { tree, problems: [], files: kept.length, excluded } satisfies ExportTree;
  });
