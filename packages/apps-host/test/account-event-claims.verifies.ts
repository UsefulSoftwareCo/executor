import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-account-event-claims",
  kind: "invariant",
  tests: {
    "stale-result-after-takeover-changes-nothing": {
      title:
        "a hook result recorded with a claim another delivery has since taken over changes nothing: a linked event stays pending under the newer claim with no attempt counted, no retry scheduled and no profile recorded, an unlink keeps its link; a takeover tried while a result is being recorded is refused; and only the newer claim's result is recorded",
      invariant: "apps-account-event-stale-result-changes-nothing",
    },
    "unlink-finalized-with-its-link": {
      title:
        "an unlink's result and the removal of its link are recorded together: when the link cannot be removed, the event stays pending under the same claim with no attempt counted and the link stays, and once it can, the event is delivered and the link is gone",
      invariant: "apps-account-event-unlink-finalized-with-its-link",
    },
    "start-claims-only-what-it-may-run": {
      title:
        "starting an event claims it only once it is due, and an unlink only while enough of its claim is left to run a hook and record the result: every start gets a claim no earlier start held, an unlink's takeover keeps its first start's deadline, and the time it reports left falls as that deadline nears",
      invariant: "apps-account-event-start-claims-only-what-it-may-run",
    },
    "unreached-claim-released-only-by-its-holder": {
      title:
        "a claim whose hook never ran is released only with that claim: releasing with another claim, twice, or after another delivery took the event over changes nothing, and a released event is due again at once with no attempt counted",
      invariant: "apps-account-event-release-only-own-claim",
    },
  },
} as const satisfies TestFile;
