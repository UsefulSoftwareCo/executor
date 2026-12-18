import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-homebrew-signing",
  kind: "invariant",
  tests: {
    "preserve-signed-libraries": {
      title:
        "the macOS formula keeps signed libraries out of keg relocation and tests the installed Keychain module against the CLI signing team",
      invariant: "release-homebrew-preserves-signed-libraries",
    },
  },
} as const satisfies TestFile;
