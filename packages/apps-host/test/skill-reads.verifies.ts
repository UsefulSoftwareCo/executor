import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-skill-reads",
  kind: "invariant",
  tests: {
    "one-skill-reads-one-file": {
      title:
        "reading one file of one of 24 skills on a slow remote server sends one resources/read and answers inside the limit",
      invariant: "apps-host-skill-read-reads-its-file-alone",
    },
    "every-skill-is-read-several-at-once": {
      title:
        "bundling 24 skills of a slow remote server returns all of them inside the limit, with at most eight reads under way",
      invariant: "apps-host-skill-bundle-reads-several-at-once",
    },
    "a-slow-or-broken-skill-costs-only-itself": {
      title:
        "with one of 24 skills never answering and one failing, a bundle returns the other 22, a healthy skill reads, and reading either of the two fails with its own reason",
      invariant: "apps-host-skill-failure-stays-its-own",
    },
    "what-is-not-listed-is-not-asked-for": {
      title:
        "a skill listed only for another member, a file its skill does not list, and any skill of a catalog that cannot be listed are refused without a resources/read",
      invariant: "apps-host-skill-read-asks-only-for-listed-files",
    },
  },
} as const satisfies TestFile;
