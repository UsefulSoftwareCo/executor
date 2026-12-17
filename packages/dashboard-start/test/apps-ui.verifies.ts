import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "dashboard-apps",
  kind: "invariant",
  tests: {
    "executor-icon": {
      title: "the Executor card keeps the same local icon before and after catalog discovery",
      invariant: "executor-icon-independent-of-catalog",
    },
    "filtered-empty": {
      title: "a filter that matches no apps keeps Search apps and Add app in place",
      invariant: "apps-filtered-empty-keeps-controls",
    },
    "other-platforms": {
      title: "Other platforms opens both alternate desktop downloads outside the scrolling dialog",
      invariant: "desktop-download-menu-outside-dialog",
    },
  },
} as const satisfies TestFile;
