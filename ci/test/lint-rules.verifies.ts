import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-lint-rules",
  kind: "check",
  tests: {
    "module-level-mutable-state": {
      title: "a module-level let in product code is refused",
      check: "executor/no-module-level-mutable-state",
    },
    "manual-effect-runtime-in-tests": {
      title: "a test that runs an Effect by hand is refused",
      check: "executor/no-manual-effect-runtime-in-tests",
    },
    "shared-wait-in-worker-initialization": {
      title: "a Deferred made in a Cloud Worker's initialization is refused",
      check: "executor/no-shared-wait-in-worker-initialization",
    },
    "shared-wait-in-module-state": {
      title: "a Deferred made in the module state of code that runs in a Worker is refused",
      check: "executor/no-shared-wait-in-module-state",
    },
    "proof-forgery": {
      title: "asserting a hosted server value to be a proof is refused",
      check: "executor/no-proof-forgery",
    },
    "account-middleware-through-helper": {
      title: "attaching account middleware without requireAccount is refused",
      check: "executor/account-middleware-through-helper",
    },
    "exportable-schema-pattern": {
      title: "a schema pattern without the u flag is refused",
      check: "executor/exportable-schema-pattern",
    },
    "authored-code-through-adapter": {
      title: "framework code waiting on a Promise outside fromPromise is refused",
      check: "executor/authored-code-through-adapter",
    },
    "secure-context-api": {
      title: "dashboard code calling crypto.randomUUID is refused",
      check: "executor/no-secure-context-api",
    },
    "url-static-parse": {
      title: "dashboard code calling URL.parse is refused",
      check: "executor/no-url-static-parse",
    },
    "sync-stdio-write": {
      title: "product code writing stdout synchronously is refused",
      check: "executor/no-sync-stdio-write",
    },
    comments: {
      title: "a prose comment is refused",
      check: "executor/no-comments",
    },
    "test-waiting": {
      title: "a test that sleeps on a timer is refused",
      check: "executor/no-test-waiting",
    },
    "test-wall-clock": {
      title: "a test that reads Date.now is refused",
      check: "executor/no-test-wall-clock",
    },
    "test-timeout-or-retry": {
      title: "a test that retries is refused",
      check: "executor/no-test-timeout-or-retry",
    },
    "skipped-or-focused-tests": {
      title: "a skipped test is refused",
      check: "executor/no-skipped-or-focused-tests",
    },
    "pixel-assertions": {
      title: "a screenshot comparison in a test is refused",
      check: "executor/no-pixel-assertions",
    },
    "journey-through-harness": {
      title: "a journey with its own step timeout is refused",
      check: "executor/journey-through-harness",
    },
    "loading-query-through-settles": {
      title: "a dashboard query that does not pass through settles is refused",
      check: "executor/loading-counts-as-settling",
    },
    "loading-fetch-through-settles": {
      title:
        "a dashboard atom made from a browser fetch that does not pass through settles is refused",
      check: "executor/loading-counts-as-settling",
    },
    "loading-effect-through-settles": {
      title:
        "a dashboard atom made straight from an Effect that does not pass through settles is refused",
      check: "executor/loading-counts-as-settling",
    },
    "leaving-through-settle": {
      title: "a dashboard navigation that leaves the document outside leaveDocument is refused",
      check: "executor/loading-counts-as-settling",
    },
    "run-through-settled": {
      title: "a dashboard Effect run as a promise outside runSettled is refused",
      check: "executor/loading-counts-as-settling",
    },
    "loading-mutation-through-settled": {
      title: "a dashboard mutation called as a promise outside useSettled is refused",
      check: "executor/loading-counts-as-settling",
    },
    "lab-browser-as-person": {
      title: "the lab opening a browser context outside person-browser.ts is refused",
      check: "executor/lab-browser-as-person",
    },
    "harness-requests-on-fresh-connections": {
      title: "harness code calling fetch's shared keep-alive pool is refused",
      check: "executor/harness-requests-on-fresh-connections",
    },
    "one-name-per-layer": {
      title: "an infrastructure file named like an implementation file is refused",
      check: "executor/one-name-per-layer",
    },
    "through-surface": {
      title: "a test importing node:fs is refused",
      check: "test-policy/through-surface",
    },
    "no-browser-in-tests": {
      title: "an in-process test launching the lab's browser is refused",
      check: "test-policy/no-browser-in-tests",
    },
    "declares-what-it-verifies": {
      title: "a test registered with vitest's it instead of tests() is refused",
      check: "test-policy/declares-what-it-verifies",
    },
    "product-branch-flag": {
      title: "a shared package branching on isCloud is refused",
      check: "executor/no-product-branch-flag",
    },
    "sdk-promise-import": {
      title: "product code importing createExecutor from @executor-js/sdk is refused",
      check: "executor/no-sdk-promise-import",
    },
    "effect-in-author-apps": {
      title: "a demo app importing effect directly is refused",
      check: "executor/no-effect-in-author-apps",
    },
    "custom-fetch-builds-a-fresh-client": {
      title: "a custom fetch provided to the shared FetchHttpClient.layer is refused",
      check: "executor/custom-fetch-builds-a-fresh-client",
    },
  },
} as const satisfies TestFile;
