import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-document-text",
  kind: "invariant",
  tests: {
    "json-text-ascii-and-same-value": {
      title:
        "a JSON document with few non-ASCII characters is collected as ASCII text that parses to the same value, and any other document unchanged, however its bytes are split",
      invariant: "openapi-json-text-ascii-and-same-value",
    },
    "invalid-json-stays-invalid": {
      title: "a non-ASCII character after an escaping backslash is rejected rather than escaped",
      invariant: "openapi-json-text-invalid-stays-invalid",
    },
  },
} as const satisfies TestFile;
