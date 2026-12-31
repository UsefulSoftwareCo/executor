import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-organization-removal",
  kind: "invariant",
  tests: {
    "webhooks-removed-by-hand-count-as-finished": {
      title:
        "removing an organization finishes whichever of its webhooks have to be removed by hand, and its preview counts every webhook that is not stopped",
      invariant: "organization-removal-finishes-with-webhooks-removed-by-hand",
    },
    "an-operator-can-have-nothing-sent": {
      title:
        "a removal an operator starts with send-nothing erases what is stored and sends no request to a connected service, also when it is started again",
      invariant: "organization-removal-can-send-nothing",
    },
    "a-long-history-goes-in-groups": {
      title:
        "removing an organization clears its runs, calls and old versions in small groups over several turns, and leaves another organization's alone",
      invariant: "organization-removal-clears-history-in-groups",
    },
    "the-search-index-goes-in-groups": {
      title:
        "removing an organization clears the search index of its apps in small groups before the last steps, reading only its own listings, and leaves another organization's alone",
      invariant: "organization-removal-clears-search-in-groups",
    },
    "a-turn-goes-on-where-the-last-one-stopped": {
      title:
        "each turn of clearing an organization's history starts where the last one stopped and doesn't go through the earlier part again",
      invariant: "organization-removal-never-starts-over",
    },
    "only-the-organizations-own-history-is-read": {
      title:
        "clearing an organization's scheduled runs and tool calls reads them through the index that starts with their owner",
      invariant: "organization-removal-reads-only-its-own-history",
    },
    "the-record-goes-without-reading-every-call": {
      title:
        "deleting an organization's own record doesn't read other organizations' tool calls, even when most of the logged ones were its own",
      invariant: "organization-removal-deletes-its-record-by-index",
    },
    "billing-ends-before-anything-is-cleared": {
      title: "removing an organization cancels its billing before it clears any of its history",
      invariant: "organization-removal-cancels-billing-first",
    },
    "billing-cancelled-again-after-checkouts-end": {
      title:
        "a removed organization's billing is cancelled again once every earlier checkout has ended",
      invariant: "removed-organization-billing-cancelled-again",
    },
    "a-large-vacuum-goes-first": {
      title:
        "removing an organization leaves its history alone while the database vacuums a large table, and carries on afterwards",
      invariant: "organization-removal-waits-for-large-vacuums",
    },
    "no-record-of-its-data-steps-stays": {
      title:
        "a removed organization is no longer among the items the data steps recorded, not even when a step ends late, and every other organization still is",
      invariant: "organization-removal-clears-data-step-records",
    },
  },
} as const satisfies TestFile;
