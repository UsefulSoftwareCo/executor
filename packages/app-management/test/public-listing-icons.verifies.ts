import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "app-management-public-listing-icons",
  kind: "invariant",
  tests: {
    "listing-of-a-rename-commit-keeps-the-built-icon": {
      title:
        "publishing a commit that only renamed, described and titled an app for its listing, never deployed, serves the icon its deployed build of the same code declared, without building anything; a commit that changed the app's code serves no icon until a build of it exists",
      invariant: "publishing-listing-icon-from-a-build-of-its-code",
    },
    "listing-icon-backfill-writes-only-when-applied": {
      title:
        "the public listing icons data step reports a listing published without its icon as would_record and one whose code no build declares an icon for as no_icon, writing nothing; applied, it records the first listing's icon, which the registry then serves, and leaves the other without one",
      invariant: "publishing-listing-icon-backfill-applied-only",
    },
  },
} as const satisfies TestFile;
