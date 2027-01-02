import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-organization-restore",
  kind: "invariant",
  tests: {
    "only-an-owner-holds-and-restores": {
      title:
        "only an owner of an organization can put it on hold, see it among the held ones and restore it",
      invariant: "only-an-owner-restores-an-organization",
    },
    "only-a-hold-is-restored": {
      title:
        "only an organization still on hold is listed and restored, and only by an answer to that same deletion",
      invariant: "only-a-held-organization-is-restored",
    },
    "an-owner-erases-a-hold-early": {
      title:
        "only an owner can have a held organization erased before its date, and it can't be restored afterwards",
      invariant: "only-an-owner-erases-a-hold-early",
    },
    "the-last-owner-leaves-nothing-on-hold": {
      title:
        "deleting the account of a held organization's last owner erases it, and it stays on hold when anyone else leaves",
      invariant: "a-hold-ends-with-its-last-owner",
    },
    "a-hold-is-erased-when-due": {
      title:
        "a held organization's erase starts only on its date and 14 full days after its deletion",
      invariant: "a-hold-is-erased-only-when-due",
    },
    "due-holds-are-erased-a-few-at-a-time": {
      title:
        "when many held organizations are due at once, at most five begin in an hour and 100 in a day, the longest overdue first, and the rest follow",
      invariant: "due-holds-are-erased-a-few-at-a-time",
    },
  },
} as const satisfies TestFile;
