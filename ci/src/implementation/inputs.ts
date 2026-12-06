import { createHash } from "node:crypto";
import { matchesGlob } from "node:path";
import { Effect, FileSystem, Path, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type { ProductInput } from "../contracts/products.ts";

export class InputsFailed extends Schema.TaggedError<InputsFailed>()("InputsFailed", {
  reason: Schema.String,
}) {}

export const sha256 = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");

const workspaceVersionLine = /^ {6}"version": "[^"]*",\n/gmu;

const normalizers: ReadonlyArray<{
  readonly path: string;
  readonly normalize: (text: string) => string;
}> = [{ path: "bun.lock", normalize: (text) => text.replace(workspaceVersionLine, "") }];

export const matchesPatterns = (patterns: ReadonlyArray<string>, file: string) => {
  let matched = false;
  for (const pattern of patterns) {
    if (pattern.startsWith("!")) {
      if (matched && matchesGlob(file, pattern.slice(1))) matched = false;
    } else if (!matched && matchesGlob(file, pattern)) matched = true;
  }
  return matched;
};

export interface SourceTree {
  readonly root: string;
  readonly commit: string;
  readonly tree: "clean" | "modified";
  readonly files: ReadonlyArray<string>;
  readonly digest: (patterns: ReadonlyArray<string>) => Effect.Effect<
    {
      readonly input: Extract<ProductInput, { kind: "files" }>;
      readonly files: Readonly<Record<string, string>>;
    },
    InputsFailed
  >;
  readonly matching: (patterns: ReadonlyArray<string>) => ReadonlyArray<string>;
}

export const readSourceTree = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const git = (args: ReadonlyArray<string>) =>
      processes
        .string(ChildProcess.make("git", args, { cwd: root }))
        .pipe(
          Effect.mapError(
            (error) => new InputsFailed({ reason: `git ${args.join(" ")}: ${String(error)}` }),
          ),
        );
    const commit = (yield* git(["rev-parse", "HEAD"])).trim();
    const status = yield* git(["status", "--porcelain", "--untracked-files=normal"]);
    const listed = (yield* git(["ls-files", "-z", "-co", "--exclude-standard"]))
      .split("\0")
      .filter((file) => file !== "");
    const files: Array<string> = [];
    for (const file of [...new Set(listed)].toSorted())
      if (yield* fs.exists(path.join(root, file)).pipe(Effect.orElseSucceed(() => false)))
        files.push(file);
    const contentDigests = new Map<string, string>();
    const contentDigest = (file: string) =>
      Effect.gen(function* () {
        const known = contentDigests.get(file);
        if (known !== undefined) return known;
        const absolute = path.join(root, file);
        const link = yield* fs.readLink(absolute).pipe(Effect.option);
        const normalizer = normalizers.find((entry) => entry.path === file);
        const digest =
          link._tag === "Some"
            ? sha256(`link:${link.value}`)
            : normalizer === undefined
              ? sha256(yield* fs.readFile(absolute))
              : sha256(normalizer.normalize(yield* fs.readFileString(absolute)));
        contentDigests.set(file, digest);
        return digest;
      }).pipe(
        Effect.mapError((error) => new InputsFailed({ reason: `${file}: ${String(error)}` })),
      );
    const matching = (patterns: ReadonlyArray<string>) =>
      files.filter((file) => matchesPatterns(patterns, file));
    const digest = (patterns: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const chosen = matching(patterns);
        if (chosen.length === 0)
          return yield* new InputsFailed({
            reason: `No file matches ${patterns.join(", ")}; a product's inputs must exist.`,
          });
        const digests = yield* Effect.forEach(chosen, contentDigest, { concurrency: 64 });
        const files: Record<string, string> = {};
        chosen.forEach((file, index) => {
          files[file] = digests[index] ?? "";
        });
        return {
          input: {
            kind: "files" as const,
            patterns,
            files: chosen.length,
            digest: sha256(chosen.map((file) => `${file}\0${files[file]}\n`).join("")),
          },
          files,
        };
      });
    return {
      root,
      commit,
      tree: status.trim() === "" ? "clean" : "modified",
      files,
      digest,
      matching,
    } satisfies SourceTree;
  });
