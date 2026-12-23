import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "telemetry-isolate-app-records",
  kind: "invariant",
  tests: {
    "apps-share-one-export": {
      title:
        "the spans every app call hands an isolate leave in one export, tried again when the collector is busy",
      invariant: "cloud-telemetry-app-records-share-one-export",
    },
    "lost-export-recorded": {
      title: "an export the collector keeps refusing is recorded, with its size, in the next one",
      invariant: "cloud-telemetry-lost-export-recorded",
    },
  },
} as const satisfies TestFile;
