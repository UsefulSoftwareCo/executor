import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-scoreboard-rules",
  kind: "invariant",
  tests: {
    "evidence-that-did-not-arrive-is-named": {
      title:
        "evidence downloads one artifact at a time with its own retries, a second pass fetches only what the first could not, what still did not arrive is named in the run's warning and its report, and the scoreboard counts that run on its own",
      invariant: "scoreboard-evidence-that-did-not-arrive-is-named",
    },
    "unjudged-and-unstored-runs-counted-apart": {
      title:
        "a run with no verdict is left out of the verdict's duration and counted on its own by cause, a proof that was not stored is counted by why, and a Cloud worker that died is counted by worker and side",
      invariant: "scoreboard-unjudged-and-unstored-runs-counted-apart",
    },
    "figures-from-counted-runs": {
      title: "a requirement's figures come from its counted runs, by linear interpolation",
      invariant: "scoreboard-figures-from-counted-runs",
    },
    "flaky-means-same-inputs-disagree": {
      title:
        "a flaky event is two consecutive results of one check on the same inputs that differ, counted when either run is a real one and listed but not counted only between two rehearsals",
      invariant: "scoreboard-flaky-means-same-inputs-disagree",
    },
  },
} as const satisfies TestFile;
