import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-npm-upgrade",
  kind: "surface",
  surfaces: ["cli"],
  tests: {
    "the-server-answers-until-the-new-version-is-there": {
      title:
        "while executor upgrade downloads the new version and npm installs it, the background server keeps answering, and then the new version runs",
      verifies: ["install.upgrade/download-before-stop"],
    },
    "a-failed-download-changes-nothing": {
      title:
        "when the new version cannot be downloaded or is not the released one, the old version stays installed and its background server keeps running",
      verifies: ["install.upgrade/failed-download-changes-nothing"],
    },
    "the-running-and-the-replaced-version-stay": {
      title:
        "downloading a new version removes older ones, but neither the one that runs nor the one it replaces",
      verifies: ["install.upgrade/download-before-stop"],
    },
    "pnpm-is-recognised": {
      title:
        "executor upgrade updates a global install of pnpm 10 and of pnpm 11 with pnpm, and installs nothing but prints each command for a one-off run from pnpm's store or a copy inside a project",
      verifies: ["install.upgrade/installer-recognised"],
    },
  },
} as const satisfies TestFile;
