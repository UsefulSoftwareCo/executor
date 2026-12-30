import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-cloud-own-files",
  kind: "invariant",
  tests: {
    "vendored-files-come-from-lab": {
      title:
        "Cloud's start takes lab's vendored runtime archive from lab's own directory, whatever product checkout it is starting",
      invariant: "lab-vendored-files-come-from-lab",
    },
  },
} as const satisfies TestFile;
