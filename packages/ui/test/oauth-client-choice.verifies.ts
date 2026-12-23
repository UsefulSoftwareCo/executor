import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ui-oauth-client-choice",
  kind: "invariant",
  tests: {
    "several-saved-clients-need-a-choice": {
      title: "a new account starts with no OAuth client chosen when several saved clients fit",
      invariant: "oauth-form-never-guesses-between-saved-clients",
    },
  },
} as const satisfies TestFile;
