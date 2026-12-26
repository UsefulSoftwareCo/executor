import type { Feature } from "../../contracts/feature.ts";
import { http, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "profile.passkeys",
  title: "Passkeys",
  summary:
    "Add passkeys so that you can sign in with your fingerprint, face or password manager instead of an email code or a password.",
  reaches: [
    reach(
      "cloud-web",
      ["Account menu", "Account settings", "Security", "Add passkey"],
      [route("/account/security"), http("*", "/api/auth/*")],
    ),
    reach(
      "self-host-web",
      ["Account menu", "Account settings", "Security", "Add passkey"],
      [route("/account/security"), http("*", "/api/auth/*")],
    ),
    reach("cloud-web", ["After signing in", "Create a passkey"], [http("*", "/api/auth/*")]),
  ],
  behaviors: [
    {
      id: "add-passkey",
      outcome: "works",
      observed: "Add passkey saves a passkey from the device.",
      proof:
        "The passkey is listed, the device saves it under the person's email, and signing in with it works on the next sign-in.",
    },
    {
      id: "enrollment-prompt",
      outcome: "works",
      observed:
        "After signing in, Executor offers Create a passkey, which can be skipped with Not now.",
      proof: "Not now continues to the dashboard without adding a passkey.",
      surfaces: ["cloud-web"],
    },
    {
      id: "enrollment-fails",
      outcome: "fails",
      observed:
        "When the device does not finish, the prompt says the passkey was not added and to try again or choose Not now.",
      proof: "No passkey is listed.",
      surfaces: ["cloud-web"],
    },
  ],
};
