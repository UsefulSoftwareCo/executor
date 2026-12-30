import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "telemetry-metrics-export",
  kind: "invariant",
  tests: {
    "isolate-metrics-need-a-target": {
      title:
        "an isolate sends updated metrics only to a metrics target, and with none its spans and logs still leave",
      invariant: "telemetry-isolate-metrics-need-a-target",
    },
    "otlp-endpoint-exports-metrics": {
      title: "a process given OTEL_EXPORTER_OTLP_ENDPOINT exports its metrics to that collector",
      invariant: "telemetry-otlp-endpoint-exports-metrics",
    },
  },
} as const satisfies TestFile;
