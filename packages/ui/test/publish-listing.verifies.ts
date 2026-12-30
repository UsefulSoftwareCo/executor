import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ui-publish-listing",
  kind: "invariant",
  tests: {
    "prompt-names-what-the-listing-lacks": {
      title:
        "the publish dialog's agent prompt names the app, its Apps version and each missing part of its listing with that version's fix, and points at the app-publishing skill",
      invariant: "publish-listing-prompt-names-missing-parts",
    },
    "complete-listing-asks-for-review": {
      title:
        "when nothing is missing, the agent prompt lists what the listing has and asks for a review instead of naming fixes",
      invariant: "publish-listing-prompt-reviews-a-complete-listing",
    },
  },
} as const satisfies TestFile;
