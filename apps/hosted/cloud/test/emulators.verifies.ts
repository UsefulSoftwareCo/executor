import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-stand-ins",
  kind: "invariant",
  tests: {
    "never-on-production": {
      title: "Cloud uses stand-ins only on a loopback origin or a test-e2e- stage",
      invariant: "cloud-stand-ins-never-on-production",
    },
  },
} as const satisfies TestFile;
