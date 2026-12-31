import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "app-cache-unchanged-rewrites",
  kind: "invariant",
  tests: {
    "unchanged-rewrites-write-nothing": {
      title:
        "in workerd rewriting unchanged entries kept for over a day writes no rows, while a missing entry, a new value and a retention under a day are still written",
      invariant: "app-cache-unchanged-rewrites-write-nothing",
    },
    "shorter-retentions-shorten-expiry": {
      title:
        "after any rewrite an entry expires no earlier than the latest request and at most an hour later, also when the request is shorter than the one before",
      invariant: "app-cache-expiry-follows-the-latest-write",
    },
    "retentions-under-a-day-stay-exact": {
      title: "an entry written for less than a day expires exactly when asked, on every rewrite",
      invariant: "app-cache-short-retentions-are-exact",
    },
    "nothing-outlasts-seven-days": {
      title: "a write never keeps an entry past seven days, headroom included",
      invariant: "app-cache-retention-cap-includes-headroom",
    },
    "leased-entries-are-overwritten": {
      title:
        "writing the same value over an entry with a live or lapsed lease replaces it, so the loader that held the lease cannot publish",
      invariant: "app-cache-unchanged-writes-fence-loaders",
    },
    "parts-outlive-their-manifest": {
      title:
        "after every refresh, at any interval up to and past the manifest's lifetime, all its parts are stored, lost ones included, and none expires before the manifest",
      invariant: "app-cache-parts-outlive-their-manifest",
    },
  },
} as const satisfies TestFile;
