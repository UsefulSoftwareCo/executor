import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-idle-let-go",
  kind: "invariant",
  tests: {
    "idle-copy-let-go-once-across-host-restart": {
      title:
        "an app copy with nothing due after its call is let go once when its idle hold ends, though the platform restarted the app host object during the hold, and no copy is started again until the next call, which starts one after the idle let-go",
      invariant: "apps-idle-copy-let-go-across-host-restarts",
    },
    "wake-after-an-idle-let-go-starts-the-copy": {
      title:
        "an app copy that asked to be woken after its idle hold ends is let go while idle, and at its wake the app host starts a copy and wakes it",
      invariant: "apps-idle-let-go-keeps-wakes",
    },
  },
} as const satisfies TestFile;
