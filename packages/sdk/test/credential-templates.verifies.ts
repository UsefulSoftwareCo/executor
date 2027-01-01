import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-credential-templates",
  kind: "invariant",
  tests: {
    "filled-request": {
      title:
        "a request written with an account's fields is sent with the values its provider's template asks for, and one that differs from the template is refused",
      invariant: "credential-template-is-filled-as-written",
    },
    "template-parts": {
      title:
        "a value is divided among a template's parts in one way: fields take as little as they can and base64 as much as it can, earlier parts first",
      invariant: "credential-template-divides-a-value-one-way",
    },
  },
} as const satisfies TestFile;
