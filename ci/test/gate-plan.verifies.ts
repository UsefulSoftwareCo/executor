import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-gate-plan",
  kind: "invariant",
  tests: {
    "a-hand-run-fits-its-machine": {
      title:
        "an admission unit run by hand with --sized-to-this-machine is sized from the memory and CPUs of the machine it is on, refused when one run cannot fit, saying so in its first line, and refused inside the gate's own jobs; and any journeys unit, planned or by hand, is refused before anything runs when its --out is inside a git checkout",
      invariant: "gate-a-hand-run-fits-its-machine",
    },
    "a-re-run-keeps-its-clock": {
      title:
        "for any attempt and any delay between the push and a re-run, the attempt's clock starts at the push for attempt 1 and at the attempt's own start after it, the plan hands it to the units, an awaited unit planned to fit gets its planned time, and the planner plans the same machines as for a first run",
      invariant: "gate-a-re-run-keeps-its-clock",
    },
    "plans-what-a-change-reaches": {
      title:
        "a journey is planned exactly when the change reaches its product code or its own files, and a checkpoint is expected to change exactly when its recorded tree was modified",
      invariant: "gate-plans-what-a-change-reaches",
    },
    "harness-check-covers-every-file": {
      title:
        "a harness change's pooled check runs the pooled number of runs, or one for each file when there are more, gives every file a run and each as many as any other give or take one, spreads each file's runs evenly over the conditions, gives each condition between every file's share rounded down and rounded up, plans the same conditions whatever order the files come in, and a batch of files never outgrows a unit",
      invariant: "gate-harness-check-covers-every-file",
    },
    "a-slice-key-names-its-slice": {
      title:
        "when measured costs change and a harness check's members are cut into differently sized slices, two units share a cache key only when they are the same slice: the same members in the same cell with the same credit, runs owed, slice index and size",
      invariant: "gate-a-slice-key-names-its-slice",
    },
    "harness-check-fills-the-backlog": {
      title:
        "whatever the admission budget, a harness check's waiting units fill the backlog to its cap after the budget's units are chosen, while every other unit stays within the budget",
      invariant: "gate-harness-check-fills-the-backlog",
    },
    "a-roster-change-moves-only-its-member": {
      title:
        "adding or removing one file or journey of a harness check leaves every other one in the conditions it had: each keeps the runs it had in each condition up to its new count, and exactly its conditions when its count is unchanged",
      invariant: "gate-a-roster-change-moves-only-its-member",
    },
    "the-backlog-fits-one-matrix": {
      title:
        "whatever the admission budget, awaited or not and sampled or not, the backlog holds no more units than one matrix takes and the units run now no more than their cap, and every pending unit is scheduled or counted as deferred",
      invariant: "gate-the-backlog-fits-one-matrix",
    },
    "journey-batches-ask-what-they-owe": {
      title:
        "a journey with passes recorded in a cell is asked there for exactly the passes it still lacks, whatever the journeys batched with it lack",
      invariant: "gate-journey-batches-ask-what-they-owe",
    },
    "admission-units-cover-every-run": {
      title:
        "a file's admission units add up to every run the matrix needs, and each fits its own budget, the backlog's only when one wave is longer than its kind's",
      invariant: "gate-admission-units-cover-every-run",
    },
    "admission-runs-only-unfinished-units": {
      title:
        "admission schedules every unfinished unit and no finished one, and nothing more for a file that already failed",
      invariant: "gate-admission-runs-only-unfinished-units",
    },
    "journey-key-follows-what-it-reaches": {
      title:
        "editing one journey's statements, a helper, a support module or a declaration changes the key of exactly the journeys that reach it",
      invariant: "gate-journey-key-follows-what-it-reaches",
    },
    "journey-admission-covers-every-run": {
      title:
        "each hosted journey's unfinished cells get every run they lack, in single-product units that fit the budget, and nothing for a failed or unfinishable cell",
      invariant: "gate-journey-admission-covers-every-run",
    },
    "admission-runs-each-own-seed": {
      title:
        "every run of an admission unit gets its own seed from the unit and the run's number, the same again for the same unit, and an inherited LAB_SEED is said to be ignored",
      invariant: "gate-admission-runs-each-own-seed",
    },
    "pull-request-base-is-the-base-as-merged": {
      title:
        "a pull request's merge commit is compared with its first parent, the base as merged, however far the base moved after the branch was cut",
      invariant: "gate-pull-request-base-is-the-base-as-merged",
    },
    "generated-data-is-not-harness": {
      title:
        "the generated behavior list, the feature map and other journeys' recordings plan no journey and key no admission; only the harness's machinery does",
      invariant: "gate-journey-harness-is-machinery",
    },
    "tests-and-breaks-are-not-product-code": {
      title:
        "a test file or a break patch under a product's directory plans neither every journey nor the hosted tests; a hosted test file still plans the hosted tests",
      invariant: "gate-tests-are-not-product-code",
    },
    "late-verdict-names-its-cause": {
      title:
        "a verdict past its limit names the last job it waited for and that job's step most over what the same step takes on the other machines of its kind",
      invariant: "gate-late-verdict-names-its-cause",
    },
    "removing-a-journey-leaves-its-neighbours": {
      title:
        "taking a journey and its declaration out of a file leaves every other journey's key in that file as it was, even where their text names the one taken out",
      invariant: "gate-removing-a-journey-leaves-its-neighbours",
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
    "the-schedule-can-change-mid-admission": {
      title:
        "the admission's schedule (passes required, per-run caps) sits outside the journeys' key: a journey is asked for exactly the passes it lacks in each cell, one that earned enough is reused, and a cap changes only how many units a run schedules",
      invariant: "gate-the-schedule-can-change-mid-admission",
    },
    "a-memory-refusal-is-never-a-failed-run": {
      title:
        "a journeys run the memory check refuses is classed as refused for memory, never as a failed run",
      invariant: "gate-a-memory-refusal-is-never-a-failed-run",
    },
    "plan-and-command-agree-on-memory": {
      title:
        "for every planned journeys unit, the runs the command starts at once equal the plan's, and their memory shares fit the admission machine less its reserve",
      invariant: "gate-plan-and-command-agree-on-memory",
    },
    "a-sample-admits-one-of-each": {
      title:
        "an admission sample schedules exactly one pending unit for each kind (test file, hosted test file, Local, Cloud and self-host journey, harness check) in each cell load, the awaitable ones now and the rest in the backlog, and defers every other unit",
      invariant: "gate-a-sample-admits-one-of-each",
    },
    "starts-are-priced-from-measurement": {
      title:
        "a hosted journey's run is priced with the slowest of its cell's last five measured product starts, a cautious start where none was measured, and in a starved Cloud cell with starts one at a time, so no unit is planned to need more than its budget",
      invariant: "gate-starts-are-priced-from-measurement",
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
        "journey machines are planned from each pool's measured start, setup and fixed cost on each side, so every machine on either side is planned to end by the verdict's clock, unless the pool already has a machine per journey",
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
    "pooled-check-fits-a-run": {
      title:
        "a pooled check plans no batch whose one run cannot fit its budget, counts each file's setup as well as its tests, and once a batch was cut for running long, splits its files so no unit gets more than fits",
      invariant: "gate-pooled-check-fits-a-run",
    },
    "admission-ends-by-the-verdicts-clock": {
      title:
        "an awaited admission unit ends by one moment counted from the push, whenever it started, and never later than its own budget",
      invariant: "gate-admission-ends-by-the-verdicts-clock",
    },
    "a-push-to-the-base-plans-no-admission": {
      title:
        "a push to the base branch plans no admission and runs its journeys on the merged commit only; every other run plans admission and both sides",
      invariant: "gate-a-push-to-the-base-plans-no-admission",
    },
    "failed-admission-clears-on-new-commit": {
      title:
        "a failed admission unit stays latched on the tested commit that failed it, clears on any new commit (along with legacy unscoped failures), and keeps passed and unfinishable units across commits",
      invariant: "gate-failed-admission-clears-on-new-commit",
    },
    "recordings-do-not-readmit-journeys": {
      title:
        "changing a journey's recorded aria snapshots leaves its admission slice key unchanged, while editing the journey's own source still changes it",
      invariant: "gate-recordings-do-not-readmit-journeys",
    },
    "harness-lockfile-ignores-product-deps": {
      title:
        "the harness admission digest ignores workspace version bumps, product dependencies, and product patches while still changing on any harness package, transitive harness dependency, or harness patch change",
      invariant: "gate-harness-lockfile-ignores-product-deps",
    },
  },
} as const satisfies TestFile;
