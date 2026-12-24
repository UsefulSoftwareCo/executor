import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-lean-build",
  kind: "invariant",
  tests: {
    "same-app-less-memory": {
      title:
        "a lean build of a large app gives exactly the code a normal build gives, with no source map, in at least a tenth less compiler memory",
      invariant: "sdk-lean-build-uses-less-memory",
    },
  },
} as const satisfies TestFile;
