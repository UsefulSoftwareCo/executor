import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-stated-reason",
  kind: "invariant",
  tests: {
    "a-stated-reason-replaces-the-generic-text": {
      title:
        "a tool that failed with a reason its framework states says that reason to the agent and still warns when it may have changed data, and one without says only that it failed",
      invariant: "apps-host-says-the-stated-reason",
    },
  },
} as const satisfies TestFile;
