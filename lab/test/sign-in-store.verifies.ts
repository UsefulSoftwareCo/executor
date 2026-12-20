import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sign-in-store",
  kind: "invariant",
  tests: {
    "run-owns-keyring": {
      title:
        "on Linux a journey run starts under a session keyring of its own, or refuses and names what is missing",
      invariant: "journey-run-owns-sign-in-store",
    },
  },
} as const satisfies TestFile;
