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
    "plain-id-names-a-schema-only-in-draft-4": {
      title:
        "schemas that repeat a plain id load and keep their constraints in every draft after 4, while draft 4 id and later $id still name a schema",
      invariant: "apps-json-schema-plain-id",
    },
    "plain-id-kept-when-referenced": {
      title:
        "a schema of any draft, or none, that refers to another by its plain id loads and keeps its constraints, also as a remote MCP tool's input and output",
      invariant: "apps-json-schema-plain-id-reference",
    },
  },
} as const satisfies TestFile;
