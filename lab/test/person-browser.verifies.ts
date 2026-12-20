import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "person-browser",
  kind: "invariant",
  tests: {
    "presents-as-a-person": {
      title:
        "the journeys' browser presents the user agent of a person's Chrome of the same version, with nothing else changed",
      invariant: "journey-browser-presents-as-a-person",
    },
  },
} as const satisfies TestFile;
