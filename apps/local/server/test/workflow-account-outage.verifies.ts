import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-workflow-account-outage",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "a-step-retries-its-accounts": {
      title:
        "while a service's sign-in is down, a workflow step is tried again as its own retries say and does its work once, a step without retries ends the run at once, and no finished step runs again",
      verifies: ["automation.workflows/sign-in-outage"],
    },
  },
} as const satisfies TestFile;
