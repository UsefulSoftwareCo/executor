import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-required-accounts",
  kind: "invariant",
  tests: {
    "answers-as-the-full-read": {
      title:
        "reading only the accounts that versions require answers what reading everything they store did",
      invariant: "required-accounts-as-the-full-read",
    },
    "an-unscoped-slot-is-the-users": {
      title: "a slot stored before scopes existed is read as one each user fills",
      invariant: "required-accounts-unscoped-is-user",
    },
    "a-malformed-version-fails-alone": {
      title:
        "a version whose accounts are not a set of slots has no answer, and every other has one",
      invariant: "required-accounts-malformed-fails-alone",
    },
    "text-postgres-refuses-fails-alone": {
      title:
        "a version holding text Postgres cannot read has no answer, and every other version has one",
      invariant: "required-accounts-refused-text-fails-alone",
    },
    "leaves-the-rest-in-storage": {
      title: "reading the accounts versions require fetches no icons or provider definitions",
      invariant: "required-accounts-fetch-only-needed",
    },
  },
} as const satisfies TestFile;
