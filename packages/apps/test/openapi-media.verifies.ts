import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-openapi-media",
  kind: "invariant",
  tests: {
    "yaml-is-text": {
      title:
        "application/yaml, application/x-yaml, any +yaml type and text/yaml, in any case and with parameters, are taken and returned as text, not JSON or a base64 file",
      invariant: "openapi-yaml-media-is-text",
    },
    "binary-stays-binary": {
      title:
        "media that is not text, JSON, a form or multipart, in any case and with parameters, is still taken and returned as a base64 file",
      invariant: "openapi-binary-media-stays-binary",
    },
  },
} as const satisfies TestFile;
