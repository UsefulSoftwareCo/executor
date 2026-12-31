import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ui-oauth-client-choice",
  kind: "invariant",
  tests: {
    "several-saved-clients-need-a-choice": {
      title: "a new account starts with no OAuth client chosen when several saved clients fit",
      invariant: "oauth-form-never-guesses-between-saved-clients",
    },
    "an-unused-saved-client-is-explained": {
      title:
        "the connect form says how to reuse a client saved for the service when the app signs in at an address that service does not confirm",
      invariant: "oauth-form-explains-an-unused-saved-client",
    },
    "a-removed-choice-is-asked-again": {
      title: "the connect form asks again when the chosen OAuth client is removed",
      invariant: "oauth-form-never-replaces-a-removed-client",
    },
  },
} as const satisfies TestFile;
