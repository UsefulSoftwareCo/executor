import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "app-data-call-turns",
  kind: "invariant",
  tests: {
    "one-start-at-a-time": {
      title:
        "calls that arrive together start in order, each after the ones before it had a chance to answer",
      invariant: "app-data-calls-start-in-turn",
    },
    "a-held-up-group-starts-in-turn": {
      title:
        "calls of other identities and calls that run alone, all held up by one call, start one at a time once it has answered, however long each takes to prepare",
      invariant: "app-data-held-up-calls-start-in-turn",
    },
    "starts-wait-for-the-network": {
      title:
        "while calls wait, every fourth start is followed by a confirmed write, also when storage fails, and a lone call waits for none",
      invariant: "app-data-waiting-calls-let-new-ones-in",
    },
    "waiting-handlers-hold-nobody-up": {
      title: "calls start although every call before them still waits for a later one",
      invariant: "app-data-running-calls-hold-no-turn",
    },
    "a-cancelled-call-gives-its-turn-away": {
      title: "a call cancelled while it waits never starts, and the calls behind it do",
      invariant: "app-data-cancelled-calls-never-start",
    },
    "a-call-cut-off-anywhere-blocks-nobody": {
      title:
        "a call cut off at any step on its way into the app leaves the next call free to start",
      invariant: "app-data-cut-off-calls-hold-no-turn",
    },
    "a-full-queue-refuses": {
      title:
        "webhook deliveries past the limit on what waits are refused before they start, also behind a call that runs alone, one call of any size is taken, and ordinary calls are never refused",
      invariant: "app-data-waiting-calls-stay-bounded",
    },
    "a-delivery-waits-while-somebody-waits-for-it": {
      title:
        "a webhook delivery whose turn comes after the longest wait is turned away unstarted, and an ordinary call runs however long it waited",
      invariant: "app-data-deliveries-start-in-time",
    },
    "waiting-writes-share-a-notice": {
      title:
        "writes that wait for each other set one alarm, each counts as a change, and a later write sets its own, also when the last ones were cancelled or the data was erased",
      invariant: "app-data-changes-are-never-forgotten",
    },
    "an-owed-change-waits-for-no-writer": {
      title:
        "a change whose announcement failed is announced by the next alarm, also while other writes wait behind a long read",
      invariant: "app-data-owed-changes-wait-for-no-writer",
    },
    "a-reset-object-ends-itself": {
      title:
        "when Cloudflare has reset the object's storage, deliveries that wait or still come are turned away unstarted, and the object ends",
      invariant: "app-data-reset-objects-end",
    },
    "a-reset-answers-calls-not-let-in": {
      title:
        "when Cloudflare has reset the object's storage, deliveries that another call keeps out are turned away before the object ends",
      invariant: "app-data-reset-objects-answer-everyone",
    },
    "a-reset-ends-waits-for-storage": {
      title:
        "when Cloudflare has reset the object's storage, a delivery whose own read never ends is turned away, and so are those behind it",
      invariant: "app-data-reset-objects-wait-for-no-storage",
    },
    "a-reset-stops-calls-about-to-start": {
      title:
        "a call that was prepared before Cloudflare reset the object's storage, and not yet started, never starts",
      invariant: "app-data-reset-objects-start-nothing",
    },
    "waiting-calls-share-a-start": {
      title:
        "an app restarts for a lone call, not for calls that were already waiting, and after at most a hundred calls that could have had their own",
      invariant: "app-data-restarts-wait-for-the-queue",
    },
  },
} as const satisfies TestFile;
