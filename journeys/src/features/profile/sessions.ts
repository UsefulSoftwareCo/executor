import type { Feature } from "../../contracts/feature.ts";
import { hosted, http, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "profile.sessions",
  title: "Active sessions",
  summary: "See the browsers and clients signed in as you, and sign them out.",
  reaches: [
    ...hosted(
      ["Account menu", "Account settings", "Security", "Active sessions"],
      [route("/account/security"), http("*", "/api/auth/*")],
    ),
  ],
  behaviors: [
    {
      id: "list-sessions",
      outcome: "works",
      observed:
        "Active sessions lists each browser and client signed in as you, marking This browser.",
      proof: "Signing in from a second browser adds a row.",
    },
    {
      id: "sign-out-session",
      outcome: "works",
      observed: "Sign out on a session, or Sign out other sessions, ends those sessions.",
      proof:
        "The signed-out browser shows the sign-in page on its next request; personal access tokens keep working.",
    },
    {
      id: "sessions-unavailable",
      outcome: "fails",
      observed:
        "When sessions cannot be loaded, the page says Could not load your sessions and offers Retry.",
      proof: "No session is signed out by the failure.",
    },
  ],
};
