import type { BehaviorId, Blocked } from "../contracts/journey.ts";

const failedBuild =
  "product defect: when Deploy latest fails to build on Cloud or self-host, the Source tab says only Unable to complete this request. The app could not be built. Check its source or try a different catalog entry., naming no stage, file or line (the build fails on index.ts:3); the previous version does stay live";
const catalog =
  "needs hosted support for the catalog stand-in: the lab's catalog feed serves Local's catalog journeys (add-from-catalog.*), but the harness hands its address (EXECUTOR_CATALOG_URL) only to a Local instance and the journeys check accepts a catalog only on Local, so neither Cloud's runtime nor self-host's container is pointed at the feed";
const exploreCatalog =
  "needs hosted support for the catalog stand-in: the harness hands the lab's catalog feed (EXECUTOR_CATALOG_URL) only to a Local instance, so the journeys' Cloud API reads no catalog and its Explore lists no templates; listing, deduplicating, looking up and reading a template's README from a stand-in feed are proven by the explore catalog invariants instead";
const mcpServerEgress =
  "product gap: on self-host an MCP server app's tools are listed by the app's own request to the server, and an app on self-host may reach only public addresses: creating an app from the MCP server stand-in's address makes its Tools tab say Tools could not be loaded, with The app threw NetworkRefused (private_address): Executor refused a request to the stand-in: apps on this instance can reach only public addresses, and it is a private, loopback or internal address. The request was not sent. App code on self-host reaches a private origin only when an operator lists it in EXECUTOR_APPS_ALLOW_PRIVATE_ORIGINS, and the harness lists the stand-in only in EXECUTOR_URL_ALLOW_HTTP_ORIGINS, which covers Executor's own requests; needs the harness to list the stand-in's origin in EXECUTOR_APPS_ALLOW_PRIVATE_ORIGINS as well";
const copyPrompt =
  "map and product disagree: on Cloud and self-host no skill has a Copy prompt; the only Copy prompt is on the No skills yet panel of an app with no skills, where it copies a prompt to add skills to the app (and is disabled for someone who cannot edit it), not one that points an agent at a skill (evidence: the No skills yet panel in packages/ui/src/implementation/dashboard/app-skills.tsx, the only Copy prompt in the Skills tab)";
const notDeployed =
  "map and product disagree: in a browser on Cloud and self-host, an app with no active version, or whose active version has no ui/ page, shows no Open app and says nothing; OpenAppAction (apps/hosted/web/src/implementation/pages/app-sign-in.tsx) passes Deploy this app before opening its page. and This app's active version has no page. only as the reason on the desktop app's disabled Open app button (DesktopAppActions in packages/ui/src/implementation/dashboard/desktop-app.tsx), which a browser without the desktop app never draws";
const followsDeploys =
  "needs a signal for when an open app page has taken a deploy: the page learns of a new version only from a push on /_executor/version and then reloads itself, and no settle mark covers that push, so a journey can only wait for the new version's own text, and a change that stops the push leaves it waiting until the driver's hang detection instead of showing a different page";
const browserInstall = "Open in Executor needs a desktop driver to receive the install link";
const otherPlatforms =
  "Web journeys run Linux Chromium, which shows the Mac and Windows downloads inline. Opening Other platforms requires a Mac or Windows browser. The desktop-download-menu-outside-dialog invariant checks where the menu opens and where its links lead.";
const cloudAppDomain =
  "needs control of Cloud's app domain while it is still being prepared; the lab's Cloud has no stand-in for the step that prepares an app's domain";
const selfHostAppDomain =
  "needs a self-host server on an origin that is not localhost and has no EXECUTOR_APP_UI_BASE_URL; the journeys serve self-host on localhost, where it always derives an app domain";
const selfHostPublishing =
  "map and product disagree: self-host reads published apps from the public registry and has no registry of its own, so Publish is disabled with Publishing is not available on this server. for every person (packages/sdk/src/implementation/registry.ts answers publishing: false); no listing can be published, refused or limited to admins on self-host";
