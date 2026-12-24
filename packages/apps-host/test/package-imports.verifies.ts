import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-package-imports",
  kind: "invariant",
  tests: {
    "server-page-and-preview": {
      title:
        "an app built with apps 2 maps # imports of its own, of npm packages and of packages the page vendor set ships, each with its build's conditions, and a page importing a # name nothing maps is refused",
      invariant: "apps-host-builds-map-package-imports",
    },
    "vendor-set": {
      title:
        "a shared vendor set bundles packages that use # imports, and refuses a target outside the package",
      invariant: "apps-host-vendor-set-maps-package-imports",
    },
  },
} as const satisfies TestFile;
