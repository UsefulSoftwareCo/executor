import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-app-worker-residency",
  kind: "invariant",
  tests: {
    "idle-and-capacity-unload": {
      title:
        "apps-host unloads idle app workers after APP_WORKER_IDLE_SECONDS and evicts least-recently-used idle workers above APP_WORKERS while protecting active calls",
      invariant: "apps-host-app-workers-unload-when-idle-or-over-limit",
    },
    "zero-idle-keeps-capacity-only": {
      title:
        "apps-host with APP_WORKER_IDLE_SECONDS set to 0 keeps idle workers loaded until APP_WORKERS is exceeded",
      invariant: "apps-host-zero-idle-disables-time-eviction",
    },
  },
} as const satisfies TestFile;
