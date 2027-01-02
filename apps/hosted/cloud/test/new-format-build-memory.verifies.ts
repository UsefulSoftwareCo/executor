import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-new-format-build-memory",
  kind: "invariant",
  tests: {
    "a-preview-over-memory-is-left-out": {
      title:
        "an apps 2 app whose preview takes more memory than Cloud's builder has goes live without the preview, and the deploy warns about it",
      invariant: "cloud-new-format-build-retries-without-preview",
    },
    "memory-only-once": {
      title:
        "Cloud builds an apps 2 app again only after the build ran out of memory and at most once, and when that fails too the answer says so, that no new version is live and what to change",
      invariant: "cloud-new-format-build-memory-retry-is-single",
    },
    "after-the-build-stays-unknown": {
      title:
        "when the app host runs out of memory after the build, nothing is built again and the answer still says that the new version may be live",
      invariant: "cloud-new-format-deploy-after-build-stays-unknown",
    },
    "own-hosts-build-once": {
      title:
        "a host that builds apps 2 apps beside the apps it runs sends each build once, whatever stops it",
      invariant: "apps-host-own-build-is-never-retried",
    },
  },
} as const satisfies TestFile;
