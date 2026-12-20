import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-test-stage-deploy-decision",
  kind: "invariant",
  tests: {
    "another-owner-cannot-take-a-preview": {
      title:
        "redeploying a registered slug under another owner is refused, naming both owners, exactly when the slug is a retained PR preview eviction may remove; a registered slug otherwise evicts nothing",
      invariant: "cloud-test-stage-preview-keeps-its-owner",
    },
    "no-evict-refuses-any-needed-eviction": {
      title:
        "with --no-evict, a deploy that would need any eviction is refused, naming the stages it would evict and whether it would still go past the limit, and one that needs none goes ahead",
      invariant: "cloud-test-stage-no-evict-refuses-any-eviction",
    },
    "too-few-evictable-stages-are-said": {
      title:
        "a deploy or plan announces each stage it evicts, and says, as deploy or as plan, when too few stages are evictable to stay within the limit",
      invariant: "cloud-test-stage-says-when-too-few-are-evictable",
    },
    "a-changed-candidate-is-not-torn-down": {
      title:
        "a stage eviction chose is torn down only if, read again after its lock, its creation time, owner, database and retention are unchanged and it is still evictable",
      invariant: "cloud-test-stage-eviction-rechecks-after-the-lock",
    },
  },
} as const satisfies TestFile;
