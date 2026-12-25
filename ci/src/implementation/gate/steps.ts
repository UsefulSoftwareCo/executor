import { checkSteps } from "../../contracts/checks.ts";
import { Schema } from "effect";
import { appsNextTestPaths } from "../../contracts/gate-paths.ts";
import { StepId, type MachineGroup, type StepDefinition } from "../../contracts/gate.ts";

const id = Schema.decodeSync(StepId);

const appsBuild: StepDefinition = {
  id: id("apps-build"),
  title: "apps build",
  group: "tests",
  run: "bun run apps:build",
  reproduce: "bun run apps:build",
  needs: [],
  fineInputs: { kind: "workspaces", roots: ["packages/apps"], paths: [] },
};

const appsNextInstall: StepDefinition = {
  id: id("apps-next-install"),
  title: "apps 2 install",
  group: "checks",
  run: "bun install --cwd packages/apps-next --frozen-lockfile",
  reproduce: "bun install --cwd packages/apps-next --frozen-lockfile",
  needs: [],
  fineInputs: {
    kind: "paths",
    paths: ["packages/apps-next/package.json", "packages/apps-next/bun.lock"],
  },
};

const fineInputsOfCheck = (checkId: string): StepDefinition["fineInputs"] => {
  if (checkId === "surface-snapshots")
    return {
      kind: "workspaces",
      roots: ["ci", "apps/cli", "apps/local/desktop"],
      paths: ["surface"],
    };
  if (checkId === "feature-map")
    return { kind: "workspaces", roots: ["journeys"], paths: ["surface"] };
  return { kind: "tree" };
};

const checks: ReadonlyArray<StepDefinition> = checkSteps.map((check) => ({
  id: id(check.id),
  title: check.name,
  group: "checks",
  run: check.command,
  reproduce: check.command,
  needs: [
    ...(check.needsAppsBuild ? [appsBuild.id] : []),
    ...(check.needsAppsNextInstall === true ? [appsNextInstall.id] : []),
  ],
  ...(check.suiteResults === undefined ? {} : { suiteResults: check.suiteResults }),
  fineInputs: fineInputsOfCheck(check.id),
}));

export const testStepId = id("test");

const test: StepDefinition = {
  id: testStepId,
  title: "tests",
  group: "tests",
  run: "node scripts/test.ts",
  reproduce: "bun run test",
  needs: [appsBuild.id],
  suiteResults: "lab",
  fineInputs: { kind: "workspaces", roots: ["<test roots>"], paths: [] },
};

export const hostedStepId = id("hosted-tests");

const hosted: StepDefinition = {
  id: hostedStepId,
  title: "hosted tests",
  group: "hosted",
  run: "bun run test:hosted",
  reproduce: "bun run test:hosted",
  needs: [],
  suiteResults: "lab",
  fineInputs: { kind: "tree" },
};

const appsNextTests: StepDefinition = {
  id: id("apps-next-tests"),
  title: "apps 2 tests",
  group: "apps-next",
  run: "cd packages/apps-next && bunx vitest run",
  reproduce: "cd packages/apps-next && bunx vitest run",
  needs: [appsNextInstall.id],
  fineInputs: { kind: "paths", paths: [...appsNextTestPaths] },
};

export const gateSteps: ReadonlyArray<StepDefinition> = [
  appsBuild,
  appsNextInstall,
  ...checks,
  test,
  hosted,
  appsNextTests,
];

export const stepsOfGroup = (group: MachineGroup | undefined) => {
  if (group === undefined) return gateSteps;
  const chosen = new Set<StepId>();
  const add = (step: StepDefinition) => {
    if (chosen.has(step.id)) return;
    chosen.add(step.id);
    for (const need of step.needs) {
      const found = gateSteps.find((candidate) => candidate.id === need);
      if (found !== undefined) add(found);
    }
  };
  for (const step of gateSteps) if (step.group === group) add(step);
  return gateSteps.filter((step) => chosen.has(step.id));
};
