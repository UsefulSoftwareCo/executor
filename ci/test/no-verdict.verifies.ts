import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-no-verdict",
  kind: "invariant",
  tests: {
    "unprepared-machine-gives-no-verdict": {
      title:
        "when every machine that sent no report stopped in setup before its command started, and nothing that ran failed, the run has no verdict, naming each machine, its step and its error",
      invariant: "gate-a-machine-that-was-never-prepared-gives-no-verdict",
    },
    "harness-finding-awaits-the-owner": {
      title:
        "a file that cannot finish one run alone fails the pull request when it is the change's own test, and under a harness check is a finding about that test that waits for its owner without failing",
      invariant: "gate-harness-finding-awaits-the-owner",
    },
    "a-slow-file-excuses-only-itself": {
      title:
        "under a harness check, a file or journey that cannot finish one run alone is a finding for its owner that excuses only itself: the check waits, and the verdict fails, until every other file or journey has its owed passes, and only then does the finding let the verdict pass",
      invariant: "gate-harness-finding-excuses-only-its-member",
    },
    "a-slow-file-stops-no-other": {
      title:
        "once a harness check's file or journey is recorded as unable to finish one run alone, the next plan still schedules every unit the check's other files or journeys owe",
      invariant: "gate-a-slow-file-stops-no-other",
    },
    "a-zero-budget-says-what-runs": {
      title:
        "when the admission budget is 0, the plan and the verdict say that no new or changed file or journey is admitted on that push while the harness checks' units still fill the backlog, and never that admission is switched off",
      invariant: "gate-a-zero-budget-says-what-runs",
    },
    "a-cloud-worker-death-names-the-cause": {
      title:
        "a Cloud worker that dies and is replaced during a run fails the head side with its name, reason and time named first, marks every journey that failed from then on as failed while it was replaced, keeps the head's verdict on the base side with a review reason, and fails an admission run",
      invariant: "gate-a-cloud-worker-death-names-the-cause",
    },
    "hosted-failures-name-the-test": {
      title:
        "a failing hosted tests step lists each failed test or file first, with its first error line and a replay through bun run test:hosted with the run's seed, zone and locale, before the log's last lines",
      invariant: "gate-hosted-failures-name-the-test",
    },
    "a-re-run-reads-its-own-reports": {
      title:
        "every report artifact is named for the attempt that made it, so each attempt's gate, proof and backlog record read exactly that attempt's reports, units and evidence, even when a later attempt writes fewer units than an earlier one, and never the final gate report or a backlog unit",
      invariant: "gate-a-re-run-reads-its-own-reports",
    },
    "head-product-failure-fails-the-change": {
      title:
        "a product that did not build or start on the head side fails the change, naming its error and how to reproduce it, and counts as something that ran and failed",
      invariant: "gate-head-product-failure-fails-the-change",
    },
    "base-product-failure-awaits-the-owner": {
      title:
        "a product that did not build or start on the base side keeps the head's verdict, is never read as new in the change, and makes the proof need its owner's review because nothing was compared there",
      invariant: "gate-base-product-failure-awaits-the-owner",
    },
    "harness-credit-survives-a-re-pack": {
      title:
        "a harness check's finished work is credited per journey or file and cell, so when timings change and the next plan packs its batches differently it never asks again for a journey or file in a cell where it has its runs, asks for every other for exactly the runs it lacks, once, and never credits a file a unit did not run",
      invariant: "gate-harness-credit-survives-a-re-pack",
    },
    "a-recorded-pass-counts-once": {
      title:
        "when a harness check's roster or requirement changes after some of its passes were recorded, the next plan asks each file or journey in each condition for exactly the passes it still lacks, and once those pass the check is done with every pass counted once",
      invariant: "gate-harness-pass-counts-once",
    },
    "admitted-when-every-member-has-its-runs": {
      title:
        "a harness check is admitted by a verdict only when every file or journey has in every condition the passes it was owed there, whatever the units that ran said they planned, and its progress counts each one's passes up to what it was owed",
      invariant: "gate-harness-admits-on-runs-owed",
    },
    "progress-counts-passes-earned": {
      title:
        "admission progress is the passes earned of the passes required, per kind, counting each recorded pass once up to what a journey and cell needs, so a journey with passes in a cell shows them even before the cell is finished",
      invariant: "gate-progress-counts-passes-earned",
    },
    "a-file-stays-admitted-when-re-sliced": {
      title:
        "a test or hosted test file is credited by the passes recorded for it in each condition, whatever the units it was cut into, so when measured costs change and the next plan slices it into more or fewer units it asks only for the passes still owed, a file the verdict counted admitted asks for nothing, and none of its new units can reuse a recorded unit's key",
      invariant: "gate-a-file-stays-admitted-when-re-sliced",
    },
    "a-failed-admission-says-what-failed": {
      title:
        "a failed admission's cause names the failing journey's own message without colour codes, names its condition in words, gives the exact command for that run with its cell and seed, and the proof status counts it as failed, not still to earn",
      invariant: "gate-a-failed-admission-says-what-failed",
    },
    "backlog-units-are-found-next-run": {
      title:
        "admission units that finish in the backlog after the verdict are recorded into the known store, so the next run's plan finds them done or failed and schedules none of them again",
      invariant: "gate-backlog-units-are-found-next-run",
    },
    "machine-report-carries-the-test-run": {
      title:
        "a machine's report fails a journey whose test failed after its own steps passed, and names its product's build or start error when nothing on the machine ran",
      invariant: "gate-machine-report-carries-the-test-run",
    },
  },
} as const satisfies TestFile;
