import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-workerd-flags",
  kind: "invariant",
  tests: {
    "optimizes-one-function-at-a-time": {
      title:
        "the pinned workerd takes every flag that saves memory, so V8 optimizes a WebAssembly module on one thread, unless the environment gives another number",
      invariant: "app-runtime-optimizes-a-module-on-one-thread",
    },
    "starts-without-a-refused-flag": {
      title:
        "a workerd that no longer knows one of the flags that save memory still starts and serves, without them and with a warning",
      invariant: "app-runtime-starts-without-a-refused-flag",
    },
  },
} as const satisfies TestFile;
