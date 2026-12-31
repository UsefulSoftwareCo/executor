import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-list-announcements",
  kind: "invariant",
  tests: {
    "announcements-are-not-recorded": {
      title:
        "what an app's server announces about each tool, resource and prompt it registers adds nothing to the app's records, while every other span of the same requests is kept, a failed announcement and one made inside a call included",
      invariant: "apps-host-announcements-not-recorded",
    },
  },
} as const satisfies TestFile;
