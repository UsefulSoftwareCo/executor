import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-base64-files",
  kind: "surface",
  surfaces: ["local-api", "mcp", "cli"],
  tests: {
    "saves-exact-bytes": {
      title:
        "an 8 MiB binary public file sent as base64 by the API or an agent is saved with exactly the bytes sent",
      verifies: [
        "apps.create-app/api-create",
        "mcp call",
        "http local POST /v1/apps",
        "http local GET /v1/apps/:app/workspace",
      ],
    },
    "copies-keep-bytes": {
      title:
        "a copy of an app that holds an 8 MiB binary public file, deployed or not, has exactly the bytes of the original",
      verifies: [
        "apps.copy-app/api-copy",
        "http local POST /v1/apps/copies",
        "http local POST /v1/apps/deploy",
        "http local GET /v1/apps/:app/workspace",
      ],
    },
    "catalog-apps-keep-bytes": {
      title:
        "an app added from the catalog that holds an 8 MiB binary public file has exactly the bytes published",
      verifies: ["http local POST /v1/apps/copies", "http local GET /v1/apps/:app/workspace"],
    },
    "decodes-other-spellings": {
      title:
        "base64 with line breaks, the URL-safe alphabet or other padding, or marked as BASE64 or base64url, is saved as the bytes it names by the API and the command line, also when the file is large",
      verifies: [
        "apps.create-app/create-from-files",
        "apps.create-app/api-create",
        "http local POST /v1/apps",
        "http local GET /v1/apps/:app/workspace",
      ],
    },
    "refuses-damaged-base64": {
      title:
        "a file whose base64 is cut short or holds other characters is refused by name, and no app is created by the API or an agent",
      verifies: [
        "apps.create-app/damaged-file-refused",
        "mcp call",
        "http local POST /v1/apps",
        "http local GET /v1/apps",
      ],
    },
  },
} as const satisfies TestFile;
