import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "dashboard-start-split-views",
  kind: "invariant",
  tests: {
    "page-updates-keep-the-server-view": {
      title:
        "urgent updates to the page around a split view, made after hydration starts and before the view's code loads, leave the server's HTML of the view and what the person did to it in place, and show once it hydrates",
      invariant: "split-views-keep-the-server-view-through-page-updates",
    },
    "context-changes-keep-the-server-view": {
      title:
        "urgent changes to a context provided above a split view, made after hydration starts and before the view's code loads, leave the server's HTML of the view and what the person did to it in place, and show once it hydrates",
      invariant: "split-views-keep-the-server-view-through-context-changes",
    },
    "tab-switch-shows-the-new-tab": {
      title:
        "switching tabs while the server's tab still waits for its code shows the new tab in the same commit as the selection, and its loading state if its own code is not loaded",
      invariant: "split-views-show-another-tab-at-once",
    },
    "organization-switch-shows-the-new-organization": {
      title:
        "switching organization while an app's split view waits, drawn by the server or opened in the browser, never commits a page under the new organization with the previous organization's details",
      invariant: "split-views-never-hold-another-organization",
    },
    "browser-views-hold-nothing": {
      title:
        "while only split views opened in the browser are loading, every commit shows the latest context value",
      invariant: "split-views-opened-in-the-browser-hold-nothing",
    },
    "refreshes-commit-once-when-nothing-waits": {
      title:
        "when no split view the server drew is waiting for its code, each context refresh commits its provider once",
      invariant: "split-views-add-no-renders-when-nothing-waits",
    },
  },
} as const satisfies TestFile;
