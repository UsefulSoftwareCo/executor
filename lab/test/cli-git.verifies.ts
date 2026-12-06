import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-cli-git",
  kind: "invariant",
  tests: {
    "git-uses-executor-credentials-only": {
      title:
        "a journey's git asks executor apps credential for the repository's path and sends what it answers, and refuses any other command, flag, transport or directory",
      invariant: "cli-git-uses-executor-credentials-only",
    },
    "git-prints-whole-commit-ids": {
      title:
        "a journey's git prints whole commit ids, so a commit whose short id is all digits is still masked in the transcript",
      invariant: "cli-git-prints-whole-commit-ids",
    },
  },
} as const satisfies TestFile;
