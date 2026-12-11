import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-proof-reading",
  kind: "invariant",
  tests: {
    "claims-from-the-map": {
      title:
        "the behaviors a change claims are exactly those whose map line it adds, changes or removes, with the proof the map names",
      invariant: "proof-reading-claims-from-the-map",
    },
    "unproven-claims-named": {
      title:
        "a claimed behavior is proven only by passing evidence in this proof; every other claim is named as unproven, and the outcome's exit code says so",
      invariant: "proof-reading-unproven-claims-named",
    },
    "tests-are-one-mapping": {
      title:
        "once the report lists a change's tests, a test whose break is proven proves the behavior it verifies, and nothing else changes",
      invariant: "proof-reading-tests-are-one-mapping",
    },
    "bounded-for-any-proof": {
      title:
        "what is printed stays within a fixed number of lines for any number of claims, journeys and surfaces, and names every unproven claim or counts the rest",
      invariant: "proof-reading-bounded-for-any-proof",
    },
  },
} as const satisfies TestFile;
