import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-one-password",
  kind: "surface",
  surfaces: ["mcp", "local-api"],
  tests: {
    "value-is-read-for-a-call-and-kept-nowhere": {
      title:
        "an account with one pasted field and one kept in 1Password gives the app both, starting Executor asks 1Password for nothing, and the value is in no answer, log or saved file",
      verifies: ["accounts.one-password/read-when-needed"],
    },
    "a-changed-value-is-used": {
      title:
        "a value changed in 1Password is used within a minute, and at once by a call whose service refuses the old one",
      verifies: ["accounts.one-password/changed-value"],
    },
    "waiting-calls-cause-one-question": {
      title:
        "calls made while 1Password waits cause one question for all their values, other requests that write are answered meanwhile, and one approval finishes every call",
      verifies: ["accounts.one-password/one-question"],
    },
    "failures-say-what-to-do": {
      title:
        "a locked, refusing, missing or outdated 1Password and a deleted item each fail the call with what to do, never with Executor's own storage",
      verifies: ["accounts.one-password/says-what-to-do"],
    },
    "repeated-failures-pause-nothing": {
      title:
        "after a locked, closed or refusing 1Password, a missing item and a service that refuses the unchanged key, each four times in a row, 1Password is asked at every call, the account stays connected, and the first call half a minute after the last refusal works with a new key",
      verifies: ["accounts.one-password/says-what-to-do", "accounts.one-password/changed-value"],
    },
    "only-the-person-chooses": {
      title:
        "the API key, a connection link and a browser paired with the API key can neither look into 1Password nor save a pointer to it",
      verifies: ["accounts.one-password/only-the-person-chooses"],
    },
    "no-route-takes-a-pointer-with-the-key-alone": {
      title:
        "the routes whose contract can carry a pointer are the four of the connect form, and each refuses the API key",
      verifies: ["accounts.one-password/only-the-person-chooses"],
    },
    "an-address-is-in-no-log-or-trace": {
      title:
        "an item's address is in no log line, no trace and no file in readable form, after calls that worked, were refused and failed",
      verifies: ["accounts.one-password/address-stays-here"],
    },
    "an-address-is-not-sent-out": {
      title:
        "with usage analytics on, what the server sends out holds no item's address, and nothing else is sent",
      verifies: ["accounts.one-password/address-stays-here"],
    },
    "an-address-is-in-no-error": {
      title:
        "an item's address is in no error: 1Password locked, declined, without the item or the account, and pointers that are refused",
      verifies: ["accounts.one-password/address-stays-here"],
    },
    "an-address-is-in-no-answer-or-export": {
      title:
        "no read of the API with the server's key, no copy or source of the app, no tool's answer and nothing asked of Executor Cloud holds an item's address",
      verifies: ["accounts.one-password/address-stays-here"],
    },
    "a-written-address-is-only-text": {
      title:
        "an op:// address in an ordinary field, in a call to the API or in an app's source is only text",
      verifies: ["accounts.one-password/a-written-address-is-text"],
    },
    "a-schedule-fails-and-runs-next-time": {
      title:
        "a schedule that meets a locked 1Password fails with that reason, stays on and succeeds at its next time",
      verifies: ["accounts.one-password/schedule-tries-again"],
    },
    "a-service-account-works-without-the-app": {
      title:
        "a service account's token is accepted only when 1Password accepts it, reads its items without a question, and is in no saved file in readable form",
      verifies: [
        "http local POST /dashboard/api/one-password/services",
        "http local POST /dashboard/api/one-password/items",
      ],
    },
  },
} as const satisfies TestFile;
