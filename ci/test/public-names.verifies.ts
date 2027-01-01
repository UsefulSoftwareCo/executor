import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-public-names",
  kind: "invariant",
  tests: {
    "preview-moves-only-preview-names": {
      title:
        "publishing a preview moves only the preview's own names; npm's latest, the Docker tag latest, the Homebrew formula executor and GitHub's latest release stay where they are",
      invariant: "release-preview-moves-only-preview-names",
    },
    "stable-leaves-executor-1-its-names": {
      title:
        "publishing a stable release leaves the Docker tag latest and GitHub's latest release on Executor 1",
      invariant: "release-stable-leaves-executor-1-names",
    },
  },
} as const satisfies TestFile;
