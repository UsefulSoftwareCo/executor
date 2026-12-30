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
    "new-format-listing-takes-its-checked-ui-icon": {
      title:
        "publishing a new-format app packs its committed ui/icon.svg as the listing's icon without building or running anything, and packs no icon when that file is missing or holds a script",
      invariant: "publishing-new-format-listing-icon-from-its-ui-icon",
    },
    "new-format-built-page-not-counted-as-code": {
      title:
        "a new-format app whose built page under ui/dist/ holds more files than a listing's code may is ready to publish, as its ui/public/ files would be",
      invariant: "publishing-new-format-built-page-served-as-is",
    },
  },
} as const satisfies TestFile;
