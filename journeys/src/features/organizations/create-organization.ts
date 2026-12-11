import type { Feature } from "../../contracts/feature.ts";
import { http, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "organizations.create-organization",
  title: "Create your team",
  summary:
    "Create a new organization, with a name and an icon, that keeps your apps, accounts and access together.",
  reaches: [
    reach(
      "cloud-web",
      ["Sign in for the first time", "Create your team"],
      [
        route("/create"),
        http("POST", "/api/onboarding/prepare"),
        http("POST", "/api/onboarding/create"),
        http("GET", "/api/onboarding/icons/:owner/:key"),
      ],
    ),
    reach(
      "cloud-web",
      ["Organization switcher", "Create organization"],
      [route("/create"), http("POST", "/api/onboarding/create")],
    ),
  ],
  behaviors: [
    {
      id: "create-with-name",
      outcome: "works",
      observed:
        "Entering a team name, and optionally an icon, creates the organization and opens its setup.",
      proof:
        "The organization switcher lists the new organization, and its URL uses the new handle.",
    },
    {
      id: "invalid-details-refused",
      outcome: "refuses",
      observed: "An empty or invalid team name is refused with a message beside the field.",
      proof: "No organization is added to the switcher.",
    },
    {
      id: "preparing-fails-with-retry",
      outcome: "fails",
      observed: "When the team details cannot be prepared, the page says so and offers Try again.",
      proof: "Try again continues to the same form without creating a duplicate organization.",
    },
  ],
};
