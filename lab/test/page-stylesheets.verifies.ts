import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-page-stylesheets",
  kind: "invariant",
  tests: {
    "survive-a-closing-connection": {
      title:
        "every stylesheet the harness serves the page reaches it rewritten, from a server that resets any connection on its second request",
      invariant: "page-stylesheets-never-ride-a-reused-connection",
    },
    "failure-fails-the-step-at-once": {
      title:
        "a stylesheet the harness cannot fetch fails the step that loads it at once, naming the request and the error",
      invariant: "page-request-failure-fails-the-step-at-once",
    },
  },
} as const satisfies TestFile;
