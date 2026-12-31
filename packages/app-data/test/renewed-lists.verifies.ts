import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "app-data-renewed-lists",
  kind: "invariant",
  tests: {
    "renewals-keep-their-own-list": {
      title:
        "a list made from catalogs reloaded after they expired is kept, day after day, whether or not the catalogs changed",
      invariant: "app-data-renewed-list-is-kept",
    },
    "older-lists-are-discarded": {
      title:
        "the command that clears expired values discards the lists begun by the last of their expiries and refuses them from then on",
      invariant: "app-data-expiry-discards-older-lists",
    },
    "changes-discard-every-earlier-list": {
      title:
        "a replaced value, an invalidation and an explicit refresh discard every list begun until then, also when the same command clears an expired value",
      invariant: "app-data-changes-discard-until-now",
    },
    "leases-hold-expiry-back": {
      title:
        "a value a lease kept readable past its expiry discards the lists begun until the lease lapsed or was released",
      invariant: "app-data-expiry-waits-for-leases",
    },
    "no-list-outlives-its-values": {
      title:
        "after any history, no kept list and no reader that looked again holds a value the cache has dropped, and none is older than under the rule that discarded every list at each clearing",
      invariant: "app-data-lists-never-outlive-values",
    },
  },
} as const satisfies TestFile;
