import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-stored-source",
  kind: "invariant",
  tests: {
    "large-files-read-exactly": {
      title:
        "a stored source with a binary file of 4, 5, 8 or 14 MiB is read back with the same bytes on Node and on Bun",
      invariant: "sdk-stored-source-reads-every-size",
    },
    "only-saved-apps-get-repositories": {
      title:
        "recovery sets a pending app's repository to its own code id after saving its source and leaves the app whose Git commit failed pending",
      invariant: "sdk-repository-recovery-records-saved-apps",
    },
    "one-unreadable-app-stops-no-other": {
      title:
        "apps whose stored source is missing, damaged or crashes its reader do not keep the recovery job from saving the others, every crash is reported, and an interrupt ends the job",
      invariant: "sdk-repository-recovery-goes-on",
    },
  },
} as const satisfies TestFile;