const unknownSkill =
  "no path on the hosted dashboard: the Skills tab keeps the open skill in the page, not the address (?view=skills), so a person cannot ask it for a skill that does not exist";
const hostedReconnect =
  "product defect: when the service stops accepting an app's linked account, hosted's Tools tab (apps/hosted/web/src/implementation/pages/app-tools.tsx) shows only Review the linked accounts in Accounts to load tools.; it does not say the account's credentials were refused and offers neither Reconnect nor View accounts, which the map promises and Local shows";
const sharedCatalog =
  "needs a Cloud of its own: executor apps catalog lists every publication on the Cloud instance, and the journeys share one Cloud per run, so the listing changes with whatever other journeys published";
const updateNotice =
  "needs the self-host container started with a release EXECUTOR_BUILD_VERSION (the lab image is built as lab, which turns the check off), the npm registry stand-in serving /-/package/executor/dist-tags with a newer release, and a signal for when the background check has answered (the dashboard reads a value that check fills in later)";

const listingIcon =
  "needs a Cloud app whose real build declares an inline icon, then a published commit of only package.json, and the icon shows only as the image /api/registry/icon serves and the preview card draws, which no checkpoint compares; proven by the publishing listing-icon invariants instead";

const handleTakeover =
  "needs one organization's publishing handle to pass to another organization; Cloud gives a slug to only one organization at a time and no surface hands a removed organization's slug to another, so the resolver's refusal is proven by the package registry's identity invariant instead";
const customDomainEgress =
  "needs a public HTTPS domain whose /.well-known/atproto-did the Cloud under test fetches; Cloud fetches only public HTTPS origins and the lab has no stand-in domain it reaches, so verifying, refusing and removing a claimed domain are proven by the package registry's custom-domain invariants, which serve each domain's /.well-known/atproto-did from a stand-in HTTP client";
const runNowStale =
  "product defect: after Run now, the hosted Schedules tab reads as settled and still says Enabled; only a reload shows Run active (seen on both products in the recording run and in a probe), so the run, and the approval it waits for, cannot be followed from the page";
const unknownPackage =
  "product defect: executor apps install for a package that is not published is refused with The public app listing or its selected commit does not exist. (RegistryError, HTTP 400), which does not name the package or commit asked for";

const selfHostProvisioning =
  "product defect: right after first-run setup, self-host's Apps page can load and read as settled with No apps available and no Installing app status while the organisation's default Executor app is still being installed (the app exists before its access record, and the install flag is false once it exists), and the page does not update when it lands (1 of 10 shuffled runs); its list and search are the default app's card, so they need the npm registry stand-in and meet this window";
const appsPageProvisioning =
  "product defect: the checkpoint is the Apps page, which also shows the organisation's default Executor app; on self-host without the npm registry stand-in that app never installs and the page shows Installing app and never settles, and with the stand-in its card is missing until provisioning writes its access record (the page reads as settled without it, 1 of 10 runs); on Cloud the card reads Needs account until its account lands (2 of 10 runs)";
const cloudProvisioning =
  "product defect: a new Cloud organisation's Apps page reads as settled while its default Executor app is still waiting for its account, listing it as Needs account and later as Your Executor access (2 of 10 shuffled runs); the installing flag clears when the app exists, before its account lands";

const webhookStaysListed =
  "map and product disagree: after Remove webhook and Confirm removal (the page says Removal confirmed), the Webhooks tab still lists the subscription, as pushes stopped, instead of no longer listing it: the subscriptions list returns stopped rows (packages/sdk/src/implementation/webhooks.ts, list) and the tab draws every row with its status (packages/ui/src/implementation/dashboard/webhooks.tsx), seen on Local and Cloud; self-host runs the same list and tab";

export const selfHostAppEgress =
  "product gap: on self-host an app's own requests reach only public addresses, so the app cannot register a hook with, or call, a stand-in service; the only setting that lets them admits every private address. Needs app egress on self-host that honours the same exact allowed origins Executor's own egress does";

