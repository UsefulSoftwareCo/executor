import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-copy-subrequests",
  kind: "invariant",
  tests: {
    "spent-copy-is-replaced-and-its-work-resumes": {
      title:
        "an app copy whose stored request is always in flight and keeps fetching is let go at the hard allowance with no call into the app, and a new copy started through a counted wake runs the request again from its start, repeating the write it made before its reply was stored",
      invariant: "apps-copy-let-go-before-subrequests-run-out",
    },
    "quiet-copy-is-let-go-at-the-quiet-allowance": {
      title:
        "an app copy whose calls check files is let go once it has made the quiet allowance, at a moment with no call open and no stored work in flight, before the hard allowance, so calls to the host count toward the copy as fetches do",
      invariant: "apps-copy-let-go-at-a-quiet-moment",
    },
    "open-call-is-cut-off-past-the-hard-allowance": {
      title:
        "a call held open keeps a fetching copy past its quiet allowance; at the hard one the host lets the copy go within its drain time, cutting the call off long before it would end and saying why",
      invariant: "apps-copy-let-go-with-calls-open-is-bounded",
    },
    "let-go-leaves-unhanded-events-for-the-next-copy": {
      title:
        "events a copy emitted while a call held it open are not handed over while the copy is let go at the hard allowance; the let-go row says they stay in the outbox, and the next copy hands them over after it starts",
      invariant: "apps-copy-let-go-leaves-events-for-the-next-copy",
    },
  },
} as const satisfies TestFile;
