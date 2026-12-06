import type { Feature } from "../../contracts/feature.ts";
import { http, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "local.owner-migration",
  title: "Records of other owners",
  summary:
    "After an upgrade, the local dashboard tells you when records saved under another owner are waiting to move, or could not move, and how to finish.",
  unsure:
    "It appears only on installations upgraded from older versions, so it may be an upgrade notice rather than a feature.",
  reaches: [
    reach(
      "local-web",
      ["Any dashboard page", "Banner at the top"],
      [route("/"), http("GET", "/dashboard/api/owner-migration")],
    ),
  ],
  behaviors: [
    {
      id: "waiting-records-explained",
      outcome: "works",
      observed:
        "The banner says that records of other owners wait to move, and says to restart Executor to move them.",
      proof: "After a restart with nothing left to move, the banner is gone.",
    },
    {
      id: "failed-move-reported",
      outcome: "fails",
      observed:
        "When records could not move, the banner lists each one, such as an OAuth client or a pending approval, with what to do about it.",
      proof: "The banner stays, listing the same records, until each is resolved.",
    },
  ],
};
