import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-woken-organization-removal",
  kind: "invariant",
  tests: {
    "a-finished-removal-wakes-on-a-newer-version": {
      title:
        "the run of a removal that is already done reaches its second billing check whichever version it began on, while one that isn't done or can't be read still has to list its apps first",
      invariant: "finished-removal-outlives-an-update",
    },
  },
} as const satisfies TestFile;
