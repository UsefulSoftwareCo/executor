import { matchesGlob } from "node:path";
import { authorTestExclude } from "@executor-js/lab/run";
import {
  allFeatures,
  behaviorSurfaces,
  type EntrypointScope,
  type FeatureMap,
} from "@executor-js/journeys";
import {
  breakFailures,
  testFileIdPattern,
  testId,
  testKeyPattern,
  knownDefectPattern,
  type BreakNote,
  type KnownDefects,
  type Invariant,
  type PolicyProblem,
  type TestFile,
  type TestSurface,
  type UnprovenCheck,
} from "../contracts/test.ts";
import type { Endpoint } from "./endpoints.ts";

export const scopesBySurface: Readonly<Record<TestSurface, ReadonlyArray<EntrypointScope>>> = {
  "local-api": ["http local"],
  "cloud-api": ["http cloud"],
  "self-host-api": ["http self-host"],
  mcp: ["mcp"],
  cli: ["cli"],
};

export const productRoots = ["apps/", "packages/"] as const;
export const invariantRoots = [
  ...productRoots,
  "lab/src/",
  "ci/src/",
  "journeys/src/implementation/",
] as const;
export const checkRoots = [""] as const;

export type DeclaredFile = {
  readonly path: string;
  readonly declarations: string;
  readonly file: TestFile;
};

export type BreakFiles = {
  readonly patch: string | undefined;
  readonly note: unknown;
  readonly touched: ReadonlyArray<string>;
  readonly applies: boolean;
};

export type DeclaredTest = {
  readonly id: string;
  readonly path: string;
  readonly title: string;
  readonly file: TestFile;
  readonly verifies: ReadonlyArray<string>;
  readonly invariant: string | undefined;
  readonly check: string | undefined;
  readonly knownDefects: KnownDefects;
};

