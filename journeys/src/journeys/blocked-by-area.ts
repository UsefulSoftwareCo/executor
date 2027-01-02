import type { BehaviorId, Blocked, JourneySurface } from "../contracts/journey.ts";

const expiry =
  "a connection link expires on the Local process's wall clock, which no journey controls; needs a clock seam for the Local process, or a lab option to start Local with a short link lifetime";
const unremembered =
  "map and product disagree: the approval page offers Remember this approval only when the request carries _meta.persist, and no Executor approval sets it, so an agent's call to an app's tool can be approved only once (packages/ui/src/implementation/dashboard/browser-approval.tsx; the page shows Approve, Decline and Cancel only)";
const builtInApp =
  "every Local installs the managed Executor app and its Local Executor account, which cannot be removed; needs a lab option to start Local without the built-in app";
const unavailableLabel =
  "map and product disagree: an account whose access was revoked at the service is shown as Credentials not working (the app's Accounts tab, after a check) and Credentials refused (its Tools tab), never Unavailable; the dashboard says Unavailable only when the account's provider or sign-in method is gone from the store or its saved grant cannot be read (packages/sdk/src/implementation/accounts.ts signIn), which no person's path reaches: a redeploy that changes the provider makes it a new provider and asks for a new account. Its tools do refuse to run: the revoked token's call answers the service's 401, with no other account";
const expiredGrant =
  "The OAuth stand-ins issue tokens that renew or never expire. A journey needs an expiring token without a refresh token and control of the product clock to expire it after a successful check. The account-app-status-prefers-sign-in invariant covers the status shown at expiry.";
const serverDown =
  "map and product disagree: the Connect dialog always says Executor keeps running until stopped and to run executor or executor service start after a restart (apps/local/web/src/implementation/pages/connections.tsx); when the server is not running, the dashboard it serves shows Server unavailable instead, so no page states that the server is down and gives these steps";
const telemetry =
  "feedback is accepted only with product analytics on, which sends to the network; needs a stand-in analytics endpoint";
const silentStart =
  "product defect: when the background Executor is slow to start, executor mcp prints Starting background Executor..., never answers the client's initialize and exits 0 with no message, 69-121 s in (gate admission, milder starved cell of 2 CPUs and 4 busy loops at time scale 4: cell 1 failed 8 of 10 and then 6 of 10 runs, cell 3 passed 10 of 10); the journey comes back when executor mcp answers with an error and a non-zero exit whenever the background start does not finish in time, as the feature map says it does";

const chatPages =
  "the harness's MCP agent cannot read an app's page; needs resources/read in that agent and a test app whose page is missing or fails on request. The mcp-app-pages-say-why-they-are-missing and apps-host-app-pages-name-their-failure invariants cover the answers.";

const at = (
  surface: JourneySurface,
  seam: string,
  behaviors: ReadonlyArray<BehaviorId>,
): ReadonlyArray<Blocked> => behaviors.map((behavior) => ({ behavior, surface, seam }));

const cliUnremembered =
  "map and product disagree, the same question already recorded for the web surfaces and MCP: a call the CLI makes with approvals in the browser opens the same approval page, which offers Approve, Decline and Cancel and no Remember this approval (cli-sign-in.browser-approve-cloud reads the page's choices), because the page offers it only when the request carries _meta.persist and no Executor approval sets it (packages/ui/src/implementation/dashboard/browser-approval.tsx)";
const lateLinkStatus =
  "product defect: after linking another account to an app's requirement, the account it replaced can keep the check status it had while linked (Working, with a time) on a settled page; a reload never shows it. The row takes that account's status from the live overview (apps/local/web/src/contracts/api.ts, overviewAtom; accounts={overview.accounts} on the Accounts tab), and the link refreshes only the link lists and choices (apps/local/web/src/contracts/app-accounts.ts, linkChanged). The server marks the overview stale when the link is written, but computes and pushes the new snapshot only after the link has answered (packages/reactivity/src/implementation/store.ts, subscribe), so until that push arrives the page shows the old snapshot, and nothing on the page counts the push as pending. In the gate's journey admission under the adopted cell, 27 of 60 runs read it: idle 2, 3 and 3 of 10 at 1, 4 and 9 workers, CPU-starved 6, 5 and 8 of 10";

const webhookStaysListed =
  "map and product disagree: after Remove webhook and Confirm removal (the page says Removal confirmed), the Webhooks tab still lists the subscription, as pushes stopped, instead of no longer listing it: the subscriptions list returns stopped rows (packages/sdk/src/implementation/webhooks.ts, list) and the tab draws every row with its status (packages/ui/src/implementation/dashboard/webhooks.tsx), seen on Local and Cloud";

const newFormatAccount =
  "needs a new-format app that asks for an account in the lab: the journeys' app is built in the earlier format. packages/dashboard-start/test/connect-form-ui.test.ts renders the form for an app built with apps 2, with and without hosts.";

export const toolsAccountsBlocked: ReadonlyArray<Blocked> = [
  ...(["local-web", "cloud-web", "self-host-web"] as const).flatMap((surface) =>
    at(surface, newFormatAccount, [
      "accounts.connect-account/new-format-lists-hosts",
      "accounts.connect-oauth/new-format-lists-hosts",
    ]),
  ),
  ...at("cli", silentStart, ["connections.stdio/local-by-default"]),
  ...at("local-web", webhookStaysListed, ["automation.webhook-setup/remove"]),
  ...at("local-web", lateLinkStatus, [
    "accounts.app-accounts/replace-link",
    "accounts.app-accounts/link-existing",
  ]),
  ...at("mcp", telemetry, ["tools.executor-app/send-feedback"]),
  ...at("mcp", chatPages, [
    "tools.find-and-call/app-page-shown",
    "tools.find-and-call/app-page-missing",
  ]),
  ...at("local-web", unremembered, ["approvals.agent-approvals/remember-approval"]),
  ...at("mcp", unremembered, ["approvals.agent-approvals/remember-approval"]),
  ...at("cli", cliUnremembered, ["approvals.agent-approvals/remember-approval"]),
  ...at("local-web", builtInApp, ["accounts.browse-accounts/empty"]),
  ...at("local-web", expiredGrant, ["accounts.browse-accounts/needs-sign-in"]),
  ...at("cloud-web", expiredGrant, ["accounts.browse-accounts/needs-sign-in"]),
  ...at("self-host-web", expiredGrant, ["accounts.browse-accounts/needs-sign-in"]),
  ...at("local-web", unavailableLabel, ["accounts.app-accounts/unavailable-account"]),
  ...at("local-web", serverDown, ["connections.connect-assistant/server-not-running"]),
  {
    behavior: "accounts.manage-account/disconnect",
    surface: "local-web",
    seam: "product defect: after Disconnect account, the app's Accounts tab still lists the deleted account as linked on a settled page, while the accounts API already returns none; a reload clears it (2 of 3 probe runs, 3 of 9 journey runs)",
  },
  {
    behavior: "connections.manage-connections/approval-permissions",
    surface: "local-web",
    seam: "map and product disagree: Local's New connection and connection pages have no approval setting; the approval mode is chosen per client on the consent page",
  },
  ...at("local-web", expiry, ["accounts.connect-from-link/expired-link"]),
];
