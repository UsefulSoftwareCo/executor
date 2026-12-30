import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-instance-forwarder",
  kind: "invariant",
  tests: {
    "admitted-while-it-accepts": {
      title:
        "a request that reaches an instance's forwarder after the journey's scope has ended, and before the forwarder closes, is forwarded to the instance with no egress denial, and one after it closes is refused on loopback",
      invariant: "instance-forwarder-admitted-while-it-accepts",
    },
  },
} as const satisfies TestFile;
