import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "app-management-listing-icon",
  kind: "invariant",
  tests: {
    "listing-of-a-rename-commit-keeps-the-built-icon": {
      title:
        "publishing a commit that only renamed, described and titled an app for its listing, never deployed, packs the icon its deployed build of the same code declared, without building anything; a commit that changed the app's code packs no icon until a build of it exists",
      invariant: "publishing-listing-icon-from-a-build-of-its-code",
    },
  },
} as const satisfies TestFile;
