import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "app-cache-stored-size",
  kind: "invariant",
  tests: {
    "same-size-rewrites-leave-usage-alone": {
      title:
        "rewriting entries at the same size changes each entry once and its expiry still moves, while new and resized entries also change the usage row",
      invariant: "app-cache-same-size-rewrites-skip-usage",
    },
    "same-size-rewrites-write-two-rows": {
      title:
        "in workerd a same-size rewrite writes two rows per entry, a resize three and a new entry four",
      invariant: "app-cache-same-size-rewrites-write-two-rows",
    },
    "usage-matches-stored-values": {
      title:
        "usage equals the bytes and count of the stored values after any commands, including same-size changes, resizes, lease-only rows and expired rows",
      invariant: "app-cache-usage-matches-stored-values",
    },
    "size-limits-refuse-growth": {
      title:
        "a full cache takes same-size rewrites, refuses growth past the entry limit and removes its oldest entry to stay within the total limit",
      invariant: "app-cache-size-limits-refuse-growth",
    },
  },
} as const satisfies TestFile;
