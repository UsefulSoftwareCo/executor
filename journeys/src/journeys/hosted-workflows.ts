import { onBoth } from "./hosted-pair.ts";

const prefix = "hosted-workflows";

export const invalidInput = onBoth({
  prefix,
  name: "bad-input",
  selfHostBuildsApps: true,
  feature: "automation.workflows",
  title: (product) => `Workflow input that is not JSON starts nothing on ${product}`,
  proves: ["automation.workflows/invalid-input"],
  checkpoints: [
    {
      id: "refused",
      behavior: "automation.workflows/invalid-input",
      caption: "Input that is not JSON says Enter valid JSON and no run appears",
    },
  ],
});

export const none = onBoth({
  prefix,
  name: "none",
  selfHostBuildsApps: true,
  feature: "automation.workflows",
  title: (product) => `An app whose version has no workflows says so on ${product}`,
  proves: ["automation.workflows/no-workflows"],
  checkpoints: [
    {
      id: "none",
      behavior: "automation.workflows/no-workflows",
      caption: "Workflows says this version has none",
    },
  ],
});

export const start = onBoth({
  prefix,
  name: "start",
  selfHostBuildsApps: true,
  feature: "automation.workflows",
  title: (product) => `Start a workflow on ${product} and read the finished run's result`,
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
});

export const terminate = onBoth({
  prefix,
  name: "terminate",
  selfHostBuildsApps: true,
  feature: "automation.workflows",
  title: (product) => `Terminate a running workflow on ${product}`,
  proves: ["automation.workflows/terminate"],
  checkpoints: [
    {
      id: "terminated",
      behavior: "automation.workflows/terminate",
      caption: "The run is terminated",
    },
  ],
});
