import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-homebrew-update",
  kind: "invariant",
  tests: {
    "names-the-installed-formula": {
      title:
        "a Homebrew install is told to upgrade the formula it came from, also when the newer release is a stable one",
      invariant: "homebrew-update-names-the-installed-formula",
    },
  },
} as const satisfies TestFile;
