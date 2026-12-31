import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-app-domain-records",
  kind: "invariant",
  tests: {
    "any-number-of-organizations-is-saved": {
      title:
        "the app address status of every organization is saved in groups, except one that is gone by then",
      invariant: "app-address-status-is-saved-for-any-number-of-organizations",
    },
    "a-refused-group-leaves-the-others-saved": {
      title:
        "when one group is not saved, the groups before and after it are, and the next run saves the rest",
      invariant: "app-address-status-groups-are-saved-independently",
    },
  },
} as const satisfies TestFile;
