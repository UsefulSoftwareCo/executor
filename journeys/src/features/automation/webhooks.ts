import type { Feature } from "../../contracts/feature.ts";
import {
  hosted,
  hostedApi,
  http,
  orgApi,
  orgRoute,
  reach,
  route,
} from "../../implementation/build.ts";

export const feature: Feature = {
  id: "automation.webhooks",
  title: "Webhooks",
  summary:
    "See an app's webhook subscriptions, configure the webhooks each account provides, and retry one that is not working.",
  reaches: [
    reach(
      "local-web",
      ["An app", "Webhooks"],
      [
        route("/apps/$appId"),
        http("GET", "/dashboard/api/apps/:app/webhooks"),
        http("GET", "/dashboard/api/apps/:app/webhook-sources"),
        http("PUT", "/dashboard/api/apps/:app/webhook-sources/:account/config"),
        http("POST", "/dashboard/api/apps/:app/webhooks/:subscription/reconcile"),
        http("*", "/api/webhooks/:appId/:subscriptionId"),
        http("POST", "/api/events/relay/:subscriptionId"),
      ],
    ),
    ...hosted(
      ["An app", "Webhooks"],
      [
        orgRoute("/apps/$appId"),
        orgApi("GET", "/apps/:app/webhooks"),
        orgApi("GET", "/apps/:app/webhook-saved-deliveries"),
        orgApi("GET", "/apps/:app/webhook-sources"),
        orgApi("PUT", "/apps/:app/webhook-sources/:account/config"),
        orgApi("POST", "/apps/:app/webhooks/:subscription/reconcile"),
        http("*", "/api/webhooks/:appId/:subscriptionId"),
        http("POST", "/api/events/relay/:subscriptionId"),
      ],
    ),
    reach(
      "local-api",
      ["Call the local HTTP API with the server's API key"],
      [
        http("GET", "/v1/apps/:app/webhooks"),
        http("POST", "/v1/apps/:app/webhooks"),
        http("GET", "/v1/apps/:app/webhooks/:subscription"),
        http("DELETE", "/v1/apps/:app/webhooks/:subscription"),
        http("POST", "/v1/apps/:app/webhooks/:subscription/confirm-removal"),
        http("POST", "/v1/apps/:app/webhooks/:subscription/deliver"),
        http("POST", "/v1/apps/:app/webhooks/:subscription/reconcile"),
        http("GET", "/v1/apps/:app/webhook-definitions"),
        http("GET", "/v1/apps/:app/webhook-sources"),
        http("PUT", "/v1/apps/:app/webhook-sources/:account"),
        http("PATCH", "/v1/apps/:app/webhook-sources/:account"),
        http("DELETE", "/v1/apps/:app/webhook-sources/:account"),
      ],
    ),
    ...hostedApi(
      ["Call the organization's HTTP API with a token"],
      [
        orgApi("GET", "/apps/:app/webhooks"),
        orgApi("GET", "/apps/:app/webhook-saved-deliveries"),
        orgApi("GET", "/apps/:app/webhook-sources"),
        orgApi("PUT", "/apps/:app/webhook-sources/:account/config"),
        orgApi("POST", "/apps/:app/webhooks/:subscription/reconcile"),
        orgApi("POST", "/apps/:app/webhooks"),
        orgApi("GET", "/apps/:app/webhooks/:subscription"),
        orgApi("DELETE", "/apps/:app/webhooks/:subscription"),
        orgApi("POST", "/apps/:app/webhooks/:subscription/confirm-removal"),
        orgApi("GET", "/apps/:app/webhook-definitions"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "list-subscriptions",
      outcome: "works",
      observed:
        "Each webhook shows its state, a copyable callback URL and its source when known. With no subscriptions, Webhooks says No webhook subscriptions.",
      proof: "A subscription created by the app appears in the list.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "configure",
      outcome: "works",
      observed:
        "Configuration titles show the account and provider, adding the account ID when titles match. Save webhook configuration stores a JSON object with one configuration per webhook name.",
      proof: "The saved configuration is shown after a reload.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "invalid-configuration",
      outcome: "refuses",
      observed: "Configuration that is not a JSON object is refused with Enter a JSON object.",
      proof: "The previous configuration is kept.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "deliveries-reach-app",
      outcome: "works",
      observed: "Events the service sends to a subscription's callback URL reach the app.",
      proof: "The app's workflows or data reflect the delivered event.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "retry",
      outcome: "works",
      observed: "Retry webhook registers a subscription with the service again.",
      proof: "The subscription's state returns to working.",
      surfaces: ["local-web", "cloud-web", "self-host-web"],
    },
    {
      id: "registration-handshake",
      outcome: "works",
      observed: "A service can verify a callback URL while the app is registering the webhook.",
      proof: "The callback returns the X-Hook-Secret header the app echoes and drops Set-Cookie.",
      surfaces: ["local-api"],
    },
    {
      id: "setup-after-deletion",
      outcome: "works",
      observed: "Deleting an app during webhook setup leaves other apps able to register webhooks.",
      proof: "A webhook source linked to another app after the deletion becomes ready.",
      surfaces: ["local-api"],
    },
    {
      id: "api-subscribe",
      outcome: "works",
      observed:
        "The API subscribes an app to a webhook an account provides, and removes the subscription.",
      proof: "The subscription is listed on the app's Webhooks tab.",
      surfaces: ["local-api", "cloud-api", "self-host-api"],
    },
  ],
};
