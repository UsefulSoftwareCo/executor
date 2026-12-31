import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "telemetry-security-audit",
  kind: "invariant",
  tests: {
    "copies-only-named-fields": {
      title:
        "the security log receives a copy of each audit record Executor writes, with only the fields it names, and no app's log lines",
      invariant: "cloud-telemetry-security-log-keeps-named-fields",
    },
    "outage-stays-its-own": {
      title:
        "requests and other exports carry on while the security log is unavailable, and a refused export is recorded",
      invariant: "cloud-telemetry-security-log-outage-stays-its-own",
    },
  },
} as const satisfies TestFile;
