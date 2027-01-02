import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-tool-call-log-turns",
  kind: "invariant",
  tests: {
    "one-organization-leaves-room-for-others": {
      title:
        "however many reads of the tool call log one organization starts, only a few run at once, all are answered, and another organization's read does not wait for them",
      invariant: "activity-reads-take-turns",
    },
    "a-turn-is-free-however-its-read-ends": {
      title:
        "a read that waits too long for its turn fails as busy, and a turn is free again after its read succeeds, fails or is cancelled",
      invariant: "activity-turns-are-given-back",
    },
  },
} as const satisfies TestFile;
