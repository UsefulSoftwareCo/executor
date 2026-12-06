import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-verdict-rules",
  kind: "invariant",
  tests: {
    "a-failure-that-does-not-follow-the-change-says-so": {
      title:
        "a failed verdict says when a failing journey passed on the same commit's other run with the same product and journey code, and says at workspace level whether the change touches a failing test, its workspace or a workspace it depends on, naming what it touches",
      invariant: "verdict-a-failure-that-does-not-follow-the-change-says-so",
    },
    "an-artifact-report-is-the-asked-attempts": {
      title:
        "the verdict reads a run's gate-report artifact only when it was made by the attempt it judges, and otherwise says that report is gone, since GitHub removes earlier attempts' artifacts when every job is re-run",
      invariant: "verdict-an-artifact-report-is-the-asked-attempts",
    },
    "a-re-run-is-timed-from-its-own-start": {
      title:
        "a re-run's verdict is timed from the re-run's own start and says it is a re-run, so a slow re-run is late by its own time and never by the delay since the push, and only a commit's first attempt is a sample of the verdict's time on the scoreboard",
      invariant: "verdict-a-re-run-is-timed-from-its-own-start",
    },
    "no-verdict-says-what-resolves-it": {
      title:
        "a run with no verdict says which kind it is: results that could not be read are judged again by re-running the gate job, and machines that did not run must run again, which the command, the status and the comment all say alike",
      invariant: "verdict-no-verdict-says-what-resolves-it",
    },
    "only-the-asked-commit": {
      title:
        "a verdict is printed only for the commit asked about: another commit's or run's report is never read, and a newer push ends the wait as superseded",
      invariant: "verdict-only-for-the-asked-commit",
    },
    "outcome-from-the-gate-job": {
      title:
        "the outcome and its exit code follow the gate job, then the stored report or the run's gate report, then the job's annotations",
      invariant: "verdict-outcome-from-the-gate-job",
    },
    "one-entry-per-cause": {
      title:
        "a failure prints one entry per cause, a machine whose journeys did not run as one, at most twenty, and one line for every pending admission; a pass prints the same few lines however much ran",
      invariant: "verdict-one-entry-per-cause",
    },
    "no-fail-without-a-cause": {
      title:
        "a fail is printed only with a cause the tool read; with none readable it is no verdict, and the agent is not told to fix its code",
      invariant: "verdict-no-fail-without-a-cause",
    },
    "stored-report-only-with-its-hash": {
      title:
        "the gate's report in a stored proof is read only when its hash and size are the manifest's and it is the proof's own commit and run",
      invariant: "verdict-stored-report-only-with-its-hash",
    },
    "answer-from-the-asked-run": {
      title:
        "with a pull request run and a push run on one commit, the verdict is the asked run's alone, and until that run has a check the tool waits",
      invariant: "verdict-answer-from-the-asked-run",
    },
    "proof-of-the-asked-run": {
      title:
        "with both runs' proof statuses on one commit, the stored proof read is the asked run's, and a stored proof of the other run is skipped",
      invariant: "verdict-proof-of-the-asked-run",
    },
    "github-hiccups-do-not-end-a-wait": {
      title:
        "a 5xx, 429, rate-limited 403 or dropped connection is tried again within the wait's bound and reported once; any other answer, or the bound spent, ends the wait and says which",
      invariant: "verdict-github-hiccups-do-not-end-a-wait",
    },
    "github-outage-ends-with-the-bound": {
      title:
        "while GitHub keeps failing, attempts go on exactly until another would pass the wait's bound, then the wait ends naming the attempts",
      invariant: "verdict-github-outage-ends-with-the-bound",
    },
    "wait-is-bounded": {
      title:
        "an undecided wait gives up at --max with the command that resumes it, and never before",
      invariant: "verdict-wait-is-bounded",
    },
  },
} as const satisfies TestFile;
