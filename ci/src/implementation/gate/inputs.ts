import { createHash } from "node:crypto";
import { Effect, FileSystem, Path } from "effect";
import { gateReportVersion, type FineInputs, type StepDefinition } from "../../contracts/gate.ts";
import { git } from "../proof-git.ts";
import { readWorkspaceGraph, type WorkspaceGraph } from "./workspaces.ts";

export type Platform = {
  readonly os: string;
  readonly arch: string;
  readonly node: string;
  readonly bun: string;
  readonly cpus: number;
};

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export const rootInputs = [
  "package.json",
  "bun.lock",
  "bunfig.toml",
  "tsconfig.json",
  "patches",
  "vitest.config.ts",
  "scripts/test.ts",
  "ci/src/contracts/checks.ts",
  "ci/src/contracts/gate.ts",
  "ci/src/implementation/gate",
] as const;

export const workingTree = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dirty = (yield* git(root, ["status", "--porcelain", "--untracked-files=all"])).trim();
    if (dirty === "") return (yield* git(root, ["rev-parse", "HEAD^{tree}"])).trim();
    const index = path.resolve(
      root,
      (yield* git(root, ["rev-parse", "--git-path", "index"])).trim(),
    );
    const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "gate-index-" });
    const copy = path.join(scratch, "index");
    yield* fs.copyFile(index, copy);
    return yield* Effect.gen(function* () {
      yield* gitWithIndex(root, copy, ["add", "--all"]);
      return (yield* gitWithIndex(root, copy, ["write-tree"])).trim();
    });
  }).pipe(Effect.scoped);

const gitWithIndex = (root: string, index: string, args: ReadonlyArray<string>) =>
  git(root, args, { GIT_INDEX_FILE: index });

export const workspaceGraph = (root: string) => Effect.sync(() => readWorkspaceGraph(root));

export type { WorkspaceGraph } from "./workspaces.ts";

export const testRoots = (root: string) =>
  git(root, ["ls-files", "--", "*.test.ts"]).pipe(
    Effect.map((out) =>
      out
        .split("\n")
        .map((file) => /^(.*?)\/test\//u.exec(file)?.[1])
        .filter((directory): directory is string => directory !== undefined),
    ),
    Effect.map((directories) => [...new Set(directories)].sort()),
  );

export const finePaths = (
  inputs: FineInputs,
  graph: WorkspaceGraph,
  tests: ReadonlyArray<string>,
): ReadonlyArray<string> | undefined => {
  if (inputs.kind === "tree") return undefined;
  if (inputs.kind === "paths") return [...rootInputs, ...inputs.paths];
  const roots = inputs.roots.flatMap((rootDirectory) =>
    rootDirectory === "<test roots>" ? tests : [rootDirectory],
  );
  return [...rootInputs, ...inputs.paths, ...graph.closure(roots)];
};

export const subtreeListing = (root: string, tree: string, paths: ReadonlyArray<string>) =>
  git(root, ["ls-tree", "-r", "--full-tree", tree, "--", ...paths]);

export type StepKeys = { readonly key: string; readonly fineKey: string };

export const stepKeys = (input: {
  readonly root: string;
  readonly tree: string;
  readonly platform: Platform;
  readonly step: StepDefinition;
  readonly graph: WorkspaceGraph;
  readonly tests: ReadonlyArray<string>;
}) =>
  Effect.gen(function* () {
    const identity = JSON.stringify({
      schema: gateReportVersion,
      step: input.step.id,
      run: input.step.run,
      needs: input.step.needs,
      os: input.platform.os,
      arch: input.platform.arch,
      node: input.platform.node,
      bun: input.platform.bun,
    });
    const key = sha256(`${identity}\ntree ${input.tree}`);
    const paths = finePaths(input.step.fineInputs, input.graph, input.tests);
    const fineKey =
      paths === undefined
        ? key
        : sha256(`${identity}\nfine\n${yield* subtreeListing(input.root, input.tree, paths)}`);
    return { key, fineKey } satisfies StepKeys;
  });

export const admissionKey = (input: {
  readonly root: string;
  readonly tree: string;
  readonly platform: Platform;
  readonly files: ReadonlyArray<string>;
}) =>
  Effect.gen(function* () {
    const listing = yield* subtreeListing(input.root, input.tree, [
      ...input.files,
      "lab",
      "vitest.config.ts",
      "scripts/test.ts",
      "scripts/test-admission.ts",
      "bun.lock",
    ]);
    return sha256(
      JSON.stringify({
        schema: gateReportVersion,
        admission: true,
        os: input.platform.os,
        arch: input.platform.arch,
        node: input.platform.node,
      }) + `\n${listing}`,
    );
  });
