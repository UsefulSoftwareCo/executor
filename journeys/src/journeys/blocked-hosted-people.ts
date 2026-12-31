import type { BehaviorId, Blocked } from "../contracts/journey.ts";
import { selfHostAppEgress } from "./blocked-hosted-apps.ts";

const provisioning = `product defect: nobody can tell when a new organisation is ready (its default app, the person's access to it and their managed account are created in the background, and no answer, stream or flag says it has finished): on a new Cloud organisation, pages that show what provisioning creates read as settled before it lands. Accounts read as settled with No accounts available and later listed Your Executor access (3 of 3 fresh organisations); Tokens listed the Executor app's key in one run and not in the other at the same point; Connections and New connection list the default Executor app only once it installs; Settings shows the app and account counts (the known case); a group's page lists the Executor app once it installs. Nothing on these pages reads provisioning state, so no settle signal can be truthful. Evidence is listed in the hosted-b journeys report.`;
const needsDeploy =
  "product defect: nobody can tell when a new organisation is ready (its default app, the person's access to it and their managed account are created in the background, and no answer, stream or flag says it has finished): on self-host the proof needs a deployed app, so the journey must use the npm registry stand-in, and then the default app installs in the background and these pages show it or its account (Accounts lists the managed account, Tokens its key, New connection and a group's page the app) before or after they read as settled";
const selfHostAppsPage =
  "product defect: nobody can tell when a new organisation is ready: the proof opens the organization's Apps page, which shows the default app only once its background install lands, and right after setup can settle on No apps available and never update";
const oauthClientsEmpty =
  "product defect: nobody can tell when a new organisation is ready: the OAuth clients dialog of an organization with no clients says to add an app that signs in with OAuth only while no app does, and the default Executor app, which signs in with OAuth (its provider's oauth sign-in discovers the instance's own /api), is installed in the background with no signal, so whether Register client is offered or disabled with that reason depends on how far provisioning has got";
const v1Legacy =
  "needs a Cloud whose database holds organizations and toolkits migrated from Executor v1: a v1 URL (/<v1 slug or org_ id>/mcp, /mcp/toolkits/<toolkit>) resolves only through the private_v1_legacy_org and private_v1_legacy_toolkit rows the v1 shutdown migration wrote (apps/hosted/cloud/src/implementation/v1-legacy-mcp.ts); no current product path creates them, and the lab's Cloud starts with none";
const providerAcceptsAnyToken =
  "map and product disagree: an account whose access was revoked at the service is shown as Credentials not working (the app's Accounts tab, after a check) and Credentials refused (its Tools tab), never Unavailable; the dashboard says Unavailable only when the account's provider or sign-in method is gone from the store or its saved grant cannot be read (packages/sdk/src/implementation/accounts.ts signIn), which no person's path reaches: a redeploy that changes the provider makes it a new provider and asks for a new account. Its tools do refuse to run: the revoked token's call answers the service's 401, with no other account";
const setupPromptOrder =
  "map and product disagree: the map says that once the assistant has added the MCP server, the setup guide says Executor is connected and offers the first prompt to send; the product says Executor is connected (Approved for <client>) and offers Next: connect accounts, and the first prompt comes a step later (apps/hosted/web/src/implementation/pages/agent-setup.tsx, where the guide's next step is accounts and the prompt step follows it)";
const unremembered =
  "map and product disagree, as on Local: the approval page offers Remember this approval only when the request carries _meta.persist, and no Executor approval sets it (packages/ui/src/implementation/dashboard/browser-approval.tsx); the hosted approval page for an app's tool shows Approve, Decline and Cancel only";
const fault = (what: string) =>
  `needs a way for a journey to make ${what} fail; the lab has no fault seam for the hosted products, and the product shows this only when that request fails`;
const billingHttps =
  "the billing stand-in answers with http:// loopback checkout and portal addresses, and the dashboard opens only https:// billing addresses (openBillingUrl in apps/hosted/cloud/web/src/implementation/pages/billing.tsx), so it says Unable to confirm the plan change; needs the billing stand-in served over https on loopback with a certificate the journey's browser trusts";
const marketingFonts =
  "deleting the account sends the browser to Cloud's front page (window.location.replace('/')), the marketing site, which loads fonts from fonts.googleapis.com; journeys refuse every request outside loopback";
const welcomeJob =
  "the only unsubscribe link Executor signs is in the welcome email, which Cloud sends from a job that runs every five minutes on its wall clock; the lab cannot run that job on demand, and waiting for it would pass the five-minute limit";
const connectionApproval =
  "map and product disagree: the map says a connection can require approval in Executor or let its client approve, but the hosted New connection and connection pages have no approval setting (the recorded tree of hosted-manage-connections.create-self-host at its created checkpoint); approvals are chosen per client on the consent page, as on Local";
