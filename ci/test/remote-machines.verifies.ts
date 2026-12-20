import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-remote-machines",
  kind: "invariant",
  tests: {
    "sweep-takes-only-stopped": {
      title:
        "a sweep deletes only this repository's machines that have stopped, never one that is up under any state word",
      invariant: "remote-sweep-takes-only-stopped-machines",
    },
    "delete-only-own-checkout": {
      title:
        "deleting a machine succeeds only from the checkout that started it, and a refusal names the checkout it belongs to",
      invariant: "remote-delete-only-from-its-own-checkout",
    },
  },
} as const satisfies TestFile;
