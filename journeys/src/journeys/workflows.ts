import type { Journey } from "../contracts/journey.ts";

export const invalidInput = {
  id: "workflows.invalid-input",
  feature: "automation.workflows",
  surface: "local-web",
  title: "Workflow input that is not JSON starts nothing",
  instance: "local",
  proves: ["automation.workflows/invalid-input"],
  checkpoints: [
    {
      id: "refused",
      behavior: "automation.workflows/invalid-input",
      caption: "Input that is not JSON says Enter valid JSON and no run appears",
    },
  ],
} as const satisfies Journey;

export const none = {
  id: "workflows.none",
  feature: "automation.workflows",
  surface: "local-web",
  title: "An app whose version has no workflows says so",
  instance: "local",
  proves: ["automation.workflows/no-workflows"],
  checkpoints: [
    {
      id: "none",
      behavior: "automation.workflows/no-workflows",
      caption: "Workflows says this version has none",
    },
  ],
} as const satisfies Journey;

export const start = {
  id: "workflows.start",
  feature: "automation.workflows",
  surface: "local-web",
  title: "Start a workflow and read the finished run's result",
  instance: "local",
  proves: ["automation.workflows/start", "automation.workflows/run-details"],
  checkpoints: [
    {
      id: "started",
      behavior: "automation.workflows/start",
      caption: "Starting the workflow says so and lists the run",
    },
    {
      id: "details",
      behavior: "automation.workflows/run-details",
      caption: "The finished run shows its status and result",
    },
  ],
} as const satisfies Journey;

export const terminate = {
  id: "workflows.terminate",
  feature: "automation.workflows",
  surface: "local-web",
  title: "Terminate a running workflow",
  instance: "local",
  proves: ["automation.workflows/terminate"],
  checkpoints: [
    {
      id: "terminated",
      behavior: "automation.workflows/terminate",
      caption: "The run is terminated",
    },
  ],
} as const satisfies Journey;
