import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-deploy-routing",
  kind: "invariant",
  tests: {
    "apps-2-skips-todays-deploy": {
      title:
        "deploying an app with no active version in today's format never starts today's deploy, and deploying one with a version does",
      invariant: "apps-host-deploy-starts-one-path",
    },
  },
} as const satisfies TestFile;
