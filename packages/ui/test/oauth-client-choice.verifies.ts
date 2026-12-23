import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ui-oauth-client-choice",
  kind: "invariant",
  tests: {
    "several-saved-clients-need-a-choice": {
      title: "a new account starts with no OAuth client chosen when several saved clients fit",
      invariant: "oauth-form-never-guesses-between-saved-clients",
    },
    "a-removed-choice-is-asked-again": {
      title: "the connect form asks again when the chosen OAuth client is removed",
      invariant: "oauth-form-never-replaces-a-removed-client",
    },
  },
} as const satisfies TestFile;
