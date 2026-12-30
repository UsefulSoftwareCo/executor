import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-failing-lists",
  kind: "invariant",
  tests: {
    "retries-are-spaced": {
      title:
        "searches beside a failing app answer at once and load its tool list again 1, 2, 4, 8, 16 and then 30 s after its last failure, once however many search together",
      invariant: "failing-lists-are-retried-with-growing-waits",
    },
    "a-repaired-app-is-found": {
      title:
        "a repaired app is found by the first search more than 30 s after its last failure, and sooner once a background retry succeeds",
      invariant: "search-finds-a-repaired-app-again",
    },
    "a-success-replaces-the-failure": {
      title:
        "once a search or an MCP tool list loads an app's tools, its earlier quick failures are forgotten and a new one is retried after 1 s again",
      invariant: "a-loaded-list-ends-earlier-failures",
    },
    "retries-that-never-finish": {
      title:
        "when the host refuses a background retry or stops it early, a later search starts another, and 30 s after the last failure a search loads the list itself, so a repaired app is found",
      invariant: "lost-retries-hide-no-app",
    },
    "a-good-list-is-kept": {
      title: "an app's earlier tool list is still searched while loading it again fails",
      invariant: "failed-loads-replace-no-good-list",
    },
    "passing-failures-are-not-remembered": {
      title:
        "a rate limit or an app-data failure within a second, and a storage or account error or a changing API however slow, is never answered from memory, and leaves an older remembered failure in place",
      invariant: "passing-failures-are-loaded-again",
    },
    "access-granted-at-the-service": {
      title:
        "an app whose service denied access is found by the next search once someone grants it there, with the same account and credentials",
      invariant: "denied-access-is-asked-about-again",
    },
    "slow-failures-wait-once": {
      title:
        "after a first search, no search waits a second or more for failing apps, whatever their failure, however slow they are or many wait their turn, and after a slow one each search asks again",
      invariant: "slow-failures-hold-up-one-search",
    },
    "denied-renewals-keep-their-notice": {
      title:
        "a kept tool list whose renewal the service denied is searched with a notice from then on, until the list expires",
      invariant: "denied-renewals-are-reported-beside-the-list",
    },
    "a-clock-set-back": {
      title:
        "after the clock is set back, a failure that now lies in the future is loaded again by the next search",
      invariant: "failures-in-the-future-are-expired",
    },
    "stopped-loads": {
      title:
        "a load stopped after 45 s, or by the host at any time, is remembered as a timeout that the next search retries, and one that still runs is not",
      invariant: "stopped-loads-are-remembered-as-timeouts",
    },
    "other-readers-wait": {
      title:
        "the dashboard, a description, a call and an MCP tool list load a failing app's tools live, and what they find is what the next search finds",
      invariant: "only-search-answers-from-a-remembered-failure",
    },
    "a-new-target-is-loaded": {
      title:
        "a new version, another linked account, a new credential or a refresh of the app's data is loaded at once, whatever failed before",
      invariant: "failures-belong-to-one-version-and-its-accounts",
    },
    "access-comes-first": {
      title:
        "someone who may no longer use the app's account is refused before a remembered failure is shown, and starts no retry",
      invariant: "remembered-failures-need-access",
    },
  },
} as const satisfies TestFile;
