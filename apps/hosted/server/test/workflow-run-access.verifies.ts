import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-workflow-run-access",
  kind: "invariant",
  tests: {
    "page-shows-what-each-run-allows": {
      title:
        "a page of workflow runs shows each person exactly the runs that checking them one at a time does, and fails when that does, whoever they are, whoever may use the app, and whatever has been removed since",
      invariant: "workflow-run-page-access-as-one-by-one",
    },
    "page-hides-what-a-person-may-not-see": {
      title:
        "a page leaves out another person's runs and runs whose accounts the reader does not own or the app no longer has, and nobody outside the app's audience or organization sees any",
      invariant: "workflow-run-page-hides-by-rule",
    },
    "page-costs-the-same-at-any-length": {
      title: "a page of a hundred workflow runs takes as many database statements as a page of one",
      invariant: "workflow-run-page-fixed-statements",
    },
  },
} as const satisfies TestFile;
