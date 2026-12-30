import type { Feature } from "../../contracts/feature.ts";
import { hosted, http, orgApi, orgRoute, reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "automation.webhook-setup",
  title: "Set up webhook",
  summary:
    "Finish a webhook that must be added by hand at the service: copy its callback URL, enter the signing secret, and confirm; or remove it.",
  reaches: [
    reach(
      "local-web",
      ["Open the setup link from your agent or the Webhooks tab", "Webhook setup"],
      [
        route("/webhooks/$appId/$subscriptionId"),
        http("GET", "/webhook-setup/api/:app/:subscription"),
        http("POST", "/webhook-setup/api/:app/:subscription"),
        http("DELETE", "/webhook-setup/api/:app/:subscription"),
        http("POST", "/webhook-setup/api/:app/:subscription/confirm-removal"),
        http("GET", "/webhook-setup/api/:app/:subscription/link"),
      ],
    ),
    ...hosted(
      ["Open the setup link from your agent or the Webhooks tab", "Set up webhook"],
      [
        orgRoute("/webhooks/$appId/$subscriptionId"),
        orgApi("GET", "/webhook-setup/:app/:subscription"),
        orgApi("POST", "/webhook-setup/:app/:subscription"),
        orgApi("DELETE", "/webhook-setup/:app/:subscription"),
        orgApi("POST", "/webhook-setup/:app/:subscription/confirm-removal"),
        orgApi("GET", "/apps/:app/webhooks/:subscription/setup-link"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "finish-setup",
      outcome: "works",
      observed:
        "After copying the callback URL to the service, entering the signing secret and confirming I added this webhook in the provider, Finish setup completes it.",
      proof:
        "The page says you can return to your agent, and the subscription is active on the Webhooks tab.",
    },
    {
      id: "cancel-setup",
      outcome: "works",
      observed: "Cancel setup abandons the webhook.",
      proof: "The subscription is not active.",
    },
    {
      id: "remove",
      outcome: "works",
      observed:
        "Remove webhook, then Confirm removal once it is deleted at the service, removes the subscription.",
      proof: "The subscription is gone from the Webhooks tab.",
    },
    {
      id: "invalid-input",
      outcome: "refuses",
      observed: "Configuration that is not valid JSON says Enter valid JSON.",
      proof: "Setup is not finished.",
    },
    {
      id: "no-longer-registered",
      outcome: "fails",
      observed:
        "A webhook that the service no longer has says it is no longer registered with the provider, or Webhook disabled.",
      proof: "The subscription shows the same state on the Webhooks tab.",
    },
  ],
};
