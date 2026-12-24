import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-lean-retry",
  kind: "invariant",
  tests: {
    "memory-only-once": {
      title:
        "Cloud builds an app again, using less memory, only after the build ran out of memory, and at most once",
      invariant: "cloud-build-memory-retry-is-lean",
    },
    "lean-runs-alone": {
      title:
        "a lean build shares its compiler Worker with no other build, whichever starts first, while normal builds still run two at a time",
      invariant: "cloud-lean-build-runs-alone",
    },
  },
} as const satisfies TestFile;
