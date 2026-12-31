import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-proof-trust",
  kind: "invariant",
  tests: {
    "one-verdict-everywhere": {
      title:
        "when the gate decided, the manifest, the status's first word and the comment's first line all carry its verdict, and needing the full-send review is a qualifier on it, never a verdict of its own",
      invariant: "proof-one-verdict-everywhere",
    },
    "refused-only-when-the-store-refuses": {
      title:
        "a run says the store is behind only when the store refused its manifest and runs a contract this run's history replaced; a newer or unknown store is named as newer",
      invariant: "proof-store-decides-by-decoding",
    },
    "comment-bounded-for-any-plan": {
      title:
        "the proof comment stays within its fixed size for a plan of any size, however long its captions, details and paths",
      invariant: "proof-comment-bounded-for-any-plan",
    },
    "verdict-follows-evidence": {
      title:
        "a proof's verdict follows from its evidence, and a manifest stating another is rejected",
      invariant: "proof-verdict-follows-evidence",
    },
    "upload-only-from-its-run": {
      title: "a bundle is accepted only from the run the manifest names",
      invariant: "proof-upload-only-from-its-run",
    },
    "token-only-for-proof-audience": {
      title: "a token is accepted only from the issuer's key and for the proof audience",
      invariant: "proof-token-only-for-proof-audience",
    },
  },
} as const satisfies TestFile;
