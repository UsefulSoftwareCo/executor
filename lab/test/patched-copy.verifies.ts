import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-patched-copy",
  kind: "invariant",
  tests: {
    "installs-with-no-network": {
      title:
        "a patched copy installs without running dependencies' install scripts, carries what they downloaded in the checkout, and leaves embedded Postgres able to start",
      invariant: "patched-copy-installs-with-no-network",
    },
  },
} as const satisfies TestFile;
