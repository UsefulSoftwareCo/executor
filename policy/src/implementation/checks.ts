import { Effect, FileSystem, Path } from "effect";
import { checkSteps } from "../../../ci/src/contracts/checks.ts";
import type { PolicyProblem } from "../contracts/test.ts";

export const lintPlugins = ["scripts/oxlint-plugin.ts", "scripts/oxlint-test-policy.ts"] as const;
export const lintConfig = ".oxlintrc.jsonc";

type LoadedPlugin = {
  readonly default: { readonly meta?: { readonly name?: string }; readonly rules: object };
};

const enabledRule = /"([a-z-]+\/[a-z-]+)":\s*(?:"(?:error|warn)"|\[\s*"(?:error|warn)")/gu;

export const loadChecks = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const rules: Array<string> = [];
    for (const plugin of lintPlugins) {
      const loaded = yield* Effect.promise(
        () => import(path.join(root, plugin)) as Promise<LoadedPlugin>,
      );
      const name = loaded.default.meta?.name ?? "";
      for (const rule of Object.keys(loaded.default.rules)) rules.push(`${name}/${rule}`);
    }
    const config = yield* fs.readFileString(path.join(root, lintConfig));
    const enabled = new Set([...config.matchAll(enabledRule)].map((match) => match[1] ?? ""));
    const problems: Array<PolicyProblem> = rules
      .filter((rule) => !enabled.has(rule))
      .map((rule) => ({
        where: lintConfig,
        message: `lint rule ${rule} is defined but enabled for no file; enable it or delete it`,
      }));
    const ids = [...checkSteps.map((step) => step.id), ...rules].toSorted((left, right) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    return { ids, problems };
  });

export const renderCheckIds = (ids: ReadonlyArray<string>): string =>
  [
    "export const checkIds = [",
    ...ids.map((id) => `  ${JSON.stringify(id)},`),
    "] as const;",
    "",
    "export type CheckId = (typeof checkIds)[number];",
    "",
  ].join("\n");
