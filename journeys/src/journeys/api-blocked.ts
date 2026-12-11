import type { BehaviorId, Blocked } from "../contracts/journey.ts";
import { selfHostAppEgress } from "./blocked-hosted-apps.ts";

type ApiSurface = "local-api" | "cloud-api" | "self-host-api";

const on = (
  surfaces: ReadonlyArray<ApiSurface>,
  seam: string,
  behaviors: ReadonlyArray<BehaviorId>,
): ReadonlyArray<Blocked> =>
  surfaces.flatMap((surface) => behaviors.map((behavior) => ({ behavior, surface, seam })));

const unknownAppForbidden =
  "map and product disagree: the map says an unknown app id answers AppNotFound, but Cloud and self-host answer 403 OrganizationForbidden (Your current membership or role does not allow this action in this organization) for an app id that is not in the token's own organization, the same answer as for an organization the person does not belong to; the web page shows the same refusal";

const cloudWebhookSubscribe =
  "map and product disagree: the map says the API subscribes an app to a webhook and removes the subscription; on Cloud, POST /apps/:app/webhooks answers the subscription active at once and the app's Webhooks tab lists it (issues, active), and DELETE /apps/:app/webhooks/:subscription unregisters the hook at the service (the GitHub stand-in received DELETE /repos/admin/notes/hooks/1 and answered 204), but the subscription is kept: the DELETE answers it with status stopped and GET /apps/:app/webhooks still lists it as stopped. This is the same disagreement as automation.webhook-setup/remove, where after Confirm removal the Webhooks tab still lists the subscription as stopped; whether stopped counts as removed is the owner's to say";

const localWebhookTab =
  "map and product disagree: with the webhook stand-in, POST /v1/apps/:app/webhooks subscribes the app (status active, listed by GET /v1/apps/:app/webhooks), but the app's Webhooks tab does not list it: the tab shows only the webhook configuration of the account, still {}, so the map's proof (the subscription is listed on the app's Webhooks tab) does not hold for a subscription made through the API";

const registryStandIn =
  "needs a registry stand-in: Local lists, installs and publishes through the hosted registry at EXECUTOR_REGISTRY_URL, by default the public Executor origin, which a no-network journey cannot reach";

const runNowPolls =
  "a client can only learn of the run by polling: run now answers with the schedule (its next time moved to now, activeRun null) and no run id; the scheduler starts the run later in the background, and the run appears in GET /v1/scheduled-runs only some time after, with no signal the API gives for it (finding in the API report); Local's schedule endpoints also answer ScheduleNotFound unless the request names actor local, which the API documents as optional";

const localApprovalRefused =
  "map and product disagree: Local's API answers 403 with an empty body to every request for /v1/scheduled-runs/:run/approval (the server's access middleware refuses that path to API-key callers, apps/local/server/src/implementation/server.ts), so the API can neither read nor answer a scheduled run's approval on Local";

const localCredentialCheck =
  "map and product disagree: the map says the API reports, per requirement, whether the linked account works and reports a requirement with no linked account as missing; Local's API offers only POST /v1/apps/:app/credential-checks, which its own documentation says checks credentials passed in the request before they are saved and records nothing, and no Local API endpoint reports a requirement's linked account";

const localCallRecord =
  "map and product disagree: the proof says the call is recorded like a call made over MCP, but Local keeps no record of tool calls a client can read (tool-call activity exists on Cloud and self-host only, and Local's dashboard has no activity page), so the API call's result can be shown but not the record the map names";

const credentialCheck =
  "map and product disagree: the map says the API reports, per requirement, whether the linked account works and reports a requirement with no linked account as missing; Cloud's and self-host's GET /apps/:app/accounts/user answer [] for an app whose requirement has no account (it reports linked accounts, not requirements), and POST /apps/:app/credential-checks checks credentials passed in the request, answering credentials_rejected or healthy, without reference to any linked account";

const hostedRunNowPolls =
  "a client can only learn of the run by polling: on Cloud and self-host, run now answers with the schedule (activeRun null, nextAt moved) and no run id, and GET /scheduled-runs straight after lists nothing; the run is started later by the scheduler with no signal the API gives";

const selfHostPublishing =
  "map and product disagree: the map says self-host's API previews and publishes a commit, but self-host has no registry of its own and reads published apps from the public one; its registry answers publishing: false (packages/sdk/src/implementation/registry.ts), and the dashboard disables Publish with Publishing is not available on this server";

const appRepositoryRace =
  "product defect: self-host gives a new app its repository on a 10-second background loop, so whether GET /apps/:app answers repository null depends on how long the journey takes, and in a CPU-starved admission run it read the repository set; nothing in the product says when that loop has given an app its repository";

export const apiBlocked: ReadonlyArray<Blocked> = [
  ...on(["self-host-api"], appRepositoryRace, ["accounts.manage-account/api-manage"]),
  ...on(["cloud-api", "self-host-api"], unknownAppForbidden, ["apps.app-page/api-get"]),
  ...on(["cloud-api"], cloudWebhookSubscribe, ["automation.webhooks/api-subscribe"]),
  ...on(["self-host-api"], selfHostAppEgress, ["automation.webhooks/api-subscribe"]),
  ...on(["local-api"], localWebhookTab, ["automation.webhooks/api-subscribe"]),
  ...on(["local-api"], registryStandIn, [
    "publishing.install-published/api-registry",
    "publishing.publish/api-publish",
  ]),
  ...on(["local-api"], runNowPolls, ["automation.schedules/api-run-now"]),
  ...on(["cloud-api", "self-host-api"], hostedRunNowPolls, [
    "automation.schedules/api-run-now",
    "approvals.scheduled-run-approvals/api-answer",
  ]),
  ...on(["cloud-api", "self-host-api"], credentialCheck, [
    "accounts.app-accounts/api-credential-check",
  ]),
  ...on(["self-host-api"], selfHostPublishing, ["publishing.publish/api-publish"]),
  ...on(["local-api"], localApprovalRefused, ["approvals.scheduled-run-approvals/api-answer"]),
  ...on(["local-api"], localCredentialCheck, ["accounts.app-accounts/api-credential-check"]),
  ...on(["local-api"], localCallRecord, ["tools.find-and-call/api-call"]),
];
