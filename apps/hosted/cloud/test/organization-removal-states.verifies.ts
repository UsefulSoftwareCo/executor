import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-organization-removal-states",
  kind: "invariant",
  tests: {
    "waiting-records-are-left-alone": {
      title:
        "an organization reads as removed in every state of its removal record, only a running or erasing one is started to be erased, and a held one only to end its billing",
      invariant: "organization-removal-leaves-waiting-records-alone",
    },
  },
} as const satisfies TestFile;
