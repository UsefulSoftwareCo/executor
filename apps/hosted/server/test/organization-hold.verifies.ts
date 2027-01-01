import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-organization-hold",
  kind: "invariant",
  tests: {
    "a-deletion-holds-only-with-a-period": {
      title:
        "deleting an organization starts its removal at once, and holds the organization only where a period is set",
      invariant: "organization-deletion-holds-only-with-a-period",
    },
    "a-hold-is-kept-until-its-date": {
      title:
        "holding a deleted organization records who deleted it and when it may be erased, holding it again changes nothing, and a later deletion gets a run of its own",
      invariant: "organization-hold-keeps-its-first-record",
    },
    "a-hold-ends-only-its-own-billing": {
      title:
        "a held organization's billing is cancelled at once and again after every earlier checkout has ended, also when its emails can't be started, but not once it was restored or deleted again",
      invariant: "organization-hold-cancels-only-its-own-billing",
    },
    "a-held-organization-is-never-erased": {
      title:
        "a run that erases an organization stops at its first step while the organization is held, and still does when the organization returns before the step is tried again",
      invariant: "held-organization-is-never-erased",
    },
  },
} as const satisfies TestFile;
