import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-app-code",
  kind: "invariant",
  tests: {
    "no-subrequest-limit": {
      title:
        "the code the app host gives Worker Loader for an app sets no subrequest limit, whether or not a CPU limit is configured",
      invariant: "apps-host-app-code-no-subrequest-limit",
    },
    "cpu-limit-when-configured": {
      title:
        "the code the app host gives Worker Loader for an app carries the configured CPU limit, and no limits when none is configured",
      invariant: "apps-host-app-code-cpu-limit",
    },
    "only-importable-modules": {
      title:
        "Worker Loader gets exactly the modules an app's main module can import, through any chain of imports and re-exports, and none of the others in its vendor set",
      invariant: "apps-host-app-code-only-importable-modules",
    },
    "hostile-code-is-searched-quickly": {
      title:
        "finding the imports of an app whose code holds 60,000 blanks after an unfinished import takes under a second of CPU",
      invariant: "apps-host-app-code-import-search-is-linear",
    },
    "every-import-form-loads": {
      title:
        "a running app gets the value of a static import, a re-export, a text module, a JSON module and a dynamic import that follows a string ending in from, while a vendor module nothing imports is never compiled",
      invariant: "apps-host-app-code-imports-load",
    },
    "redirect-error-contacts-no-second-address": {
      title:
        "a running app's request with redirect: \"error\" gets the service's answer, ends in an error when the service redirects it, and never reaches the address the service named",
      invariant: "apps-host-redirect-error-contacts-no-second-address",
    },
    "unfollowable-imports-load": {
      title:
        "a running app can import a vendor module by a name it or another vendor module computes, and require one through createRequire, though the host cannot see which module that is",
      invariant: "apps-host-app-code-unfollowable-imports-load",
    },
  },
} as const satisfies TestFile;
