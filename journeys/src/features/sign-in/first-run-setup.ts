import type { Feature } from "../../contracts/feature.ts";
import { http, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "sign-in.first-run-setup",
  title: "Set up Executor",
  summary:
    "The first person to open a new self-hosted Executor creates the administrator account and the organization.",
  reaches: [
    reach(
      "self-host-web",
      ["Open the server for the first time", "Set up Executor"],
      [route("/login"), http("*", "/api/auth/*")],
    ),
  ],
  behaviors: [
    {
      id: "create-administrator",
      outcome: "works",
      observed:
        "Entering a name, organization name, email and password creates the administrator and the organization.",
      proof:
        "The new organization's dashboard loads, and the administrator can sign in again with that password.",
    },
    {
      id: "setup-only-once",
      outcome: "refuses",
      observed:
        "Once an administrator exists, the page offers Sign in to Executor instead of setup.",
      proof: "No second administrator can be created from the sign-in page.",
    },
  ],
};
