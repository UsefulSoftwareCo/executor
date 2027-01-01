import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-organization-emails",
  kind: "invariant",
  tests: {
    "owners-are-told-at-once-and-reminded": {
      title:
        "the owners of a deleted organization get one email at once and one three days before it is erased, and nobody else does",
      invariant: "owners-of-a-held-organization-are-told-and-reminded",
    },
    "a-restore-ends-the-emails": {
      title: "an organization that was restored or is erased early gets no reminder",
      invariant: "a-restored-organization-gets-no-reminder",
    },
    "owners-are-told-once-it-is-erased": {
      title:
        "the people who owned an organization are told once it is erased, and only when it was on hold before",
      invariant: "former-owners-are-told-only-once-it-is-erased",
    },
    "one-refused-email-stops-no-other": {
      title:
        "an email that can't be sent is reported without its address, and the others still go out; a date that can't be read is read again",
      invariant: "a-refused-organization-email-stops-no-other",
    },
    "the-run-keeps-no-name-or-address": {
      title: "what the run that sends the emails saves holds no name and no address",
      invariant: "organization-emails-save-no-names",
    },
  },
} as const satisfies TestFile;
