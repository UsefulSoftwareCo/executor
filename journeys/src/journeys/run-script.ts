import type { Journey } from "../contracts/journey.ts";

export const run = {
  id: "run-script.run",
  feature: "skills.run-script",
  surface: "mcp",
  title: "An agent runs a skill's script with an input, and it pauses for approval",
  instance: "local",
  proves: ["skills.run-script/runs-with-input", "skills.run-script/asks-for-approval"],
  checkpoints: [],
} as const satisfies Journey;

export const changed = {
  id: "run-script.changed",
  feature: "skills.run-script",
  surface: "mcp",
  title: "A script that changed since the agent read its skill does not run",
  instance: "local",
  proves: ["skills.run-script/changed-script"],
  checkpoints: [],
} as const satisfies Journey;
