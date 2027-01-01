import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-ending-plans",
  kind: "invariant",
  tests: {
    "only-the-listed-plans-end": {
      title:
        "ending a deleted organization's plans ends exactly the paid plans it had, and never one bought once the organization has returned",
      invariant: "only-the-listed-plans-end",
    },
  },
} as const satisfies TestFile;
