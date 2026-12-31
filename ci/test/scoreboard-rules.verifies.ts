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
    "keeps-only-what-it-shows-of-a-record": {
      title:
        "after reading a record, readable or not, the scoreboard holds none of the parts it does not show, and its pages are the same as from the whole records",
      invariant: "scoreboard-keeps-only-what-it-shows-of-a-record",
    },
    "reads-the-last-days-of-gate-runs": {
      title:
        "from any number of gate runs, some of them run again much later, it finds the last fourteen days with a few extra reads, pulls every record it shows and at most a day more of first attempts, and shows gate reports and flake events of exactly those days",
      invariant: "scoreboard-reads-the-last-days-of-gate-runs",
    },
    "every-run-on-a-page-the-store-takes": {
      title:
        "with more runs than one page may hold, every recorded run is on exactly one page the store takes, reachable from the newest page, and each link to a run opens the page it is on",
      invariant: "scoreboard-every-run-on-a-page-the-store-takes",
    },
    "one-long-record-leaves-its-page-small-enough": {
      title:
        "a run whose record holds a very long text or very many steps is still listed, shortened, on a page the store takes",
      invariant: "scoreboard-one-long-record-leaves-its-page-small-enough",
    },
    "more-runs-than-the-store-has-pages-for": {
      title:
        "with more runs than the store has pages for, the newest are listed on as many pages as it takes, and the last of them says how many older runs are not listed and where their records are",
      invariant: "scoreboard-more-runs-than-the-store-has-pages-for",
    },
    "front-page-lists-stay-small-enough": {
      title:
        "the front page's lists hold everything while they are short, and once they would make it too large for the store they keep the newest entries and say how many are not listed",
      invariant: "scoreboard-front-page-lists-stay-small-enough",
    },
  },
} as const satisfies TestFile;