const backgroundRegistration =
  "needs a completion the product does not expose: saving a webhook configuration answers before the subscription is registered (the handler only wakes the background worker), the service's answer arrives before Executor stores the subscription's state, and Cloud's Webhooks tab does not refresh by itself (a defect), so nothing tells a journey when the listed state (active, or failed with Retry webhook) is in place. Either the save answering only once registration has finished, or the tab refreshing when a subscription's state changes, would let list-subscriptions and retry be written as journeys; the stand-in's journey proves delivery by waiting for an actual delivery instead. Configure meets the same thing: a valid configuration saved with an account connected starts a registration, so after the reload the tab shows No webhook subscriptions or the subscription as active depending on whether registration has finished, and a journey that recorded the page after the reload gave two different pages for one commit";

const callReference =
  "product defect: the server waits only 500 ms for the tool call log write (awaitedWriteTimeout in apps/hosted/server/src/implementation/tool-call-log.ts); if the write takes longer it answers without the call reference, and nothing sends the reference later, so the tool runner shows no Call reference for that call (1 of 10 runs on Cloud, with The tool call log write outlasted its caller's wait in Cloud's log); a reference from the tool runner can only be proven with the reference present";

const manyCalls =
  "needs a log of hundreds of thousands of tool calls: a list says how far back it searched only when reading the whole range takes over a second and a half (toolCallWalk in apps/hosted/server/src/contracts/tool-call-log.ts), and a journey records calls one at a time; the hosted-tool-call-walk invariants prove that following the steps loses nothing and that an unfinished page says so";

const stillDeleting =
  "needs a way to hold the app host's clean-up back: an app with few files is gone before the page can show it as being deleted; the app-being-deleted-says-so and apps-host-app-removal invariants prove the page and the deletion instead";

const both = (seam: string, behaviors: ReadonlyArray<BehaviorId>): ReadonlyArray<Blocked> =>
  behaviors.flatMap((behavior) => [
    { behavior, surface: "cloud-web" as const, seam },
    { behavior, surface: "self-host-web" as const, seam },
  ]);
const on = (
  surface: Blocked["surface"],
  seam: string,
  behaviors: ReadonlyArray<BehaviorId>,
): ReadonlyArray<Blocked> => behaviors.map((behavior) => ({ behavior, surface, seam }));

