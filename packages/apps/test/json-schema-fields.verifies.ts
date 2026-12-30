import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-json-schema-fields",
  kind: "invariant",
  tests: {
    "optional-and-defaulted": {
      title: "omission and explicit null have the same meaning in discovery and decoded app fields",
      invariant: "apps-json-schema-field-presence",
    },
    "nested-documents": {
      title: "nested imported constraints and local references describe the values the app accepts",
      invariant: "apps-json-schema-nested-documents",
    },
  },
} as const satisfies TestFile;