export const isTestPath = (path: string) =>
  /(?:^|\/)test\/(?:.+\/)?[^/]+\.test\.ts$/u.test(path) &&
  !path.includes("node_modules/") &&
  !authorTestExclude.some((pattern) => matchesGlob(path, pattern)) &&
  (path.startsWith("lab/test/") || /^(?:apps|packages|ci|journeys)\//u.test(path));

export const declarationsPath = (testPath: string) =>
  testPath.replace(/\.test\.ts$/u, ".verifies.ts");
export const testPathOf = (declarations: string) =>
  declarations.replace(/\.verifies\.ts$/u, ".test.ts");
export const breakBase = (testPath: string, id: string) =>
  `${testPath.slice(0, testPath.lastIndexOf("/"))}/breaks/${id}`;

export const declaredTests = (files: ReadonlyArray<DeclaredFile>): ReadonlyArray<DeclaredTest> =>
  files.flatMap((declared) =>
    Object.entries(declared.file.tests).map(([key, test]) => ({
      id: testId(declared.file.id, key),
      path: declared.path,
      title: test.title,
      file: declared.file,
      verifies: "verifies" in test ? test.verifies : [],
      invariant: "invariant" in test ? test.invariant : undefined,
      check: "check" in test ? test.check : undefined,
      knownDefects: test.knownDefects ?? {},
    })),
  );

const isBreakNote = (value: unknown): value is BreakNote =>
  typeof value === "object" &&
  value !== null &&
  breakFailures.some((failure) => (value as { fails?: unknown }).fails === failure) &&
  typeof (value as { why?: unknown }).why === "string" &&
  (value as { why: string }).why.trim().length > 0;

export const checkTests = (input: {
  readonly paths: ReadonlyArray<string>;
  readonly declared: ReadonlyArray<DeclaredFile>;
  readonly map: FeatureMap;
  readonly endpoints: ReadonlyArray<Endpoint>;
  readonly invariants: Readonly<Record<string, Invariant>>;
  readonly checks: ReadonlyArray<string>;
  readonly unproven: Readonly<Record<string, UnprovenCheck>>;
  readonly breaks: (base: string) => BreakFiles;
}): ReadonlyArray<PolicyProblem> => {
  const problems: Array<PolicyProblem> = [];
  const problem = (where: string, message: string) => problems.push({ where, message });
  const paths = new Set(input.paths);
  const declaredPaths = new Set(input.declared.map((declared) => declared.path));
  for (const path of input.paths) {
    if (isTestPath(path) && !paths.has(declarationsPath(path)))
      problem(
        path,
        `has no ${declarationsPath(path).split("/").at(-1)}; declare what each test verifies there`,
      );
    if (path.endsWith(".verifies.ts") && !paths.has(testPathOf(path)))
      problem(path, `declares tests for ${testPathOf(path)}, which does not exist`);
    if (path.endsWith(".verifies.ts") && !declaredPaths.has(path))
      problem(path, "was not loaded; it must export its TestFile as default");
  }
  const behaviors = new Map<string, ReadonlyArray<string>>(
    allFeatures(input.map).flatMap((feature) =>
      feature.behaviors.map(
        (behavior) =>
          [`${feature.id}/${behavior.id}`, behaviorSurfaces(feature, behavior)] as const,
      ),
    ),
  );
  const endpoints = new Map(input.endpoints.map((endpoint) => [endpoint.id, endpoint]));
  const fileIds = new Map<string, string>();
  for (const declared of input.declared) {
    const { file, path } = declared;
    if (!testFileIdPattern.test(file.id)) problem(path, `file id ${file.id} is malformed`);
    const other = fileIds.get(file.id);
    if (other !== undefined) problem(path, `file id ${file.id} is also used by ${other}`);
    fileIds.set(file.id, path);
    const keys = Object.keys(file.tests);
    if (keys.length === 0) problem(path, "declares no tests");
    for (const key of keys)
      if (!testKeyPattern.test(key)) problem(path, `test key ${key} is malformed`);
  }
  const used = new Map<string, Array<string>>();
  const proven = new Map<string, Array<string>>();
  const knownChecks = new Set(input.checks);
  const tests = declaredTests(input.declared);
  for (const test of tests) {
    const where = `${test.path} ${test.id}`;
    if (test.file.kind === "surface") {
      const surfaces = test.file.surfaces;
      const scopes = new Set(surfaces.flatMap((surface) => scopesBySurface[surface]));
      if (test.verifies.length === 0)
        problem(where, "verifies nothing; name a behavior or an endpoint");
      for (const verified of test.verifies) {
        const endpoint = endpoints.get(verified);
        const on = behaviors.get(verified);
        if (endpoint !== undefined) {
          if (!scopes.has(endpoint.scope))
            problem(
              where,
              `names ${verified}, which is not on its surfaces ${surfaces.join(", ")}`,
            );
        } else if (on !== undefined) {
          if (!surfaces.some((surface) => on.includes(surface)))
            problem(
              where,
              `names behavior ${verified}, which the feature map places on ${on.join(", ") || "no surface"}, not on ${surfaces.join(", ")}`,
            );
        } else
          problem(
            where,
            `names ${verified}, which is neither a behavior of the feature map nor an endpoint in surface/entrypoints.txt; the test goes when what it verifies goes`,
          );
      }
    } else if (test.file.kind === "check") {
      const check = test.check ?? "";
      if (!knownChecks.has(check))
        problem(
          where,
          `names check ${check}, which is neither a step of bun run check nor a custom lint rule; the test goes when its check goes`,
        );
      else proven.set(check, [...(proven.get(check) ?? []), test.id]);
    } else {
      const invariant = test.invariant === undefined ? undefined : input.invariants[test.invariant];
      if (invariant === undefined)
        problem(
          where,
          `names invariant ${String(test.invariant)}, which policy/src/invariants.ts does not list`,
        );
      else {
        if (invariant.file !== test.path.replace(/\.verifies\.ts$/u, ".test.ts"))
          problem(
            where,
            `states invariant ${test.invariant}, which is listed for ${invariant.file}`,
          );
        used.set(test.invariant ?? "", [...(used.get(test.invariant ?? "") ?? []), test.id]);
      }
    }
    for (const [defect, entry] of Object.entries(test.knownDefects)) {
      if (!knownDefectPattern.test(defect))
        problem(where, `known defect id ${defect} is malformed; use plain lowercase words`);
      if (entry.defect.trim().length === 0)
        problem(where, `known defect ${defect} must say in a sentence what is wrong`);
      if (entry.smallest.trim().length === 0)
        problem(where, `known defect ${defect} must give its smallest case`);
    }
    const base = breakBase(testPathOf(test.path), test.id);
    const found = input.breaks(base);
    if (found.patch === undefined)
      problem(
        where,
        `has no break; write ${base}.patch, a change to product code under which it fails`,
      );
    else {
      if (!found.applies)
        problem(
          where,
          `${base}.patch no longer applies to this checkout; update it against the code`,
        );
      if (found.touched.length === 0) problem(where, `${base}.patch changes no file`);
      const roots: ReadonlyArray<string> =
        test.file.kind === "surface"
          ? productRoots
          : test.file.kind === "check"
            ? checkRoots
            : invariantRoots;
      for (const touched of found.touched)
        if (!roots.some((root) => touched.startsWith(root)) || /(?:^|\/)test\//u.test(touched))
          problem(
            where,
            `${base}.patch changes ${touched}; a break for this test changes ${test.file.kind === "check" ? "the check" : `code under ${roots.join(", ")}`}, never a test`,
          );
    }
    if (!isBreakNote(found.note))
      problem(
        where,
        `${base}.json must be { "fails": ${breakFailures.map((failure) => `"${failure}"`).join(" | ")}, "why": "<one sentence>" }`,
      );
  }
  for (const [id, invariant] of Object.entries(input.invariants)) {
    const by = used.get(id) ?? [];
    if (by.length !== 1)
      problem(
        "policy/src/invariants.ts",
        `invariant ${id} must be stated by exactly one test in ${invariant.file}; found ${by.length === 0 ? "none" : by.join(", ")}`,
      );
  }
  for (const check of input.checks) {
    const by = proven.get(check) ?? [];
    const unproven = input.unproven[check];
    if (by.length === 0 && unproven === undefined)
      problem(
        "policy/src/checks.ts",
        `check ${check} is not shown failing: write a check test that runs it on a small violating input and asserts it names the violation, with a break that disables it`,
      );
    if (by.length > 0 && unproven !== undefined)
      problem(
        "policy/src/checks.ts",
        `check ${check} is listed as unproven but ${by.join(", ")} shows it failing; remove it from the list`,
      );
  }
  for (const listed of Object.keys(input.unproven))
    if (!knownChecks.has(listed))
      problem("policy/src/checks.ts", `lists ${listed}, which is not a check; remove it`);
  const testIds = new Set(tests.map((test) => test.id));
  for (const path of input.paths) {
    const match = /^(.*\/test\/(?:.+\/)?)breaks\/([^/]+)\.(patch|json)$/u.exec(path);
    if (match !== null && !testIds.has(match[2] ?? ""))
      problem(path, `is a break for ${match[2]}, which no test declares; delete it`);
  }
  return problems.toSorted((left, right) =>
    left.where === right.where
      ? left.message < right.message
        ? -1
        : 1
      : left.where < right.where
        ? -1
        : 1,
  );
};
