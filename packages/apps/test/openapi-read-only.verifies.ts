import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-openapi-read-only",
  kind: "invariant",
  tests: {
    "read-only-not-required": {
      title:
        "a request may leave out a required property that its description marks readOnly, however it is marked, and the tool's input says so",
      invariant: "openapi-request-omits-read-only",
    },
    "other-requirements-kept": {
      title:
        "a request still needs every other required property, one declared again without the mark, and a path parameter whose schema is readOnly; the output and what is stored keep every requirement",
      invariant: "openapi-other-requirements-kept",
    },
  },
} as const satisfies TestFile;
