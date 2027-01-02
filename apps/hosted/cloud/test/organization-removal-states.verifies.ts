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
    "a-removal-that-cannot-start-stops-no-other": {
      title: "a removal whose run can't be started stays pending, and the others start",
      invariant: "a-removal-that-cannot-start-stays-pending",
    },
  },
} as const satisfies TestFile;
