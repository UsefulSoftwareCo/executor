import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-declared-fields",
  kind: "invariant",
  tests: {
    "undeclared-names": {
      title:
        "fields that declare a pattern keep the same names and types as without it, and fields whose names follow a rule of their own are not read",
      invariant: "declared-fields-keep-their-names",
    },
    "counted-steps": {
      title:
        "fields that refer to a named definition, also within itself, are read as declared, and a declaration or a check larger than its limit ends with an error that says so",
      invariant: "declared-fields-check-has-a-limit",
    },
  },
} as const satisfies TestFile;
