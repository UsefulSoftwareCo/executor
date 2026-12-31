import type { Feature } from "../../contracts/feature.ts";
import { orgRoute, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "install.update-keeps-data",
  title: "Update and keep your data",
  summary:
    "Start a newer version of Local or a self-hosted server on the data of an older one, from beta 85 of version 2 on.",
  reaches: [
    reach(
      "local-web",
      ["Stop Executor", "Start the newer version", "Open the dashboard"],
      [route("/apps/$appId"), route("/activity")],
    ),
    reach(
      "self-host-web",
      ["Stop the container", "Start the newer image on the same volume", "Sign in"],
      [orgRoute("/apps/$appId"), orgRoute("/activity")],
    ),
  ],
  behaviors: [
    {
      id: "apps-and-accounts-stay",
      outcome: "works",
      observed:
        "After the update people sign in as before, and their apps still have the accounts linked to them.",
      proof:
        "The app's Accounts tab shows the account linked before the update, the app's saved data is there, and a second start changes nothing more.",
    },
    {
      id: "agents-and-activity-stay",
      outcome: "works",
      observed:
        "After the update an agent with the API key from before still calls the app's tools with the linked account, and Activity still lists the calls made before.",
      proof: "Activity lists the call made before the update beside the calls made after it.",
    },
  ],
};
