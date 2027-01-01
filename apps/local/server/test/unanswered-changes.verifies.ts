import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-unanswered-changes",
  kind: "surface",
  surfaces: ["cli"],
  tests: {
    "an-unanswered-change-is-checked-first": {
      title:
        "executor apps deploy, copy and install, when the host answers with a server error or not at all, say to check what the command did instead of to retry",
      verifies: [
        "apps.deploy/unanswered-command-checked-first",
        "cli executor apps deploy",
        "cli executor apps copy",
        "cli executor apps install",
      ],
    },
    "an-unserved-change-is-checked-first": {
      title:
        "executor apps deploy, copy and install, when the host does not serve the request, say to check what the command did before running it again",
      verifies: ["apps.deploy/unanswered-command-checked-first"],
    },
    "a-too-large-change-is-checked-first": {
      title:
        "executor apps deploy, copy and install, when the host refuses a request as too large, do not say that nothing was saved, and say to check first",
      verifies: ["apps.deploy/unanswered-command-checked-first"],
    },
    "deploy-help-promises-no-unchanged-version": {
      title:
        "executor apps deploy --help says to check the app after a failed deploy, and does not promise that the active version is unchanged",
      verifies: ["cli executor apps deploy"],
    },
    "an-own-page-build-is-checked-first": {
      title:
        "executor apps deploy --files, when the host cannot be reached after the page was built on this computer, says that the build may have run and does not say to retry",
      verifies: ["apps.deploy/unanswered-command-checked-first"],
    },
  },
} as const satisfies TestFile;
