import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-released-app-pins",
  kind: "invariant",
  tests: {
    "deployed-pins-still-build": {
      title:
        "an app source that pins apps 2.0.0-next.4 with effect 4.1.6, as every deployed new-format app does, passes the build's framework checks against the apps release this host ships",
      invariant: "apps-host-builds-deployed-app-pins",
    },
    "older-exact-pins-are-served": {
      title:
        "an exact pin on an older apps 2 release, from 2.0.0-next.4 on, is served by a newer host of the same major version and named in the deploy's answer, while a newer pin or another major version is refused",
      invariant: "apps-host-serves-older-exact-pins",
    },
  },
} as const satisfies TestFile;
