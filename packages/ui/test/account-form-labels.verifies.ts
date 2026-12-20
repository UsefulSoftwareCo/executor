import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ui-account-form-labels",
  kind: "invariant",
  tests: {
    "distinguishes-oauth-options": {
      title: "the sign-in menu distinguishes OAuth options and preserves their method keys",
      invariant: "account-form-distinguishes-oauth-options",
    },
  },
} as const satisfies TestFile;
