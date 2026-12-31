import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "telemetry-request-context",
  kind: "invariant",
  tests: {
    "isolate-keeps-it-on-the-console": {
      title:
        "an isolate writes the line that names a request's trace to its console and leaves it out of its log export, which carries every other line and is not sent without one",
      invariant: "cloud-telemetry-request-context-on-console-only",
    },
    "process-exports-it": {
      title:
        "a process given OTEL_EXPORTER_OTLP_ENDPOINT exports the line that names a request's trace to that collector",
      invariant: "telemetry-otlp-endpoint-exports-request-context",
    },
  },
} as const satisfies TestFile;
