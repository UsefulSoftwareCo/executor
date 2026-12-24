import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-framework-modules",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "package-conditions": {
      title:
        "the app Worker imports workerd, worker and default exports while its UI imports browser, default and style exports without Node bindings",
      verifies: [
        "apps.deploy/package-conditions",
        "http local POST /v1/apps/deploy",
        "http local POST /v1/tools/call",
        "http local GET /api/framework/release",
      ],
    },
    "package-imports": {
      title:
        "an app deploys and runs when it or an installed package maps # imports in package.json, with the Worker and UI each getting their own condition",
      verifies: [
        "apps.deploy/package-imports",
        "http local POST /v1/apps/deploy",
        "http local POST /v1/tools/call",
        "http local GET /api/framework/release",
      ],
    },
    "effect-schema-input-loads": {
      title:
        "an app whose tool input is an Effect Schema wrapped with apps/effect deploys, loads and decodes that input when called",
      verifies: [
        "apps.deploy/api-deploy",
        "apps.deploy/effect-schema",
        "http local POST /v1/apps/deploy",
        "http local POST /v1/tools/call",
        "http local GET /api/framework/release",
      ],
    },
  },
} as const satisfies TestFile;
