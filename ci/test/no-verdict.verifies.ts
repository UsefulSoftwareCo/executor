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
    "a-cloud-worker-death-names-the-cause": {
      title:
        "a Cloud worker that dies and is replaced during a run fails the change with its name, reason and time named first, and marks every journey that failed from then on as failed while it was replaced",
      invariant: "gate-a-cloud-worker-death-names-the-cause",
    },
    "hosted-failures-name-the-test": {
      title:
        "a failing hosted tests step lists each failed test or file first, with its first error line and a replay through bun run test:hosted with the run's seed, zone and locale, before the log's last lines",
      invariant: "gate-hosted-failures-name-the-test",
    },
    "a-re-run-reads-its-own-reports": {
      title:
        "every report artifact is named for the attempt that made it, so each attempt's gate and proof read exactly that attempt's reports and evidence, even when a later attempt has fewer journey machines than an earlier one, and never the final gate report",
      invariant: "gate-a-re-run-reads-its-own-reports",
    },
    "head-product-failure-fails-the-change": {
      title:
        "a product that did not build or start fails the change, naming its error and how to reproduce it, and counts as something that ran and failed",
      invariant: "gate-head-product-failure-fails-the-change",
    },
    "machine-report-carries-the-test-run": {
      title:
        "a machine's report fails a journey whose test failed after its own steps passed, and names its product's build or start error when nothing on the machine ran",
      invariant: "gate-machine-report-carries-the-test-run",
    },
  },
} as const satisfies TestFile;
