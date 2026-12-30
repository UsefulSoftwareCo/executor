import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-app-git-environment",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "git-ignores-host-git-variables": {
      title:
        "Local clones and pushes an app's repository with no Git configuration from the host's GIT_* variables, so a pack hook they name never runs",
      verifies: [
        "http local GET /api/apps/:app/git",
        "http local GET /git/:owner/:repo/info/refs",
        "http local POST /git/:owner/:repo/git-upload-pack",
        "http local POST /git/:owner/:repo/git-receive-pack",
      ],
    },
  },
} as const satisfies TestFile;
