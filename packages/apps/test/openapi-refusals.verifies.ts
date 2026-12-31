import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-openapi-refusals",
  kind: "invariant",
  tests: {
    "stated-message-only": {
      title:
        "an undeclared 4xx quotes the message and code an API states in the common JSON shapes, and nothing from any other body",
      invariant: "openapi-refusal-quotes-only-stated-message",
    },
    "secrets-replaced": {
      title:
        "account secrets an API echoes in its message are replaced in every spelling, including one the length bound cuts",
      invariant: "openapi-refusal-hides-account-secrets",
    },
    "every-call-path": {
      title:
        "a 403 quotes the message a service states, from an imported OpenAPI tool and from an app's own fetch read by decodeJson, whose body stays readable",
      invariant: "refused-call-quotes-stated-message-on-every-path",
    },
    "challenge-parameters": {
      title:
        "a 403 carries the error and description of the service's Bearer challenge, whatever its order, blanks and quoting",
      invariant: "refused-call-reads-bearer-challenge-parameters",
    },
  },
} as const satisfies TestFile;