const oneOrganization =
  "map and product disagree: self-host never offers creating an organization (OrganizationEntry and the shell pass allowCreate false) and first-run setup makes the only one, so no person can belong to two organizations through the product";
const cloudSsoDomain =
  "needs a verified domain a no-network journey cannot publish: Continue with SSO finds the company's provider by the work email's domain, and Cloud accepts only a provider whose domain Better Auth has verified by a DNS TXT record on that domain (domainVerified, with domainVerification enabled, in apps/hosted/cloud/src/implementation/sso.ts); the lab's Cloud also starts no identity provider for SSO (its workos stand-in serves the v1 captured API keys, not sign-in)";
const otherMethodEmail =
  "seeding a stand-in's user needs the harness to hand the journey Cloud's stand-ins, which is a harness change for after the merge: the behavior needs a provider stand-in user whose email already has an Executor account, Cloud's Google and GitHub stand-ins start with fixed users (testuser@gmail.com, admin@localhost), and a journey can neither seed one with its own person's email nor sign up first with the stand-in user's email (it reads only its own person's mail)";
const ssoProvider = "needs a stand-in SSO identity provider for self-host";

const unlinkStatus =
  "product defect, cause not established: after Unlink and Keep account, the app's Accounts tab has shown the account just unlinked with the check status it had while linked (Working and a time) on a settled page, until a later refresh of the tab's account data dropped it. The row draws its status from the tab's accounts list, which comes from the organization inventory (packages/ui/src/implementation/dashboard/app-accounts.tsx, AccountStatus; apps/hosted/web/src/implementation/pages/app-detail.tsx, atoms.inventory). The unlink refreshes that inventory (apps/hosted/web/src/contracts/app-accounts.ts, linkChanged, through refreshResourceDirectory), and the refetch counts as settling while it runs (inventoryAtom passes through settles, and revalidated and acknowledgedQuery keep its waiting), so the refetch alone does not explain it. None of 20 idle runs of hosted-app-accounts.unlink on ci-revamp 077e1aca6e read it (10 on Cloud, 10 on self-host), so there is no failing trace to name the cause from";
const lateLinkStatus =
  "product defect, cause not established: hosted-app-accounts.link-cloud failed at relinked in another workstream's whole-suite run on boat, where the just-unlinked Pantry notebook still showed Working and a time on a settled page. Local shows the same thing for a different reason (its row reads a live overview that the server pushes only after the link has answered, journeys/src/journeys/blocked-by-area.ts), but hosted's link refreshes the organization inventory the row reads, and that refetch counts as settling while it runs (apps/hosted/web/src/contracts/app-accounts.ts, linkChanged, through refreshResourceDirectory). None of 40 runs of hosted-app-accounts.link on ci-revamp 077e1aca6e read it (20 idle, 20 CPU-starved across Cloud and self-host), so there is no failing trace to name the cause from. Both products render the tab from the same code over the same hosted server's account data, so the self-host half stays blocked with Cloud's";

const on = (
  surface: "cloud-web" | "self-host-web",
  seam: string,
  behaviors: ReadonlyArray<BehaviorId>,
): ReadonlyArray<Blocked> => behaviors.map((behavior) => ({ behavior, surface, seam }));
const both = (seam: string, behaviors: ReadonlyArray<BehaviorId>) => [
  ...on("cloud-web", seam, behaviors),
  ...on("self-host-web", seam, behaviors),
];

const approvedRunUnseen =
  "needs a completion the product does not expose: once a scheduled run's call is approved the run continues in the background, and nothing on Cloud reports that it finished: the Schedules tab stays as it was after Run now until a reload (the Run now defect), the Approvals list shows only runs still waiting, and the tool call log never records a scheduled run's calls (only the MCP and dashboard call paths in apps/hosted/server/src/implementation/mcp.ts and tools.ts write to it, although schedule is a declared source), so a journey cannot tell when to look for the approved call's result";

