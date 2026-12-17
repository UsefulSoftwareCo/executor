import type { Feature } from "../../contracts/feature.ts";
import { cli, hosted, hostedApi, http, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "sign-in.cli-sign-in",
  title: "Sign in from the CLI",
  summary:
    "Sign the CLI in to a hosted Executor with a code approved in any browser, check which host it uses, and sign it out.",
  reaches: [
    reach(
      "cli",
      ["Run executor login", "Open the printed link and enter the code"],
      [cli("executor login")],
    ),
    reach("cli", ["Run an executor apps command with that sign-in"], [cli("executor apps list")]),
    reach(
      "cli",
      ["Run executor apps login", "Open the printed link and enter the code"],
      [cli("executor apps login")],
    ),
    reach(
      "cli",
      ["Run executor whoami or executor logout"],
      [cli("executor whoami"), cli("executor logout")],
    ),
    ...hosted(
      ["Open the link the CLI prints", "Enter the code shown on your device"],
      [route("/device")],
    ),
    ...hostedApi(["Call the organization's HTTP API with a token"], [http("GET", "/api/context")]),
  ],
  behaviors: [
    {
      id: "code-approved-in-browser",
      outcome: "works",
      observed:
        "executor login prints a link and a code, and waits until the code is approved in a browser.",
      proof: "The browser says your device is connected and the command finishes signed in.",
      surfaces: ["cli", "cloud-web", "self-host-web"],
    },
    {
      id: "choose-apps-and-approvals",
      outcome: "works",
      observed:
        "When approving executor login, the person chooses which apps the sign-in reaches and how approvals are answered.",
      proof: "executor whoami prints what the sign-in reaches and how its approvals are answered.",
      surfaces: ["cli", "cloud-web", "self-host-web"],
    },
    {
      id: "wrong-code",
      outcome: "refuses",
      observed:
        "A code that does not match a waiting request cannot be checked, and the page asks to try again.",
      proof: "No device is connected.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "device-skips-archived",
      outcome: "works",
      observed:
        "When approving executor login, the request offers only the organizations that are not archived. With none left it says there are no active organizations and offers no Connect.",
      proof:
        "With every organization archived the page says there are no active organizations and the CLI is not signed in.",
      surfaces: ["cli", "cloud-web", "self-host-web"],
    },
    {
      id: "denied-code",
      outcome: "refuses",
      observed:
        "Denying the request in the browser says Request denied and the CLI is not signed in.",
      proof: "executor whoami does not show a sign-in for that host.",
      surfaces: ["cli", "cloud-web", "self-host-web"],
    },
    {
      id: "apps-use-login",
      outcome: "works",
      observed:
        "After executor login is approved, executor apps commands use that sign-in; there is no separate sign-in for app commands.",
      proof: "executor apps list returns the organization's apps without signing in again.",
      surfaces: ["cli", "cloud-web", "self-host-web"],
    },
    {
      id: "apps-login-alias",
      outcome: "works",
      observed:
        "executor apps login is another name for executor login: it prints the same link and code, and signs the CLI in the same way.",
      proof:
        "executor whoami and executor apps list work after it exactly as after executor login.",
      surfaces: ["cli"],
    },
    {
      id: "apps-login-invalid-host",
      outcome: "refuses",
      observed:
        "executor apps login with a host that is not an Executor origin is refused before any link or code is printed.",
      proof: "The CLI is not signed in to that host.",
      surfaces: ["cli"],
    },
    {
      id: "apps-without-sign-in",
      outcome: "refuses",
      observed:
        "An executor apps command with no sign-in fails at once and says to run executor login.",
      proof: "The command exits 1 without printing a link or a code.",
      surfaces: ["cli"],
    },
    {
      id: "apps-command-no-sign-in-host",
      outcome: "refuses",
      observed:
        "On a host that offers no sign-in, an executor apps command without a sign-in fails at once and says how to sign in.",
      proof: "The command exits 1 without printing a link or a code.",
      surfaces: ["cli"],
    },
    {
      id: "whoami",
      outcome: "works",
      observed:
        "executor whoami prints the host, its organization, and what the sign-in reaches, as JSON.",
      proof: "The printed organization matches the one chosen in the browser.",
      surfaces: ["cli"],
    },
    {
      id: "logout",
      outcome: "works",
      observed:
        "executor logout removes the CLI's sign-ins for a host and stops using it by default.",
      proof: "Later commands use the local Executor until the CLI signs in again.",
      surfaces: ["cli"],
    },
    {
      id: "stays-signed-in",
      outcome: "works",
      observed:
        "When the CLI's access expires, the next command renews it without asking, and every later command, from any shell or process, uses the renewed sign-in.",
      proof: "Commands keep working without running executor login again.",
      surfaces: ["cli"],
    },
    {
      id: "renewal-refused",
      outcome: "refuses",
      observed:
        "When the host refuses to renew the CLI's sign-in, the command says to run executor login, and signing in again makes commands work.",
      proof: "The command exits 1, and after executor login the next command works.",
      surfaces: ["cli"],
    },
    {
      id: "renewal-host-failed",
      outcome: "fails",
      observed:
        "When the host fails while renewing the CLI's sign-in, the command says the host failed rather than that the CLI is signed out.",
      proof: "Once the host answers again, the next command works without executor login.",
      surfaces: ["cli"],
    },
    {
      id: "api-context",
      outcome: "works",
      observed:
        "With a token, the context endpoint names the organization and role the token acts as.",
      proof: "The CLI shows that organization after signing in.",
      surfaces: ["cloud-api", "self-host-api"],
    },
  ],
};
