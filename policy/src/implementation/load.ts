import { blocked, featureMap, journeys } from "@executor-js/journeys";
import { patchApplies, patchedFiles, runCommand } from "@executor-js/lab/patched-copy";
import { Effect, FileSystem, Path } from "effect";
import type { TestFile } from "../contracts/test.ts";
import { unprovenChecks } from "../checks.ts";
import { invariants } from "../invariants.ts";
import { checkTests, declaredTests, type BreakFiles, type DeclaredFile } from "./check.ts";
import { loadChecks, renderCheckIds } from "./checks.ts";
import { renderTestCounts, renderTestCoverage, type TestCoverage } from "./coverage.ts";
import { parseEntrypoints, renderEndpointIds } from "./endpoints.ts";

export const loadPolicy = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const listed = yield* runCommand("git", ["ls-files", "-co", "--exclude-standard", "-z"], {
      cwd: root,
    });
    const paths: Array<string> = [];
    for (const file of listed.output.split("\0"))
      if (file !== "" && (yield* fs.exists(path.join(root, file)))) paths.push(file);
    const declared: Array<DeclaredFile> = [];
    for (const file of paths.filter((candidate) => candidate.endsWith(".verifies.ts"))) {
      const loaded = yield* Effect.promise(
        () => import(path.join(root, file)) as Promise<{ readonly default?: TestFile }>,
      );
      if (loaded.default !== undefined)
        declared.push({ path: file, declarations: file, file: loaded.default });
    }
    const endpoints = parseEntrypoints(
      yield* fs.readFileString(path.join(root, "surface/entrypoints.txt")),
    );
    const pathSet = new Set(paths);
    const breakFiles = new Map<string, BreakFiles>();
    for (const test of declaredTests(declared)) {
      const base = `${test.path.slice(0, test.path.lastIndexOf("/"))}/breaks/${test.id}`;
      const patchPath = `${base}.patch`;
      const notePath = `${base}.json`;
      const patch = pathSet.has(patchPath)
        ? yield* fs.readFileString(path.join(root, patchPath))
        : undefined;
      const note = pathSet.has(notePath)
        ? yield* fs.readFileString(path.join(root, notePath)).pipe(
            Effect.map((text): unknown => {
              try {
                return JSON.parse(text);
              } catch {
                return undefined;
              }
            }),
          )
        : undefined;
      breakFiles.set(base, {
        patch,
        note,
        touched: patch === undefined ? [] : patchedFiles(patch),
        applies:
          patch === undefined ? false : yield* patchApplies(root, path.join(root, patchPath)),
      });
    }
    const checks = yield* loadChecks(root);
    const problems = checkTests({
      paths,
      declared,
      map: featureMap,
      endpoints,
      invariants,
      checks: checks.ids,
      unproven: unprovenChecks,
      breaks: (base) =>
        breakFiles.get(base) ?? { patch: undefined, note: undefined, touched: [], applies: false },
    });
    const tests = declaredTests(declared);
    const coverage: TestCoverage = {
      map: featureMap,
      journeys,
      tests,
      endpoints,
      invariants,
      checks: checks.ids,
      unproven: unprovenChecks,
    };
    const outputs = [
      { file: "policy/src/generated/checks.ts", content: renderCheckIds(checks.ids) },
      { file: "policy/src/generated/endpoints.ts", content: renderEndpointIds(endpoints) },
      { file: "policy/coverage.md", content: renderTestCoverage(coverage) },
    ];
    return {
      problems: [...checks.problems, ...problems],
      outputs,
      counts: renderTestCounts(coverage),
      tests,
      declared,
      blocked,
    };
  });
