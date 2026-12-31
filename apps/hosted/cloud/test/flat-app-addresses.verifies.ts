import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-flat-app-addresses",
  kind: "invariant",
  tests: {
    "chosen-by-organization": {
      title:
        "with flat addresses on, only new and renamed organizations get them, and every other organization keeps its DNS record, even one not written down yet",
      invariant: "cloud-flat-addresses-keep-working-ones",
    },
  },
} as const satisfies TestFile;
