import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-events-refusal",
  kind: "invariant",
  tests: {
    "oversized-events-request-refused-unread": {
      title:
        "an app's own address answers an events request past its body limit with 413 and the refusal, without reading the body whole",
      invariant: "app-address-events-refusal-body-read-is-bounded",
    },
  },
} as const satisfies TestFile;
