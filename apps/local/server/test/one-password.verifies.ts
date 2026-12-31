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
    "an-account-says-where-its-key-is": {
      title:
        "the account list and an account's details say 1Password for an account that points there and nothing for a pasted one, and hold no address",
      verifies: ["accounts.one-password/says-where-the-key-is"],
    },
    "an-unknown-place-is-said-on-the-account": {
      title:
        "when an account's key cannot be decrypted, or looking up where it is kept fails, the account list and the account's page load, say so on that account only and ask 1Password nothing, and once the lookup works again they say 1Password",
      verifies: ["accounts.one-password/says-it-was-not-read"],
    },
    "a-failed-lookup-names-no-1password-account": {
      title:
        "without any key in 1Password, a failed lookup leaves the other accounts as they are, names 1Password nowhere, and is gone once the lookup works again",
      verifies: ["accounts.one-password/says-it-was-not-read"],
    },
    "an-unread-key-is-shown-without-asking": {
      title:
        "after a call that found 1Password locked, the account says so with what to do, reading the pages asks 1Password nothing, and the next read that works clears it",
      verifies: ["accounts.one-password/says-it-was-not-read"],
    },
    "each-unread-key-is-shown-until-it-is-read": {
      title:
        "an account whose call failed because 1Password had just been locked for another one says so too, reading one key clears nothing on the other, and an account of a removed service account says that",
      verifies: ["accounts.one-password/says-it-was-not-read"],
    },
    "looking-at-an-app-asks-nothing": {
      title:
        "opening an app, one of its tools, its skills, its schedules or its workflows again reads nothing from 1Password once the key is no longer in memory",
      verifies: ["accounts.one-password/says-it-was-not-read"],
    },
    "a-page-says-when-it-would-have-to-ask": {
      title:
        "an app whose tools were never listed says that it needs a key from 1Password instead of asking for it, and shows them after a call",
      verifies: ["accounts.one-password/says-it-was-not-read"],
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
