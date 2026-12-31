import type { Feature } from "../../contracts/feature.ts";
import { http, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "accounts.one-password",
  title: "Use 1Password for an account",
  summary:
    "Keep an account's keys in 1Password on this computer: Executor saves where a value is and reads it when a call needs it.",
  reaches: [
    reach(
      "local-web",
      ["An app", "Accounts", "Connect new account", "Use 1Password"],
      [
        route("/apps/$appId"),
        route("/accounts"),
        http("GET", "/dashboard/api/one-password"),
        http("POST", "/dashboard/api/one-password/logins"),
        http("POST", "/dashboard/api/one-password/items"),
        http("POST", "/dashboard/api/one-password/fields"),
        http("POST", "/dashboard/api/one-password/services"),
        http("POST", "/dashboard/api/one-password/services/remove"),
      ],
    ),
    reach("mcp", ["Call a tool of an app whose account is kept in 1Password"]),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [
        http("POST", "/dashboard/api/apps/:app/accounts/app/:requirement/connections"),
        http("POST", "/dashboard/api/apps/:app/accounts/user/:requirement/connections"),
        http("POST", "/dashboard/api/apps/:app/credential-checks"),
        http("POST", "/account-connect/api/submit"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "choose-an-item",
      outcome: "works",
      observed:
        "Use 1Password below a secret field lists the person's items, those named like the service first; choosing one selects its key, and the account connects without pasting the value.",
      proof: "The app's tools load with the value 1Password has.",
      surfaces: ["local-web"],
    },
    {
      id: "set-up-first",
      outcome: "refuses",
      observed:
        "Without 1Password's command line on this computer, Use 1Password says what to install and which switch to turn on.",
      proof: "Once it is installed, Check again lists the person's items in the same form.",
      surfaces: ["local-web"],
    },
    {
      id: "says-where-the-key-is",
      outcome: "works",
      observed:
        "An account whose key is in 1Password says 1Password in the account lists and under Update credentials.",
      proof: "It names neither the item nor its address, and other accounts say nothing.",
      surfaces: ["local-web", "local-api"],
    },
    {
      id: "says-it-was-not-read",
      outcome: "fails",
      observed:
        "An account whose key 1Password did not give at the last read says so and what to do, instead of Working. Showing it never asks 1Password.",
      proof: "After 1Password is unlocked, Try again shows Working.",
      surfaces: ["local-web", "local-api"],
    },
    {
      id: "add-a-service-account",
      outcome: "works",
      observed:
        "On a computer without the 1Password app, a service account's token can be added, and its items can be chosen.",
      proof: "The account works, and the token is nowhere in readable form.",
      surfaces: ["local-web"],
    },
    {
      id: "only-the-person-chooses",
      outcome: "refuses",
      observed:
        "The server's API key is not enough to use 1Password: not in a request, not together with a connection link, and not in a browser paired with that key.",
      proof: "1Password is not asked for anything, and no account is saved.",
      surfaces: ["local-api"],
    },
    {
      id: "pair-first",
      outcome: "refuses",
      observed:
        "In a browser paired with the API key, Use 1Password says to open the page from the Executor app or with executor service pair.",
      proof: "No item is shown, and the field can still be pasted.",
      surfaces: ["local-web"],
    },
    {
      id: "read-when-needed",
      outcome: "works",
      observed:
        "A call uses the value 1Password has, together with the fields that were pasted, and no answer holds the value.",
      proof: "Neither the saved data nor the server's log holds the value.",
      surfaces: ["mcp"],
    },
    {
      id: "changed-value",
      outcome: "works",
      observed:
        "After a value was changed in 1Password, calls use the new one within a minute, or as soon as the service refuses the old one.",
      proof: "The call that met the refusal succeeds.",
      surfaces: ["mcp"],
    },
    {
      id: "one-question",
      outcome: "works",
      observed:
        "Calls made while 1Password waits for the person's approval cause one question, and everything else in Executor goes on meanwhile.",
      proof: "After one approval, every waiting call finishes.",
      surfaces: ["mcp"],
    },
    {
      id: "says-what-to-do",
      outcome: "fails",
      observed:
        "When 1Password is locked, refuses, is missing or outdated, or no longer has the item, the call says so and what the person can do.",
      proof: "The same call works once that is done.",
      surfaces: ["mcp"],
    },
    {
      id: "schedule-tries-again",
      outcome: "fails",
      observed:
        "A schedule that meets a locked 1Password fails with that reason and stays on for its next time.",
      proof: "The next run succeeds once 1Password is unlocked.",
      surfaces: ["mcp"],
    },
    {
      id: "address-stays-here",
      outcome: "works",
      observed:
        "Which 1Password item an account uses stays on this computer: it is in no error, answer, log, trace, app source or usage report.",
      proof:
        "Searching all of them for the item's address, its ID and the 1Password account finds nothing.",
      surfaces: ["mcp", "local-api"],
    },
    {
      id: "a-written-address-is-text",
      outcome: "works",
      observed: "An op:// address typed as an ordinary value is sent as that text.",
      proof: "1Password is not asked for anything.",
      surfaces: ["mcp"],
    },
  ],
};
