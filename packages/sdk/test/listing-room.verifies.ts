import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-listing-room",
  kind: "invariant",
  tests: {
    "together-within-the-room": {
      title:
        "tool lists prepared at the same time stay within the room for them, a list larger than all of it goes alone, every reader gets its own whole list, and small lists never wait",
      invariant: "listings-share-bounded-room",
    },
    "waits-end-clearly": {
      title:
        "a reader who gets no room is told the server is busy after 30 s, which is not held against the app",
      invariant: "a-wait-for-listing-room-ends",
    },
    "room-comes-back": {
      title:
        "room is free again at once after a read that finished, failed or was cancelled, wherever it was",
      invariant: "listing-room-is-given-back",
    },
    "refused-work-keeps-nothing": {
      title:
        "room is free again after a read that loaded its list itself because the host took no more background work",
      invariant: "a-reader-that-evaluates-gives-its-room-back",
    },
    "an-untaken-page-lets-go": {
      title:
        "a page keeps its room while its client takes it, and loses it 5 s after the client took anything",
      invariant: "a-page-nobody-takes-gives-its-room-back",
    },
    "one-evaluation-for-one-list": {
      title:
        "a second reader of a large list that is still loading gets it from the same load, however long that takes",
      invariant: "large-listing-readers-share-an-evaluation",
    },
    "refreshes-give-way": {
      title:
        "background refreshes that wait for room let every reader go first, and few of them run at once",
      invariant: "listing-refreshes-give-way-to-readers",
    },
    "a-waiting-refresh-keeps-nothing": {
      title: "a refresh that is still running keeps nothing of the list its reader was given",
      invariant: "a-listing-refresh-keeps-no-earlier-listing",
    },
    "calls-do-not-wait": {
      title: "a tool call waits at most a second for room for a list",
      invariant: "calls-hardly-wait-for-large-listings",
    },
    "kept-lists-do-not-wait": {
      title:
        "where only preparing takes room, a list that is already kept is served at once while the room is full, and a list that must be prepared waits for its turn",
      invariant: "a-session-server-counts-prepared-listings",
    },
    "lookups-count-too": {
      title:
        "a lookup that needs an app's whole large list waits for room like a read does; a tool's lookup ends as busy after 30 s, and a schedule's waits until there is room",
      invariant: "whole-listing-lookups-are-counted",
    },
    "size-comes-first": {
      title:
        "a saved list's exact size is known before it is unpacked, and while it waits no copy of it is kept",
      invariant: "a-saved-listing-is-sized-before-it-is-unpacked",
    },
    "packed-text-is-the-same": {
      title: "a packed app answer unpacks to the same text, and its size is right",
      invariant: "packed-app-answers-are-the-same",
    },
    "across-requests": {
      title:
        "on Workers, a request that is done with its room wakes the request that waits for it, and one that left without giving it back is followed within seconds",
      invariant: "listing-room-passes-between-requests",
    },
    "pages-are-whole": {
      title:
        "a page written in pieces is the same text as one written at once, and the pages of a list hold every tool exactly once",
      invariant: "tool-pages-in-pieces-are-the-same",
    },
  },
} as const satisfies TestFile;
