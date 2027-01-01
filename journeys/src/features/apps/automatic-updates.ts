import type { Feature } from "../../contracts/feature.ts";
import { orgApi, orgRoute, reach } from "../../implementation/build.ts";

const endpoints = [
  orgApi("GET", "/apps/:app/automatic-updates"),
  orgApi("POST", "/apps/:app/automatic-updates"),
];

export const feature: Feature = {
  id: "apps.automatic-updates",
  title: "Automatic updates",
  summary: "Choose whether an app added from the official catalog gets updates on Executor Cloud.",
  reaches: [
    reach(
      "cloud-web",
      ["An app added from the catalog", "Settings", "Automatic updates"],
      [orgRoute("/apps/$appId"), ...endpoints],
    ),
    reach("cloud-api", ["Ask whether an app gets automatic updates, or turn them off"], endpoints),
    reach("self-host-api", ["Ask whether an app gets automatic updates; none do"], endpoints),
  ],
  behaviors: [
    {
      id: "toggle",
      outcome: "works",
      observed:
        "Turning automatic updates off for an app added from the catalog stays chosen, and so does turning them on again.",
      proof: "Asking again answers with the last choice.",
      surfaces: ["cloud-web", "cloud-api"],
    },
  ],
};
