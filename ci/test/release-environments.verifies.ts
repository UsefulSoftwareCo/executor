import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-release-environments",
  kind: "check",
  tests: {
    "publish-without-split-check": {
      title: "a job in the publish environment with no split check before it in its run is named",
      check: "release-environments",
    },
    "signing-through-an-unguarded-call": {
      title:
        "a reusable workflow's job given the signing environment by a caller that ran no split check is named",
      check: "release-environments",
    },
    "docker-before-its-own-store": {
      title:
        "a release job that runs docker before the docker-store step is named, so it cannot run on the shared store",
      check: "release-environments",
    },
    "docker-through-an-action": {
      title:
        "a release job that reaches Docker through a local action before the docker-store step is named",
      check: "release-environments",
    },
  },
} as const satisfies TestFile;
