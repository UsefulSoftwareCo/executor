import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-large-turns",
  kind: "invariant",
  tests: {
    "one-at-a-time": {
      title:
        "very large tool lists are loaded, read and written one list at a time, every reader gets its own whole list, and small lists never wait for them",
      invariant: "very-large-listings-take-turns",
    },
    "waits-end-clearly": {
      title:
        "a reader whose turn does not come is told the server is busy after 20 s, which is not held against the app",
      invariant: "a-wait-for-a-large-listing-ends",
    },
    "a-lost-turn-ends": {
      title: "a turn that nobody ends passes to the next reader within 20 s",
      invariant: "a-lost-large-listing-turn-ends",
    },
    "whole-evaluations-take-turns": {
      title:
        "looking one tool or the schedules up in an app that only answers with its whole, very large list takes a turn too",
      invariant: "whole-large-evaluations-take-turns",
    },
    "one-evaluation-for-one-list": {
      title:
        "a second reader of a very large list that is still loading gets it when it has loaded, however long that takes, from the same load",
      invariant: "large-listing-readers-share-an-evaluation",
    },
    "a-failed-read-ends-its-turn": {
      title:
        "a read that fails ends its turn at once, so another read for the same answer goes on without a wait",
      invariant: "a-failed-large-listing-read-ends-its-turn",
    },
    "refreshes-give-way": {
      title:
        "a background refresh of a very large list stops for a reader of another one, and finishes afterwards",
      invariant: "large-refreshes-give-way-to-readers",
    },
    "first-seen": {
      title:
        "a load started beside a slow saved copy starts over in its turn once that copy turns out to be very large",
      invariant: "large-loads-beside-a-saved-copy-take-turns",
    },
    "calls-do-not-wait": {
      title: "a tool call waits at most a second for a very large list",
      invariant: "calls-hardly-wait-for-large-listings",
    },
    "across-requests": {
      title:
        "on Workers, a request that ends its turn wakes the request that waits for it, and one that left without ending it is followed once its turn runs out",
      invariant: "large-listing-turns-pass-between-requests",
    },
    "pages-are-whole": {
      title:
        "a page written in pieces is the same text as one written at once, and the pages of a list hold every tool exactly once",
      invariant: "tool-pages-in-pieces-are-the-same",
    },
  },
} as const satisfies TestFile;
