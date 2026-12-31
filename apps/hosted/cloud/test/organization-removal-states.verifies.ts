import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-organization-removal-states",
  kind: "invariant",
  tests: {
    "waiting-records-are-left-alone": {
      title:
        "an organization reads as removed in every state of its removal record, and only a running removal is started",
      invariant: "organization-removal-leaves-waiting-records-alone",
    },
  },
} as const satisfies TestFile;
