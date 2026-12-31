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
    "saved-view-first-paint": {
      title: "the server's Apps page is drawn in the saved view before React starts",
      invariant: "apps-saved-view-is-drawn-first",
    },
    "route-skeleton-saved-view": {
      title: "the Apps route placeholder is drawn in the saved view",
      invariant: "apps-route-skeleton-follows-saved-view",
    },
    "blocked-storage": {
      title: "with browser storage blocked the Apps page starts as a List and still switches",
      invariant: "apps-view-works-without-storage",
    },
    "other-platforms": {
      title: "Other platforms opens both alternate desktop downloads outside the scrolling dialog",
      invariant: "desktop-download-menu-outside-dialog",
    },
  },
} as const satisfies TestFile;
