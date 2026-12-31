import type { Outputs } from "./results.ts";

export type Step = {
  readonly id: string;
  readonly directory: string;
  readonly entry: string;
  readonly outputs: Outputs;
  readonly derived: ReadonlyArray<string>;
};

export const appsBuild: Step = {
  id: "apps:build",
  directory: "packages/apps",
  entry: "packages/apps/scripts/build.ts",
  outputs: { kind: "directory", path: "packages/apps/dist" },
  derived: ["packages/apps/.apps-build-"],
};

const frameworkOutputs: ReadonlyArray<string> = [
  "executor-api-revision-apps.json",
  "executor-api-revision.json",
  "executor-authoring-apps.json",
  "executor-authoring.json",
].map((name) => `apps/hosted/cloud/.generated/${name}`);

export const frameworkBuild: Step = {
  id: "framework:build",
  directory: "apps/hosted/cloud",
  entry: "apps/hosted/cloud/scripts/build-framework.ts",
  outputs: {
    kind: "files",
    paths: frameworkOutputs,
  },
  derived: ["packages/apps/dist"],
};

export const steps: ReadonlyMap<string, Step> = new Map(
  [appsBuild, frameworkBuild].map((step) => [step.id, step]),
);
