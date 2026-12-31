import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ui-desktop-download",
  kind: "invariant",
  tests: {
    "stable-before-previews": {
      title:
        "The desktop download offers the newest stable release, and a beta only before there is one",
      invariant: "desktop-download-offers-stable",
    },
  },
} as const satisfies TestFile;
