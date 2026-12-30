import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-remote-upload-check",
  kind: "check",
  tests: {
    "secret-like-name-refused": {
      title:
        "a tracked path with a secret-like name fails the step, named with the runner's own remedy",
      check: "remote-upload",
    },
    "pinned-path-passes": {
      title: "a secret-like path pinned with its exact blob passes, as the runner sends it",
      check: "remote-upload",
    },
    "stale-pin-refused": {
      title: "a pinned path whose blob no longer matches its pin fails the step and is named",
      check: "remote-upload",
    },
  },
} as const satisfies TestFile;
