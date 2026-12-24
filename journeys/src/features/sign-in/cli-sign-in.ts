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
      ["Run executor whoami or executor logout"],
      [cli("executor whoami"), cli("executor logout")],
    ),
    reach(
      "cli",
      ["List saved sign-ins", "Choose which profile to use"],
      [cli("executor profiles"), cli("executor switch")],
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
      id: "profiles",
      outcome: "works",
      observed:
        "One host can have several saved CLI profiles. A command can select a profile by flag or environment variable, or use the active profile.",
      proof:
        "Each profile renews its own sign-in. Switching changes the default and signing out of one profile leaves the others available only by explicit choice.",
      surfaces: ["cli"],
    },
    {
      id: "logout",
      outcome: "works",
      observed: "executor logout removes only the selected profile on this host.",
      proof:
        "After the last profile signs out, later commands without a named host use the local Executor.",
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
      id: "locked-store",
      outcome: "works",
      observed:
        "On Linux, when the system credential store is locked and no unlock prompt can be shown, executor login finishes and says it saved the session to a file only that person can read.",
      proof:
        "The login exits 0 and the next command works. Signing out removes the file and says the locked store could not be checked.",
      surfaces: ["cli"],
    },
    {
      id: "headers-from-environment",
      outcome: "works",
      observed:
        "executor login --header-env HEADER=VARIABLE, for a host behind an access proxy such as Cloudflare Access, saves which environment variable supplies each header, and later commands to that host send those headers.",
      proof:
        "The host behind the proxy answers executor login, executor whoami and executor apps list, and a command run after a variable changes sends its new value, so no value was saved.",
      surfaces: ["cli"],
    },
    {
      id: "headers-stay-on-host",
      outcome: "works",
      observed:
        "The CLI sends --header-env headers only to the selected Executor origin, even when the host names separate OAuth and MCP servers.",
      proof:
        "Login and whoami succeed when the Executor host requires the headers and the other server refuses them, including during sign-in renewal.",
      surfaces: ["cli"],
    },
    {
      id: "headers-for-one-command",
      outcome: "works",
      observed:
        "--header-env on a command other than executor login sends the headers for that run only, so a pasted EXECUTOR_ACCESS_TOKEN can reach a host behind an access proxy without signing in.",
      proof:
        "executor apps list reaches the host with --header-env and is refused by the proxy without it.",
      surfaces: ["cli"],
    },
    {
      id: "header-variable-unset",
      outcome: "refuses",
      observed:
        "A command for a host whose header comes from an environment variable that is not set fails at once and names the header and the variable.",
      proof: "The command exits 1 and the host receives no request.",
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
