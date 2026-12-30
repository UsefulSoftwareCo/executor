import * as Provider from "../Provider.ts";

/** Anthropic: the same definition as today's catalog, so its id is `prv_15813b8671beed5b03d5c8809f8a4d074707fe02dfac21218dbaf472b6d1ec50`. */
export const Anthropic = Provider.make({
  name: "Anthropic",
  auth: {
    apiKey: {
      type: "secrets",
      label: "API key",
      fields: {
        type: "object",
        properties: {
          token: {
            type: "string",
            minLength: 1,
          },
        },
        required: ["token"],
        additionalProperties: true,
        $defs: {},
        $schema: "https://json-schema.org/draft/2020-12/schema",
      },
    },
  } as const,
  hosts: ["api.anthropic.com"],
});
