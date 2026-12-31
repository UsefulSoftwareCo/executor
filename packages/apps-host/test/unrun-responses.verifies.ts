import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-unrun-responses",
  kind: "invariant",
  tests: {
    "a-forgotten-yield-is-named": {
      title:
        "a generator that returns HttpServerResponse.json without yield* is named with its file and line, wherever in the generator it returns, and code that is right is not",
      invariant: "apps-host-names-a-response-nobody-ran",
    },
    "many-places-stay-one-answer": {
      title:
        "of hundreds of such places, in one file or several, five are named and the rest are counted, and past a million characters of code nothing is read",
      invariant: "apps-host-limits-the-unrun-response-check",
    },
  },
} as const satisfies TestFile;
