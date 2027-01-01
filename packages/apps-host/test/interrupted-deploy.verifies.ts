import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-interrupted-deploy",
  kind: "invariant",
  tests: {
    "a-live-version-keeps-its-source": {
      title:
        "a deploy whose caller leaves once its version is live still keeps that version with its files, so Versions, Source and Skills can show it",
      invariant: "apps-host-live-version-keeps-its-source",
    },
  },
} as const satisfies TestFile;
