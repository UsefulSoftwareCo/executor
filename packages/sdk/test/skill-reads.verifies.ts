import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-skill-reads",
  kind: "invariant",
  tests: {
    "app-and-version-in-one-statement": {
      title:
        "a skill read finds its app and the active version with one statement, reads the named accounts beside it, and needs one more only for a version that is not active",
      invariant: "skill-read-finds-its-app-once",
    },
    "serves-the-version-asked-for": {
      title:
        "a skill read serves the active version unless it names an earlier one, and refuses a version of another app",
      invariant: "skill-read-serves-the-version-asked-for",
    },
    "an-unreadable-skill-file-is-named": {
      title:
        "reading the skills of a version packed with a skill file that cannot be read names that file and the reason, and never speaks of tools; when every file can be read, or the deploy left the unreadable one out, the failure names no file and says that the skills could not be loaded",
      invariant: "skill-read-names-the-unreadable-file",
    },
    "another-owners-app-is-not-found": {
      title:
        "a skill read for an owner that does not own the app says there is no such app, whichever version it names, without running the app",
      invariant: "skill-read-keeps-to-its-owner",
    },
    "failed-accounts-name-no-app": {
      title:
        "a skill read for an owner that does not own the app says there is no such app even when the account it names cannot be read",
      invariant: "skill-read-keeps-to-its-owner-when-accounts-fail",
    },
    "access-lost-during-a-load-is-refused": {
      title:
        "a reader whose access is withdrawn while a stored or shared load of the skills is running gets a refusal, not the skills",
      invariant: "skill-read-checks-access-after-a-load",
    },
  },
} as const satisfies TestFile;