export const hostedPeopleBlocked: ReadonlyArray<Blocked> = [
  ...both(unlinkStatus, ["accounts.app-accounts/unlink"]),
  ...both(provisioning, ["accounts.app-accounts/changed-executor-app"]),
  ...both(lateLinkStatus, [
    "accounts.app-accounts/replace-link",
    "accounts.app-accounts/link-existing",
  ]),
  ...on("cloud-web", provisioning, [
    "accounts.browse-accounts/empty",
    "accounts.browse-accounts/list",
    "accounts.browse-accounts/only-your-accounts",
    "accounts.browse-accounts/search",
    "accounts.manage-account/check-health",
    "accounts.manage-account/disconnect",
    "accounts.manage-account/disconnect-unused",
    "accounts.manage-account/rename",
    "connections.manage-connections/app-not-deployed",
    "connections.manage-connections/choose-tools",
    "connections.manage-connections/create-connection",
    "connections.manage-connections/revoke-connection",
    "connections.manage-connections/run-on-shared-account",
    "organizations.delete-organization/delete-after-confirming-url",
    "organizations.groups/group-apps",
    "organizations.members/member-limit",
    "organizations.members/remove-member",
    "organizations.organization-settings/upload-icon",
    "organizations.setup/connect-accounts-per-app",
    "profile.tokens/app-token-marked",
    "profile.tokens/create-token",
    "profile.tokens/invalid-expiry-refused",
    "profile.tokens/old-address-redirects",
    "profile.tokens/revoke-token",
  ]),
  ...on("self-host-web", needsDeploy, [
    "accounts.browse-accounts/empty",
    "accounts.browse-accounts/list",
    "accounts.browse-accounts/only-your-accounts",
    "accounts.browse-accounts/search",
    "accounts.manage-account/check-health",
    "accounts.manage-account/disconnect",
    "accounts.manage-account/disconnect-unused",
    "accounts.manage-account/rename",
    "approvals.scheduled-run-approvals/already-answered",
    "approvals.scheduled-run-approvals/approve",
    "approvals.scheduled-run-approvals/decline",
    "approvals.scheduled-run-approvals/waiting-list",
    "connections.manage-connections/choose-tools",
    "connections.manage-connections/run-on-shared-account",
    "organizations.groups/group-apps",
    "organizations.setup/connect-accounts-per-app",
    "profile.tokens/app-token-marked",
  ]),
  ...on("self-host-web", selfHostAppsPage, [
    "organizations.join-organization/accept",
    "profile.profile/organizations-listed",
  ]),
  ...on("self-host-web", oneOrganization, ["organizations.switch-organization/switch"]),
  ...both(providerAcceptsAnyToken, ["accounts.app-accounts/unavailable-account"]),
  ...on("self-host-web", selfHostAppEgress, [
    "accounts.oauth-clients/edit-applies-to-new-connections",
  ]),
  ...both(oauthClientsEmpty, ["accounts.oauth-clients/none-yet"]),
  ...on("self-host-web", needsDeploy, ["connections.authorize-client/allow-all-apps"]),
  ...on("self-host-web", oneOrganization, ["connections.authorize-client/choose-organization"]),
  ...both(setupPromptOrder, ["organizations.setup/assistant-connected"]),
  ...on("cloud-web", provisioning, ["organizations.setup/open-dashboard"]),
  ...on("cloud-web", provisioning, [
    "publishing.signed-packages/publisher-identity",
    "publishing.signed-packages/agent-prompt",
  ]),
  ...on("self-host-web", selfHostAppsPage, ["organizations.setup/open-dashboard"]),
  ...on("cloud-web", provisioning, ["connections.manage-connections/revoke-agent"]),
  ...on("cloud-web", v1Legacy, [
    "connections.legacy-urls/toolkit-url",
    "connections.legacy-urls/v1-url-connects",
  ]),
  ...both(unremembered, ["approvals.agent-approvals/remember-approval"]),
  ...both(connectionApproval, ["connections.manage-connections/approval-permissions"]),
  ...both(fault("loading the members"), ["organizations.members/members-unavailable"]),
  ...both(fault("checking the assistant's connection"), [
    "organizations.setup/connection-check-fails",
  ]),
  ...both(fault("loading your organizations"), ["profile.profile/organizations-unavailable"]),
  ...both(fault("loading your sessions"), ["profile.sessions/sessions-unavailable"]),
  ...on("cloud-web", fault("loading billing"), ["billing.plans/billing-unavailable"]),
  ...on("cloud-web", fault("preparing the team details"), [
    "organizations.create-organization/preparing-fails-with-retry",
  ]),
  ...on("cloud-web", fault("checking what deleting the account removes"), [
    "profile.delete-account/preview-fails",
  ]),
  ...on("cloud-web", fault("saving the email preference"), [
    "profile.email-preferences/save-fails",
  ]),
  ...on("cloud-web", approvedRunUnseen, ["approvals.scheduled-run-approvals/approve"]),
  ...on("cloud-web", billingHttps, ["billing.plans/change-plan", "billing.plans/manage-billing"]),
  ...on("cloud-web", marketingFonts, ["profile.delete-account/delete-after-confirming-email"]),
  ...on("cloud-web", welcomeJob, ["profile.email-preferences/unsubscribe"]),
  ...on("cloud-web", cloudSsoDomain, ["sign-in.web-sign-in/sso-sign-in"]),
  ...on("cloud-web", otherMethodEmail, ["sign-in.web-sign-in/email-used-by-other-method"]),
  ...on("self-host-web", ssoProvider, ["sign-in.web-sign-in/sso-sign-in"]),
];
