import type { Feature } from "../../contracts/feature.ts";
import { ipc, reach } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "desktop.accounts",
  title: "Desktop accounts",
  summary:
    "Use Executor Cloud and self-hosted servers in the desktop app beside the local Executor, switching between them from the account menu.",
  reaches: [
    reach(
      "desktop",
      ["Account menu", "Add account", "Sign in to Executor Cloud"],
      [ipc("executor-menu:choice"), ipc("executor-host:account")],
    ),
    reach(
      "desktop",
      ["Account menu", "Add account", "Self-hosted server…"],
      [ipc("executor-menu:choice"), ipc("executor-host:account")],
    ),
    reach(
      "desktop",
      ["Account menu", "An account", "Account settings, Sign out, Remove from this computer…"],
      [ipc("executor-menu:choice")],
    ),
  ],
  behaviors: [
    {
      id: "sign-in-to-cloud",
      outcome: "works",
      observed:
        "Sign in to Executor Cloud signs in through the browser and says Executor is signed in.",
      proof: "The account menu lists the Cloud organization, and choosing it shows its dashboard.",
    },
    {
      id: "switch-people-in-one-team",
      outcome: "works",
      observed:
        "Adding another person in the same team keeps both accounts in the menu, each with its email address.",
      proof:
        "Each row opens that person's dashboard. Signing out or removing one leaves the other signed in with their own installed apps.",
    },
    {
      id: "wrong-person-signing-in-again",
      outcome: "refuses",
      observed:
        "Signing in again with another person's account asks for the original person and team.",
      proof: "The original account still needs sign-in and neither person's apps change hands.",
    },
    {
      id: "add-self-hosted",
      outcome: "works",
      observed: "Self-hosted server… asks for the server's address and signs in to it.",
      proof: "The account menu lists the server's organization.",
    },
    {
      id: "invalid-address",
      outcome: "refuses",
      observed:
        "An address that is not a server address asks for one such as https://executor.example.com.",
      proof: "No sign-in starts.",
    },
    {
      id: "unencrypted-server-warning",
      outcome: "refuses",
      observed:
        "An address without encryption is warned about, since the sign-in would travel in plain text, and must be confirmed.",
      proof: "No account is added unless you confirm.",
    },
    {
      id: "sign-in-cancelled",
      outcome: "refuses",
      observed: "Declining in the browser says you didn't allow Executor to sign in.",
      proof: "The account menu is unchanged.",
    },
    {
      id: "sign-in-times-out",
      outcome: "fails",
      observed: "A sign-in that is not finished in time says Signing in took too long. Try again.",
      proof: "The account menu is unchanged.",
    },
    {
      id: "sign-out-and-remove",
      outcome: "works",
      observed:
        "Sign out ends an account's sign-in; Remove from this computer… also removes it and its installed apps.",
      proof: "A removed account is gone from the menu, and its installed apps are gone.",
    },
    {
      id: "server-ended-sign-in",
      outcome: "fails",
      observed:
        "When a hosted server ends this computer's sign-in, the account asks you to sign in again.",
      proof: "Sign in again restores the account.",
    },
  ],
};
