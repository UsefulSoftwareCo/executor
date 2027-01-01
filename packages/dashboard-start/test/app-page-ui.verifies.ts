import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "dashboard-app-page",
  kind: "invariant",
  tests: {
    "tabs-follow-the-record": {
      title: "an app's page shows only tabs the app has, from the moment any read names the app",
      invariant: "app-page-tabs-follow-the-app-record",
    },
    "page-actions-keep-room": {
      title: "Open app keeps its room while a new-format app's page address is looked up",
      invariant: "app-page-actions-keep-room",
    },
    "says-it-is-being-deleted": {
      title:
        "an app whose files are still being deleted says so in the list and on its page, and offers nothing else",
      invariant: "app-being-deleted-says-so",
    },
    "placeholders-match": {
      title: "a new-format app's placeholders name the parts that follow",
      invariant: "app-page-placeholders-match-what-follows",
    },
    "nothing-below-an-unread-part": {
      title: "Make a copy and Delete app appear once every setting above them has been read",
      invariant: "app-page-draws-nothing-below-an-unread-part",
    },
    "names-wait-for-members": {
      title: "a run names nobody as gone before the member list has been read",
      invariant: "app-page-names-wait-for-members",
    },
    "reads-start-together": {
      title: "a setting's read starts without waiting for the one above it",
      invariant: "app-page-reads-start-together",
    },
    "an-unanswered-read-hides-nothing-for-good": {
      title: "Delete app appears even when a setting above it is never read",
      invariant: "app-page-unanswered-read-hides-nothing-for-good",
    },
  },
} as const satisfies TestFile;
