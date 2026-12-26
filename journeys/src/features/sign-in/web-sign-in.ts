import type { Feature } from "../../contracts/feature.ts";
import { hosted, http, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "sign-in.web-sign-in",
  title: "Sign in",
  summary: "Sign in to a hosted Executor in the browser, and sign out again.",
  reaches: [
    reach(
      "cloud-web",
      ["Sign in", "Continue with Google, GitHub or ChatGPT, an email code, or a passkey"],
      [route("/login"), http("*", "/api/auth/*")],
    ),
    reach(
      "cloud-web",
      ["Sign in", "Continue with SSO", "Work email"],
      [route("/login/sso"), http("*", "/api/auth/*")],
    ),
    reach(
      "self-host-web",
      ["Sign in to Executor", "Email and password, Use a passkey, or Continue with SSO"],
      [route("/login"), http("*", "/api/auth/*")],
    ),
    ...hosted(["Account menu", "Add account", "Switch account"], [http("*", "/api/auth/*")]),
    ...hosted(["Account menu", "Sign out"], [http("*", "/api/auth/*")]),
    reach("cloud-web", ["Sign in"], [http("GET", "/api/entry")]),
  ],
  behaviors: [
    {
      id: "switch-account",
      outcome: "works",
      observed:
        "Add a second sign-in, switch between saved identities, and sign out of just one identity.",
      proof:
        "The account menu shows the other email. After signing out, the remaining account opens without credentials.",
    },
    {
      id: "social-sign-in",
      outcome: "works",
      observed: "Continue with Google, GitHub or ChatGPT returns to Executor signed in.",
      proof:
        "An organization's dashboard, or creating the first organization, loads instead of the sign-in page.",
      surfaces: ["cloud-web"],
    },
    {
      id: "email-code-sign-in",
      outcome: "works",
      observed: "Entering an email address sends a sign-in code, and entering the code signs in.",
      proof: "The dashboard loads after the code is accepted.",
      surfaces: ["cloud-web"],
    },
    {
      id: "passkey-sign-in",
      outcome: "works",
      observed: "Someone with a passkey saved on the device signs in with it.",
      proof: "The dashboard loads without an email code or a password.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "password-sign-in",
      outcome: "works",
      observed: "On a self-hosted server, an email and password sign in.",
      proof: "The dashboard loads, and a wrong password leaves the sign-in form showing an error.",
      surfaces: ["self-host-web"],
    },
    {
      id: "authenticator-code",
      outcome: "works",
      observed:
        "On a self-hosted server, someone who turned on their authenticator app is asked for its code, or a backup code, after their password.",
      proof:
        "The dashboard loads after the code, and a wrong code leaves the code form showing an error.",
      surfaces: ["self-host-web"],
    },
    {
      id: "sso-sign-in",
      outcome: "works",
      observed:
        "Continue with SSO sends a work email to the company's identity provider and back signed in.",
      proof: "The dashboard of the company's organization loads.",
      surfaces: ["cloud-web", "self-host-web"],
    },
    {
      id: "cancelled-sign-in",
      outcome: "refuses",
      observed:
        "Cancelling at the provider returns to the sign-in page saying that sign-in was canceled.",
      proof: "No session exists: opening the dashboard returns to the sign-in page.",
      surfaces: ["cloud-web"],
    },
    {
      id: "email-used-by-other-method",
      outcome: "refuses",
      observed:
        "Signing in with a new method for an email that already has an account says to sign in with the method used before.",
      proof: "No second account is created for that email.",
      surfaces: ["cloud-web"],
    },
    {
      id: "sign-out",
      outcome: "works",
      observed: "Sign out in the account menu ends the session.",
      proof: "Opening any dashboard page afterwards shows the sign-in page.",
    },
  ],
};
