import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-build-cache-lookups",
  kind: "invariant",
  tests: {
    "a-silent-cache-leaves-time-for-storage": {
      title:
        "an app's build is read from storage when the data center's cache never answers, well inside the load's time limit, and is not written back to that cache",
      invariant: "cloud-build-reads-storage-past-a-silent-cache",
    },
    "a-silent-cache-never-holds-a-deploy": {
      title: "a deploy goes on without the data center's cache when that never answers",
      invariant: "cloud-deploy-goes-on-past-a-silent-cache",
    },
  },
} as const satisfies TestFile;
