import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-unlink-out-of-requests",
  kind: "invariant",
  tests: {
    "unlink-out-of-requests-is-delivered-again": {
      title:
        "an unlink hook result that says its copy ran out of outbound requests leaves the event pending and the link unlinking, due again after the first retry wait, and a later ok result delivers it and removes the link; an unlink whose member's credential was withheld keeps saying so through the retry and ends failed",
      invariant: "apps-unlink-out-of-requests-is-delivered-again",
    },
    "unlink-out-of-requests-gives-up-after-its-retries": {
      title:
        "an unlink whose hook keeps coming back SubrequestBudget is due again, through the event store's own due list, only after each production retry wait, is retried only while another try still fits in the time an unlink may take, then ends failed saying it gave up and the link is removed, before the reaper would expire it",
      invariant: "apps-unlink-out-of-requests-bounded",
    },
  },
} as const satisfies TestFile;
