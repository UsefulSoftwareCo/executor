import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-json-schema-draft",
  kind: "invariant",
  tests: {
    "declared-draft-rules-apply-to-every-spelling": {
      title:
        "an imported JSON Schema is validated under the draft its $schema names, whether that URI is written over http or https and with or without the trailing #",
      invariant: "apps-json-schema-declared-draft",
    },
  },
} as const satisfies TestFile;
