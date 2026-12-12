import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-oauth-obo",
  kind: "invariant",
  tests: {
    "token-exchange-wire-and-cache-cap": {
      title:
        "a token exchange sends the RFC 8693 parameters its method declares, saves only the access token and caches it for at most an hour",
      invariant: "oauth-obo-token-exchange-wire-and-cache-cap",
    },
    "exchange-response-projection": {
      title:
        "a nested exchange keeps only public account fields and refuses unexpected credentials",
      invariant: "oauth-obo-exchange-response-projection",
    },
    "subject-only-exchange": {
      title:
        "an explicitly requested assertion can supply a JWT bearer grant but cannot authorize an API request, even after renewal",
      invariant: "oauth-obo-subject-only-exchange",
    },
    "token-exchange-refresh-and-fallback": {
      title:
        "an exchanged account renews with its refresh token, and exchanges the subject token again once that refresh token ends",
      invariant: "oauth-obo-token-exchange-refresh-and-fallback",
    },
    "jwt-bearer-wire-format": {
      title:
        "a JWT bearer grant presents its subject account's current access token as its RFC 7523 assertion, and a reconnect keeps that subject account unless it names another",
      invariant: "oauth-obo-jwt-bearer-wire-format",
    },
    "account-chaining-and-id-token-recovery": {
      title:
        "an account exchanges its subject account's token, renews that account once when the token is refused, and recovers when it holds one again",
      invariant: "oauth-obo-account-chaining-and-id-token-recovery",
    },
    "invalid-exchange-request": {
      title:
        "an RFC 8693 invalid_request gets one attempt with a fresh subject token and never ends the grant on its own",
      invariant: "oauth-obo-invalid-exchange-request",
    },
    "subject-account-consent": {
      title:
        "a new subject account binding, another subject account or a moved token endpoint needs a browser",
      invariant: "oauth-obo-subject-account-consent",
    },
    "scope-encoding": {
      title:
        "a refresh uses the approved scope separator and changing it requires browser confirmation",
      invariant: "oauth-obo-scope-encoding",
    },
    "consent-names-token-endpoint-shown": {
      title:
        "a new or changed binding is saved only when the connect names the token endpoint it resolves as the one the person was shown, and a connect that names another is refused",
      invariant: "oauth-obo-consent-names-token-endpoint-shown",
    },
    "consent-rechecked-at-save": {
      title:
        "a reconnect nobody confirmed in a browser fails when the account was rebound or retargeted while its exchange was in flight, even when it names the subject account it read",
      invariant: "oauth-obo-consent-rechecked-at-save",
    },
    "retry-follows-current-binding": {
      title:
        "after a reconnect between attempts, a renewal only exchanges the newly chosen account's token",
      invariant: "oauth-obo-retry-follows-current-binding",
    },
    "refused-exchange-waits-for-subject-account": {
      title:
        "after a refusal its subject account cannot yet answer with another token, an account says to try again, sends no exchange for 30 seconds and then recovers",
      invariant: "oauth-obo-refused-exchange-waits-for-subject-account",
    },
    "final-refusal-needs-reconnect": {
      title:
        "an exchange refused again with its subject account's renewed token marks the account for reconnecting and sends nothing more",
      invariant: "oauth-obo-final-refusal-needs-reconnect",
    },
    "subject-account-use-rechecked-after-renewal": {
      title:
        "use of a subject account is authorized before its credentials are read and again after it renews, and a refusal exchanges nothing",
      invariant: "oauth-obo-subject-account-use-rechecked-after-renewal",
    },
    "id-token-returns-after-refresh-without-one": {
      title:
        "while an account exchanges its ID token, a subject account keeps the one each refresh returns, encrypted and outside its fields, and supplies one again after a refresh without one or a new sign-in",
      invariant: "oauth-id-token-returns-after-refresh-without-one",
    },
    "id-token-kept-only-for-a-binding": {
      title:
        "an account keeps an ID token from its refreshes only while an account exchanges its ID token: none before one binds, and none after that account is deleted or rebound",
      invariant: "oauth-id-token-kept-only-for-a-binding",
    },
    "id-token-binding-proved-at-connect": {
      title:
        "connecting an account that exchanges an ID token fails when its subject account cannot renew or its refresh returns no ID token",
      invariant: "oauth-id-token-binding-proved-at-connect",
    },
    "managed-tokens-stay-with-the-operator": {
      title:
        "an operator-managed sign-in supplies no subject token, including after a subject account switches to the operator's client",
      invariant: "oauth-obo-managed-tokens-stay-with-the-operator",
    },
    "subject-account-cycle-and-delete-guard": {
      title:
        "a subject account is an OAuth account of the same owner that never leads back to its dependent, and cannot be deleted while depended on",
      invariant: "oauth-obo-subject-account-cycle-and-delete-guard",
    },
    "subject-account-cycle-under-concurrent-reconnects": {
      title:
        "reconnects that would together close a chain of two or four subject accounts never all succeed, and each binding is saved under its owner's lock",
      invariant: "oauth-obo-subject-account-cycle-under-concurrent-reconnects",
    },
    "renew-rejected-window-and-taxonomy": {
      title:
        "a rejected exchanged token is renewed at most once in 30 seconds, and each refusal says whether to retry or reconnect",
      invariant: "oauth-obo-renew-rejected-window-and-taxonomy",
    },
    "missing-and-rejected-subject-errors": {
      title:
        "a connect with no subject account, a refused subject token or an unsupported grant type fails with a reason naming that cause",
      invariant: "oauth-obo-missing-and-rejected-subject-errors",
    },
    "service-error-redaction-and-sealed-handles": {
      title:
        "a refused exchange never repeats a secret the service echoed, and the exchanged token leaves only for the provider's hosts",
      invariant: "oauth-obo-service-error-redaction-and-sealed-handles",
    },
    "stored-client-connects-and-public-is-refused": {
      title:
        "an account using an On-Behalf-Of grant saves its client for the owner and later connects name it without a secret, while a client without a secret is refused",
      invariant: "oauth-obo-stored-client-connects-and-public-is-refused",
    },
    "reconnect-uses-rotated-stored-client-secret": {
      title:
        "a reconnect that names no client exchanges with its stored client's current secret, and fails once that client is removed",
      invariant: "oauth-obo-reconnect-uses-rotated-stored-client-secret",
    },
    "subject-account-options": {
      title:
        "the subject accounts offered to a connect form are the owner's signed-in OAuth accounts that form no cycle and, for an ID token, sign a user in with openid and can renew",
      invariant: "oauth-obo-subject-account-options",
    },
    "declaration-validation": {
      title:
        "an On-Behalf-Of method rejects unknown options, private subject fields and the other grant's request options",
      invariant: "oauth-obo-declaration-validation",
    },
  },
} as const satisfies TestFile;
