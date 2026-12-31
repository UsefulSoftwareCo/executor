import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-production-deploy",
  kind: "invariant",
  tests: {
    "only-actions-or-a-fresh-local-build": {
      title:
        "production requires the Actions deploy job or a fresh local incident build before opening Cloudflare state",
      invariant: "production-deploy-source",
    },
  },
} as const satisfies TestFile;
