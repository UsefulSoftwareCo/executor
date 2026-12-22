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
    "draft-2020-plain-id-ignored": {
      title:
        "under draft 2019-09 or 2020-12 a plain id is not a schema identifier: sibling schemas with the same id compile, properties.id and data values naming id are preserved, and $id still identifies the schema",
      invariant: "apps-json-schema-2020-plain-id-ignored",
    },
  },
} as const satisfies TestFile;
