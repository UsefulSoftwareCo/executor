import type { Feature } from "../../contracts/feature.ts";
import { http, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "install.self-host-update",
  title: "Update available",
  summary:
    "A self-hosted Executor tells its users when a newer release exists and how to update the server.",
  reaches: [
    reach(
      "self-host-web",
      ["Any dashboard page", "Update available", "How to update"],
      [route("/org/$organizationSlug/apps"), http("GET", "/api/self-host/update")],
    ),
  ],
  behaviors: [
    {
      id: "notice-when-newer",
      outcome: "works",
      observed: "When a newer release exists, the dashboard shows Update available.",
      proof: "The notice names the newer version and is absent when the server runs the newest.",
    },
    {
      id: "update-steps",
      outcome: "works",
      observed:
        "How to update lists the steps: stop the container, back up its data volume, pull the new image, and start it again.",
      proof: "After following the steps the notice is gone.",
    },
  ],
};
