import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-run-image",
  kind: "invariant",
  tests: {
    "each-run-names-its-own-image": {
      title:
        "runs that start at the same moment or later each get an image name of their own, which a later clean-up recognizes",
      invariant: "hosted-run-image-is-its-own",
    },
    "only-images-of-killed-runs-are-removed": {
      title:
        "cleaning up removes an image only when its name and its mark are a run's, the run started more than a day ago and no container uses it",
      invariant: "hosted-run-images-outlive-only-killed-runs",
    },
  },
} as const satisfies TestFile;
