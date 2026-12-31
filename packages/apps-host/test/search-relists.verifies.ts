import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-search-relists",
  kind: "invariant",
  tests: {
    "a-call-after-a-search-goes-first": {
      title:
        "a call made right after a search of six stale apps is answered before any app but its own lists its tools again, and then every app does",
      invariant: "apps-host-calls-before-search-relists",
    },
    "a-call-after-connecting-goes-first": {
      title:
        "a call made right after a client that connects asked for prompts, resources and resource templates is answered before any of six stale apps but its own lists its tools again, and then every app does, one at a time",
      invariant: "apps-host-calls-before-connect-relists",
    },
    "connecting-and-searching-queue-each-app-once": {
      title:
        "six apps that a prompt list, a resource list, a resource template list and a search all find stale wait in one line, each in it once",
      invariant: "apps-host-relists-share-one-line",
    },
    "ten-searches-list-each-app-once": {
      title:
        "ten searches at once make each of six stale apps list its tools once, one app at a time",
      invariant: "apps-host-search-relists-take-turns",
    },
    "lists-for-each-member-take-turns-too": {
      title:
        "after a search, six stale apps that list their tools for each member do so for the member who searched one app at a time",
      invariant: "apps-host-member-relists-take-turns",
    },
    "hung-lists-and-calls-hold-the-rest-only-so-long": {
      title:
        "an app that never answers its tool listing and a call that never ends hold the next stale app's listing back only for a bounded time",
      invariant: "apps-host-search-relists-never-stall",
    },
    "a-described-app-is-listed-at-once": {
      title:
        "describing a stale app lists its tools again at once, while the other apps a search found stale still wait",
      invariant: "apps-host-used-apps-relist-at-once",
    },
    "a-page-of-kept-lists-asks-no-app": {
      title:
        "a page that may show only kept tool lists shows a stale app's list without having it listed again, and says so when none is kept",
      invariant: "apps-host-kept-lists-ask-no-app",
    },
    "replaced-and-removed-apps-leave-the-line": {
      title:
        "an app deployed again or removed while it waits is not listed on its turn, and the apps behind it are",
      invariant: "apps-host-replaced-apps-leave-the-line",
    },
    "a-restarting-host-loses-no-app": {
      title:
        "while the process that runs the apps restarts, the apps whose turn comes wait for it, and all six are listed once it is back",
      invariant: "apps-host-relists-outlast-a-restart",
    },
    "whatever-happens-every-app-is-listed": {
      title:
        "whatever searches, connects, calls, cancelled calls, deploys and removals come in whatever order, every app that is left ends with a fresh list of its latest deploy, and the next search waits only for the usual pause",
      invariant: "apps-host-relists-reach-every-app",
    },
  },
} as const satisfies TestFile;
