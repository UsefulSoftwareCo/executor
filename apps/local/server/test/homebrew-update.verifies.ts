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
    "stable-is-not-taken-for-the-app": {
      title:
        "a stable Homebrew install is told a command that upgrades the formula, not the Executor 1 app of the same name",
      invariant: "homebrew-update-names-the-formula-not-the-app",
    },
  },
} as const satisfies TestFile;
