import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-openapi-empty-answer",
  kind: "invariant",
  tests: {
    "empty-json-is-null": {
      title:
        "a success with a JSON media type and an empty or blank body returns null, as a 204 does, while a body that is not JSON still fails the call",
      invariant: "openapi-empty-json-answer-is-null",
    },
  },
} as const satisfies TestFile;
