import type { BehaviorId, Blocked } from "../contracts/journey.ts";

const unknownApp =
  "map and product disagree: opening an app id that does not exist in your own organisation shows Organization access denied (Your current membership or role does not allow this action) under a heading that stays Loading app, not that the app was not found";
const provisioning =
  "product defect: a new Cloud organisation's settings page reads as settled while its default app and account are still being provisioned, so it shows 0 apps and 0 accounts, then 1 app and 0 accounts, then 1 app and 1 account (seen in 4 of 10 runs); the Apps page's installing flag clears as soon as the app exists, and the settings page reads no provisioning state at all";
const frontPageCallsGitHub =
  "Cloud's Sign out lands on the marketing front page, whose desktop download button reads GitHub's releases API (api.github.com) from the browser; journeys refuse every request outside loopback, so the page after sign-out cannot load offline";
const appsReachOnlyPublic =
  "product's address rule: on self-host, app code may reach only public addresses (NetworkRefused private_address: apps on this instance can reach only public addresses), and EXECUTOR_URL_ALLOW_HTTP_ORIGINS, which admits the provider stand-in's exact origin for Executor's own requests (OAuth token exchange), does not apply to app code; the only switch, EXECUTOR_APPS_ALLOW_PRIVATE_FETCH, admits every private address (with it on, an app also reached the npm registry stand-in, which no list names). So an app cannot register a hook at, or call, the stand-in beside the instance; the journey comes back when app egress on self-host honours the exact allowed origins";

const on = (
  surface: "cloud-web" | "self-host-web",
  seam: string,
  behaviors: ReadonlyArray<BehaviorId>,
): ReadonlyArray<Blocked> => behaviors.map((behavior) => ({ behavior, surface, seam }));

export const hostedBlocked: ReadonlyArray<Blocked> = [
  ...on("cloud-web", frontPageCallsGitHub, ["sign-in.web-sign-in/sign-out"]),
  ...on("cloud-web", unknownApp, ["apps.app-page/unknown-app"]),
  ...on("cloud-web", provisioning, [
    "organizations.organization-settings/rename",
    "organizations.organization-settings/invalid-handle-refused",
    "organizations.organization-settings/change-url",
    "organizations.members/invite-by-link",
    "organizations.members/revoke-invitation",
  ]),
  ...on("self-host-web", unknownApp, ["apps.app-page/unknown-app"]),
  ...on("self-host-web", appsReachOnlyPublic, ["automation.webhooks/deliveries-reach-app"]),
];
