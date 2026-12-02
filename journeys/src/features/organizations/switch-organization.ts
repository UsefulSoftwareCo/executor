import type { Feature } from "../../contracts/feature.ts";
import { hosted, http, orgApi, orgRoute, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "organizations.switch-organization",
  title: "Switch organization",
  summary:
    "Move between the organizations you belong to; each organization's pages carry it in the address.",
  reaches: [
    ...hosted(
      ["Sidebar", "Organization switcher", "Choose organization"],
      [route("/"), orgRoute(""), orgApi("GET", "/access"), http("GET", "/api/viewer")],
    ),
    reach("cloud-web", ["Switch organization"], [http("GET", "/api/auth/organization/list")]),
  ],
  behaviors: [
    {
      id: "switch",
      outcome: "works",
      observed: "Choosing another organization opens its Apps page.",
      proof: "The address names the chosen organization and its apps are listed.",
    },
    {
      id: "no-access",
      outcome: "refuses",
      observed:
        "Opening an organization that does not exist, or that you are not a member of, says that it does not exist or you do not have access.",
      proof: "None of that organization's apps or accounts are shown.",
    },
    {
      id: "no-organization-on-instance",
      outcome: "refuses",
      observed:
        "On a self-hosted server, an account with no organization is told it has no access to this instance and to contact an administrator.",
      proof: "No dashboard page loads for that account.",
      surfaces: ["self-host-web"],
    },
  ],
};
