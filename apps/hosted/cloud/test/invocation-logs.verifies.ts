import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-invocation-logs",
  kind: "invariant",
  tests: {
    "off-only-on-the-tail-worker": {
      title:
        "Production turns invocation logs off only on the invocation telemetry tail Worker, whose other log settings match every other Worker's",
      invariant: "cloud-invocation-logs-off-only-on-the-tail-worker",
    },
  },
} as const satisfies TestFile;
