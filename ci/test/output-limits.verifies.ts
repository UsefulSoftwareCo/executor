import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-output-limits",
  kind: "invariant",
  tests: {
    "outputs-within-limits-for-the-worst-report": {
      title:
        "the worst report a share of the declared suite can produce keeps every output the gate writes inside its limit, and the manifest inside its stated bound",
      invariant: "proof-outputs-within-limits",
    },
  },
} as const satisfies TestFile;
