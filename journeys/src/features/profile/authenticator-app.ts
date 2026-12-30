import type { Feature } from "../../contracts/feature.ts";
import { http, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "profile.authenticator-app",
  title: "Authenticator app",
  summary: "Ask for a code from an authenticator app after your password when you sign in.",
  reaches: [
    reach(
      "self-host-web",
      ["Account menu", "Account settings", "Security", "Authenticator app"],
      [route("/account/security"), http("*", "/api/auth/*")],
    ),
  ],
  behaviors: [
    {
      id: "turn-on",
      outcome: "works",
      observed:
        "Entering your password, scanning the QR code and entering the app's code turns it on and shows backup codes.",
      proof: "The next sign-in asks for a code after the password.",
    },
    {
      id: "turn-off",
      outcome: "works",
      observed: "Entering your password and choosing Turn off stops asking for codes.",
      proof: "The next sign-in needs only the password.",
    },
    {
      id: "new-backup-codes",
      outcome: "works",
      observed: "Entering your password and choosing New backup codes shows ten new codes.",
      proof: "A new code signs in once, and the old ones are refused.",
    },
  ],
};
