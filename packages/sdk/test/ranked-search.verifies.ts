import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-ranked-search",
  kind: "invariant",
  tests: {
    "reads-only-its-own-listings": {
      title:
        "a search for a word that many other owners' tools hold too reads none of their tools or their entries in the word index",
      invariant: "tool-search-reads-only-its-own-listings",
    },
    "tells-which-operations-take-an-account": {
      title:
        "asked whether an operation takes an account, the index answers from the app's newest listing that has the operation, reads no other app's tools, and says no for an operation outside the caller's scopes",
      invariant: "tool-search-tells-which-operations-take-an-account",
    },
    "work-grows-with-its-tools": {
      title:
        "no step of a search handles more rows than the searched tools have words, for each searched word, when Postgres counted its rows before the tools were stored or never did",
      invariant: "tool-search-work-grows-with-its-tools",
    },
    "ranks-like-the-plain-formula": {
      title:
        "a search returns the tools, order, targets and count that scoring every permitted tool by hand returns",
      invariant: "tool-search-ranks-like-the-plain-formula",
    },
    "follows-a-changed-kind": {
      title:
        "when a renewed tool list differs only in whether a tool reads or whether that is confirmed, a search returns the renewed kind",
      invariant: "tool-search-follows-a-changed-kind",
    },
  },
} as const satisfies TestFile;
