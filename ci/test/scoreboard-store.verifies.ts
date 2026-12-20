import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-scoreboard-store",
  kind: "invariant",
  tests: {
    "accepts-only-a-runs-own-record": {
      title: "the store accepts a record only from its own run, through an allowed pipeline",
      invariant: "scoreboard-store-accepts-only-a-runs-own-record",
    },
    "files-a-gate-report-wherever-proof-is-stored": {
      title:
        "a gate run on a branch the proof store takes default-branch proof from may file its gate report, and a run on any other branch may not",
      invariant: "scoreboard-files-a-gate-report-wherever-proof-is-stored",
    },
    "page-only-for-the-owner": {
      title: "the page is served only to the owner, signed in for the scoreboard",
      invariant: "scoreboard-page-only-for-the-owner",
    },
  },
} as const satisfies TestFile;
