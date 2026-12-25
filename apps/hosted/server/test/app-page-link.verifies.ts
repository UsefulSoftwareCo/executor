import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-app-page-link",
  kind: "invariant",
  tests: {
    "names-the-owning-organization": {
      title: "an app's dashboard link names the organization that owns the app",
      invariant: "app-page-link-names-the-owning-organization",
    },
    "needs-an-owning-organization": {
      title:
        "an app's dashboard link fails when its organization is gone or its owner is not an organization, even one whose text ends in an organization's id",
      invariant: "app-page-link-needs-an-owning-organization",
    },
    "reads-one-organization": {
      title:
        "finding an app's dashboard link reads its own organization by id, not every organization",
      invariant: "app-page-link-reads-one-organization",
    },
  },
} as const satisfies TestFile;
