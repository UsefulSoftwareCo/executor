import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-gate-plan",
  kind: "invariant",
  tests: {
    "a-re-run-keeps-its-clock": {
      title:
        "for any attempt and any delay between the push and a re-run, the attempt's clock starts at the push for attempt 1 and at the attempt's own start after it, is handed on within the attempt, and the planner plans the same machines as for a first run",
      invariant: "gate-a-re-run-keeps-its-clock",
    },
    "plans-what-a-change-reaches": {
      title:
        "a journey is planned exactly when the change reaches its product code or its own files, and a checkpoint is expected to change exactly when its recorded tree was modified",
      invariant: "gate-plans-what-a-change-reaches",
    },
    "pull-request-base-is-the-base-as-merged": {
      title:
        "a pull request's merge commit is compared with its first parent, the base as merged, however far the base moved after the branch was cut",
      invariant: "gate-pull-request-base-is-the-base-as-merged",
    },
    "generated-data-is-not-harness": {
      title:
        "the generated behavior list, the feature map and other journeys' recordings plan no journey and are no input of the journeys harness key; only the harness's machinery is",
      invariant: "gate-journey-harness-is-machinery",
    },
    "tests-and-breaks-are-not-product-code": {
      title:
        "a test file or a break patch under a product's directory plans neither every journey nor the hosted tests; a hosted test file still plans the hosted tests",
      invariant: "gate-tests-are-not-product-code",
    },
    "apps-2-tests-run-for-what-they-load": {
      title:
        "the apps 2 tests are planned exactly when a file of packages/apps-next or one its tests load from outside it changed, and every such outside file is in that list",
      invariant: "gate-apps-2-tests-run-for-what-they-load",
    },
    "nothing-a-journey-loads-is-unplanned": {
      title:
        "every file the products, the lab and the journeys import by a relative path, however indirectly, plans at least one journey when it changes alone, and every file that the hosted products or the commands that run their tests import plans the hosted tests",
      invariant: "gate-nothing-a-journey-loads-is-unplanned",
    },
    "late-verdict-names-its-cause": {
      title:
        "a verdict past its limit names the last job it waited for and that job's step most over what the same step takes on the other machines of its kind",
      invariant: "gate-late-verdict-names-its-cause",
    },
    "verdict-follows-the-plan": {
      title:
        "an empty plan with passing checks passes, a change to proof code never passes, and a failed check fails",
      invariant: "proof-verdict-follows-the-plan",
    },
    "flake-recorded-on-disagreement": {
      title:
        "the flake watch records an event exactly when a step or a test gives another outcome than the one recorded for the same inputs",
      invariant: "gate-flake-recorded-on-disagreement",
    },
    "only-a-recorded-promise-can-be-broken": {
      title:
        "a before that differs fails only an unchanged recording; a recording the change added or a harness it altered shows the difference without failing",
      invariant: "gate-only-a-recorded-promise-can-be-broken",
    },
    "contract-diff-bounded-in-manifest": {
      title:
        "the manifest keeps at most 30 lines of each surface's contract diff, with its true counts, and names the file with the rest",
      invariant: "proof-contract-diff-bounded-in-manifest",
    },
    "stale-costs-get-a-margin": {
      title:
        "when none of a pool's last five measured runs was under the current journeys harness, its machines are planned with a margin on their fixed cost and journeys, so the first runs after a harness change keep the verdict's clock",
      invariant: "gate-stale-costs-get-a-margin",
    },
    "machines-start-after-the-plan": {
      title:
        "journey machines are planned to start when the plan is made plus the slowest pickup of the last five runs, with the slowest of their setup and fixed costs, so each ends by the verdict's clock and a later plan never gets fewer machines",
      invariant: "gate-machines-start-after-the-plan",
    },
    "machines-finish-by-the-verdicts-clock": {
      title:
        "journey machines are planned from each pool's measured start, setup and fixed cost, so every machine is planned to end by the verdict's clock, unless the pool already has a machine per journey",
      invariant: "gate-machines-finish-by-the-verdicts-clock",
    },
    "inputs-job-is-said-not-judged": {
      title:
        "the verdict says when the machine inputs job failed or was cancelled, naming the step, and says it does not change the verdict; a job that passed, was skipped, is still running or is absent adds nothing",
      invariant: "gate-inputs-job-is-said-not-judged",
    },
    "machine-report-records-the-image-wait": {
      title:
        "a journey machine's report carries the self-host image wait its run recorded, in whole milliseconds; with nothing recorded it carries no wait, and says so as a finding when the machine ran self-host journeys",
      invariant: "gate-machine-report-records-the-image-wait",
    },
    "harness-lockfile-ignores-product-deps": {
      title:
        "the journeys harness digest ignores workspace version bumps, product dependencies, and product patches while still changing on any harness package, transitive harness dependency, or harness patch change",
      invariant: "gate-harness-lockfile-ignores-product-deps",
    },
  },
} as const satisfies TestFile;