export const hostedAppsBlocked: ReadonlyArray<Blocked> = [
  ...on("self-host-web", selfHostProvisioning, [
    "apps.browse-apps/list",
    "apps.browse-apps/search",
    "apps.browse-apps/filter",
    "apps.browse-apps/empty",
  ]),
  ...on("cloud-web", cloudProvisioning, [
    "apps.browse-apps/list",
    "apps.browse-apps/search",
    "apps.browse-apps/filter",
    "apps.browse-apps/empty",
  ]),
  ...both(appsPageProvisioning, ["apps.rename-app/rename", "apps.delete-app/delete"]),
  ...both(stillDeleting, ["apps.delete-app/still-deleting"]),
  ...both(callReference, ["activity.tool-calls/find-by-reference"]),
  ...both(manyCalls, ["activity.tool-calls/keep-looking"]),
  ...both(failedBuild, ["apps.deploy/failed-build-keeps-version"]),
  ...on("cloud-web", catalog, ["apps.automatic-updates/toggle"]),
  ...on("cloud-api", catalog, ["apps.automatic-updates/toggle"]),
  ...both(catalog, [
    "apps.add-from-catalog/search-catalog",
    "apps.add-from-catalog/add-catalog-app",
    "apps.add-from-catalog/name-taken",
  ]),
  ...on("marketing", exploreCatalog, ["publishing.app-directory/catalog-templates"]),
  ...on("self-host-web", mcpServerEgress, [
    "apps.add-from-mcp-server/create-from-url",
    "apps.add-from-mcp-server/server-sign-in",
  ]),
  ...both(copyPrompt, ["skills.read-skills/copy-prompt"]),
  ...both(notDeployed, ["apps.app-ui/not-deployed"]),
  ...both(followsDeploys, ["apps.app-ui/page-follows-deploys"]),
  ...both(
    "needs a new-format app with a page in the lab: its build reads the packages Executor ships with a release, which a checkout under test does not hold. packages/apps-next/test-apps/page-in-browser/page-reload.test.ts opens such a page in a browser and ends the sign-in.",
    ["apps.app-ui/ended-while-open"],
  ),
  ...both(
    "needs a new-format app with a page in the lab: its build reads the packages Executor ships with a release, which a checkout under test does not hold. packages/apps-next/test-apps/page-in-browser/page-reload.test.ts opens such a page in a browser and deploys while text is typed.",
    ["apps.app-ui/keeps-typed-text"],
  ),
  ...both(
    "needs a new-format app with a page in the lab: its build reads the packages Executor ships with a release, which a checkout under test does not hold. packages/apps-next/test-apps/page-in-browser/page-theme.test.ts opens a page with the theme in a browser, and the apps-host-completes-page-documents invariant builds one.",
    ["apps.app-ui/starts-in-executors-look"],
  ),
  ...both(
    "The app page journey needs a browser that can block an unrelated script and fail the app bundle independently. The app-failure test exercises both events.",
    ["apps.app-ui/script-load-failure"],
  ),
  ...both(browserInstall, ["desktop.installed-apps/install-from-browser"]),
  ...both(otherPlatforms, ["desktop.installed-apps/other-platforms-over-dialog"]),
  ...on("cloud-web", cloudAppDomain, ["apps.app-ui/domain-being-prepared"]),
  ...on("self-host-web", selfHostAppDomain, ["apps.app-ui/no-app-domain"]),
  ...on("cloud-web", backgroundRegistration, [
    "automation.webhooks/list-subscriptions",
    "automation.webhooks/configure",
    "automation.webhooks/retry",
  ]),
  ...on("cloud-web", hostedReconnect, ["tools.browse-tools/account-needs-reconnect"]),
  ...both(webhookStaysListed, ["automation.webhook-setup/remove"]),
  ...on("self-host-web", selfHostAppEgress, [
    "tools.browse-tools/account-needs-reconnect",
    "accounts.app-accounts/refused-account",
    "accounts.app-accounts/reconnect-refused-account",
    "automation.webhooks/list-subscriptions",
    "automation.webhooks/configure",
    "automation.webhooks/invalid-configuration",
    "automation.webhooks/retry",
  ]),
  ...on("self-host-web", selfHostPublishing, [
    "publishing.publish/publish-commit",
    "publishing.publish/fix-before-publishing",
    "publishing.publish/name-in-another-scope",
    "publishing.publish/only-admins-publish",
    "publishing.publish/listing-preview",
  ]),
  ...both(unknownSkill, ["skills.read-skills/unknown-skill"]),
  ...both(runNowStale, ["automation.schedules/run-now", "automation.schedules/approval-mode"]),
  ...on("cli", unknownPackage, ["publishing.install-published/unknown-package"]),
  ...on("cli", sharedCatalog, ["publishing.install-published/list-published"]),
  ...on("cloud-api", handleTakeover, ["publishing.signed-packages/identity-changed"]),
  ...on("cloud-web", listingIcon, ["publishing.publish/listing-icon"]),
  ...(["cloud-api", "cloud-web", "cli"] as const).flatMap((surface) =>
    on(surface, customDomainEgress, [
      "publishing.signed-packages/claim-custom-domain",
      "publishing.signed-packages/domain-mismatch",
      "publishing.signed-packages/remove-custom-domain",
    ]),
  ),
  ...on("self-host-web", updateNotice, [
    "install.self-host-update/notice-when-newer",
    "install.self-host-update/update-steps",
  ]),
];
