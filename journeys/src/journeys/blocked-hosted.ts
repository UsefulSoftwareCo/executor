import type { BehaviorId, Blocked } from "../contracts/journey.ts";

const unknownApp =
  "map and product disagree: a member denied access to a private app sees Organization access denied in the hosted-app-access journey, while the map expects an app they cannot use to appear missing";
const provisioning =
  "product defect: a new Cloud organisation's settings page reads as settled while its default app and account are still being provisioned, so it shows 0 apps and 0 accounts, then 1 app and 0 accounts, then 1 app and 1 account (seen in 4 of 10 runs); the Apps page's installing flag clears as soon as the app exists, and the settings page reads no provisioning state at all";
const frontPageCallsGitHub =
  "Cloud's Sign out lands on the marketing front page, whose desktop download button reads GitHub's releases API (api.github.com) from the browser; journeys refuse every request outside loopback, so the page after sign-out cannot load offline";
const appsReachOnlyPublic =
  "product's address rule: on self-host, app code may reach only public addresses (NetworkRefused private_address: apps on this instance can reach only public addresses), and the harness lists the provider stand-in's exact origin only in EXECUTOR_URL_ALLOW_HTTP_ORIGINS, which admits it for Executor's own requests (OAuth token exchange) and does not apply to app code; app code reaches a private origin only when it is listed in EXECUTOR_APPS_ALLOW_PRIVATE_ORIGINS, or with EXECUTOR_APPS_ALLOW_PRIVATE_FETCH, which admits every private address (with it on, an app also reached the npm registry stand-in, which no list names). So an app cannot register a hook at, or call, the stand-in beside the instance; the journey comes back when the harness also lists the stand-in's origin in EXECUTOR_APPS_ALLOW_PRIVATE_ORIGINS";

const noOldClients =
  "only production Cloud has a previous account callback, and only its October 2026 storage migration left clients saved without one; a journey's Cloud starts empty and no surface can create such a client. sdk-oauth-old-client-reconnect covers which accounts are told";

const noOperatorClient =
  "a server offers a sign-in of Executor's own only with its operator's OAuth client, which is fixed to a public service's sign-in address; the journeys' servers have none and sign in only at the provider stand-in. dashboard-own-client covers what the form then shows";

const on = (
  surface: "cloud-web" | "self-host-web",
  seam: string,
  behaviors: ReadonlyArray<BehaviorId>,
): ReadonlyArray<Blocked> => behaviors.map((behavior) => ({ behavior, surface, seam }));

export const hostedBlocked: ReadonlyArray<Blocked> = [
  ...on("cloud-web", frontPageCallsGitHub, ["sign-in.web-sign-in/sign-out"]),
  ...on("cloud-web", noOldClients, ["accounts.connect-oauth/old-client-may-not-allow-redirect"]),
  ...on("cloud-web", noOperatorClient, ["accounts.connect-oauth/own-client-instead-of-executors"]),
  ...on("cloud-web", unknownApp, ["apps.app-page/unknown-app"]),
  ...on("cloud-web", provisioning, [
    "organizations.organization-settings/rename",
    "organizations.organization-settings/invalid-handle-refused",
    "organizations.organization-settings/change-url",
    "organizations.members/invite-by-link",
    "organizations.members/revoke-invitation",
  ]),
  ...on("self-host-web", noOperatorClient, [
    "accounts.connect-oauth/own-client-instead-of-executors",
  ]),
  ...on("self-host-web", unknownApp, ["apps.app-page/unknown-app"]),
  ...on("self-host-web", appsReachOnlyPublic, ["automation.webhooks/deliveries-reach-app"]),
];
