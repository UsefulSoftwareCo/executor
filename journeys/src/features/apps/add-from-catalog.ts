import type { Feature } from "../../contracts/feature.ts";
import { hosted, http, orgApi, orgRoute, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "apps.add-from-catalog",
  title: "Browse app catalog",
  summary: "Add a ready-made app, such as Gmail, Notion or Linear, from Executor's catalog.",
  reaches: [
    reach(
      "local-web",
      ["Sidebar", "Apps", "Add app", "Browse app catalog"],
      [
        route("/apps/add"),
        http("GET", "/dashboard/api/catalog"),
        http("POST", "/dashboard/api/catalog/import"),
      ],
    ),
    ...hosted(
      ["Sidebar", "Apps", "Add app", "Browse app catalog"],
      [orgRoute("/apps/add"), orgApi("GET", "/catalog"), orgApi("POST", "/apps/install")],
    ),
    ...hosted(["Add app", "Browse app catalog"], [http("GET", "/api/catalog")]),
  ],
  behaviors: [
    {
      id: "search-catalog",
      outcome: "works",
      observed: "The catalog lists the available apps and Search apps narrows them.",
      proof: "Clearing the search restores the full catalog.",
    },
    {
      id: "add-catalog-app",
      outcome: "works",
      observed:
        "Adding a catalog app creates it under the chosen name and opens it to connect its accounts.",
      proof:
        "The app appears on the Apps page, and its Tools tab lists tools once its accounts are linked.",
    },
    {
      id: "name-taken",
      outcome: "refuses",
      observed: "Adding with a name another app already uses asks you to Choose another name.",
      proof: "No second app with that name is created.",
    },
  ],
};
