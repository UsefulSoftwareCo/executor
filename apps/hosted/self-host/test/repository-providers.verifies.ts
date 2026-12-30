import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-repository-providers",
  kind: "invariant",
  tests: {
    "preserves-refs": {
      title:
        "self-host switches source authority only after copying every branch and tag across repository providers",
      invariant: "self-host-repository-provider-transfers",
    },
  },
} as const satisfies TestFile;
