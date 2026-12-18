import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-file-content-types",
  kind: "invariant",
  tests: {
    "structured-text-reads-as-text": {
      title: "JSON, YAML and TOML files read as text under every spelling of their content type",
      invariant: "file-structured-text-reads-as-text",
    },
    "upload-type-follows-extension": {
      title: "an upload's content type follows its extension without changing what apps serve",
      invariant: "file-upload-type-follows-extension",
    },
  },
} as const satisfies TestFile;
