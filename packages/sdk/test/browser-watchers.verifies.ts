import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-browser-watchers",
  kind: "invariant",
  tests: {
    backoff: {
      title:
        "a failed Watcher renewal is retried after a minute, then every five minutes, until one succeeds",
      invariant: "watcher-renewal-backs-off-without-stopping",
    },
    batch: {
      title: "one renewal pass takes the 64 most overdue Watchers and no other subscription",
      invariant: "watcher-renewal-takes-only-due-watchers",
    },
    removal: {
      title: "removing a Watcher conflicts while it renews and succeeds afterwards",
      invariant: "watcher-removal-waits-for-its-renewal",
    },
    suspended: {
      title:
        "a suspended owner's Watchers and webhook sources are left alone for an hour, then renewed after the suspension",
      invariant: "suspended-owner-renews-no-watcher",
    },
    tick: {
      title:
        "the host tick returns before a slow renewal ends, starts no second pass, and the next wake is the earliest browser work",
      invariant: "browser-maintenance-does-not-hold-the-tick",
    },
  },
} as const satisfies TestFile;
