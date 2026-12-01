import { Schema } from "effect";
import type { Target } from "./report-model.ts";

export const TargetPlan = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("scheduled"),
    runtime: Schema.optional(
      Schema.Literals([
        "managed",
        "attached",
        "rate-limited",
        "rolled-back",
        "oauth-proxy-preview",
        "revocation-budget",
        "empty-release-notes",
        "fix-release-notes",
        "feature-release-notes",
      ]),
    ),
  }),
  Schema.Struct({
    status: Schema.Literal("not-applicable"),
    reason: Schema.NonEmptyString,
  }),
  Schema.Struct({
    status: Schema.Literal("not-run"),
    reason: Schema.NonEmptyString,
  }),
]);
export const TestPlan = Schema.Struct({
  file: Schema.String,
  title: Schema.String,
  fixtures: Schema.optional(Schema.Literals(["actors", "cli"])),
  appOrigin: Schema.optional(Schema.Literal(true)),
  legacyStorage: Schema.optional(Schema.Literal(true)),
  managementApps: Schema.optional(Schema.Array(Schema.Literals(["owner", "admin", "member"]))),
  provisioning: Schema.optional(Schema.Literal("observed")),
  sdkScenarios: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  serverEnvironment: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  catalog: Schema.optional(Schema.Literal("new-format")),
  newFormat: Schema.optional(Schema.Literal(true)),
  targets: Schema.Struct({
    "self-host": TargetPlan,
    local: TargetPlan,
    cloud: TargetPlan,
  }),
});
const scheduled = { status: "scheduled" } as const;
const managedCloud = { status: "scheduled", runtime: "managed" } as const;
const sourceStorageCloud = { status: "scheduled", runtime: "attached" } as const;
const httpsCallbackCloud = { status: "scheduled", runtime: "attached" } as const;
const officialFeedCloud = { status: "scheduled", runtime: "attached" } as const;
const publicDocumentCloud = { status: "scheduled", runtime: "attached" } as const;
const rateLimitedCloud = { status: "scheduled", runtime: "rate-limited" } as const;
const rolledBackCloud = { status: "scheduled", runtime: "rolled-back" } as const;
const oauthProxyPreviewCloud = { status: "scheduled", runtime: "oauth-proxy-preview" } as const;
const revocationBudgetCloud = { status: "scheduled", runtime: "revocation-budget" } as const;
const emptyReleaseNotesCloud = { status: "scheduled", runtime: "empty-release-notes" } as const;
const fixReleaseNotesCloud = { status: "scheduled", runtime: "fix-release-notes" } as const;
const featureReleaseNotesCloud = { status: "scheduled", runtime: "feature-release-notes" } as const;
const na = (reason: string) => ({ status: "not-applicable", reason }) as const;
const appsPlatformCloud =
  process.env.EXECUTOR_APPS_PLATFORM === "true"
    ? ({ status: "scheduled", runtime: "attached" } as const)
    : na(
        "This run leaves EXECUTOR_APPS_PLATFORM unset, so its Cloud stage has no apps platform for this scenario to test.",
      );
const appsPlatformCloudRecheck =
  process.env.EXECUTOR_APPS_PLATFORM === "true" &&
  process.env.EXECUTOR_APPS_RECHECK_AFTER_FOR_TEST_MS !== undefined
    ? ({ status: "scheduled", runtime: "attached" } as const)
    : na(
        "This run's Cloud stage has no apps platform or no EXECUTOR_APPS_RECHECK_AFTER_FOR_TEST_MS, the test stage's re-check window.",
      );
const packagedFlavour =
  process.env.EXECUTOR_E2E_SELF_HOST_RUNTIME !== undefined ||
  process.env.EXECUTOR_E2E_LOCAL_ENTRY !== undefined;
const fromSourceOnly = (reason: string) => (packagedFlavour ? na(reason) : scheduled);
const appsPlatformOffCloud = (reason: string) =>
  process.env.EXECUTOR_APPS_PLATFORM === "true"
    ? na(reason)
    : ({ status: "scheduled", runtime: "attached" } as const);
const notOnWindows = (reason: string) => (process.platform === "win32" ? na(reason) : scheduled);
const onlyOnWindows = (reason: string) => (process.platform === "win32" ? scheduled : na(reason));
const onlyOnMacOS = (reason: string) => (process.platform === "darwin" ? scheduled : na(reason));
const cloudOnboarding = {
  cloud: scheduled,
  "self-host": na(
    "Self-host has instance setup and password/SSO admission instead of Cloud onboarding.",
  ),
  local: na("Local uses device pairing instead of Cloud account onboarding."),
};

const updateCheckTargets = {
  "self-host": scheduled,
  cloud: na("Cloud always runs the newest code; it has no update to offer."),
  local: na("The CLI prints its own update notice and the desktop app updates itself."),
};

export const appWorkerBudgetLimit = 2;
export const lazyStallTimeoutMs = 15_000;
const mcpClientBoundEnvironment = {
  EXECUTOR_MCP_CLIENTS: "3",
  EXECUTOR_MCP_CLIENTS_PER_USER: "2",
};
export const agedRowsRenewSeconds = 30;
export const appWorkerIdleSeconds = 4;
export const oauthRelayCallback =
  "https://Relay.Executor.example:443/api/oauth/callback?tenant=fixture";
export const oauthDocumentOriginCallback =
  "https://Executor.example:443/api/oauth/callback?tenant=fixture";

const plan = <Name extends string>(scenarios: { readonly [_ in Name]: typeof TestPlan.Type }) =>
  scenarios;

export const engineCallFaults = [
  { call: "sleep", step: "nap-once", failures: 1, when: "before", answer: "internal" },
  { call: "until", step: "wake-once", failures: 1, when: "before", answer: "internal" },
  { call: "until", step: "nap-never", failures: 100, when: "before", answer: "internal" },
  { call: "mutation", step: "count-once", failures: 1, when: "after", answer: "internal" },
  { call: "sleep", step: "waited-out", failures: 4, when: "after", answer: "internal" },
  { call: "sleep", step: "paused-once", failures: 1, when: "before", answer: "paused" },
  { call: "sleep", step: "terminated-once", failures: 1, when: "before", answer: "terminated" },
  { call: "sleep", step: "relayed-once", failures: 1, when: "before", answer: "relayed" },
  { call: "until", step: "paused-until", failures: 1, when: "after", answer: "paused" },
  { call: "until", step: "terminated-until", failures: 1, when: "after", answer: "terminated" },
  { call: "until", step: "transient-until", failures: 1, when: "after", answer: "internal" },
  { call: "until", step: "late-until", failures: 1, lateMillis: 3000 },
] as const;

export const scenarios = plan({
  cloudAppsAccounts: {
    fixtures: "actors",
    file: "cloud-apps-accounts.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud a member links a Google account by OAuth at the emulator, the app calls the service with that member's token, the link hook runs, the use records the member as the host's caller, a refused token is renewed and retried now and again later, and leaving the organisation runs the unlink hook, inside which the departed member's credential still works",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsAccounts covers accounts on local."),
      "self-host": na(
        "selfHostAppsHostAccounts and selfHostAppsHostMemberDeparture cover self-host.",
      ),
    },
  },
  cloudAppsAccountsIsolation: {
    fixtures: "actors",
    file: "cloud-apps-accounts.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud nobody in one organisation is given another organisation's account, token or setting: not its app through the capability Worker with forged ids, not its owner through any account or settings route of the dashboard API, nor a request naming the other organisation's app or member",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local has one organisation on its machine."),
      "self-host": na(
        "Cloud is where organisations share machines; e2e:apps-two-organisations covers the handler on every host.",
      ),
    },
  },
  cloudAppsSettingsPages: {
    fixtures: "actors",
    file: "cloud-apps-accounts.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud the dashboard API lists a new-format app's settings, an owner sets a text and a secret one, the secret is never returned, and a member is refused with a reason",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsAccounts covers settings on local."),
      "self-host": na("selfHostAppsHostAccountPages covers settings on self-host."),
    },
  },
  cloudAppsOverdueSweep: {
    fixtures: "actors",
    file: "cloud-apps-accounts.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud the minute cron runs the overdue account-event sweep with each repository-recovery it dispatches, so a hook whose ring was lost is rung again at the next tick Cloudflare delivers",
    targets: {
      cloud: {
        status: "not-run",
        reason:
          "A fresh stage's cron hardly fires (Cloudflare: up to 15 minutes to propagate), and a deployed Worker's scheduled handler cannot be started by hand. A lost ring delivered by the sweep is proven on local (localAppsAccountHookRingLost) and in the Node harness (apps-host-overdue-events); the sweep's code is the same on every host. On Cloud only the wiring is checked: a reading shows the minute schedule is registered, and on a stage that lives long enough for the cron, that the sweep's span appears once for each dispatched repository-recovery and at no other time.",
      },
      local: na("Local runs the sweep in-process; localAppsAccountHookRingLost covers it."),
      "self-host": na("Self-host runs the same in-process sweep as local."),
    },
  },
  cloudAppsConnectReturnsToApp: {
    fixtures: "actors",
    file: "cloud-apps-accounts.spec.ts",
    newFormat: true,
    appOrigin: true,
    title:
      "on Executor Cloud a member who starts linking an account from a new-format app's own address, by API key or by OAuth at the provider, is sent back to that app's page with the account linked once, without stopping at the naming dialog, and a full URL as the return address is refused; a member of another organisation starts no link at the app's address",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local returns to the app in localAppsAccounts."),
      "self-host": na("selfHostAppsConnectReturnsToApp is the self-host twin."),
    },
  },
  cloudAppsSettingsUnderLoad: {
    fixtures: "actors",
    file: "cloud-apps-accounts.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud one organisation writing several settings back to back, each restarting its app, leaves another organisation's dashboard and its own app answering, each request within 10 s",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local has one organisation."),
      "self-host": na("The stall seen is a Cloud one; self-host runs one process."),
    },
  },
  cloudAppsSettings: {
    fixtures: "actors",
    file: "cloud-apps-accounts.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud a new-format app reads the settings an owner set through the dashboard API, and a changed one restarts it with the new value",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsAccounts covers settings on local."),
      "self-host": na("selfHostAppsHostAccountPages covers settings on self-host."),
    },
  },
  cloudAppsMcpPassThroughOrganizations: {
    fixtures: "actors",
    file: "cloud-apps-mcp-pass-through.spec.ts",
    newFormat: true,
    title:
      "on Cloud, an organisation's key reaches its app's own MCP server, a key of a second organisation on the same stage is refused there and finds no such app in its own, and an OAuth token for the app opens it and nothing in the second organisation",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local has one organisation on its machine."),
      "self-host": na(
        "Self-host has one organisation; selfHostAppsMcpPassThroughCredentials covers it.",
      ),
    },
  },
  cloudAppsBuiltPage: {
    fixtures: "actors",
    file: "cloud-apps-pages.spec.ts",
    newFormat: true,
    appOrigin: true,
    title:
      "on Cloud, a new-format app's page the deployer built is served at the app's own address, its public paths with no session and the rest refused without one",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsBuiltPage covers local."),
      "self-host": na("selfHostAppsBuiltPage covers self-host."),
    },
  },
  cloudAppsPageFirstLoad: {
    fixtures: "actors",
    file: "cloud-apps-page-first-load.spec.ts",
    newFormat: true,
    appOrigin: true,
    title:
      "on Cloud, the example app's page built by Executor and the same page as today's inlined build each load cold in Chromium at fast and slow 4G, and the requests, bytes and time until it is usable are kept as evidence",
    targets: {
      cloud: appsPlatformCloud,
      local: na("A first-load measurement of Cloud's serving; local is measured off the branch."),
      "self-host": na(
        "A first-load measurement of Cloud's serving; local is measured off the branch.",
      ),
    },
  },
  cloudAppsBuiltInPageOverMcp: {
    fixtures: "actors",
    file: "cloud-apps-pages.spec.ts",
    newFormat: true,
    appOrigin: true,
    title:
      "on Cloud, an app with a page and no build configuration of its own, deployed purely through Executor's MCP tools with nothing built beforehand, is built by Executor itself and served at the app's address: React, a Tailwind stylesheet, apps/theme.css and a file from ui/public/",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsBuiltInPageOverMcp covers local."),
      "self-host": na("selfHostAppsBuiltInPageOverMcp covers self-host."),
    },
  },
  cloudAppsSignedInPerson: {
    fixtures: "actors",
    file: "cloud-apps-pages.spec.ts",
    newFormat: true,
    appOrigin: true,
    title:
      "on Cloud, a member signed in at a new-format app's own address reaches it as themselves, the app sees no cookie or Authorization, the page reads its session, and without a session the app answers nobody",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsSessionStaysWithApp covers local."),
      "self-host": na("selfHostAppsSessionStaysWithApp covers self-host."),
    },
  },
  cloudAppsRedeployAfterIdle: {
    fixtures: "actors",
    appOrigin: true,
    file: "cloud-apps-redeploy-after-idle.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, a redeploy after the app host has sat idle past Cloudflare's 70–140 s eviction of an idle object runs the new version: the route the new version adds answers and the route only the earlier version had is gone (404)",
    targets: {
      cloud: appsPlatformCloud,
      local: na(
        "localAppsHostRedeployAfterIdle proves the fix on local, where a copy outlives its host object being put away while idle; on Cloud every call's copy is let go, so this pins the outcome there.",
      ),
      "self-host": na(
        "Self-host runs local's app host code and hold; localAppsHostRedeployAfterIdle proves it on local.",
      ),
    },
  },
  cloudAppsPublicPathRateLimit: {
    fixtures: "actors",
    appOrigin: true,
    file: "cloud-apps-public-rate-limit.spec.ts",
    newFormat: true,
    title:
      "on Cloud, Executor limits writes to an app's public path exactly, per app and address: of seventy-five writes sent at once from one address, sixty reach the app, the sixtieth included, and the rest past sixty and the second's refill are refused with 429, a retry-after and RateLimited",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsPublicPathRateLimit covers local."),
      "self-host": na("selfHostAppsPublicPathRateLimit covers self-host."),
    },
  },
  cloudAppsPageForms: {
    fixtures: "actors",
    file: "cloud-apps-page-forms.spec.ts",
    newFormat: true,
    appOrigin: true,
    title:
      "on Cloud, a plain HTML form on an app's page posts with the app's own origin and reaches the app, on a public page and on a member's page, while a form posted from another app's origin is refused before the app is called",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsPageForms covers local."),
      "self-host": na("selfHostAppsPageForms covers self-host."),
    },
  },
  cloudAppsRecordsIsolation: {
    fixtures: "actors",
    file: "cloud-apps-records.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud nobody in one organisation reads, cancels or reruns another organisation's app runs, calls, traces or records by any id, through the records API under either organisation or through an agent's Executor tools",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local has one organisation on its machine."),
      "self-host": na(
        "Cloud is where organisations share machines; selfHostAppsRecordsReaders covers readers within one.",
      ),
    },
  },
  cloudAppsRecordsScheduledUsage: {
    fixtures: "actors",
    file: "cloud-apps-records.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud a new-format app whose only work is a job every minute that computes shows that computing in its day's CPU sum, with no call made to it",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local's workerd reports no CPU or wall time."),
      "self-host": na("Self-host's workerd reports no CPU or wall time."),
    },
  },
  cloudAppsRecordsUsage: {
    fixtures: "actors",
    file: "cloud-apps-records.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud a new-format app's call keeps the CPU and wall time the platform measured, in proportion to its work, a call stopped for CPU keeps the platform's reason and its figure, and today's sum in health holds them",
    targets: {
      cloud: appsPlatformCloud,
      local: na(
        "Local's workerd reports no CPU or wall time: localAppsRecords shows the not-measured answer.",
      ),
      "self-host": na(
        "Self-host's workerd reports no CPU or wall time: selfHostAppsRecordsReaders shows the not-measured answer.",
      ),
    },
  },
  cloudAppsRecords: {
    fixtures: "actors",
    file: "cloud-apps-records.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud a new-format app's calls, traces and runs are recorded, with whether each call or wake loaded the app and what a load cost, and its manager reads, queries, cancels and reruns them through the records API and through an agent's Executor tools",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsRecords covers local."),
      "self-host": na("selfHostAppsRecordsReaders and selfHostAppsDigest cover self-host."),
    },
  },
  cloudAppsDigest: {
    fixtures: "actors",
    file: "cloud-apps-digest.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, a Friday digest app posts two members' merged pull requests to Slack at the set time in each one's zone through two redeploys, each member reads only their own runs, and a manager finds one member's failed digest, reads why, deploys a fix and runs that digest again",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local Executor has one member; localAppsDigest covers it."),
      "self-host": na("selfHostAppsDigest covers self-host."),
    },
  },
  cloudAppsAddressSessions: {
    fixtures: "actors",
    file: "cloud-apps-pages.spec.ts",
    newFormat: true,
    appOrigin: true,
    title:
      "on Cloud, a member's session made at one new-format app's own address opens nothing when replayed at another app's address in the same organisation, at an app of a second organisation the member belongs to, or at the product API as a cookie or a bearer token, with every answer kept",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsSessionStaysWithApp covers local."),
      "self-host": na("selfHostAppsSessionStaysWithApp covers self-host."),
    },
  },
  cloudAppsAddressMethods: {
    fixtures: "actors",
    file: "cloud-apps-pages.spec.ts",
    newFormat: true,
    appOrigin: true,
    title:
      "on Cloud, every method reaches a new-format app's public path with no session and its own status comes back, a path that is not public refuses every method with no session, a signed-in member's request of any method arrives, a 4 MB and a chunked body stream through, and the app's records hold exactly those requests; and the unsafe-method rows: a POST to a public path with no session and no Origin reaches the app, while a path that is not public refuses it with no session, with a member's session and another site's Origin, and with a session and no Origin, and the same from a second organisation's member",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsAddressMethods covers local."),
      "self-host": na("selfHostAppsAddressMethods covers self-host."),
    },
  },
  cloudAppsIsolation: {
    fixtures: "actors",
    file: "cloud-apps-host.spec.ts",
    newFormat: true,
    title:
      "an app in one organisation reaches nothing of another organisation's apps or the platform from its own code",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local has one organisation on its machine."),
      "self-host": na("Cloud is where organisations share machines."),
    },
  },
  cloudAppsHostPanelsServerRendered: {
    fixtures: "actors",
    file: "cloud-apps-host-panels.spec.ts",
    title:
      "on Cloud, a new-format app's accounts, settings, runs, calls and overview each open on a fresh page load with the panel in the server's HTML, the panel's element never thrown away and rebuilt while the page hydrates, and no hydration error",
    targets: {
      cloud: appsPlatformCloud,
      local: na(
        "Local's app page is a separate file; this pins Cloud's server rendering of these panels.",
      ),
      "self-host": na(
        "Self-host serves the same app page; selfHostAppsDigestDashboard and selfHostAppsAccountCheckFailures open its runs and accounts panels there.",
      ),
    },
  },
  cloudAppsHostRedirectNotFollowed: {
    fixtures: "actors",
    appOrigin: true,
    file: "cloud-apps-host.spec.ts",
    newFormat: true,
    title:
      "on Cloud, a new-format app's redirect goes back to its caller as it is: the app host's service-binding hop does not follow it to another app or to the host's control routes",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local's hop is covered by localAppsHostRedirectNotFollowed."),
      "self-host": na("Self-host shares local's Node host hop."),
    },
  },
  cloudAppsConcurrentDeploys: {
    fixtures: "actors",
    file: "cloud-apps-concurrent-deploys.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, five new-format deploys sent at once, two with a page Executor builds, two with no page and one importing apps/openapi, all succeed: the two with a page serve it built, each with no page answers its tool and the OpenAPI app lists its tools",
    targets: {
      cloud: appsPlatformCloud,
      local: na(
        "Concurrent builds share one Cloud builder isolate's memory; local builds in its own process.",
      ),
      "self-host": na(
        "Concurrent builds share one Cloud builder isolate's memory; self-host builds in its own process.",
      ),
    },
  },
  cloudAppsHostDeployFacts: {
    fixtures: "actors",
    file: "cloud-apps-host.spec.ts",
    newFormat: true,
    title:
      "on Cloud a new-format app's deploy answers the same facts whichever way it is deployed: an unbuilt page, its account changes, its account hooks and the paths it makes public, through apps deploy and through the commits-and-deploy route",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsHostDeployFacts holds local's answers."),
      "self-host": na("selfHostAppsGmailPage holds the self-host redeploy's answer."),
    },
  },
  cloudAppsRoutersAnswer: {
    fixtures: "actors",
    file: "cloud-apps-host.spec.ts",
    newFormat: true,
    title:
      "with the new-format platform on, Cloud's Api answers today's routes, its internal app-domain routes and the new-format dashboard route, none failing for a missing service",
    targets: {
      cloud: scheduled,
      local: na("Cloud's Workers only."),
      "self-host": na("Cloud's Workers only."),
    },
  },
  cloudAppsRequestsOwnTheirs: {
    fixtures: "actors",
    file: "cloud-apps-request-scope.spec.ts",
    newFormat: true,
    title:
      "on Cloud two organisations asking in turn each get only their own app's answers, quickly, from the dashboard's settings, runs, the app UI address and the gateway",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Cloud's Workers only."),
      "self-host": na("Cloud's Workers only."),
    },
  },
  cloudAppsNeighbourStopped: {
    fixtures: "actors",
    file: "cloud-apps-host.spec.ts",
    newFormat: true,
    title:
      "while one organisation's app computes until the platform stops it, another organisation's app keeps answering in its normal time, its dashboard reads too, and every one of its calls runs once to an ok answer, none lost, repeated or stopped",
    targets: {
      cloud: appsPlatformCloud,
      local: na("One organisation's app on its own machine."),
      "self-host": na("Self-host has one organisation."),
    },
  },
  cloudAppsCpu: {
    fixtures: "actors",
    file: "cloud-apps-cpu.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud an app's own computation is counted where Cloudflare reports CPU, and a call that computes far past the limit is stopped and the app answers the next call",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Written to read Cloudflare's own CPU accounting, which only Cloud has."),
      "self-host": na("Written to read Cloudflare's own CPU accounting, which only Cloud has."),
    },
  },
  cloudAppsLifecycle: {
    fixtures: "actors",
    file: "apps-lifecycle.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud a new-format notes app published by one organisation installs in another with its own empty notes, no setting values and no linked account, a copy in the publishing organisation starts empty with fresh history and its retained public files, and activating an earlier version deploys its kept source again with a warning that the later migration stays",
    targets: {
      cloud: appsPlatformCloud,
      local: na(
        "localAppsHostCopy and localAppsHostActivateEarlier cover local; only Cloud has a registry to publish to.",
      ),
      "self-host": na(
        "Only Cloud has a registry to publish to; selfHostAppsHostLifecycle covers copy and activate on self-host.",
      ),
    },
  },
  selfHostAppsHostLifecycle: {
    fixtures: "actors",
    file: "apps-lifecycle.spec.ts",
    newFormat: true,
    title:
      "on self-host a copy of a new-format notes app starts empty with fresh history, no setting values and its retained public files while its parent keeps its rows, and activating an earlier version deploys its kept source again with a warning that the later migration stays",
    targets: {
      "self-host": scheduled,
      local: na("localAppsHostCopy and localAppsHostActivateEarlier cover local."),
      cloud: na("cloudAppsLifecycle covers copy and activate on Cloud, with publish and install."),
    },
  },
  cloudAppsFiles: {
    fixtures: "actors",
    file: "cloud-apps-files.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud an app's files take a sink, appends, ranges and a body of unknown length, and another organisation's app reaches neither them nor the platform's objects by any path",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsHostFiles covers an app's files on local."),
      "self-host": na(
        "Self-host keeps an app's files on disk; that store is covered on local by localAppsHostFiles, and no self-host scenario runs it.",
      ),
    },
  },
  cloudAppsVendorSetsKept: {
    fixtures: "actors",
    file: "cloud-apps-vendor-sets.spec.ts",
    newFormat: true,
    title:
      "on Cloud, a new-format app started while the deploy no longer ships the vendor set its build names still loads that set, and so does its next build",
    targets: {
      cloud:
        process.env.EXECUTOR_APPS_VENDOR_ASSETS_HIDDEN_FOR_TEST === "true"
          ? appsPlatformCloud
          : na(
              "Only a stage deployed with EXECUTOR_APPS_VENDOR_ASSETS_HIDDEN_FOR_TEST=true reads no vendor set from its own deploy's assets.",
            ),
      local: na(
        "Local and self-host keep vendor sets in their own store, not in a deploy's assets.",
      ),
      "self-host": na(
        "Local and self-host keep vendor sets in their own store, not in a deploy's assets.",
      ),
    },
  },
  cloudAppsHostAmongVersioned: {
    fixtures: "actors",
    file: "cloud-apps-claims.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, while every app of an organization is in today's format a search asks the app host nothing and a call makes exactly one app-host read, of the called app's own deployment, though another organization on the stage serves a new-format app; once the organization has a new-format app the search asks the app host and finds it, and never the other organization's",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsHostAmongVersioned holds the same on local."),
      "self-host": na("selfHostAppsHostAmongVersioned holds the same on self-host."),
    },
  },
  cloudAppsOAuthAppResourceOn: {
    fixtures: "actors",
    file: "cloud-apps-claims.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud OAuth authorization for the MCP URL of a slug that is no new-format app, or of a today's-format app, is refused as no resource, a deployed new-format app's reaches consent and its app grant reaches the app, another organization's app slug is answered exactly as an unknown slug, and a grant for it never reaches that organization's app",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsOAuthAppResourceOn covers local."),
      "self-host": na("selfHostAppsOAuthAppResourceOn covers self-host."),
    },
  },
  cloudAppsToolCallStatements: {
    fixtures: "actors",
    file: "cloud-apps-tool-call-statements.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud a warm call of a new-format app's tool and of a today's-format app's tool, and the first new-format call after its deploy, each with its statements inside the call and for its whole request",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsToolCallStatements counts local."),
      "self-host": na("selfHostAppsToolCallStatements counts self-host."),
    },
  },
  cloudAppsCallTime: {
    fixtures: "actors",
    file: "cloud-apps-call-time.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud a trivial tool of a new-format app and of a today's-format app, called warm, after idling and first after a redeploy, with every span of each call",
    targets: {
      cloud: appsPlatformCloud,
      local: na("A measurement of Cloud's call path."),
      "self-host": na("A measurement of Cloud's call path."),
    },
  },
  cloudAppsFilesLimits: {
    fixtures: "actors",
    file: "cloud-apps-files-limits.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud an app writes one file many times in a row and every write succeeds, and appends past one call's limit and is cut naming the limit, keeping the appends that finished and making no more",
    targets: {
      cloud: appsPlatformCloud,
      local: na("A measurement of Cloud's object storage."),
      "self-host": na("A measurement of Cloud's object storage."),
    },
  },
  cloudAppsVersionsListed: {
    fixtures: "actors",
    file: "cloud-apps-versions-listed.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud a new-format app deployed twice lists both kept versions, newest first, each with its owner, time and file count, and the earlier version's source is still read whole",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local keeps versions on disk; this proves Cloud's object storage listing."),
      "self-host": na(
        "Self-host keeps versions on disk; this proves Cloud's object storage listing.",
      ),
    },
  },
  cloudAppsHostDeployLimit: {
    fixtures: "actors",
    file: "cloud-apps-host-deploy-limit.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud an organisation's 61st new-format deploy inside the hour is refused with 429 DeployLimitReached and when to try again, every failed build before it counted, while another organisation deploys in the same minute",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local proves the admission at a lowered limit in localAppsHostDeployLimit."),
      "self-host": na("Self-host proves the admission in selfHostAppsDeployLimitRace."),
    },
  },
  cloudAppsFirstResponseCeiling: {
    fixtures: "actors",
    appOrigin: true,
    file: "cloud-apps-first-response-ceiling.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud a new-format app's first response is held to the host's declared default and ceiling: one that declares nothing is cut at the default and told the ceiling it may declare, and one that declares 3 minutes answers after 150 s",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local proves the declared limit in localAppsHostFirstResponseDeclared."),
      "self-host": na("This proves Cloud's bindings of the host limits."),
    },
  },
  cloudAppsXDm: {
    fixtures: "actors",
    appOrigin: true,
    file: "cloud-apps-x-direct-messages.spec.ts",
    newFormat: true,
    title:
      "on Cloud, where the app has a public https address, a member links their own X account and X's own challenge validates the app's webhook; reads come from the app's copy, a message arrives by X's own signed delivery with nobody playing X's part, a forged delivery is refused, the backfill stays within X's limit, and a 90 MiB attachment X sends over 30 seconds is downloaded inside the isolate's memory, the app's own count of bytes handed on above none and below the whole while X is still sending and the whole at the end",
    targets: {
      cloud: appsPlatformCloud,
      local: na("The local scenarios are localAppsXDm*; X cannot reach a local host."),
      "self-host": na(
        "The self-host scenario is selfHostAppsXDm; X cannot reach a self-host test machine.",
      ),
    },
  },
  cloudAppsXDmUnprepared: {
    fixtures: "actors",
    file: "cloud-apps-x-direct-messages.spec.ts",
    newFormat: true,
    title:
      "on Cloud, where the app has a public https address its organisation did not prepare beforehand, a member links their own X account straight after the deploy and X's challenge validates the webhook, at once or when Executor retries the link hook; reads come from the app's copy, a message arrives by X's own signed delivery, a forged delivery is refused, the backfill stays within X's limit, and a 90 MiB attachment X sends over 30 seconds is downloaded inside the isolate's memory, the app's own count of bytes handed on above none and below the whole while X is still sending and the whole at the end",
    targets: {
      cloud: appsPlatformCloud,
      local: na("The local scenarios are localAppsXDm*; X cannot reach a local host."),
      "self-host": na(
        "The self-host scenario is selfHostAppsXDm; X cannot reach a self-host test machine.",
      ),
    },
  },
  cloudAppsModelProxy: {
    fixtures: "actors",
    appOrigin: true,
    file: "cloud-apps-model-proxy.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud the model proxy app moves a call to the next linked key at a 429, spools 1, 8 and 24 MiB request bodies to its files and replays them whole to the next key, streams a ten-minute answer through from the hosted OpenAI emulator, and how a redeploy during a stream ends the response at the level of HTTP is recorded",
    targets: {
      cloud: appsPlatformCloud,
      local: na("The local scenario is localAppsModelProxy, against its own upstream on loopback."),
      "self-host": na("The self-host scenario is selfHostAppsModelProxy."),
    },
  },
  cloudAppsMcpAppsInbox: {
    fixtures: "actors",
    file: "cloud-apps-mcp-apps-inbox.spec.ts",
    newFormat: true,
    title:
      "on Cloud, a member links Gmail at the Google emulator and an official MCP client reaches the MCP Apps inbox through the pass-through: the tool's _meta.ui, its ui:// page as text/html;profile=mcp-app with the page's _meta, and the member's messages",
    targets: {
      cloud: appsPlatformCloud,
      local: na("The local scenario is localAppsMcpAppsThroughPassThrough."),
      "self-host": na("The self-host scenario is selfHostAppsMcpAppsThroughPassThrough."),
    },
  },
  cloudAppsMcpAppsAsAChatClientShowsIt: {
    fixtures: "actors",
    file: "cloud-apps-mcp-apps-chat-client.spec.ts",
    newFormat: true,
    title:
      "on Cloud, a chat client shows the MCP Apps inbox: its page rendered in a sandboxed host frame with the member's messages, a client with no token signing in from the 401 by discovery, registration and PKCE, and a 2 MB ui:// resource and a paced tool's progress arriving whole and in time through the Worker",
    targets: {
      cloud: appsPlatformCloud,
      local: na(
        "Local's MCP Apps are covered by localAppsMcpAppsThroughPassThrough; this scenario tests Cloud's Worker and its sign-in.",
      ),
      "self-host": na(
        "Self-host's MCP Apps are covered by selfHostAppsMcpAppsThroughPassThrough; this scenario tests Cloud's Worker and its sign-in.",
      ),
    },
  },
  cloudAppsBackground: {
    fixtures: "actors",
    file: "cloud-apps-background.spec.ts",
    newFormat: true,
    title:
      "background work on Executor Cloud: a job runs on its schedule with nobody present, a workflow's sleep outlasts two redeploys and ends on the newest, and a failing step pauses and is tried again",
    targets: {
      cloud: appsPlatformCloud,
      local: na(
        "Local's background work is covered by localAppsJobSettings and the runtime suite.",
      ),
      "self-host": na("Written for Cloud's host, which has no wake book."),
    },
  },
  cloudAppsHost: {
    fixtures: "actors",
    file: "cloud-apps-host.spec.ts",
    newFormat: true,
    title:
      "a new-format app deploys to Executor Cloud and an agent reaches it through search, describe, call, execute and skills",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local's new-format scenario is localAppsHost."),
      "self-host": na("Self-host's new-format scenario is selfHostAppsHost."),
    },
  },
  storageMigrationDiagnostics: {
    legacyStorage: true,
    file: "storage-migration-diagnostics.spec.ts",
    title:
      "failed executor upgrades report a safe SQLSTATE and version and leave the journal unchanged",
    targets: {
      "self-host": scheduled,
      local: na("Hosted startup reports the migration diagnostics this scenario asserts."),
      cloud: na("Requires a runner-owned database with a deliberately interrupted upgrade."),
    },
  },
  cloudRoleHostRoutes: {
    fixtures: "actors",
    file: "cloud-role-hosts.spec.ts",
    title:
      "cloud role hosts serve only their own routes and discovery, and browser pages move to app.",
    targets: {
      cloud: managedCloud,
      "self-host": na("Role hosts are Cloud's; self-host serves one origin."),
      local: na("Role hosts are Cloud's; local serves one origin."),
    },
  },
  cloudPasskeyMoved: {
    file: "cloud-passkey-moved.spec.ts",
    title:
      "Cloud sign-in explains that a passkey made on the deployment origin no longer works after the move to app.",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host serves sign-in on its one origin; its passkeys never move."),
      local: na("Local has no passkeys."),
    },
  },
  cloudAccountCallback: {
    fixtures: "actors",
    file: "cloud-account-callback.spec.ts",
    title:
      "Cloud connected-account sign-ins return through the edge's callback to the browser origin, and saved clients' deployment-origin callback still finishes there",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host's callback is on its one origin; nothing forwards to it."),
      local: na("Local's callback is on its one origin; nothing forwards to it."),
    },
  },
  cloudClientMetadataEdge: {
    fixtures: "actors",
    file: "cloud-client-metadata.spec.ts",
    title:
      "Cloud publishes its OAuth client metadata document on the edge with the edge's callback, and the deployment origin keeps the document earlier grants were issued to",
    targets: {
      cloud: publicDocumentCloud,
      "self-host": na("Self-host serves its document on its one origin; nothing forwards to it."),
      local: na("Local's loopback callback has no public document; it registers dynamically."),
    },
  },
  cloudSiteEdge: {
    file: "cloud-site-edge.spec.ts",
    title:
      "Cloud serves its site for the edge with links to app., and its other hosts send site pages there",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host does not serve the marketing site."),
      local: na("Local does not serve the marketing site."),
    },
  },
  cloudSkillsIndexHosts: {
    fixtures: "actors",
    file: "cloud-site-edge.spec.ts",
    title:
      "Cloud's deployment and browser origins keep serving the published skills index to apps that stored its URL",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host serves one origin; it never moved its skills index."),
      local: na("Local serves one origin; it never moved its skills index."),
    },
  },
  marketingIsolation: {
    file: "marketing-isolation.spec.ts",
    title: "Cloud serves marketing documents and assets without regional API placement",
    targets: {
      cloud: { status: "scheduled", runtime: "attached" },
      "self-host": na("Self-host does not serve the marketing site."),
      local: na("Local does not deploy Cloudflare Workers or have regional placement."),
    },
  },
  cloudApiHostClients: {
    fixtures: "actors",
    file: "cloud-api-host-clients.spec.ts",
    title:
      "Cloud's API host serves the SDK's registry, leads the CLI to sign-in by discovery and names the edge for Git",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host serves its registry, sign-in and Git on its one origin."),
      local: na("Local signs the CLI in with an API key."),
    },
  },
  cloudSiteAppsDirectory: {
    file: "cloud-site-apps.spec.ts",
    title:
      "The site's Apps directory on the edge reads the API host's registry, whose public GETs allow any origin",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host does not serve the marketing site."),
      local: na("Local does not serve the marketing site."),
    },
  },
  cloudSiteAppPublication: {
    fixtures: "actors",
    file: "cloud-site-apps.spec.ts",
    title:
      "The site's Apps pages on the edge list a publication and show its source from the API host",
    targets: {
      cloud: { status: "scheduled", runtime: "attached" },
      "self-host": na("Self-host does not serve the marketing site."),
      local: na("Local does not serve the marketing site."),
    },
  },
  releasedClientPackageNames: {
    fixtures: "actors",
    file: "released-client-package-names.spec.ts",
    title:
      "Clients released before publisher scopes read Cloud's app source and public listings by names they decode",
    targets: {
      cloud: sourceStorageCloud,
      "self-host": na("Self-host does not publish apps or serve the public registry."),
      local: na("Local does not publish apps or serve the public registry."),
    },
  },
  releasedClientWriteBinding: {
    fixtures: "actors",
    file: "released-client-package-names.spec.ts",
    title:
      "Clients released before publisher scopes cannot remove a listing by its short name, and copy only the commit they were shown across a replacement, a rename and a reused slug",
    targets: {
      cloud: sourceStorageCloud,
      "self-host": na("Self-host does not publish apps or serve the public registry."),
      local: na("Local does not publish apps or serve the public registry."),
    },
  },
  packageScopes: {
    fixtures: "actors",
    file: "package-scopes.spec.ts",
    title:
      "Package names follow the organization's current slug, and a rename releases the old one to its next holder",
    targets: {
      cloud: { status: "scheduled", runtime: "attached" },
      "self-host": na("Self-host does not publish apps."),
      local: na("Local does not publish apps."),
    },
  },
  appGitRemotes: {
    fixtures: "actors",
    file: "app-git-remotes.spec.ts",
    title:
      "Git clones and pushes through the remote the host names, with the session the CLI signed in with, streams a 42 MiB push, accepts a shallow push, refuses protected refs as Git reports them, and reads source and history that is larger than one Git response a Worker holds",
    targets: {
      cloud: { status: "scheduled", runtime: "attached" },
      "self-host": scheduled,
      local: na("Local signs the CLI in with an API key, not a saved session."),
    },
  },
  appGitKeptCredentials: {
    fixtures: "actors",
    file: "app-git-remotes.spec.ts",
    title:
      "Git does not send a copy of the CLI's token that another credential helper kept past the point where the CLI refreshes it, and gets a refreshed one instead",
    targets: {
      cloud: { status: "scheduled", runtime: "attached" },
      "self-host": scheduled,
      local: na("Local signs the CLI in with an API key, not a saved session."),
    },
  },
  deviceLoginCli: {
    fixtures: "actors",
    file: "device-login.spec.ts",
    title:
      "The CLI signs in with a code typed on the device page when no browser opens, and keeps an ordinary session",
    targets: {
      cloud: scheduled,
      "self-host": scheduled,
      local: na("Local signs the CLI in with an API key, not a saved session."),
    },
  },
  deviceLoginNoOsStore: {
    fixtures: "actors",
    file: "device-login.spec.ts",
    title:
      "Over SSH without an OS credential store, the CLI opens no browser, saves its session in a file only the user can read, and keeps working",
    targets: {
      cloud: scheduled,
      "self-host": scheduled,
      local: na("Local signs the CLI in with an API key, not a saved session."),
    },
  },
  deviceLoginDenied: {
    fixtures: "actors",
    file: "device-login.spec.ts",
    title:
      "The CLI opens the device page with its code, and a denial there ends the CLI with that reason",
    targets: {
      cloud: scheduled,
      "self-host": scheduled,
      local: na("Local signs the CLI in with an API key, not a saved session."),
    },
  },
  deviceLoginBrowserStays: {
    fixtures: "actors",
    file: "device-login.spec.ts",
    title:
      "The CLI polls while the browser it started stays open, signs in once approved and leaves that browser open",
    targets: {
      cloud: scheduled,
      "self-host": scheduled,
      local: na("Local signs the CLI in with an API key, not a saved session."),
    },
  },
  deviceAuthorizationGrant: {
    fixtures: "actors",
    file: "device-login.spec.ts",
    title:
      "Device authorization polls with RFC 8628 errors and redeems an approved code once for the chosen organization",
    targets: {
      cloud: scheduled,
      "self-host": scheduled,
      local: na("Local has no device verification page; its clients open a browser."),
    },
  },
  deviceAuthorizationPolling: {
    fixtures: "actors",
    file: "device-login.spec.ts",
    title:
      "Device authorization answers a full ten minutes of polling at the interval with RFC 8628 errors, never the address limit",
    targets: {
      cloud: na(
        "Deployed test stages run with the auth rate limit off; self-host runs the same limiter on.",
      ),
      "self-host": scheduled,
      local: na("Local has no device verification page; its clients open a browser."),
    },
  },
  cloudRoleHostGrants: {
    fixtures: "actors",
    file: "cloud-role-hosts.spec.ts",
    title: "a grant is for its one resource and works at the deployment origin and its role host",
    targets: {
      cloud: managedCloud,
      "self-host": na("Role hosts are Cloud's; self-host serves one origin."),
      local: na("Role hosts are Cloud's; local serves one origin."),
    },
  },
  cloudRoleHostSpans: {
    fixtures: "actors",
    file: "cloud-role-hosts.spec.ts",
    title:
      "Cloud request spans name the host each request reached, its role, its path and its route",
    targets: {
      cloud: managedCloud,
      "self-host": na("Role hosts are Cloud's; self-host serves one origin."),
      local: na("Role hosts are Cloud's; local serves one origin."),
    },
  },
  cloudInvocationSurface: {
    fixtures: "actors",
    file: "cloud-role-hosts.spec.ts",
    title:
      "Cloud invocation records name each request's host role, route group and client family, never its URL or user agent",
    targets: {
      cloud: { status: "scheduled", runtime: "attached" },
      "self-host": na("The Tail receiver and role hosts are Cloud's."),
      local: na("The Tail receiver and role hosts are Cloud's."),
    },
  },
  cloudRollbackSwitch: {
    fixtures: "actors",
    file: "cloud-rollback.spec.ts",
    title:
      "Cloud's rollback switch serves sign-in on the deployment origin and keeps mcp., the issuer on the edge and grants",
    targets: {
      cloud: rolledBackCloud,
      "self-host": na("Role hosts are Cloud's; self-host serves one origin."),
      local: na("Role hosts are Cloud's; local serves one origin."),
    },
  },
  cloudOAuthProxyOwnSignIn: {
    file: "cloud-oauth-proxy.spec.ts",
    title: "Cloud's own social sign-ins on app. return through the edge without its OAuth proxy",
    targets: {
      cloud: managedCloud,
      "self-host": na("The OAuth proxy and role hosts are Cloud's."),
      local: na("The OAuth proxy and role hosts are Cloud's."),
    },
  },
  cloudOAuthProxyRollback: {
    file: "cloud-oauth-proxy.spec.ts",
    title:
      "Cloud's own social sign-ins under the rollback switch return through the edge without its OAuth proxy",
    targets: {
      cloud: rolledBackCloud,
      "self-host": na("The OAuth proxy and role hosts are Cloud's."),
      local: na("The OAuth proxy and role hosts are Cloud's."),
    },
  },
  cloudOAuthProxyPreview: {
    file: "cloud-oauth-proxy.spec.ts",
    title:
      "A test stage signs in through production's OAuth proxy and keeps the session on its own origin",
    targets: {
      cloud: oauthProxyPreviewCloud,
      "self-host": na("The OAuth proxy and role hosts are Cloud's."),
      local: na("The OAuth proxy and role hosts are Cloud's."),
    },
  },
  cloudOAuthProxyPreviewAccount: {
    fixtures: "actors",
    file: "cloud-oauth-proxy.spec.ts",
    title:
      "A test stage connects an account with production's OAuth callback, which returns the sign-in to the stage",
    targets: {
      cloud: oauthProxyPreviewCloud,
      "self-host": na("The OAuth proxy and role hosts are Cloud's."),
      local: na("The OAuth proxy and role hosts are Cloud's."),
    },
  },
  cloudRoleHostResourceSeed: {
    fixtures: "actors",
    file: "cloud-role-host-seed.spec.ts",
    title:
      "the role host resource seed adds missing connection resources once and changes nothing else",
    targets: {
      cloud: managedCloud,
      "self-host": na("Role hosts and their resource seed are Cloud's."),
      local: na("Role hosts and their resource seed are Cloud's."),
    },
  },
  appWorkerBudget: {
    fixtures: "actors",
    file: "app-worker-budget.spec.ts",
    title: "at most the configured number of app Workers stay loaded as apps and accounts grow",
    serverEnvironment: { EXECUTOR_APP_WORKERS: String(appWorkerBudgetLimit) },
    targets: {
      "self-host": scheduled,
      cloud: na("Cloudflare unloads Cloud's app Workers itself."),
      local: na("Local is covered by the local app Worker budget scenario."),
    },
  },
  appWorkerIdleUnloaded: {
    fixtures: "actors",
    file: "app-worker-budget.spec.ts",
    title: "app Workers and data facets left idle unload below the limit; busy ones stay loaded",
    serverEnvironment: { EXECUTOR_APP_WORKER_IDLE_SECONDS: String(appWorkerIdleSeconds) },
    targets: {
      "self-host": scheduled,
      cloud: na("Cloudflare unloads Cloud's app Workers itself."),
      local: na(
        "Self-host covers the shared runner's Worker residency; the local budget scenario covers local's limit.",
      ),
    },
  },
  appWorkerBudgetInFlight: {
    fixtures: "actors",
    file: "app-worker-budget.spec.ts",
    title: "an app Worker with a call in flight is never unloaded above the configured limit",
    serverEnvironment: { EXECUTOR_APP_WORKERS: "1" },
    targets: {
      "self-host": scheduled,
      cloud: na("Cloudflare unloads Cloud's app Workers itself."),
      local: na(
        "Self-host covers the shared runner's Worker residency; the local budget scenario covers local's limit.",
      ),
    },
  },
  localAppWorkerBudget: {
    file: "app-worker-budget.spec.ts",
    title:
      "local keeps at most the configured number of app Workers loaded as apps and accounts grow",
    serverEnvironment: { EXECUTOR_APP_WORKERS: String(appWorkerBudgetLimit) },
    targets: {
      local: scheduled,
      "self-host": na("Hosted budgets are covered through organization routes."),
      cloud: na("Cloudflare unloads Cloud's app Workers itself."),
    },
  },
  appDataBurstMemory: {
    file: "app-data-burst-memory.spec.ts",
    title:
      "a burst of apps with a database past the app Worker limit leaves the app runtime memory bounded",
    serverEnvironment: { EXECUTOR_APP_WORKERS: "4" },
    targets: {
      local: scheduled,
      "self-host": na("Local runs the same apps runtime and data supervisor."),
      cloud: na("Cloudflare unloads Cloud's app Workers itself."),
    },
  },
  appDataResetResend: {
    file: "app-data-reset-resend.spec.ts",
    title:
      "a call and a change subscription that meet their data supervisor resetting are sent once more, the call runs once, and listing the app's tools meanwhile succeeds",
    serverEnvironment: {
      EXECUTOR_APP_WORKERS: "1",
      EXECUTOR_TEST_SUPERVISOR_RESET_HOLD_MS: "10000",
    },
    targets: {
      local: scheduled,
      "self-host": na("Local runs the same apps runtime and data supervisor."),
      cloud: na("Cloudflare unloads Cloud's app Workers itself."),
    },
  },
  appDataResetKeepsPage: {
    file: "app-data-reset-idle.spec.ts",
    title:
      "a data supervisor with a page connected does not reset, and the page keeps receiving changes",
    serverEnvironment: {
      EXECUTOR_APP_WORKERS: "1",
      EXECUTOR_TEST_SUPERVISOR_RESET_DELAY_MS: "10000",
    },
    targets: {
      local: scheduled,
      "self-host": na("Local runs the same apps runtime and data supervisor."),
      cloud: na("Cloudflare unloads Cloud's app Workers itself."),
    },
  },
  appDataResetKeepsCall: {
    file: "app-data-reset-idle.spec.ts",
    title: "a data supervisor with a call in its facet does not reset, and the call runs once",
    serverEnvironment: {
      EXECUTOR_APP_WORKERS: "1",
      EXECUTOR_TEST_SUPERVISOR_RESET_DELAY_MS: "10000",
    },
    targets: {
      local: scheduled,
      "self-host": na("Local runs the same apps runtime and data supervisor."),
      cloud: na("Cloudflare unloads Cloud's app Workers itself."),
    },
  },
  appDataResetKeepsLateCall: {
    file: "app-data-reset-idle.spec.ts",
    title:
      "a data supervisor that received a call after its facet was unloaded does not reset, and the call runs once",
    serverEnvironment: {
      EXECUTOR_APP_WORKERS: "1",
      EXECUTOR_TEST_SUPERVISOR_RESET_DELAY_MS: "10000",
      EXECUTOR_TEST_SUPERVISOR_REPLY_DELAY_MS: "15000",
    },
    targets: {
      local: scheduled,
      "self-host": na("Local runs the same apps runtime and data supervisor."),
      cloud: na("Cloudflare unloads Cloud's app Workers itself."),
    },
  },
  appDataResetSelections: {
    file: "app-data-reset-selections.spec.ts",
    title:
      "a call that arrives after one account selection's unload is not cut off when another selection's unload follows",
    serverEnvironment: {
      EXECUTOR_APP_WORKERS: "2",
      EXECUTOR_TEST_SUPERVISOR_RESET_DELAY_MS: "25000",
    },
    targets: {
      local: scheduled,
      "self-host": na("Local runs the same apps runtime and data supervisor."),
      cloud: na("Cloudflare unloads Cloud's app Workers itself."),
    },
  },
  keptListingsAfterRestart: {
    fixtures: "actors",
    file: "kept-listings.spec.ts",
    title:
      "after a restart and past their freshness, search and the skills index serve kept results without loading any app's Worker",
    targets: {
      "self-host": scheduled,
      cloud: na("Kills and restarts a runner-owned product process."),
      local: na("Local is covered by the local kept listings scenario."),
    },
  },
  localKeptListingsAfterRestart: {
    file: "kept-listings.spec.ts",
    title:
      "local search and skills index serve kept results after a restart without loading any app's Worker",
    targets: {
      local: scheduled,
      "self-host": na("Hosted kept listings are covered through organization routes."),
      cloud: na("Kills and restarts a runner-owned product process."),
    },
  },
  workflowReplayAccess: {
    fixtures: "actors",
    file: "workflow-replay-access.spec.ts",
    title: "workflow replay checks retained account access after the app's account link changes",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario exercises hosted members' workflow runs and app account links."),
    },
  },
  activeVersionTools: {
    fixtures: "actors",
    file: "active-version-tools.spec.ts",
    title: "Hosted new tool calls reject retired versions and preserve active approval policy",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted authorization policy"),
    },
  },
  hostedToolRunnerApprovals: {
    fixtures: "actors",
    file: "tool-runner-approvals.spec.ts",
    title:
      "Hosted dashboard runs of approval-gated tools show the saved call and run it only after the person approves",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local covers the same review in its tool runner scenario."),
    },
  },
  hostedToolRunnerApprovalOrigins: {
    fixtures: "actors",
    file: "tool-runner-approvals.spec.ts",
    title:
      "Hosted dashboard approval routes refuse MCP and scheduled approvals, which still complete in their own flow",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local covers approvals from the SDK in its tool runner scenario."),
    },
  },
  hostedToolRunnerApprovalMembers: {
    fixtures: "actors",
    file: "tool-runner-approvals.spec.ts",
    title:
      "Hosted dashboard approvals of an app without accounts are read and answered only by the member who started the run",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local does not have organization memberships."),
    },
  },
  hostedToolRunnerPreviousServer: {
    fixtures: "actors",
    file: "tool-runner-approvals.spec.ts",
    title:
      "Hosted dashboard reviews show what the previous release's server answered and never offer an answer Executor received again",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local shares the review card and its decoder with hosted dashboards."),
    },
  },
  activeVersionResume: {
    fixtures: "actors",
    file: "active-version-tools.spec.ts",
    title: "Hosted MCP resumes pinned approvals after promotion with current authorization",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted authorization policy"),
    },
  },
  graphqlPublicCache: {
    fixtures: "actors",
    file: "graphql-cache.spec.ts",
    title: "Public GraphQL callers share metadata while query results remain live",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback introspection fixture"),
      local: na("Hosted app version scenario"),
    },
  },
  graphqlCatalogCache: {
    fixtures: "actors",
    file: "graphql-cache.spec.ts",
    title:
      "GraphQL catalogs reuse introspection and refresh isolated query and mutation definitions",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback introspection fixture"),
      local: na("Hosted app version scenario"),
    },
  },
  graphqlStatedErrors: {
    fixtures: "actors",
    file: "graphql-errors.spec.ts",
    title: "GraphQL failures carry the errors the server stated, bounded and with secrets replaced",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback GraphQL fixture"),
      local: na("Hosted app version scenario"),
    },
  },
  mcpCallTeardownCompleted: {
    fixtures: "actors",
    file: "mcp-call-teardown.spec.ts",
    title:
      "a completed MCP app call cancels nothing and returns before its server answers the session's DELETE",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("Hosted MCP app call; the app runtime is shared with Local."),
    },
  },
  mcpCallTeardownCancelled: {
    fixtures: "actors",
    file: "mcp-call-teardown.spec.ts",
    title:
      "an MCP app call given up in flight still tells its server, and a completed one does not",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("Hosted MCP app call; the app runtime is shared with Local."),
    },
  },
  mcpCallTeardownConcurrent: {
    fixtures: "actors",
    file: "mcp-call-teardown.spec.ts",
    title:
      "ten concurrent MCP app calls behind six connections send five requests each and end every session",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("Hosted MCP app call; the app runtime is shared with Local."),
    },
  },
  mcpCatalogCache: {
    fixtures: "actors",
    file: "mcp-catalog.spec.ts",
    title: "MCP catalog cache skips repeated discovery and revalidates account revisions",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback default; external emulators.dev fixture used for remote measurement"),
      local: na("Hosted version API scenario"),
    },
  },
  mcpCatalogAccountsOneCommand: {
    fixtures: "actors",
    file: "mcp-catalog.spec.ts",
    title:
      "MCP catalog warm calls alternating between two accounts read each catalog and tool in one cache command",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Framework catalog code, the same on Cloud; Cloud's hop is covered by tool-call-overhead",
      ),
      local: na("Hosted version API scenario"),
    },
  },
  mcpCatalogScale: {
    fixtures: "actors",
    file: "mcp-catalog-scale.spec.ts",
    title: "MCP execute over 7,000 tools loads only the apps a program uses",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback stalled MCP server; the shared execute path is covered on self-host"),
      local: na("Hosted version API scenario"),
    },
  },
  mcpCatalogStalledApps: {
    fixtures: "actors",
    file: "mcp-catalog-scale.spec.ts",
    title:
      "MCP execute beside stalled apps answers programs that do not use them and reports the stalled apps at once",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback stalled MCP server; the shared execute path is covered on self-host"),
      local: na("Hosted version API scenario"),
    },
  },
  mcpListingCacheChanges: {
    fixtures: "actors",
    file: "mcp-catalog.spec.ts",
    title:
      "MCP execute lists an app's tools again after its cached catalog is refreshed or its server announces changed tools",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback MCP fixture; the shared execute path is covered on self-host"),
      local: na("Hosted version API scenario"),
    },
  },
  mcpListingUpstreamChange: {
    fixtures: "actors",
    file: "mcp-catalog.spec.ts",
    title:
      "MCP execute and search reach tools an MCP server adds without announcing them, after the app's routine refresh and without a redeploy",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback MCP fixture; the shared execute path is covered on self-host"),
      local: na("Hosted version API scenario"),
    },
  },
  mcpExecuteSignatures: {
    fixtures: "actors",
    file: "mcp-catalog.spec.ts",
    title: "MCP execute renders tool signatures only for the results CodeMode's search() returns",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback MCP fixture; the shared execute path is covered on self-host"),
      local: na("Hosted version API scenario"),
    },
  },
  mcpSlowListing: {
    fixtures: "actors",
    file: "mcp-catalog-scale.spec.ts",
    title: "MCP execute pays for a slow app's tool listing once and reuses it",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback slow upstream; the shared execute path is covered on self-host"),
      local: na("Hosted version API scenario"),
    },
  },
  mcpAgedSearchRows: {
    fixtures: "actors",
    file: "mcp-catalog-scale.spec.ts",
    title:
      "MCP execute serves a search from rows past the renewal age at once and renews them in the background",
    serverEnvironment: { EXECUTOR_TOOL_LISTING_RENEW_SECONDS: String(agedRowsRenewSeconds) },
    targets: {
      "self-host": scheduled,
      cloud: na("Needs a short renewal age; Cloud serves search through the same listings code"),
      local: na("Hosted version API scenario"),
    },
  },
  mcpAgedRowsFailedRenewal: {
    fixtures: "actors",
    file: "mcp-catalog-scale.spec.ts",
    title:
      "MCP execute keeps searching an app's aged rows when renewing them fails, reports why, and renews them once its upstream recovers",
    serverEnvironment: { EXECUTOR_TOOL_LISTING_RENEW_SECONDS: String(agedRowsRenewSeconds) },
    targets: {
      "self-host": scheduled,
      cloud: na("Needs a short renewal age and a loopback upstream; same listings code"),
      local: na("Hosted version API scenario"),
    },
  },
  mcpBackgroundListingCloud: {
    fixtures: "actors",
    file: "mcp-catalog-scale.spec.ts",
    title:
      "Cloud finishes a slow app's tool listing after discovery stops waiting and serves it to later searches",
    targets: {
      cloud: managedCloud,
      "self-host": na(
        "Self-host keeps background work for the server's lifetime; its slow listing scenario covers the shared path",
      ),
      local: na("Hosted version API scenario"),
    },
  },
  mcpStoppedListingCloud: {
    fixtures: "actors",
    file: "mcp-catalog-scale.spec.ts",
    title: "Cloud remembers a stalled tool listing as timed out when its background work ends",
    targets: {
      cloud: managedCloud,
      "self-host": na(
        "Self-host keeps background work for the server's lifetime; its stalled listing scenario covers the load bound",
      ),
      local: na("Hosted version API scenario"),
    },
  },
  mcpStoppedRenewalCloud: {
    fixtures: "actors",
    file: "mcp-catalog-scale.spec.ts",
    title:
      "Cloud keeps serving aged search rows when it stops their renewal, and does not start it again at once",
    targets: {
      cloud: managedCloud,
      "self-host": na(
        "Self-host never refuses background work, so its aged-row renewals always run as their own and stop at the load bound",
      ),
      local: na("Hosted version API scenario"),
    },
  },
  mcpRememberedListingFailure: {
    fixtures: "actors",
    file: "mcp-catalog-scale.spec.ts",
    title:
      "MCP execute remembers a stalled tool listing's timeout, retries it once in the background and recovers",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback held upstream; the shared execute path is covered on self-host"),
      local: na("Hosted version API scenario"),
    },
  },
  mcpListingInputs: {
    fixtures: "actors",
    file: "mcp-catalog-scale.spec.ts",
    title:
      "MCP execute lists tools again for a new version, link change or credential, never across callers or after revoked access",
    targets: {
      "self-host": scheduled,
      cloud: na("Shared execute path; covered on self-host"),
      local: na("Hosted version API scenario"),
    },
  },
  mcpSearchConcise: {
    file: "mcp-search-concise.spec.ts",
    title:
      "A broad MCP tool search returns concise pages within their byte budget and describe returns full signatures",
    targets: {
      local: scheduled,
      "self-host": na("Shared MCP search; covered on local"),
      cloud: na("Shared MCP search; covered on local"),
    },
  },
  mcpLargeResult: {
    file: "mcp-large-result.spec.ts",
    title:
      "MCP execute and call return a result far over 100,000 bytes whole, as a success that parses, with every log line",
    targets: {
      local: scheduled,
      "self-host": na("Hosted scenario covers self-host"),
      cloud: na("Hosted scenario covers Cloud"),
    },
  },
  mcpRpcLimitForged: {
    file: "mcp-large-result.spec.ts",
    title:
      "A tool failure that only imitates the runtime's 32 MiB RPC limit is a likely cause a read may retry, and the unchanged retry succeeds",
    targets: {
      local: scheduled,
      "self-host": na("Shared runtime classification; covered on local"),
      cloud: na("Shared runtime classification; covered on local"),
    },
  },
  mcpLargeResultHosted: {
    fixtures: "actors",
    file: "mcp-large-result.spec.ts",
    title:
      "Self-host and Cloud return an MCP result far over 100,000 bytes whole from execute and call, as a success that parses",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local scenario covers local"),
    },
  },
  mcpLargeResultMemoryLimit: {
    fixtures: "actors",
    file: "mcp-large-result.spec.ts",
    title:
      "A Cloud MCP result too large for the session object's 128 MB memory gets an error naming that limit at once, and the session keeps working",
    targets: {
      cloud: { status: "scheduled", runtime: "attached" },
      "self-host": na("Cloud's Durable Object memory limit; self-host returns the value whole"),
      local: na("Cloud's Durable Object memory limit; local returns the value whole"),
    },
  },
  mcpExecuteConcurrency: {
    fixtures: "actors",
    file: "mcp-execute-concurrency.spec.ts",
    title:
      "Hosted MCP execute runs async jobs one at a time and in JavaScript's order, so concurrent updates are never lost and reactions run when Node runs them",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local runs the same programs in localMcpExecuteConcurrency."),
    },
  },
  localMcpExecuteConcurrency: {
    file: "mcp-execute-concurrency.spec.ts",
    title:
      "Local MCP execute runs async jobs one at a time and in JavaScript's order, so concurrent updates are never lost and reactions run when Node runs them",
    targets: {
      local: scheduled,
      "self-host": na("Hosted products run the same programs in mcpExecuteConcurrency."),
      cloud: na("Hosted products run the same programs in mcpExecuteConcurrency."),
    },
  },
  mcpExecuteRecursion: {
    fixtures: "actors",
    file: "mcp-execute-concurrency.spec.ts",
    title:
      "Hosted MCP execute fails runaway async recursion with the nesting-depth error instead of hanging, and still returns from a deep chain of async calls",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local runs the same programs in localMcpExecuteRecursion."),
    },
  },
  localMcpExecuteRecursion: {
    file: "mcp-execute-concurrency.spec.ts",
    title:
      "Local MCP execute fails runaway async recursion with the nesting-depth error instead of hanging, and still returns from a deep chain of async calls",
    targets: {
      local: scheduled,
      "self-host": na("Hosted products run the same programs in mcpExecuteRecursion."),
      cloud: na("Hosted products run the same programs in mcpExecuteRecursion."),
    },
  },
  mcpExecuteCallDepth: {
    fixtures: "actors",
    file: "mcp-execute-concurrency.spec.ts",
    title:
      "Hosted MCP execute leaves a generator usable after a step fails at the call depth limit, and returns from deep generator chains",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local runs the same programs in localMcpExecuteCallDepth."),
    },
  },
  localMcpExecuteCallDepth: {
    file: "mcp-execute-concurrency.spec.ts",
    title:
      "Local MCP execute leaves a generator usable after a step fails at the call depth limit, and returns from deep generator chains",
    targets: {
      local: scheduled,
      "self-host": na("Hosted products run the same programs in mcpExecuteCallDepth."),
      cloud: na("Hosted products run the same programs in mcpExecuteCallDepth."),
    },
  },
  mcpExecuteReach: {
    fixtures: "actors",
    file: "mcp-execute-reach.spec.ts",
    title: "MCP execute discovers only the apps a program reaches through dynamic access to tools",
    targets: {
      "self-host": scheduled,
      cloud: na("Shared execute path; covered on self-host"),
      local: na("Hosted version API scenario"),
    },
  },
  mcpGlobalSearchLoadsNoListings: {
    fixtures: "actors",
    file: "mcp-execute-lazy.spec.ts",
    title:
      "MCP execute serves CodeMode's search() from the backend search, loads no tool listing for it, and loads only a called result's app",
    targets: {
      "self-host": scheduled,
      cloud: na("Shared execute path; covered on self-host"),
      local: na("Hosted version API scenario"),
    },
  },
  mcpDynamicToolsLoadOneApp: {
    fixtures: "actors",
    file: "mcp-execute-lazy.spec.ts",
    title:
      "MCP execute loads an app a program reaches through dynamic access to tools when it first uses it, and lists apps without loading them",
    targets: {
      "self-host": scheduled,
      cloud: na("Shared execute path; covered on self-host"),
      local: na("Hosted version API scenario"),
    },
  },
  mcpDynamicToolsStallTimesOut: {
    fixtures: "actors",
    file: "mcp-execute-lazy.spec.ts",
    title:
      "MCP execute reports a program reaching a stalled app through dynamic access to tools as timed out at its own deadline, not as a failed app",
    serverEnvironment: { EXECUTOR_MCP_TIMEOUT_MS: String(lazyStallTimeoutMs) },
    targets: {
      "self-host": scheduled,
      cloud: na("Shared execute path; covered on self-host"),
      local: na("Hosted version API scenario"),
    },
  },
  mcpDirectCalls: {
    fixtures: "actors",
    file: "mcp-direct-calls.spec.ts",
    title: "MCP search, describe and call reach app tools without an execute program",
    targets: {
      "self-host": scheduled,
      cloud: na("Shared MCP path; covered on self-host"),
      local: na("Hosted version API scenario"),
    },
  },
  mcpNestedExecutorResult: {
    fixtures: "actors",
    file: "mcp-direct-calls.spec.ts",
    title: "Executor behind Executor returns each nested result once",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback MCP router; covered on self-host"),
      local: na("Hosted version API scenario"),
    },
  },
  mcpMediaContent: {
    fixtures: "actors",
    file: "mcp-direct-calls.spec.ts",
    title: "MCP call and execute return app images, audio and files as MCP content blocks",
    targets: {
      "self-host": scheduled,
      cloud: na("Shared MCP path; covered on self-host"),
      local: na("Hosted version API scenario"),
    },
  },
  mcpNativeCallApproval: {
    fixtures: "actors",
    file: "mcp-direct-calls.spec.ts",
    title: "Native MCP call leaves approval to the client's confirmation of the call",
    targets: {
      "self-host": scheduled,
      cloud: na("Shared MCP path; covered on self-host"),
      local: na("Hosted version API scenario"),
    },
  },
  mcpCatalogRefresh: {
    fixtures: "actors",
    file: "mcp-catalog.spec.ts",
    title: "MCP catalog notifications invalidate schemas and failed refreshes retain values",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback notification fixture"),
      local: na("Hosted version API scenario"),
    },
  },
  liveOpenapi: {
    fixtures: "actors",
    file: "live-openapi.spec.ts",
    title: "Live OpenAPI refreshes operations while preserving static credential placement",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Not run on Cloud: it needs a loopback upstream fixture; the deployed Cloud API benchmark, outside this plan, exercises the live runtime.",
      ),
      local: na("Hosted version API scenario"),
    },
  },
  liveOpenapiRetired: {
    fixtures: "actors",
    file: "live-openapi.spec.ts",
    title:
      "Live OpenAPI reports an operation its upstream removed as an unknown tool after one shared recheck",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback upstream fixture"),
      local: na("Hosted version API scenario"),
    },
  },
  liveOpenapiYaml: {
    fixtures: "actors",
    file: "live-openapi-yaml.spec.ts",
    title: "Live OpenAPI reads YAML with aliases and refuses alias bombs",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback upstream fixture"),
      local: na("Hosted version API scenario"),
    },
  },
  liveOpenapiExampleIds: {
    fixtures: "actors",
    file: "live-openapi-example-ids.spec.ts",
    title: "Live OpenAPI validates and calls tools whose schema examples repeat an id",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback upstream fixture"),
      local: na("Hosted version API scenario"),
    },
  },
  liveOpenapiDiagnostics: {
    fixtures: "actors",
    file: "live-openapi-import.spec.ts",
    title: "Live OpenAPI names the operations, origins and schema pointers it cannot import",
    targets: {
      "self-host": scheduled,
      cloud: na("The importer runs the same app code on every host; covered on self-host."),
      local: na("Hosted version API scenario"),
    },
  },
  liveOpenapiAlternatives: {
    fixtures: "actors",
    file: "live-openapi-import.spec.ts",
    title:
      "Live OpenAPI ignores security alternatives naming undeclared schemes and sends only the met one's credentials",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback upstream fixture"),
      local: na("Hosted version API scenario"),
    },
  },
  liveOpenapiExtensions: {
    fixtures: "actors",
    file: "live-openapi-import.spec.ts",
    title:
      "Live OpenAPI lists and calls account tools whose schemas carry extensions holding references",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback upstream fixture"),
      local: na("Hosted version API scenario"),
    },
  },
  liveOpenapi32: {
    fixtures: "actors",
    file: "live-openapi-import.spec.ts",
    title:
      "Live OpenAPI imports OpenAPI 3.2 QUERY, querystring and JSON Lines operations under a path prefix",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback upstream fixture"),
      local: na("Hosted version API scenario"),
    },
  },
  liveOpenapiV1Documents: {
    fixtures: "actors",
    file: "live-openapi-import.spec.ts",
    title:
      "Live OpenAPI imports the documents Executor v1 imported: loose schema references, event streams beside JSON, paths with a query or fragment, and fields v1 ignored",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback upstream fixture"),
      local: na("Hosted version API scenario"),
    },
  },
  liveOpenapiHujson: {
    fixtures: "actors",
    file: "live-openapi-import.spec.ts",
    title:
      "Live OpenAPI sends and returns HuJSON as written text, while JSON, every +json type and AWS JSON stay JSON",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback upstream fixture"),
      local: na("Hosted version API scenario"),
    },
  },
  liveOpenapiNaming: {
    fixtures: "actors",
    file: "live-openapi-import.spec.ts",
    title: "Live OpenAPI keeps its released tool names and lists them without an account",
    targets: {
      "self-host": scheduled,
      cloud: na("The importer runs the same app code on every host; covered on self-host."),
      local: na("Hosted version API scenario"),
    },
  },
  liveOpenapiCache: {
    fixtures: "actors",
    file: "live-openapi-cache.spec.ts",
    title: "Live OpenAPI reuses fresh definitions and validates input before dispatch",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Not run on Cloud: it needs a loopback upstream fixture; the deployed Cloud API benchmark, outside this plan, exercises the live runtime.",
      ),
      local: na("Hosted version API scenario"),
    },
  },
  appRouters: {
    fixtures: "actors",
    file: "app-routers.spec.ts",
    title:
      "Routers group tools by path, carry MCP and OpenAPI metadata and isolate a failing server",
    targets: {
      "self-host": scheduled,
      cloud: na("Loopback MCP fixture"),
      local: na("Hosted version API scenario"),
    },
  },
  providerIcons: {
    fixtures: "actors",
    file: "provider-icons.spec.ts",
    title: "Renamed providers use only an unambiguous public host for their fallback logo",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted deployment fixture; the shared dashboard renders local provider icons"),
    },
  },
  appIcons: {
    fixtures: "actors",
    file: "app-icons.spec.ts",
    title: "Apps show the icons they declare on defineApp, in the light or dark variant",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted version API scenario; the local overview carries the same requirements"),
    },
  },
  dynamicOnlyApp: {
    fixtures: "actors",
    file: "dynamic-only-app.spec.ts",
    title: "Dynamic-only apps resolve and call tools without a static catalog",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted app API fixture; Node adapter exercised by self-host"),
    },
  },
  importedJsonSchemaDocuments: {
    fixtures: "actors",
    file: "imported-json-schema-documents.spec.ts",
    title:
      "Apps build imported JSON Schemas with shared or deeply nested parts on every evaluation",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted app API fixture; Node adapter exercised by self-host"),
    },
  },
  appCacheAccounts: {
    fixtures: "actors",
    file: "app-cache-accounts.spec.ts",
    title: "App cache isolates accounts, credential rotations and unlinked accounts",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted app API fixture; Node adapter exercised by self-host"),
    },
  },
  appCacheEvaluation: {
    fixtures: "actors",
    file: "app-cache-evaluation.spec.ts",
    title: "App cache failures during evaluation keep their safe reason in responses and traces",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Uses the shared runtime contract; self-host delivers its traces to its bundled collector.",
      ),
      local: na("Hosted API fixture; the runtime and collector are shared with Local."),
    },
  },
  appCacheLimits: {
    fixtures: "actors",
    file: "app-cache-limits.spec.ts",
    title:
      "App cache shortens lifetimes past its retention and names the size limit a value exceeds",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted app deploy and tool call routes."),
    },
  },
  appCache: {
    fixtures: "actors",
    file: "app-cache.spec.ts",
    title: "App cache shares values, coalesces loads and retains values after refresh failure",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted app API fixture; Node adapter exercised by self-host"),
    },
  },
  localAppCacheRefresh: {
    file: "local-app-cache-refresh.spec.ts",
    title:
      "a stale app cache read's background refresh stores its value in a local app with a database, as in one without",
    targets: {
      local: scheduled,
      "self-host": na(
        "Uses the local agent API; self-host runs apps through the same worker bridge.",
      ),
      cloud: na("Uses the local agent API; Cloud runs apps through the same worker bridge."),
    },
  },
  toolsIndexCache: {
    fixtures: "actors",
    file: "tools-index-cache.spec.ts",
    managementApps: ["owner", "admin"],
    title:
      "A new organization's first Tools index loads its catalog without redundant cache trips, and later browsing reuses the kept listing",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted management app catalog; the Node cache adapter shares the SQLite store"),
    },
  },
  concurrentAppReads: {
    fixtures: "actors",
    file: "concurrent-app-reads.spec.ts",
    title: "Concurrent reads of one app share its evaluation and each completes with its own I/O",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted organization routes; the shared evaluation path is covered on self-host"),
    },
  },
  dashboardReadBatches: {
    fixtures: "actors",
    file: "dashboard-read-batches.spec.ts",
    title:
      "Batched dashboard reads answer through their endpoints under the page's identity, each as it finishes",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("The local dashboard does not batch its reads; most of them are live streams"),
    },
  },
  dashboardReadStatus: {
    fixtures: "actors",
    file: "dashboard-read-batches.spec.ts",
    title:
      "Each batched dashboard read's span records the status it answered, and a server error fails it",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("The local dashboard does not batch its reads; most of them are live streams"),
    },
  },
  dashboardBatchAuthentication: {
    fixtures: "actors",
    file: "dashboard-batch-authentication.spec.ts",
    title:
      "A dashboard batch checks its session and each membership once, without retaining authority for the next request",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("The local dashboard does not batch its reads"),
    },
  },
  dashboardBatchIsolation: {
    fixtures: "actors",
    file: "dashboard-batch-isolation.spec.ts",
    title:
      "A dashboard batch answers each read with its own caller's identity, organization and role",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("The local dashboard does not batch its reads"),
    },
  },
  dashboardBuildChange: {
    fixtures: "actors",
    file: "dashboard-read-batches.spec.ts",
    title:
      "A dashboard tab left open across a server upgrade offers a reload and explains its refused reads as the update",
    targets: {
      "self-host": scheduled,
      cloud: na("Managed Cloud cannot restart its Workers as another build"),
      local: na("The local dashboard does not batch its reads; self-host covers the shared check"),
    },
  },
  appCacheStalledLoader: {
    fixtures: "actors",
    file: "app-cache-stalled-loader.spec.ts",
    title: "App cache callers outlast a stalled loader and the cache recovers after it",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted app API fixture; Node adapter exercised by self-host"),
    },
  },
  appCacheFences: {
    fixtures: "actors",
    file: "app-cache-fences.spec.ts",
    title: "App cache fences invalidated loaders and retains background refreshes",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted app API fixture; Node adapter exercised by self-host"),
    },
  },
  cloudImpersonation: {
    fixtures: "actors",
    file: "cloud-impersonation.spec.ts",
    title: "Platform admin impersonation uses the shared widget and restores the original session",
    targets: {
      cloud: managedCloud,
      "self-host": na("Cloud platform operator controls"),
      local: na("Local has browser pairing instead of hosted identities"),
    },
  },
  toolTreePrefixes: {
    fixtures: "actors",
    file: "tool-tree-prefixes.spec.ts",
    title: "The tool tree does not repeat a group whose tools restate its name",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("The hosted Tools page owns this tree."),
    },
  },
  toolRouterMetadata: {
    fixtures: "actors",
    file: "tool-router-metadata.spec.ts",
    title: "Tool groups show each router's title and description",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local is covered by the local tool router metadata scenario."),
    },
  },
  localToolRouterMetadata: {
    file: "tool-router-metadata.spec.ts",
    title: "Local tool groups show each router's title and description",
    targets: {
      local: scheduled,
      "self-host": na("Hosted Tools pages are covered through organization routes."),
      cloud: na("Hosted Tools pages are covered through organization routes."),
    },
  },
  appLoadFailureContainment: {
    fixtures: "actors",
    file: "app-load-failure-containment.spec.ts",
    title:
      "An app whose code fails to load fails only its own reads and names its error in every preview",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("The hosted app overview and dashboard batches own this presentation."),
    },
  },
  toolsErrorState: {
    fixtures: "actors",
    file: "tools-error-state.spec.ts",
    title: "Tools errors explain discovery failures and preserve retry on desktop and mobile",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("The hosted Tools page owns this error presentation."),
    },
  },
  testingCli: {
    fixtures: "cli",
    file: "testing-cli.spec.ts",
    title: "Testing CLI owns scenario creation, role requests, population and teardown",
    targets: {
      "self-host": scheduled,
      local: scheduled,
      cloud: na(
        "CLI transport uses local products; shared SDK Cloud operations are covered by the populated scenario.",
      ),
    },
  },
  failureEvidence: {
    fixtures: "cli",
    file: "failure-evidence.spec.ts",
    title: "Failed cases keep the trace of every request they sent",
    targets: {
      "self-host": scheduled,
      local: na("Evidence selection is the same test-side code for every target."),
      cloud: na("Evidence selection is the same test-side code for every target."),
    },
  },
  failureText: {
    fixtures: "cli",
    file: "failure-text.spec.ts",
    title: "A failed step reports its cause without the secrets it carried",
    targets: {
      "self-host": scheduled,
      local: na("Failure text is the same test-side code for every target."),
      cloud: na("Failure text is the same test-side code for every target."),
    },
  },
  workerEnvironment: {
    fixtures: "cli",
    file: "failure-text.spec.ts",
    title: "The scenario worker holds only the variables the runner passes it",
    targets: {
      "self-host": scheduled,
      local: na("The runner starts every target's worker with the same variable list."),
      cloud: na("The runner starts every target's worker with the same variable list."),
    },
  },
  workerIsolation: {
    fixtures: "cli",
    file: "failure-text.spec.ts",
    title: "Variables in the runner's own environment do not reach the scenario worker",
    targets: {
      "self-host": scheduled,
      local: na("The runner starts every target's worker with the same variable list."),
      cloud: na("The runner starts every target's worker with the same variable list."),
    },
  },
  workerSnapshotUpdates: {
    fixtures: "cli",
    file: "failure-text.spec.ts",
    title: "Only the runner's --update-snapshots lets the scenario worker write snapshots",
    targets: {
      "self-host": scheduled,
      local: na("The runner starts every target's worker with the same variable list."),
      cloud: na("The runner starts every target's worker with the same variable list."),
    },
  },
  testingSdk: {
    fixtures: "actors",
    file: "testing-sdk.spec.ts",
    title: "Testing SDK isolates overlapping populated organizations and cleans failed scenarios",
    sdkScenarios: ["Overlapping organization"],
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organizations; its scenario lifecycle uses independent processes."),
    },
  },
  fixtureRemovalSettlement: {
    fixtures: "actors",
    file: "fixture-removal-settlement.spec.ts",
    title:
      "A Cloud scenario's clean-up returns once its organization's removal is accepted while the removal cannot start, and the end-of-run removal check names that scenario, its phase and since when until the removal finishes, then finds the organization, the removal and its users gone",
    sdkScenarios: ["Stalled removal organization"],
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host has a single instance organization and no organization removal."),
      local: na("Local has no hosted organizations."),
    },
  },
  fixtureRemovalSettlementMany: {
    fixtures: "actors",
    file: "fixture-removal-settlement.spec.ts",
    title:
      "The end-of-run removal check answers each look within its request limit while one of 24 accepted removals cannot delete its users, finishes the other 23 meanwhile, and finishes the last once its users can be deleted",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host has a single instance organization and no organization removal."),
      local: na("Local has no hosted organizations."),
    },
  },
  fixtureRemovalSettlementDropped: {
    fixtures: "actors",
    file: "fixture-removal-settlement.spec.ts",
    title:
      "The end-of-run removal check asks again after a dropped request and counts a removal finished only from an answer that says so",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host has a single instance organization and no organization removal."),
      local: na("Local has no hosted organizations."),
    },
  },
  fixtureRemovalSettlementDone: {
    fixtures: "actors",
    file: "fixture-removal-settlement.spec.ts",
    title:
      "The end-of-run removal check keeps waiting for a removal recorded done while its organization row is still there",
    sdkScenarios: ["Done removal organization"],
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host has a single instance organization and no organization removal."),
      local: na("Local has no hosted organizations."),
    },
  },
  cloudSsoOidc: {
    fixtures: "actors",
    file: "cloud-sso.spec.ts",
    title: "Cloud SSO OIDC setup preserves drafts and binds verified identities to one team",
    targets: {
      cloud: managedCloud,
      "self-host": na("Cloud customer SSO"),
      local: na("Cloud customer SSO"),
    },
  },
  cloudSsoSaml: {
    fixtures: "actors",
    file: "cloud-sso.spec.ts",
    title: "Cloud SSO SAML accepts signed assertions and rejects tampering and replay",
    targets: {
      cloud: managedCloud,
      "self-host": na("Cloud customer SSO"),
      local: na("Cloud customer SSO"),
    },
  },
  selfHostSsoDiscoveryRedirect: {
    file: "self-host-sso.spec.ts",
    title: "Self-host SSO stays unavailable when its HTTPS discovery redirects to cleartext",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud customer SSO has its own OIDC scenario."),
      local: na("Local has no sign-in or SSO."),
    },
  },
  selfHostSsoCleartextSignIn: {
    file: "self-host-sso.spec.ts",
    title: "Self-host SSO stays unavailable when discovery names a cleartext sign-in page",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud customer SSO has its own OIDC scenario."),
      local: na("Local has no sign-in or SSO."),
    },
  },
  selfHostSsoCleartextTokenOrKeys: {
    file: "self-host-sso.spec.ts",
    title: "Self-host SSO stays unavailable when discovery names cleartext token or key endpoints",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud customer SSO has its own OIDC scenario."),
      local: na("Local has no sign-in or SSO."),
    },
  },
  selfHostSsoHttpsEndpoints: {
    file: "self-host-sso.spec.ts",
    title: "Self-host SSO signs in over HTTPS endpoints and refuses token or key redirects",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud customer SSO has its own OIDC scenario."),
      local: na("Local has no sign-in or SSO."),
    },
  },
  localBootstrap: {
    file: "local-bootstrap.spec.ts",
    title: "local first launch saves OS credentials, survives restart and refuses missing keys",
    targets: {
      local: {
        status: "not-run",
        reason: "Runs against the installed release archive with local-bootstrap.config.ts.",
      },
      cloud: na("Local OS credential setup"),
      "self-host": na("Local OS credential setup"),
    },
  },
  localBootstrapKeyFile: {
    file: "local-bootstrap.spec.ts",
    title:
      "local first launch without an OS credential store saves a private key file and never switches key storage",
    targets: {
      local: {
        status: "not-run",
        reason: "Runs against the installed release archive with local-bootstrap.config.ts.",
      },
      cloud: na("Local key file setup"),
      "self-host": na("Local key file setup"),
    },
  },
  localBootstrapDenied: {
    file: "local-bootstrap.spec.ts",
    title:
      "local first launch with denied OS credential store access stops without a key file and asks again",
    targets: {
      local: {
        status: "not-run",
        reason: "Runs against the installed release archive with local-bootstrap.config.ts.",
      },
      cloud: na("Local OS credential setup"),
      "self-host": na("Local OS credential setup"),
    },
  },
  localBootstrapKeyStorage: {
    file: "local-bootstrap.spec.ts",
    title:
      "local EXECUTOR_KEY_STORAGE chooses key storage only for a new directory and never switches it",
    targets: {
      local: {
        status: "not-run",
        reason: "Runs against the installed release archive with local-bootstrap.config.ts.",
      },
      cloud: na("Local key storage setup"),
      "self-host": na("Local key storage setup"),
    },
  },
  desktopCrashRecovery: {
    file: "desktop-recovery.spec.ts",
    title:
      "desktop shows a background server stopped on purpose as stopped without starting one, joins the next one the CLI starts or starts one from that page, replaces a crashed one, shows recovery after three crashes within a minute and reconnects from the recovery page",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Desktop background server connection"),
      "self-host": na("Desktop background server connection"),
    },
  },
  desktopSharedService: {
    file: "desktop-recovery.spec.ts",
    title:
      "desktop and CLI share one background server for a data directory, which keeps running after the desktop quits",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Desktop background server connection"),
      "self-host": na("Desktop background server connection"),
    },
  },
  desktopMigrationMoved: {
    file: "desktop-recovery.spec.ts",
    title:
      "desktop moves its old data and port into the CLI's empty data directory once, before starting the server, leaves it private whatever the old directory's mode, and explains a move it cannot make yet",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Desktop data migration"),
      "self-host": na("Desktop data migration"),
    },
  },
  desktopMigrationReplaced: {
    file: "desktop-recovery.spec.ts",
    title:
      "desktop data replaces the CLI's data in the shared directory, which is stopped, archived and named in a notice that shows once, on the launch that moved it",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Desktop data migration"),
      "self-host": na("Desktop data migration"),
    },
  },
  desktopMigrationReplacedClosed: {
    file: "desktop-recovery.spec.ts",
    title:
      "desktop window closed while its data replaces the CLI's data ends the app once the move is done, before any server starts and with only the app's own menu meanwhile, and the next launch names the archived CLI data in a notice that shows once",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Desktop data migration"),
      "self-host": na("Desktop data migration"),
    },
  },
  desktopMigrationSettings: {
    file: "desktop-recovery.spec.ts",
    title:
      "desktop moving its data into a CLI data directory that holds only settings keeps the CLI's env settings with the desktop's port, leaves out the CLI's key settings and turns the service back on, uses the CLI's settings as they are when a move kept from an earlier launch finishes, and names where its settings went and what changed in a notice",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Desktop data migration"),
      "self-host": na("Desktop data migration"),
    },
  },
  desktopSlowStop: {
    file: "desktop-recovery.spec.ts",
    title:
      "desktop shows a background server that takes seconds to stop, answering that it is stopping, as stopped, without starting one or counting a crash, and joins the next one the CLI starts",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Desktop background server connection"),
      "self-host": na("Desktop background server connection"),
    },
  },
  desktopLateLoadFailure: {
    file: "desktop-recovery.spec.ts",
    title:
      "desktop keeps running when the dashboard it replaced reports a failed load after the startup page commits",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Desktop window loading"),
      "self-host": na("Desktop window loading"),
    },
  },
  desktopDashboardRetry: {
    file: "desktop-recovery.spec.ts",
    title:
      "desktop loads a dashboard that failed to load again in the session it signed in itself, without a pairing link, shows the dashboard's own recovery page, without reset, with the failure after three failures in a row, and loads the window signed in again from that page",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Desktop window loading"),
      "self-host": na("Desktop window loading"),
    },
  },
  desktopStarterDeadline: {
    file: "desktop-recovery.spec.ts",
    title:
      "desktop shows the start recovery page when its server starter stops answering after starting a server, ends the start attempt a hung starter left, and starts a server from that page",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Desktop background server connection"),
      "self-host": na("Desktop background server connection"),
    },
  },
  desktopClipboard: {
    file: "desktop-recovery.spec.ts",
    title: "desktop copy buttons write to the system clipboard",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Desktop clipboard permission"),
      "self-host": na("Desktop clipboard permission"),
    },
  },
  desktopInstalledApps: {
    file: "desktop-apps.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "desktop installs a local app as its own app after one confirmation, writes its launcher, opens it signed in from its executor:// link with only the app bridge, follows a rename, and removes the app with its launcher",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Installed desktop apps"),
      "self-host": na("Installed desktop apps"),
    },
  },
  desktopHostedServers: {
    file: "desktop-servers.spec.ts",
    title:
      "desktop signs in to a self-hosted team through browser consent past forged callbacks, opens its dashboard and two apps at once with one bound session link, installs and opens its app beside a local one in a separate session, asks to sign in again and closes every window on the server when it revokes the desktop, and forgets the team on removal",
    targets: {
      "self-host": {
        status: "not-run",
        reason:
          "Starts its own self-hosted server beside the desktop under Xvfb, so it runs in the desktop-servers job of checks.yml with desktop-servers.config.ts, not in the self-host suite.",
      },
      cloud: na("Hosted desktop sign-in runs against a self-hosted server"),
      local: na("The desktop pairs with its local server"),
    },
  },
  desktopServerDiscovery: {
    file: "desktop-servers.spec.ts",
    title:
      "desktop refuses a server whose sign-in discovery names another or a plain-text address in the welcome window's self-hosted form, asks before signing in over plain http off this computer, and warns when no credential store keeps the sign-in",
    targets: {
      "self-host": {
        status: "not-run",
        reason:
          "Starts its own self-hosted server beside the desktop under Xvfb, so it runs in the desktop-servers job of checks.yml with desktop-servers.config.ts, not in the self-host suite.",
      },
      cloud: na("Hosted desktop sign-in runs against a self-hosted server"),
      local: na("The desktop pairs with its local server"),
    },
  },
  desktopFirstRun: {
    file: "desktop-servers.spec.ts",
    title:
      "desktop's first run shows the welcome window without starting a local server, waits for browser sign-in with a way to open the page again or cancel back to the welcome window, explains a declined sign-in, opens the team's dashboard after sign-in, and starts the local server only once Run locally is chosen from the account menu",
    targets: {
      "self-host": {
        status: "not-run",
        reason:
          "Starts its own self-hosted server beside the desktop under Xvfb, so it runs in the desktop-servers job of checks.yml with desktop-servers.config.ts, not in the self-host suite.",
      },
      cloud: na("Hosted desktop sign-in runs against a self-hosted server"),
      local: na("The desktop pairs with its local server"),
    },
  },
  desktopAccounts: {
    file: "desktop-servers.spec.ts",
    title:
      "desktop accounts hold two teams of one Cloud-shaped server beside this computer in the desktop's own account menu, with an install link for the other team asking to sign in to it while the first stays signed in, switch between teams and this computer from that menu and reopen the last used team on launch, show an unreachable server that Retry finds again and a sign-in waiting for the browser that Cancel ends, sign out of the current team after a desktop confirmation keeping installed apps that then ask to sign in again, and remove another team with its apps and data from a right-click",
    targets: {
      "self-host": {
        status: "not-run",
        reason:
          "Starts its own self-hosted server beside the desktop under Xvfb, so it runs in the desktop-servers job of checks.yml with desktop-servers.config.ts, not in the self-host suite.",
      },
      cloud: na("Hosted desktop sign-in runs against a self-hosted server"),
      local: na("The desktop pairs with its local server"),
    },
  },
  desktopForgedServer: {
    file: "desktop-servers.spec.ts",
    title:
      "a server that claims a held account's server ID from another address, or claims Executor Cloud away from it, can't sign in or install into that account, an installed app that opens from a new address loses the permissions it had, and a dashboard grants a permission only through the desktop's own prompt",
    targets: {
      "self-host": {
        status: "not-run",
        reason:
          "Starts its own Cloud-shaped and forged servers beside the desktop under Xvfb, so it runs in the desktop-servers job of checks.yml with desktop-servers.config.ts, not in the self-host suite.",
      },
      cloud: na("Hosted desktop sign-in runs against a self-hosted server"),
      local: na("The desktop pairs with its local server"),
    },
  },
  desktopHostedInstallLink: {
    file: "desktop-servers.spec.ts",
    title:
      "an executor://install link on a desktop with only its local server asks to sign in to the app's server, installs after browser sign-in and the install dialog, opens an installed app at once, asks a signed-out team to sign in again and installs once it has, and explains an app that is not available",
    targets: {
      "self-host": {
        status: "not-run",
        reason:
          "Starts its own self-hosted server beside the desktop; runs with desktop-servers.config.ts.",
      },
      cloud: na("Hosted desktop sign-in runs against a self-hosted server"),
      local: na("The desktop pairs with its local server"),
    },
  },
  desktopNewFormatApp: {
    file: "desktop-apps.spec.ts",
    newFormat: true,
    title:
      "desktop installs a new-format app: its own window opens on the page built at deploy, its menu-bar page and icon are found, and a shortcut held through apps/desktop fires",
    targets: {
      local: {
        status: "not-run",
        reason: "Runs against the desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Installed desktop apps"),
      "self-host": na("Installed desktop apps"),
    },
  },
  desktopAppPermissions: {
    file: "desktop-apps.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "installed desktop app asks once for each capability and keeps the answer until changed, and runs its menu-bar item and popover, shortcuts, floating window and notifications only when allowed",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Installed desktop apps"),
      "self-host": na("Installed desktop apps"),
    },
  },
  desktopAppColdStart: {
    file: "desktop-apps.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "installed desktop app opens signed in from its executor:// link when Executor was closed, and removing it leaves launcher files Executor did not write",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Installed desktop apps"),
      "self-host": na("Installed desktop apps"),
    },
  },
  desktopInstallLink: {
    file: "desktop-apps.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "an executor://install link from a browser dashboard installs a local app only through the desktop's install dialog, ignores a repeat while it waits, and refuses malformed links and servers that are not this computer's Executor",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Installed desktop apps"),
      "self-host": na("Installed desktop apps"),
    },
  },
  desktopLocalChoice: {
    file: "desktop-recovery.spec.ts",
    title:
      "desktop with no local data shows the welcome window and starts the local server only when Run locally is chosen, keeps that choice on the next launch, and a data directory that holds the CLI's data opens without the welcome window",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("The desktop chooses whether to run its local server"),
      "self-host": na("The desktop chooses whether to run its local server"),
    },
  },
  desktopResetFailedStart: {
    file: "desktop-recovery.spec.ts",
    title:
      "desktop whose local server cannot build its built-in app names why on the recovery page, and a reset that starts no better says so with the same cause instead of claiming it runs",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Desktop data reset"),
      "self-host": na("Desktop data reset"),
    },
  },
  desktopLocalLinks: {
    file: "desktop-recovery.spec.ts",
    title:
      "an executor://app link for an app on this computer's Executor, or an install link from it, on a desktop that never chose to run locally shows the welcome window saying so and starts no server until Run locally is chosen",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("The desktop chooses whether to run its local server"),
      "self-host": na("The desktop chooses whether to run its local server"),
    },
  },
  desktopAppStates: {
    file: "desktop-apps.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "an installed app whose server is stopped opens a page that names it unreachable and opens the app on Retry once the server runs again, and an app removed from its server opens a page that says so and uninstalls it",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Installed desktop apps"),
      "self-host": na("Installed desktop apps"),
    },
  },
  desktopInstallLinkColdStart: {
    file: "desktop-apps.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "an executor://install link that starts Executor waits for its local server, then shows the install dialog and opens the installed app",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Installed desktop apps"),
      "self-host": na("Installed desktop apps"),
    },
  },
  desktopAppRevocation: {
    file: "desktop-apps.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "installed desktop app keeps a newer revocation or removal over a late permission answer, so the answer never grants a shortcut, a menu-bar item or a reinstalled app's permission",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Installed desktop apps"),
      "self-host": na("Installed desktop apps"),
    },
  },
  desktopAppLifecycle: {
    file: "desktop-apps.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "installed desktop app drops its shortcuts and floating after a renderer crash, ends after repeated crashes, and closes with its server then reopens signed in to the same server",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Installed desktop apps"),
      "self-host": na("Installed desktop apps"),
    },
  },
  desktopAppIsolation: {
    file: "desktop-apps.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "installed desktop apps keep their bridge and permissions to themselves: a second app, a foreign iframe and a navigated-away page get nothing, a scripted notification click does nothing, and only a click sends a page to the system browser",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Installed desktop apps"),
      "self-host": na("Installed desktop apps"),
    },
  },
  desktopAppWindows: {
    file: "desktop-apps.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "installed desktop app hides, shows, focuses and toggles the window its page is in, opens other windows at its own paths with the bridge and closes them with the app, and shows its badge count",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Installed desktop apps"),
      "self-host": na("Installed desktop apps"),
    },
  },
  desktopAppOpenAtPath: {
    file: "desktop-apps.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "an executor://app link with a path opens the installed app at that path, moves a running app's window there, and refuses a link with a fragment",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Installed desktop apps"),
      "self-host": na("Installed desktop apps"),
    },
  },
  desktopAppCapture: {
    file: "desktop-apps.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "installed desktop app records from the microphone and camera and reads the clipboard only after the person allows each, loses them when revoked, and hears system audio only where the computer can capture it",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Installed desktop apps"),
      "self-host": na("Installed desktop apps"),
    },
  },
  desktopAppStartAtLogin: {
    file: "desktop-apps.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "installed desktop app asks to start at login, writes Executor's login item, opens hidden without the dashboard when Executor starts at login, and removing the permission removes the login item",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Installed desktop apps"),
      "self-host": na("Installed desktop apps"),
    },
  },
  desktopAppDownloads: {
    file: "desktop-apps.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "installed desktop app windows and popovers ask where to save a link or blob download, save it there, and a cancelled save writes nothing",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Installed desktop apps"),
      "self-host": na("Installed desktop apps"),
    },
  },
  desktopAppStoreUnreadable: {
    file: "desktop-apps.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "desktop leaves an installed-apps file it cannot read untouched and refuses to install or open apps until it is fixed",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Installed desktop apps"),
      "self-host": na("Installed desktop apps"),
    },
  },
  desktopUpdate: {
    file: "desktop-update.spec.ts",
    title:
      "desktop shows a downloaded update in the sidebar and the Updates menu, clears both when a newer download fails verification, and installs from either",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs on macOS against a development build with desktop-update.config.ts (e2e/README.md, Desktop update).",
      },
      cloud: na("Only the desktop app updates itself."),
      "self-host": na("Only the desktop app updates itself."),
    },
  },
  desktopReset: {
    file: "desktop-recovery.spec.ts",
    title:
      "desktop missing-key failure offers reset, which backs up the data with a manifest and starts fresh, or leaves it in place when the move fails, and resets data whose background server was killed",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Desktop data reset"),
      "self-host": na("Desktop data reset"),
    },
  },
  desktopResetWithheld: {
    file: "desktop-recovery.spec.ts",
    title:
      "desktop does not offer reset when its data is in use, its key settings do not match, EXECUTOR_KEY_STORAGE is invalid, which creates nothing, or the OS credential store is unavailable or denies access",
    targets: {
      local: {
        status: "not-run",
        reason:
          "Runs against the packaged desktop in the release workflow with desktop-recovery.config.ts.",
      },
      cloud: na("Desktop data reset"),
      "self-host": na("Desktop data reset"),
    },
  },
  localBootstrapRotation: {
    file: "local-bootstrap.spec.ts",
    title:
      "local rotate-key replaces the saved API key where it is kept and retains the encryption key",
    targets: {
      local: {
        status: "not-run",
        reason: "Runs against the installed release archive with local-bootstrap.config.ts.",
      },
      cloud: na("Local key storage"),
      "self-host": na("Local key storage"),
    },
  },
  localBootstrapPair: {
    file: "local-bootstrap.spec.ts",
    title:
      "local pair needs no saved keys, and executor --server sends the key where the directory keeps it to its running server, never creating, replacing or moving keys",
    targets: {
      local: {
        status: "not-run",
        reason: "Runs against the installed release archive with local-bootstrap.config.ts.",
      },
      cloud: na("Local key storage"),
      "self-host": na("Local key storage"),
    },
  },
  memberControls: {
    fixtures: "actors",
    file: "member-controls.spec.ts",
    title: "Member restrictions keep controls visible and the app overview stable",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("Local has no organization member roles."),
    },
  },
  memberControlsMobile: {
    fixtures: "actors",
    file: "member-controls.spec.ts",
    title: "Mobile member restrictions keep controls visible and the app overview stable",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("Local has no organization member roles."),
    },
  },
  localAppRuntimeRestart: {
    file: "local-app-runtime-restart.spec.ts",
    title:
      "local logs a restarted app runtime and reports lost calls and builds as lost connections",
    targets: {
      local: scheduled,
      "self-host": na(
        "Self-host composes the same workerd app runtime; the local product covers it.",
      ),
      cloud: na("Cloudflare runs Cloud's app Workers; there is no workerd process to restart."),
    },
  },
  localRegistryCredentials: {
    file: "local-registry-credentials.spec.ts",
    title: "a failed dependency install names the registry's host and path but not its credentials",
    targets: {
      local: scheduled,
      "self-host": na("Self-host builds through the same compiler; the local product covers it."),
      cloud: na("Cloud's compiler uses the public npm registry; no operator registry URL exists."),
    },
  },
  localWorkflowEngineMemory: {
    file: "local-workflow-engine-memory.spec.ts",
    title: "local releases finished workflow runs' engines from memory",
    targets: {
      local: scheduled,
      "self-host": na("The self-host image's engines are covered by the Docker release suite."),
      cloud: na("Cloudflare runs Cloud's workflow engines."),
    },
  },
  localWorkflowEngineSteps: {
    file: "local-workflow-engine-steps.spec.ts",
    title: "local's evictable workflow engine finishes long steps on runs no caller holds",
    targets: {
      local: scheduled,
      "self-host": na("The self-host image's engine is covered by the Docker release suite."),
      cloud: na("Cloudflare runs Cloud's workflow engines."),
    },
  },
  localPair: {
    file: "local-pair.spec.ts",
    title:
      "local pair prints a link from the registered server whatever EXECUTOR_PORT says, and explains no running server, a rejected supplied key, a bad port or another service on it without changing keys",
    targets: {
      local: scheduled,
      cloud: na("Local CLI pairing"),
      "self-host": na("Local CLI pairing"),
    },
  },
  localUpgrade: {
    file: "local-upgrade.spec.ts",
    title:
      "executor upgrade installs the newest release with the detected or chosen package manager, refuses an old Node, prints commands for one-shot and unknown installs, verifies the new command, and stops a running background server for the install and starts it again on the new version, or the old one when the install fails",
    targets: {
      local: scheduled,
      cloud: na("Local CLI upgrade"),
      "self-host": na("Local CLI upgrade"),
    },
  },
  localCliCommandNames: {
    file: "local-cli-commands.spec.ts",
    title:
      "local CLI lists its client and service commands, keeps pair and rotate-key under service, and treats Executor 1's commands as unknown",
    targets: {
      local: scheduled,
      cloud: na("Local CLI commands"),
      "self-host": na("Local CLI commands"),
    },
  },
  localCliToolCommands: {
    file: "cli-tool-commands.spec.ts",
    title:
      "the CLI's tool commands call the host's MCP tools with input from a flag, a file or standard input and print JSON, and whoami describes the local key",
    targets: {
      local: scheduled,
      cloud: na("Runs the CLI against the managed local server with its API key."),
      "self-host": na("Runs the CLI against the managed local server with its API key."),
    },
  },
  localCliToolResume: {
    file: "cli-tool-commands.spec.ts",
    title:
      "the CLI prints a call paused for approval and resumes it once, runs a batch of calls, and reports bad input and refused calls as JSON failures",
    targets: {
      local: scheduled,
      cloud: na("Runs the CLI against the managed local server with its API key."),
      "self-host": na("Runs the CLI against the managed local server with its API key."),
    },
  },
  localCliMcpRelayRestart: {
    file: "cli-tool-commands.spec.ts",
    title:
      "executor mcp opens a new session with its client's initialize when the restarted host forgot the old one, and retries the request once",
    targets: {
      local: scheduled,
      cloud: na("Restarts the managed local server, which the runner owns."),
      "self-host": na("Restarts the managed local server, which the runner owns."),
    },
  },
  cliChosenConnection: {
    fixtures: "actors",
    file: "cli-grant-choice.spec.ts",
    title:
      "a CLI sign-in approved for one connection searches and calls only that connection's apps, and whoami and login describe it",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local signs the CLI in with an API key, not a saved session."),
    },
  },
  cliBrowserApproval: {
    fixtures: "actors",
    file: "cli-grant-choice.spec.ts",
    title:
      "a CLI sign-in approved for browser approval prints a paused call's approval link, and executor resume collects the answer given in the browser",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local signs the CLI in with an API key, not a saved session."),
    },
  },
  cliRelayElicitation: {
    fixtures: "actors",
    file: "cli-grant-choice.spec.ts",
    title:
      "a CLI sign-in approved for native approval relays a program's approval prompt to the stdio MCP client of executor mcp and returns the accepted program's result",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local signs the CLI in with an API key, not a saved session."),
    },
  },
  localCliMcpRelay: {
    file: "cli-tool-commands.spec.ts",
    title:
      "executor mcp serves a real MCP client over stdio with the host's instructions and its own, relays calls, and resumes an approval",
    targets: {
      local: scheduled,
      cloud: na("Runs the CLI against the managed local server with its API key."),
      "self-host": na("Runs the CLI against the managed local server with its API key."),
    },
  },
  localCliMcpRelayStateless: {
    file: "cli-tool-commands.spec.ts",
    title:
      "executor mcp carries a 2026-07-28 MCP client over stdio through discovery, tools and a call, and the skills it lists, gets and reads",
    targets: {
      local: scheduled,
      cloud: na("Runs the CLI against the managed local server with its API key."),
      "self-host": na("Runs the CLI against the managed local server with its API key."),
    },
  },
  cliToolsLogin: {
    fixtures: "actors",
    file: "cli-sign-in.spec.ts",
    title:
      "executor login signs in to the host's MCP resource with a device code, and tool commands use and refresh that sign-in on the remembered host",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local signs the CLI in with an API key, not a saved session."),
    },
  },
  cliRememberedHost: {
    fixtures: "actors",
    file: "cli-sign-in.spec.ts",
    title:
      "client commands use --host, then EXECUTOR_HOST, then the host signed in to last, and executor logout removes both sign-ins and forgets the host",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local signs the CLI in with an API key, not a saved session."),
    },
  },
  localServiceSharedStart: {
    fixtures: "cli",
    file: "local-service.spec.ts",
    title:
      "two concurrent `executor service start` share one background server on the configured port, registered in a private server.json",
    targets: {
      local: scheduled,
      cloud: na("Local CLI background service"),
      "self-host": na("Local CLI background service"),
    },
  },
  localServiceJoin: {
    fixtures: "cli",
    file: "local-service.spec.ts",
    title:
      "`executor` joins the running background server, prints where it runs, opens a one-use link that pairs a browser and exits; the start that created keys.json names it",
    targets: {
      local: scheduled,
      cloud: na("Local CLI background service"),
      "self-host": na("Local CLI background service"),
    },
  },
  localServiceVersion: {
    fixtures: "cli",
    file: "local-service.spec.ts",
    title:
      "`executor` replaces a background server of another version, and `executor service start` keeps the version that runs",
    targets: {
      local: scheduled,
      cloud: na("Local CLI background service"),
      "self-host": na("Local CLI background service"),
    },
  },
  localServiceStandalone: {
    fixtures: "cli",
    file: "local-service.spec.ts",
    title:
      "`executor --standalone` runs a private server on another port without registering it, which a background start cannot stop, stops it when interrupted, fails once it stops on its own, and states its own reason when the background server holds the data directory",
    targets: {
      local: scheduled,
      cloud: na("Local CLI background service"),
      "self-host": na("Local CLI background service"),
    },
  },
  localServicePortInUse: {
    fixtures: "cli",
    file: "local-service.spec.ts",
    title:
      "`executor service start` names EXECUTOR_PORT or `executor service set port`, whichever chose the port another program holds, and `executor apps` reports it as a LocalServerUnavailable failure",
    targets: {
      local: scheduled,
      cloud: na("Local CLI background service"),
      "self-host": na("Local CLI background service"),
    },
  },
  localServiceLifecycle: {
    fixtures: "cli",
    file: "local-service.spec.ts",
    title:
      "`executor service status`, `restart` and `stop` report, replace and stop the background server, which starts with a lone EXECUTOR_API_KEY in the client's environment",
    targets: {
      local: scheduled,
      cloud: na("Local CLI background service"),
      "self-host": na("Local CLI background service"),
    },
  },
  localServiceRegistration: {
    fixtures: "cli",
    file: "local-service.spec.ts",
    title: "a background server stops within ten seconds once its server.json is removed",
    targets: {
      local: scheduled,
      cloud: na("Local CLI background service"),
      "self-host": na("Local CLI background service"),
    },
  },
  localServicePortSetting: {
    fixtures: "cli",
    file: "local-service.spec.ts",
    title:
      "`executor service set port` stops the background server, and the next start listens on the new port",
    targets: {
      local: scheduled,
      cloud: na("Local CLI background service"),
      "self-host": na("Local CLI background service"),
    },
  },
  localServiceDirectoryLock: {
    fixtures: "cli",
    file: "local-service.spec.ts",
    title:
      "a second `executor serve` for a data directory the registered server holds exits with the directory-in-use message naming that server's URL, on its port or another",
    targets: {
      local: scheduled,
      cloud: na("Local CLI background service"),
      "self-host": na("Local CLI background service"),
    },
  },
  localServiceAppsCli: {
    fixtures: "cli",
    file: "local-service-recovery.spec.ts",
    title:
      "`executor apps list` without --host starts the background server, and the next command reuses it; with the service disabled it runs a private server instead",
    targets: {
      local: scheduled,
      cloud: na("Local CLI background service"),
      "self-host": na("Local CLI background service"),
    },
  },
  localServiceEarlierServer: {
    fixtures: "cli",
    file: "local-service-recovery.spec.ts",
    title:
      "`executor service start` and `executor serve` refuse a data directory whose server.json names a running Executor from before the background service, and ignore such a record once nothing answers at its URL",
    targets: {
      local: scheduled,
      cloud: na("Local CLI background service"),
      "self-host": na("Local CLI background service"),
    },
  },
  localServiceImpostor: {
    fixtures: "cli",
    file: "local-service-recovery.spec.ts",
    title:
      "a process that replays a killed background server's service info on its port is not trusted: `executor service status` reports stopped, and `executor` neither pairs with it nor sends it the password",
    targets: {
      local: scheduled,
      cloud: na("Local CLI background service"),
      "self-host": na("Local CLI background service"),
    },
  },
  localServiceStopping: {
    fixtures: "cli",
    file: "local-service.spec.ts",
    title:
      "`executor service status` reports a background server that is stopping as stopping, and `executor service start` waits for it to exit, without joining it or asking it to stop, and then starts one",
    targets: {
      local: scheduled,
      cloud: na("Local CLI background service"),
      "self-host": na("Local CLI background service"),
    },
  },
  localServiceSuspendedLock: {
    fixtures: "cli",
    file: "local-service-recovery.spec.ts",
    title:
      "a suspended background server keeps its data directory however long ago it refreshed its lock: `executor --standalone` and a foreground `executor serve` on another port refuse it after a minute, `executor service status` says it is not responding, and once resumed it serves and refreshes its lock as before",
    targets: {
      local: scheduled,
      cloud: na("Local CLI background service"),
      "self-host": na("Local CLI background service"),
    },
  },
  localServiceCrashedLock: {
    fixtures: "cli",
    file: "local-service-recovery.spec.ts",
    title:
      "the next server takes over the lock a killed background server left at once, also when its process ID now names another running program, and when that program also listens on its port",
    targets: {
      local: scheduled,
      cloud: na("Local CLI background service"),
      "self-host": na("Local CLI background service"),
    },
  },
  localServiceEarlierBootLock: {
    fixtures: "cli",
    file: "local-service-recovery.spec.ts",
    title:
      "a lock a background server left before a restart, with the clock still behind its last refresh, is taken over once nothing refreshes it for 30 seconds, and refused while its owner keeps refreshing it",
    targets: {
      local: scheduled,
      cloud: na("Local CLI background service"),
      "self-host": na("Local CLI background service"),
    },
  },
  localServiceReusedPid: {
    fixtures: "cli",
    file: "local-service-recovery.spec.ts",
    title:
      "`executor service stop` and `executor service start` never signal a program that now has a killed background server's process ID while its port accepts connections and never answers: they remove the registration and leave that program running",
    targets: {
      local: scheduled,
      cloud: na("Local CLI background service"),
      "self-host": na("Local CLI background service"),
    },
  },
  localServiceKeyStorageInvalid: {
    fixtures: "cli",
    file: "local-service-recovery.spec.ts",
    title:
      "an invalid EXECUTOR_KEY_STORAGE, in the environment or saved with `executor service set env`, makes `executor`, `executor service start`, `executor --standalone` and `executor serve` refuse before they create anything in the data directory",
    targets: {
      local: scheduled,
      cloud: na("Local CLI background service"),
      "self-host": na("Local CLI background service"),
    },
  },
  localServeStalledOutput: {
    file: "local-serve-shutdown.spec.ts",
    title: "serve stops promptly on SIGTERM while nothing reads its output",
    targets: {
      local: scheduled,
      cloud: na("Local process shutdown"),
      "self-host": na("Local process shutdown"),
    },
  },
  localServeClosedOutput: {
    file: "local-serve-shutdown.spec.ts",
    title:
      "the local server keeps serving after the reader of its stdout or stderr closes the pipe",
    targets: {
      local: scheduled,
      cloud: na("Local process output"),
      "self-host": na("Local process output"),
    },
  },
  localStartupObservability: {
    file: "local-startup-observability.spec.ts",
    title:
      "local startup failures retain their resource phase and safe system code, and a built-in app that cannot be built names why in the log and the server's output",
    targets: {
      local: scheduled,
      cloud: na("Local process startup"),
      "self-host": na("Local process startup"),
    },
  },
  optimisticObservability: {
    fixtures: "actors",
    file: "optimistic-observability.spec.ts",
    appOrigin: true,
    title: "optimistic replay failures are delivered without changing a submitted write",
    targets: {
      cloud: scheduled,
      "self-host": scheduled,
      local: na("Shared app client covered on hosted targets"),
    },
  },
  browserErrorProvenance: {
    fixtures: "actors",
    file: "browser-error-provenance.spec.ts",
    title: "automatic browser error reports include only failures raised by first-party scripts",
    targets: {
      cloud: managedCloud,
      "self-host": na("Cloud Sentry receiver"),
      local: na("Cloud Sentry receiver"),
    },
  },
  safariErrorProvenance: {
    file: "safari-error-provenance.spec.ts",
    title: "Safari reports only the page's own failures, not code evaluated into it",
    targets: {
      cloud: managedCloud,
      "self-host": na("Cloud Sentry receiver"),
      local: na("Cloud Sentry receiver"),
    },
  },
  hostedMalformedResourceLinks: {
    fixtures: "actors",
    file: "malformed-resource-links.spec.ts",
    title: "Hosted resource links with malformed identifiers show the missing-page state",
    targets: {
      cloud: scheduled,
      "self-host": scheduled,
      local: na("Local has no organization routes; its links run in the local scenario."),
    },
  },
  localMalformedResourceLinks: {
    file: "malformed-resource-links.spec.ts",
    title: "Local resource links with malformed identifiers show the missing-page state",
    targets: {
      local: scheduled,
      "self-host": na("Hosted links run in the organization-scoped scenario."),
      cloud: na("Hosted links run in the organization-scoped scenario."),
    },
  },
  browserFailureSchema: {
    fixtures: "actors",
    file: "browser-observability.spec.ts",
    title: "browser failures reach error collectors: a response that fails its schema",
    targets: {
      cloud: managedCloud,
      "self-host": na("Cloud Sentry receiver"),
      local: na("Cloud Sentry receiver"),
    },
  },
  browserFailureJson: {
    fixtures: "actors",
    file: "browser-observability.spec.ts",
    title:
      "browser failures reach error collectors: a response that is not JSON, each document under its own page",
    targets: {
      cloud: managedCloud,
      "self-host": na("Cloud Sentry receiver"),
      local: na("Cloud Sentry receiver"),
    },
  },
  browserFailureServer: {
    fixtures: "actors",
    file: "browser-observability.spec.ts",
    title: "browser failures reach error collectors: a server's failure response",
    targets: {
      cloud: managedCloud,
      "self-host": na("Cloud Sentry receiver"),
      local: na("Cloud Sentry receiver"),
    },
  },
  browserFailureEntryModule: {
    fixtures: "actors",
    file: "browser-observability.spec.ts",
    title: "browser failures reach error collectors: a dashboard entry module that does not load",
    targets: {
      cloud: managedCloud,
      "self-host": na("Cloud Sentry receiver"),
      local: na("Cloud Sentry receiver"),
    },
  },
  browserFailureBoot: {
    fixtures: "actors",
    file: "browser-observability.spec.ts",
    title:
      "browser failures reach error collectors: a dashboard document without its bootstrap data",
    targets: {
      cloud: managedCloud,
      "self-host": na("Cloud Sentry receiver"),
      local: na("Cloud Sentry receiver"),
    },
  },
  browserFailureDocs: {
    fixtures: "actors",
    file: "browser-observability.spec.ts",
    title: "browser failures reach error collectors: a documentation script failure",
    targets: {
      cloud: managedCloud,
      "self-host": na("Cloud Sentry receiver"),
      local: na("Cloud Sentry receiver"),
    },
  },
  browserReportsWhileQuotaFull: {
    fixtures: "actors",
    file: "browser-observability.spec.ts",
    title:
      "browser error reports reach Sentry while another sender's keepalive request fills the page's quota",
    targets: {
      cloud: managedCloud,
      "self-host": na("Cloud Sentry receiver"),
      local: na("Cloud Sentry receiver"),
    },
  },
  browserIdleWhileQuotaHeld: {
    fixtures: "actors",
    file: "browser-observability.spec.ts",
    title:
      "browser telemetry stays quiet on an idle page while another sender holds its keepalive quota",
    targets: {
      cloud: managedCloud,
      "self-host": na("Cloud Sentry receiver"),
      local: na("Cloud Sentry receiver"),
    },
  },
  browserReportsWhileReplaying: {
    fixtures: "actors",
    file: "browser-observability.spec.ts",
    title: "browser error reports reach Sentry while session replay chunks are held",
    targets: {
      cloud: managedCloud,
      "self-host": na("Cloud Sentry receiver"),
      local: na("Cloud Sentry receiver"),
    },
  },
  browserReportsWhileExporting: {
    fixtures: "actors",
    file: "browser-observability.spec.ts",
    title: "browser error reports reach Sentry while the page's own telemetry exports are held",
    targets: {
      cloud: managedCloud,
      "self-host": na("Cloud Sentry receiver"),
      local: na("Cloud Sentry receiver"),
    },
  },
  retainedAssets: {
    fixtures: "actors",
    file: "retained-assets.spec.ts",
    title:
      "Cloud lists each build's browser files to keep and serves them immutable, and files no build kept or unhashed names still 404",
    targets: {
      cloud: managedCloud,
      "self-host": na(
        "Self-host serves one build from its image; only Cloud keeps earlier deploys' files.",
      ),
      local: na(
        "Local serves one build from its install; only Cloud keeps earlier deploys' files.",
      ),
    },
  },
  browserNavigationTelemetry: {
    fixtures: "actors",
    file: "browser-navigation-telemetry.spec.ts",
    title:
      "Navigation spans cover route changes only and mark ones that started or ran while the page was hidden",
    targets: {
      cloud: scheduled,
      "self-host": scheduled,
      local: na("The hosted dashboard entry is covered on hosted targets"),
    },
  },
  browserConnectionFailures: {
    fixtures: "actors",
    file: "browser-connection-failures.spec.ts",
    title:
      "Browser connection failures explain the lost connection and report only those the browser cannot explain",
    targets: {
      cloud: managedCloud,
      "self-host": na("Cloud Sentry receiver"),
      local: na("Cloud Sentry receiver"),
    },
  },
  emptyStateRecovery: {
    fixtures: "actors",
    file: "empty-state-recovery.spec.ts",
    title: "Empty states preserve drafts and respect app permissions",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("Hosted authoring and membership scenario."),
    },
  },
  emptyAccountTools: {
    fixtures: "actors",
    file: "empty-state-recovery.spec.ts",
    title: "Apps that list tools per account ask for an account instead of reporting no tools",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Shared tool browser exercised through hosted account links."),
    },
  },
  emptyStateMcp: {
    fixtures: "actors",
    file: "empty-state-mcp.spec.ts",
    title: "Empty organization consent offers a valid self-host recovery",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud routes new users through team setup."),
      local: na("Local uses pairing."),
    },
  },
  seatOnlyBilling: {
    fixtures: "actors",
    file: "seat-only-billing.spec.ts",
    title: "Seat-only billing runs HTTP and MCP without an execution balance",
    targets: {
      "self-host": na("Billing is cloud only."),
      cloud: scheduled,
      local: na("Billing is cloud only."),
    },
  },
  memberLimit: {
    fixtures: "actors",
    file: "member-limit.spec.ts",
    title: "A full Free plan refuses invitations and offers an upgrade",
    targets: {
      "self-host": na("Billing is cloud only."),
      cloud: scheduled,
      local: na("Billing is cloud only."),
    },
  },
  emptyStateBilling: {
    fixtures: "actors",
    file: "empty-state-billing.spec.ts",
    title: "Empty billing catalog can be refreshed",
    targets: {
      "self-host": na("Billing is cloud only."),
      cloud: scheduled,
      local: na("Billing is cloud only."),
    },
  },
  billingPolling: {
    fixtures: "actors",
    file: "billing-polling.spec.ts",
    title:
      "Billing reconciles only while visible and polls quickly while a returned checkout settles",
    targets: {
      "self-host": na("Billing is cloud only."),
      cloud: scheduled,
      local: na("Billing is cloud only."),
    },
  },
  supersededReads: {
    fixtures: "actors",
    file: "superseded-reads.spec.ts",
    title: "A dashboard read refreshed while in flight cancels its request",
    targets: {
      "self-host": na("Billing, the page whose polled read travels alone, is cloud only."),
      cloud: scheduled,
      local: na("Billing, the page whose polled read travels alone, is cloud only."),
    },
  },
  emptyStates: {
    fixtures: "actors",
    file: "empty-states.spec.ts",
    title: "Empty states guide first use and recover from filters",
    managementApps: ["owner"],
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted role and group flows; shared presentation is covered on self-host."),
    },
  },
  sourceHighlighting: {
    fixtures: "actors",
    file: "source-highlighting.spec.ts",
    title: "Source browser highlights CSS, Markdown, JSON, and HTML files",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("The shared source browser is exercised through hosted organization routes."),
    },
  },
  skillCodeHighlighting: {
    fixtures: "actors",
    file: "source-highlighting.spec.ts",
    title: "Skill reader and editor highlight fenced code like the source browser",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("The shared skill reader is exercised through hosted organization routes."),
    },
  },
  skillEditor: {
    fixtures: "actors",
    file: "skill-editor.spec.ts",
    title: "Skill editor saves minimal edits, deploys them and keeps drafts on conflict",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na(
        "The shared editor and commit route are exercised through hosted organization routes.",
      ),
    },
  },
  appFilters: {
    fixtures: "actors",
    file: "app-filters.spec.ts",
    title: "App filters retain cards through loading, failure and retry",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no group or access filters."),
    },
  },
  sdkQueryBudgets: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "sdk-query-budgets.spec.ts",
    title: "SDK batches invocation accounts and finished workflow history",
    targets: {
      "self-host": scheduled,
      cloud: na("This query budget reads the self-host collector."),
      local: na("This scenario uses hosted organization routes."),
    },
  },
  invocationSnapshotTransaction: {
    fixtures: "actors",
    file: "invocation-snapshot.spec.ts",
    title:
      "Tool invocations resolve one committed set of linked accounts without holding a transaction",
    targets: {
      "self-host": scheduled,
      cloud: na("This scenario reads SQL spans from the self-host collector."),
      local: na("This scenario uses hosted organization routes."),
    },
  },
  toolAccountContext: {
    fixtures: "actors",
    file: "tool-account-context.spec.ts",
    title: "Tools identify their accounts and replace catalogs after account selection",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local uses its paired scenario."),
    },
  },
  localToolAccountContext: {
    file: "local-tool-account-context.spec.ts",
    title:
      "Local tools identify their accounts and replace catalogs after the linked accounts change",
    targets: {
      local: scheduled,
      "self-host": na("Hosted uses its organization scenario."),
      cloud: na("Hosted uses its organization scenario."),
    },
  },
  localToolRunner: {
    file: "local-tool-runner.spec.ts",
    title:
      "Local tools run from the Tools tab form or JSON and show their result without bypassing approval",
    targets: {
      local: scheduled,
      "self-host": na("Hosted tool runs are covered by its organization scenarios."),
      cloud: na("Hosted tool runs are covered by its organization scenarios."),
    },
  },
  localToolRunnerForgedApproval: {
    file: "local-tool-runner.spec.ts",
    title:
      "A tool that writes and then reports it needs approval is declined without the runner claiming it did not run",
    targets: {
      local: scheduled,
      "self-host": na("The runner's completion copy is shared; local exercises it."),
      cloud: na("The runner's completion copy is shared; local exercises it."),
    },
  },
  localToolRunnerRefusal: {
    file: "local-tool-runner.spec.ts",
    title:
      "A request the Tools tab may not review shows why and how to start a new run instead of a retry",
    targets: {
      local: scheduled,
      "self-host": na("Hosted refusals are covered by its dashboard approval member scenario."),
      cloud: na("Hosted refusals are covered by its dashboard approval member scenario."),
    },
  },
  appBrowser: {
    fixtures: "actors",
    file: "app-browser.spec.ts",
    title: "App browser shows skill and workflow overviews",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local uses its paired dashboard scenario."),
    },
  },
  localAppBrowser: {
    file: "local-app-browser.spec.ts",
    title: "Local app browser shows skill and workflow overviews",
    targets: {
      local: scheduled,
      "self-host": na("Hosted uses its member dashboard scenario."),
      cloud: na("Hosted uses its member dashboard scenario."),
    },
  },
  memberGroupVisibility: {
    fixtures: "actors",
    file: "group-visibility.spec.ts",
    title: "Members only see and share into their own groups",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organization groups."),
    },
  },
  devtoolsMembers: {
    file: "devtools-members.spec.ts",
    title: "Local dev tools bootstrap an operator and use native impersonation",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "The shared picker is exercised through the full self-host development entry point.",
      ),
      local: na("Local has pairing instead of organization members."),
    },
  },
  groupAuthoring: {
    fixtures: "actors",
    file: "resource-access.spec.ts",
    appOrigin: true,
    title: "Groups protect undeployed apps and independent copies",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("Local has no organization group policy."),
    },
  },
  resourceIsolation: {
    fixtures: "actors",
    file: "resource-isolation.spec.ts",
    title: "Group resource grants and account connections cannot cross organizations",
    targets: {
      "self-host": na(
        "Self-host permits one organization; real cross-organization grants are a Cloud scenario.",
      ),
      cloud: scheduled,
      local: na("Local has no organization sharing policy."),
    },
  },
  resourceSharing: {
    fixtures: "actors",
    file: "resource-sharing.spec.ts",
    title: "Group sharing forms retain drafts and recover stale edits on desktop and mobile",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organization sharing policy."),
    },
  },
  resourceAccess: {
    fixtures: "actors",
    file: "resource-access.spec.ts",
    title: "Groups enforce private app access and live membership changes",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organization sharing policy."),
    },
  },
  arrayResourceAccess: {
    fixtures: "actors",
    file: "resource-access.spec.ts",
    appOrigin: true,
    title: "Array accounts enforce complete access through API and private UI",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organization sharing policy."),
    },
  },
  arrayResourceDeletion: {
    fixtures: "actors",
    file: "resource-access.spec.ts",
    appOrigin: true,
    title: "Array account deletion preserves authoring access and removes its app links",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("Local has no organization sharing policy."),
    },
  },
  publishingDialog: {
    fixtures: "actors",
    file: "publishing-dialog.spec.ts",
    title: "Publishing dialog explains readiness, repairs names and keeps copied listings separate",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "The shared dialog is checked with response fixtures on self-host; registry authorization has separate integration coverage.",
      ),
      local: na("Local does not publish apps."),
    },
  },
  appFrameworkPin: {
    fixtures: "actors",
    managementApps: ["owner"],
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report" },
    file: "app-framework-pin.spec.ts",
    title: "Existing apps are pinned to an explicit apps framework by a data step",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud runs the same step from its Worker's cron; see the Cloud scenario."),
      local: na("Local runs the same step at its own startup; see the local scenario."),
    },
  },
  cloudCronJobsPlaced: {
    fixtures: "actors",
    file: "cloud-database-placement.spec.ts",
    title: "Cloud cron triggers run their jobs in the API Worker's placed fetch handler",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host runs its background jobs in its own server process."),
      local: na("Local runs its background jobs in its own server process."),
    },
  },
  cloudJobOutcomes: {
    fixtures: "actors",
    file: "cloud-job-outcomes.spec.ts",
    title:
      "Cloud cron jobs record their outcome on their dispatch span, including a failure the job handled and still answered 204 for",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host runs its background jobs in its own server process."),
      local: na("Local runs its background jobs in its own server process."),
    },
  },
  cloudJobBatchOutcomes: {
    fixtures: "actors",
    file: "cloud-job-outcomes.spec.ts",
    title:
      "Cloud cron jobs record their outcome over a batch: partial when the mail provider refuses one welcome of two, failed when it refuses the only one",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host runs its background jobs in its own server process."),
      local: na("Local runs its background jobs in its own server process."),
    },
  },
  cloudScheduleCoordinatorPlaced: {
    fixtures: "actors",
    file: "cloud-database-placement.spec.ts",
    title:
      "Cloud cron wakes the schedule coordinator through the placed handler, and it retires the first coordinator once, keeps running scheduled runs as cloud, and is woken by the retired coordinator's minute heartbeat without cron",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host runs schedules in its own server process."),
      local: na("Local runs schedules in its own server process."),
    },
  },
  cloudScheduleConnectionsClose: {
    fixtures: "actors",
    file: "cloud-database-placement.spec.ts",
    title:
      "Cloud's schedule coordinator closes its database connections when a pass ends, so it can hibernate between wakes",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host runs schedules in its own server process."),
      local: na("Local runs schedules in its own server process."),
    },
  },
  cloudScheduleCapacity: {
    fixtures: "actors",
    file: "cloud-schedule-capacity.spec.ts",
    title:
      "Cloud's schedule coordinator keeps nine slow scheduled runs in flight at once and starts another due schedule while they run",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host runs schedules in its own server process, with its own pool."),
      local: na("Local runs schedules in its own server process, with its own pool."),
    },
  },
  cloudScheduleWakeStream: {
    fixtures: "actors",
    file: "cloud-schedule-wakes.spec.ts",
    title:
      "Cloud runs a due schedule and requested webhook source setup while coordinator wakes keep arriving less than a second apart",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host checks for due work every second; it has no coordinator alarm."),
      local: na("Local checks for due work every second; it has no coordinator alarm."),
    },
  },
  deploySetup: {
    fixtures: "actors",
    file: "deploy-setup.spec.ts",
    title:
      "Deploys wake webhook source setup, which reaches each new version, a schedule's change from interval to cron and an unchanged redeploy without a reconcile",
    targets: {
      cloud: managedCloud,
      "self-host": scheduled,
      local: na("Hosted app account links and version API scenario"),
    },
  },
  memberSetupWake: {
    fixtures: "actors",
    file: "deploy-setup.spec.ts",
    title: "Member setup wakes webhook source setup from its background provisioning job",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud installs a new team in its request with an immediate wake, or in its provisioning workflow, whose next step requests the schedule-wake job.",
      ),
      local: na("Local has no hosted provisioning jobs."),
    },
  },
  cloudMcpObjectConnections: {
    fixtures: "actors",
    file: "cloud-database-placement.spec.ts",
    title:
      "Cloud MCP session objects hold their database connections across calls and pauses and close them when idle",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host MCP sessions run in its server process with its own pool."),
      local: na("Local MCP sessions use the local database."),
    },
  },
  cloudMcpParallelCalls: {
    fixtures: "actors",
    file: "cloud-database-placement.spec.ts",
    title:
      "Cloud MCP session objects run parallel tool calls, each call's reads on one connection, beside resumed approvals, each with its own result",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host MCP sessions run in its server process with its own pool."),
      local: na("Local MCP sessions use the local database."),
    },
  },
  cloudMcpAbandonedStatement: {
    fixtures: "actors",
    file: "cloud-database-placement.spec.ts",
    title:
      "Cloud MCP session objects cancel a statement a caller gave up on while it waits on a lock, and the next call does not wait for it",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host MCP sessions run in its server process with its own pool."),
      local: na("Local MCP sessions use the local database."),
    },
  },
  cloudMcpDiscoveryListings: {
    fixtures: "actors",
    file: "cloud-database-placement.spec.ts",
    title:
      "Cloud MCP session objects discover the other apps of an execute while one app's listing waits on a lock",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host MCP sessions run in its server process with its own pool."),
      local: na("Local MCP sessions use the local database."),
    },
  },
  cloudMcpObjectConnectRetry: {
    fixtures: "actors",
    file: "cloud-database-placement.spec.ts",
    title: "Cloud MCP session objects make a stalled database connection attempt once more",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host MCP sessions run in its server process with its own pool."),
      local: na("Local MCP sessions use the local database."),
    },
  },
  cloudMcpSessionTiming: {
    fixtures: "actors",
    file: "cloud-mcp-session-timing.spec.ts",
    title:
      "Cloud MCP session objects report their own handling time and the requests they were already answering",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host serves MCP sessions in its server process, with no gateway hop."),
      local: na("Local serves MCP sessions in its server process, with no gateway hop."),
    },
  },
  cloudMcpSessionRouting: {
    fixtures: "actors",
    file: "cloud-mcp-session-routing.spec.ts",
    title:
      "Cloud MCP routes a request inside a session by its signed session id and checks its bearer only in the session object",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host serves MCP sessions in its server process, with no gateway hop."),
      local: na("Local serves MCP sessions in its server process, with no gateway hop."),
    },
  },
  cloudMcpSessionRestore: {
    fixtures: "actors",
    file: "cloud-mcp-session-restore.spec.ts",
    title:
      "Cloud MCP sessions continue after their session object is evicted, restored from its storage only for a bearer that names the object, a program waiting for approval keeps its object, and a later resume says only what the object recorded",
    targets: {
      cloud: managedCloud,
      "self-host": na(
        "Self-host serves MCP sessions in its server process, with no session object.",
      ),
      local: na("Local serves MCP sessions in its server process, with no session object."),
    },
  },
  cloudTelemetryIdleFlush: {
    fixtures: "actors",
    file: "cloud-telemetry-idle-flush.spec.ts",
    title:
      "Cloud's isolate telemetry flush runs nothing for idle listen streams and still exports a held stream's request span while it stays open",
    targets: {
      cloud: managedCloud,
      "self-host": na(
        "Self-host exports telemetry from its server process, with no isolate flush.",
      ),
      local: na("Local exports telemetry from its server process, with no isolate flush."),
    },
  },
  cloudMcpStreamLifetime: {
    fixtures: "actors",
    file: "cloud-mcp-stream-lifetime.spec.ts",
    title:
      "Cloud MCP request spans say whether the session holds the response open, and each close records how long it stayed open",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host serves MCP sessions in its server process, with no gateway hop."),
      local: na("Local serves MCP sessions in its server process, with no gateway hop."),
    },
  },
  cloudAppFrameworkPin: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "app-framework-pin.spec.ts",
    title: "Cloud reports the framework pin data step from the Worker's cron",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host runs the same step at its startup in the hosted scenario."),
      local: na("Local runs the same step at its startup in the local scenario."),
    },
  },
  localAppFrameworkPin: {
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report" },
    file: "app-framework-pin.spec.ts",
    title: "Existing apps are pinned to an explicit apps framework at local startup",
    targets: {
      local: scheduled,
      "self-host": na("Self-host runs the same step at its startup in the hosted scenario."),
      cloud: na("Cloud runs the same step from its Worker's cron in the Cloud scenario."),
    },
  },
  appPackageMetadata: {
    fixtures: "actors",
    file: "app-package-metadata.spec.ts",
    title: "Quick-add MCP apps retain package names independently of installed labels",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "This scenario uses a loopback upstream; hosted templates share the same implementation.",
      ),
      local: na("This scenario exercises the hosted import API."),
    },
  },
  openapiUserAgent: {
    fixtures: "actors",
    file: "openapi-user-agent.spec.ts",
    title: "Imported OpenAPI PAT calls supply User-Agent and preserve explicit client headers",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a loopback upstream to exercise the shared Worker OpenAPI transport."),
      local: na("Exercises the hosted import and account connection APIs."),
    },
  },
  concurrentOutbound: {
    fixtures: "actors",
    file: "concurrent-outbound.spec.ts",
    title: "Ten concurrent calls in one execute each wait one answer time for a slow service",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Exercises the hosted app deploy, account and MCP execute APIs."),
    },
  },
  concurrentOutboundChecks: {
    fixtures: "actors",
    file: "concurrent-outbound.spec.ts",
    title:
      "Requests sent while five others wait keep every outbound check and carry no Executor header",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Exercises the hosted app deploy, account and MCP execute APIs."),
    },
  },
  concurrentOutboundPrivate: {
    fixtures: "actors",
    file: "concurrent-outbound.spec.ts",
    title:
      "Requests to private addresses sent while five others wait are refused, redirected or not",
    targets: {
      "self-host": na(
        "The self-host scenarios reach their loopback fixtures, so private fetch is on.",
      ),
      cloud: { status: "scheduled", runtime: "attached" },
      local: na("Local lets app code reach private addresses by design."),
    },
  },
  appFetchUserAgent: {
    fixtures: "actors",
    file: "app-fetch-user-agent.spec.ts",
    title: "An app's fetch without a User-Agent names Executor and keeps an app's own",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a loopback upstream to exercise the shared outbound network."),
      local: na("Exercises the hosted app deploy, account check and tool call APIs."),
    },
  },
  mcpUserAgent: {
    fixtures: "actors",
    file: "mcp-user-agent.spec.ts",
    title: "Remote MCP requests supply User-Agent and preserve an app's own",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a loopback upstream to exercise the shared Worker MCP transport."),
      local: na("Exercises the hosted app deploy and tool call APIs."),
    },
  },
  mcpAccountFailureIsolated: {
    fixtures: "actors",
    file: "mcp-account-failures.spec.ts",
    title: "One account whose MCP server fails discovery leaves the app's other accounts usable",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a loopback upstream to exercise the shared Worker MCP transport."),
      local: na("Exercises the hosted app deploy, tool call and MCP execute APIs."),
    },
  },
  mcpRefusedEventStream: {
    fixtures: "actors",
    file: "mcp-event-stream.spec.ts",
    title: "Remote MCP tools stay available when the server refuses the optional event stream",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a loopback upstream to exercise the shared Worker MCP transport."),
      local: na("Exercises the hosted app deploy and tool call APIs."),
    },
  },
  templateAccounts: {
    fixtures: "actors",
    file: "template-accounts.spec.ts",
    title: "Skill-authored templates route shared tools to explicitly selected accounts",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses loopback upstream fixtures for the shared protocol templates."),
      local: na("Exercises the hosted version and app account link APIs."),
    },
  },
  templateAccountsRecursiveOutput: {
    fixtures: "actors",
    file: "template-accounts.spec.ts",
    title: "Account-routed MCP results are checked against recursive output schemas",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a loopback MCP upstream fixture."),
      local: na("Exercises the hosted version and app account link APIs."),
    },
  },
  templateAccountsRouterForms: {
    fixtures: "actors",
    file: "template-accounts.spec.ts",
    title:
      "Account routers of hand-written and synchronous callbacks type-check and route per account",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses loopback upstream fixtures for the shared protocol templates."),
      local: na("Exercises the hosted version and app account link APIs."),
    },
  },
  cloudDashboardRoutes: {
    file: "cloud-dashboard-routes.spec.ts",
    title: "Cloud dashboard deep links preserve API, docs, asset and not-found routing",
    targets: {
      cloud: scheduled,
      "self-host": na("Cloudflare's static asset rewrites are Cloud-only."),
      local: na("Cloudflare's static asset rewrites are Cloud-only."),
    },
  },
  cloudSignInErrors: {
    file: "cloud-sign-in-errors.spec.ts",
    title: "Cloud sign-in explains a refused social sign-in by its error code",
    targets: {
      cloud: scheduled,
      "self-host": na("Self-host has its own sign-in page without social providers."),
      local: na("Local has no sign-in."),
    },
  },
  openAiAppsChallenge: {
    file: "openai-apps-challenge.spec.ts",
    title: "Cloud serves the ChatGPT app domain verification token at its exact path",
    targets: {
      cloud: scheduled,
      "self-host": na("ChatGPT app domain verification is for the hosted Cloud domain."),
      local: na("ChatGPT app domain verification is for the hosted Cloud domain."),
    },
  },
  appDependencyTarballPrivateRefused: {
    fixtures: "actors",
    file: "app-dependency-network.spec.ts",
    title:
      "with private fetch off, a build refuses a dependency whose tarball URL is a private address and never requests it",
    serverEnvironment: { EXECUTOR_APPS_ALLOW_PRIVATE_FETCH: "false" },
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud Workers reach only public addresses; the tarball fixture is served on loopback.",
      ),
      local: na("Local lets builds reach private addresses by design."),
    },
  },
  appDependencyTarballPublic: {
    fixtures: "actors",
    file: "app-dependency-network.spec.ts",
    title:
      "with private fetch off, a build installs a dependency whose tarball URL is a public address",
    serverEnvironment: { EXECUTOR_APPS_ALLOW_PRIVATE_FETCH: "false" },
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud builds use the same installer; only self-host restricts the build network."),
      local: na("Local lets builds reach every address by design."),
    },
  },
  appDependencyRegistryOrigin: {
    file: "app-dependency-network.spec.ts",
    title:
      "with private fetch off, a build installs from a private registry's own origin, refuses what it sends to other private addresses, and words failures without its text",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud Workers reach only public addresses; the registry fixture is on loopback."),
      local: na(
        "Local lets builds reach every address by design; only self-host starts a scenario-owned server.",
      ),
    },
  },
  appDependencyTarballPrivateAllowed: {
    fixtures: "actors",
    file: "app-dependency-network.spec.ts",
    title:
      "with private fetch on, a build installs tarball URLs on a private address, and a failed download names only the package and status",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud Workers reach only public addresses; the tarball fixture is served on loopback.",
      ),
      local: na(
        "This scenario uses hosted routes; Local shares the same workerd compiler and allows private addresses.",
      ),
    },
  },
  appPackage: {
    fixtures: "actors",
    file: "app-package.spec.ts",
    title: "App builds retain their selected npm framework across rebuilds",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "This local tarball fixture is served on loopback; self-host exercises the shared Worker compiler.",
      ),
      local: na(
        "This scenario uses hosted routes; Local shares the same workerd compiler and runtime.",
      ),
    },
  },
  appFrameworkUpgrade: {
    fixtures: "actors",
    file: "app-framework-upgrade.spec.ts",
    title: "Single-file apps keep their framework across host upgrades",
    targets: {
      "self-host": {
        status: "not-run",
        reason: "Not yet written: the scenario's spec file does not exist.",
      },
      cloud: na(
        "This scenario restarts the product with another prepared runtime; Cloud shares the Worker compiler and framework storage.",
      ),
      local: na(
        "This scenario uses hosted routes; Local shares the same workerd compiler and framework storage.",
      ),
    },
  },
  appProtocol1: {
    fixtures: "actors",
    file: "app-older-protocols.spec.ts",
    title: "Protocol-1 builds keep working on the router host",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "This scenario serves archives and restarts the product on loopback; Cloud shares the protocol adapters.",
      ),
      local: na(
        "This scenario uses hosted routes; Local shares the same workerd runtime and protocol adapters.",
      ),
    },
  },
  appProtocol2: {
    fixtures: "actors",
    file: "app-older-protocols.spec.ts",
    title: "Protocol-2 builds keep working on the router host",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "This scenario serves archives and restarts the product on loopback; Cloud shares the protocol adapters.",
      ),
      local: na(
        "This scenario uses hosted routes; Local shares the same workerd runtime and protocol adapters.",
      ),
    },
  },
  appProtocol3: {
    fixtures: "actors",
    file: "app-older-protocols.spec.ts",
    title: "Protocol-3 builds keep working on the router host",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "This scenario serves archives and restarts the product on loopback; Cloud shares the protocol adapters.",
      ),
      local: na(
        "This scenario uses hosted routes; Local shares the same workerd runtime and protocol adapters.",
      ),
    },
  },
  appProtocol5: {
    fixtures: "actors",
    file: "app-router-protocols.spec.ts",
    title: "Protocol-5 builds keep working on the current host",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "This scenario serves archives and restarts the product on loopback; Cloud shares the protocol adapters.",
      ),
      local: na(
        "This scenario uses hosted routes; Local shares the same workerd runtime and protocol adapters.",
      ),
    },
  },
  appProtocol7: {
    fixtures: "actors",
    file: "app-router-protocols.spec.ts",
    title: "Protocol-7 builds keep working on the current host",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "This scenario serves archives and restarts the product on loopback; Cloud shares the protocol adapters.",
      ),
      local: na(
        "This scenario uses hosted routes; Local shares the same workerd runtime and protocol adapters.",
      ),
    },
  },
  appProtocol8: {
    fixtures: "actors",
    file: "app-router-protocols.spec.ts",
    title: "Protocol-8 builds keep working on the current host",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "This scenario serves archives and restarts the product on loopback; Cloud shares the protocol adapters.",
      ),
      local: na(
        "This scenario uses hosted routes; Local shares the same workerd runtime and protocol adapters.",
      ),
    },
  },
  appProtocol5Credentials: {
    fixtures: "actors",
    file: "app-router-protocols.spec.ts",
    title: "Protocol-5 builds read real credential values",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "This scenario serves archives and restarts the product on loopback; Cloud shares the protocol adapters.",
      ),
      local: na(
        "This scenario uses hosted routes; Local shares the same workerd runtime and protocol adapters.",
      ),
    },
  },
  siteVisitorAttribution: {
    file: "site-visitor-attribution.spec.ts",
    title:
      "Cloud links the site's anonymous visitor to the account they sign up for, then clears it",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host does not serve the marketing site or export product analytics."),
      local: na("Local does not serve the marketing site or export product analytics."),
    },
  },
  productAnalytics: {
    fixtures: "actors",
    file: "product-analytics.spec.ts",
    title: "Cloud product events preserve identity and dashboard replay masks private data",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host does not export product analytics or replay."),
      local: na("Local does not export product analytics or replay."),
    },
  },
  productAnalyticsOnboarding: {
    file: "product-analytics.spec.ts",
    title:
      "Cloud product events record onboarding replay with masked team details and setup secrets, but not OAuth returns or consent",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host does not export product analytics or replay."),
      local: na("Local does not export product analytics or replay."),
    },
  },
  mcpFunnelFirstUse: {
    fixtures: "actors",
    file: "mcp-connection-funnel.spec.ts",
    title:
      "Cloud records a connection's first initialize and first tool listing once, however often the client repeats them",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host does not export product analytics."),
      local: na("Local does not export product analytics."),
    },
  },
  mcpFunnelAgentOrganization: {
    fixtures: "actors",
    file: "mcp-connection-funnel.spec.ts",
    title: "Cloud names the organization an agent approved on the consent page reaches",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host does not export product analytics."),
      local: na("Local does not export product analytics."),
    },
  },
  mcpFunnelSignupOrigin: {
    file: "mcp-connection-funnel.spec.ts",
    title: "Cloud names a sign-up that started from an MCP client's authorization as such",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host has no Cloud sign-up and does not export product analytics."),
      local: na("Local has no Cloud sign-up and does not export product analytics."),
    },
  },
  productAnalyticsMcpClient: {
    fixtures: "actors",
    file: "product-analytics.spec.ts",
    title:
      "Cloud product events name the MCP client, sent with each request on 2026-07-28 or once at initialize on earlier versions",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host does not export product analytics."),
      local: na("Local does not export product analytics."),
    },
  },
  cloudWhatsNew: {
    fixtures: "actors",
    file: "cloud-whats-new.spec.ts",
    title:
      "Cloud shows every member the newest feature or improvement its build holds, not a newer fix, above the sidebar's links, which stay, and opens all of them by day, fixes included, also in a short window and not in the collapsed rail, whatever the browser's clock says, and shows nothing where there are none",
    targets: {
      cloud: managedCloud,
      "self-host": scheduled,
      local: na("Cloud's notes are Cloud's; the desktop shows its update's notes."),
    },
  },
  cloudWhatsNewFixes: {
    fixtures: "actors",
    file: "cloud-whats-new.spec.ts",
    title:
      "Cloud built with notes that are all fixes, one marked Fix: and one unmarked, leads what's new with a plain line, never a fix, and lists every fix without its kind word",
    targets: {
      cloud: fixReleaseNotesCloud,
      "self-host": na("Self-host has no Cloud notes; the scenario with notes covers it."),
      local: na("Cloud's notes are Cloud's; the desktop shows its update's notes."),
    },
  },
  cloudWhatsNewFeature: {
    fixtures: "actors",
    file: "cloud-whats-new.spec.ts",
    title:
      "Cloud built with notes whose newest is a feature leads what's new with that feature, without its kind word, over an older improvement and fix, and lists every note without one",
    targets: {
      cloud: featureReleaseNotesCloud,
      "self-host": na("Self-host has no Cloud notes; the scenario with notes covers it."),
      local: na("Cloud's notes are Cloud's; the desktop shows its update's notes."),
    },
  },
  cloudWhatsNewEmpty: {
    fixtures: "actors",
    file: "cloud-whats-new.spec.ts",
    title:
      "Cloud built with an empty notes file shows no what's new and keeps no room for it, and keeps the sidebar's links",
    targets: {
      cloud: emptyReleaseNotesCloud,
      "self-host": na("Self-host has no Cloud notes; the scenario with notes covers it."),
      local: na("Cloud's notes are Cloud's; the desktop shows its update's notes."),
    },
  },
  supportDialog: {
    fixtures: "actors",
    file: "support-dialog.spec.ts",
    title: "Cloud support dialog lists every channel across sidebar layouts and records its use",
    targets: {
      cloud: managedCloud,
      "self-host": scheduled,
      local: na("The local dashboard is covered by its own support scenario."),
    },
  },
  localDesktopUpdate: {
    file: "local-desktop-update.spec.ts",
    title:
      "local dashboard shows the desktop's update as a tag and one line in place of the sidebar's resource links only while there is one, with no card around them, as a download status and then a named restart link the keyboard reaches, without moving the navigation or the version, also in the shortest window, leaves it out of the collapsed rail, which keeps the links and marks the download and the ready update with one small icon that expands the rail to it, announces once that it is ready, and wraps a long version in full",
    targets: {
      local: scheduled,
      "self-host": na("Only the desktop app, which runs the local dashboard, updates itself."),
      cloud: na("Only the desktop app, which runs the local dashboard, updates itself."),
    },
  },
  localDesktopUpdateNotes: {
    file: "local-desktop-update.spec.ts",
    title:
      "local dashboard leads the desktop's ready update with its newest note and opens every note since the running version, newest first, as text with each release page, leaving out lines the release notes' allow-list refuses, and says they are the changes since the running version only when the feed says its notes are whole back to it",
    targets: {
      local: scheduled,
      "self-host": na("Only the desktop app, which runs the local dashboard, updates itself."),
      cloud: na("Only the desktop app, which runs the local dashboard, updates itself."),
    },
  },
  localSupportDialog: {
    file: "local-support-dialog.spec.ts",
    title: "local dashboard keeps its resource links without the Cloud support dialog",
    targets: {
      local: scheduled,
      "self-host": na("The hosted support scenario checks self-host."),
      cloud: na("The hosted support scenario checks Cloud."),
    },
  },
  feedback: {
    fixtures: "actors",
    file: "feedback.spec.ts",
    title: "Hosted feedback enforces its API contract and reaches the local ingestion service",
    targets: {
      cloud: managedCloud,
      "self-host": scheduled,
      local: na("Local feedback has no organization; the local analytics scenario covers it."),
    },
  },
  selfHostAnalytics: {
    fixtures: "actors",
    file: "instance-analytics.spec.ts",
    title:
      "self-host analytics pseudonymize people, report a private domain and send no names or IDs",
    managementApps: ["owner"],
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud sends request-owned analytics; the Cloud product analytics scenario."),
      local: na("Local has no people; the local analytics scenario covers its install ID."),
    },
  },
  selfHostAnalyticsOptOut: {
    fixtures: "actors",
    file: "instance-analytics.spec.ts",
    title: "self-host with DO_NOT_TRACK sends nothing and reports feedback as disabled",
    managementApps: ["owner"],
    serverEnvironment: { DO_NOT_TRACK: "1" },
    targets: {
      "self-host": scheduled,
      cloud: na("Operators of self-run installations opt out; Cloud has no such setting."),
      local: na("The local opt-out scenario covers local."),
    },
  },
  selfHostAnalyticsRootDomain: {
    file: "instance-analytics.spec.ts",
    title: "self-host analytics report the registrable domain of a public origin",
    serverEnvironment: { BETTER_AUTH_URL: "https://executor.platform.acme.co.uk" },
    targets: {
      "self-host": scheduled,
      cloud: na("Only self-host reports a root domain."),
      local: na("Only self-host reports a root domain."),
    },
  },
  selfHostAnalyticsTunnelDomain: {
    file: "instance-analytics.spec.ts",
    title: "self-host analytics report a tunnel origin as private",
    serverEnvironment: { BETTER_AUTH_URL: "https://agent-box-7f3a.ngrok-free.app" },
    targets: {
      "self-host": scheduled,
      cloud: na("Only self-host reports a root domain."),
      local: na("Only self-host reports a root domain."),
    },
  },
  localAnalytics: {
    file: "instance-analytics.spec.ts",
    title: "CLI analytics use the install ID, accept feedback and send no names or inputs",
    targets: {
      local: scheduled,
      "self-host": na("The self-host analytics scenario covers hosted identity."),
      cloud: na("Cloud sends request-owned analytics; the Cloud product analytics scenario."),
    },
  },
  localAnalyticsOptOut: {
    file: "instance-analytics.spec.ts",
    title: "CLI with EXECUTOR_DISABLE_ANALYTICS sends nothing and reports feedback as disabled",
    serverEnvironment: { EXECUTOR_DISABLE_ANALYTICS: "1" },
    targets: {
      local: scheduled,
      "self-host": na("The self-host opt-out scenario covers self-host."),
      cloud: na("Operators of self-run installations opt out; Cloud has no such setting."),
    },
  },
  groupFormErrors: {
    fixtures: "actors",
    file: "groups.spec.ts",
    title: "Group forms show field errors and retain drafts through failed saves",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organization groups."),
    },
  },
  passwordRefresh: {
    fixtures: "actors",
    file: "password-refresh.spec.ts",
    title: "Password sign-in retains its draft through tab-focus session checks",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud uses provider and code sign-in instead of passwords."),
      local: na("Local uses pairing instead of hosted login."),
    },
  },
  emailCodeRefresh: {
    file: "email-code-refresh.spec.ts",
    title: "Cloud sign-in retains its code through tab-focus session checks",
    targets: {
      cloud: scheduled,
      "self-host": na("Self-host uses passwords instead of email codes."),
      local: na("Local uses pairing instead of hosted login."),
    },
  },
  groups: {
    fixtures: "actors",
    file: "groups.spec.ts",
    title: "Groups persist atomic membership edits and enforce current admin permissions",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organizations or groups."),
    },
  },
  groupsIsolation: {
    fixtures: "actors",
    file: "groups.spec.ts",
    title: "Group identities and memberships cannot cross organization boundaries",
    targets: {
      cloud: scheduled,
      "self-host": na(
        "Self-host permits only one organization; foreign organization references are checked in the shared groups scenario.",
      ),
      local: na("Local has no organizations or groups."),
    },
  },
  openapiPaths: {
    fixtures: "actors",
    file: "openapi-paths.spec.ts",
    title: "OpenAPI path parameters cannot escape a narrowed MCP tool grant",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a controlled loopback HTTP API through the shared Worker runtime."),
      local: na("Hosted MCP grant narrowing is verified on self-host."),
    },
  },
  openapiErrors: {
    fixtures: "actors",
    file: "openapi-errors.spec.ts",
    title: "OpenAPI errors preserve declared details through MCP without leaking response bodies",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a controlled loopback HTTP API through the shared Worker runtime."),
      local: na("The shared OpenAPI and MCP error path is covered on self-host."),
    },
  },
  openapiBulkWritePartlyCommitted: {
    fixtures: "actors",
    file: "openapi-errors.spec.ts",
    title:
      "OpenAPI writes that partly commit before a declared error tell agents not to repeat them",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a controlled loopback HTTP API through the shared Worker runtime."),
      local: na("The shared OpenAPI and MCP error path is covered on self-host."),
    },
  },
  accountHealth: {
    fixtures: "actors",
    file: "account-health.spec.ts",
    title: "Apps check an account their own way and report its identity",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a controlled loopback service through the shared runtime contract."),
      local: na("The shared SDK and account view are exercised through hosted APIs."),
    },
  },
  mcpAccountHealth: {
    fixtures: "actors",
    file: "mcp-account-health.spec.ts",
    title: "An MCP provider checks an account by connecting to its server with it",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a controlled loopback MCP server through the shared runtime contract."),
      local: na("The shared framework check and SDK are exercised through hosted APIs."),
    },
  },
  providerErrorsGraphql: {
    fixtures: "actors",
    file: "provider-errors.spec.ts",
    title: "Provider failures retain safe reasons and account recovery over GraphQL",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses controlled loopback providers through the shared runtime contract."),
      local: na("Shared error views and SDK are exercised through hosted APIs."),
    },
  },
  providerErrorsMcp: {
    fixtures: "actors",
    file: "provider-errors.spec.ts",
    title: "Provider failures retain safe reasons and account recovery over MCP",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses controlled loopback providers through the shared runtime contract."),
      local: na("Shared error views and SDK are exercised through hosted APIs."),
    },
  },
  providerErrorsOpenapi: {
    fixtures: "actors",
    file: "provider-errors.spec.ts",
    title: "Provider failures retain safe reasons and account recovery over OpenAPI",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses controlled loopback providers through the shared runtime contract."),
      local: na("Shared error views and SDK are exercised through hosted APIs."),
    },
  },
  providerErrorsCustom: {
    fixtures: "actors",
    file: "provider-errors.spec.ts",
    title: "Provider failures retain safe reasons and account recovery from custom providers",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses controlled loopback providers through the shared runtime contract."),
      local: na("Shared error views and SDK are exercised through hosted APIs."),
    },
  },
  catalogOfficialApps: {
    fixtures: "actors",
    file: "catalog-official-apps.spec.ts",
    title: "Add app lists official apps and installs one's own source as a copy",
    targets: {
      "self-host": scheduled,
      cloud: na("The shared catalog view and install rule are exercised through self-host."),
      local: na("The shared catalog form is exercised through hosted installation."),
    },
  },
  selfHostAppsBuildRetirement: {
    fixtures: "actors",
    file: "self-host-apps-build-retirement.spec.ts",
    newFormat: true,
    title:
      "on self-host, builds no deployment uses are removed after a redeploy, a rollback and a removal, so their bytes go down to nothing when the last app goes, while the active and rolled-back-to builds stay and keep answering, and the vendor set the apps share stays, a removal leaving it for the next deploy",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_STORE_GRACE_MS: "0" },
    targets: {
      "self-host": fromSourceOnly(
        "The scenario reads the app host's store on the server's disk, which a packaged image keeps inside its container.",
      ),
      local: na("Local uses the same file stores and sweep; self-host proves them."),
      cloud: na("Cloud's half, the R2 build store's sweep, is not yet run on Cloud."),
    },
  },
  selfHostAppsHostCatalogInstall: {
    fixtures: "actors",
    file: "self-host-apps-catalog-install.spec.ts",
    newFormat: true,
    catalog: "new-format",
    title:
      "on self-host installing a new-format catalog entry deploys it through the app host as a copy naming the catalog package, with fresh history and an empty database its own tools write to",
    targets: {
      "self-host": scheduled,
      local: na("localAppsHostCatalogInstall covers local's catalog install."),
      cloud: na(
        "Cloud's catalog is the platform's; the install path is the shared copy wrapper self-host proves.",
      ),
    },
  },
  localAppsHostCatalogInstall: {
    file: "local-apps-host-catalog-install.spec.ts",
    newFormat: true,
    catalog: "new-format",
    title:
      "on local installing a new-format catalog entry deploys it through the app host as a copy naming the catalog package, with fresh history and an empty database its own tools write to",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsHostCatalogInstall covers the hosted install."),
      cloud: na(
        "Cloud's catalog is the platform's; the install path is the shared copy wrapper local proves.",
      ),
    },
  },
  catalogAgentSearch: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "catalog-agent-search.spec.ts",
    title:
      "Agents search the official app catalog, and an install by URL or unlisted id is refused with the steps to take next",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "The catalog filters and install refusal are shared code, exercised through self-host.",
      ),
      local: na("Local's catalog routes do not take the hosted API's filters."),
    },
  },
  catalogCachedDocument: {
    fixtures: "actors",
    file: "catalog-agent-search.spec.ts",
    title:
      "An Executor app on apps beta.9 refuses catalog filters from its cached document until a pin-only redeploy",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "This scenario serves the published beta.9 archive on loopback; Cloud shares the framework and its cache.",
      ),
      local: na(
        "Local regenerates its own Executor app from the template at every start whose template changed.",
      ),
    },
  },
  cloudCatalogInstall: {
    fixtures: "actors",
    file: "cloud-compiler.spec.ts",
    title: "Cloud catalog installs Axiom through the browser and reaches account setup",
    targets: {
      cloud: officialFeedCloud,
      "self-host": na("This scenario measures the Cloud catalog installation path."),
      local: na("This scenario measures the Cloud catalog installation path."),
    },
  },
  cloudCompilerDependencies: {
    fixtures: "actors",
    file: "cloud-compiler.spec.ts",
    title: "Cloud compiler installs imported packages and preserves source manifests",
    targets: {
      cloud: scheduled,
      "self-host": na("This scenario exercises the Cloud compiler dependency resolver."),
      local: na("This scenario exercises the Cloud compiler dependency resolver."),
    },
  },
  cloudCompilerConcurrency: {
    fixtures: "actors",
    file: "cloud-compiler.spec.ts",
    title: "Concurrent Cloud deploys that install npm packages all compile",
    targets: {
      cloud: { status: "scheduled", runtime: "attached" },
      "self-host": na("This scenario requires Cloudflare's compiler Worker memory limit."),
      local: na("This scenario requires Cloudflare's compiler Worker memory limit."),
    },
  },
  cloudCompilerDeadline: {
    fixtures: "actors",
    file: "cloud-compiler.spec.ts",
    title: "Cloud deploys fail promptly when the compiler does not answer",
    targets: {
      cloud: managedCloud,
      "self-host": na("This scenario exercises the Cloud compiler Worker binding."),
      local: na("This scenario exercises the Cloud compiler Worker binding."),
    },
  },
  cloudCompilerMemory: {
    fixtures: "actors",
    file: "cloud-compiler.spec.ts",
    title: "Cloud compiler memory failures preserve the active version",
    targets: {
      cloud: { status: "scheduled", runtime: "attached" },
      "self-host": na("This scenario requires Cloudflare's compiler Worker memory limit."),
      local: na("This scenario requires Cloudflare's compiler Worker memory limit."),
    },
  },
  cloudCompilerUiFiles: {
    fixtures: "actors",
    file: "cloud-compiler.spec.ts",
    title: "Cloud builds keep large UI files out of the server bundle",
    targets: {
      cloud: { status: "scheduled", runtime: "attached" },
      "self-host": na("This scenario requires Cloudflare's compiler Worker memory limit."),
      local: na("This scenario requires Cloudflare's compiler Worker memory limit."),
    },
  },
  requestTiming: {
    fixtures: "actors",
    file: "request-timing.spec.ts",
    title: "Cloud request timings correlate browser resources with the server trace",
    targets: {
      cloud: scheduled,
      "self-host": na("Cloudflare lifecycle spans belong to the cloud host."),
      local: na("Cloudflare lifecycle spans belong to the cloud host."),
    },
  },
  oauthCompatibility: {
    fixtures: "actors",
    file: "oauth-compatibility.spec.ts",
    title:
      "OAuth accepts compatible registration and token variants, sends no nonce, ignores ID tokens, and classifies registration failures",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer with controlled wire responses."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthPlanetscale: {
    fixtures: "actors",
    file: "oauth-planetscale.spec.ts",
    title: "A registered PlanetScale client completes sign-in and reaches PlanetScale's MCP server",
    targets: {
      "self-host": na(
        "PlanetScale accepts only HTTPS or bare loopback redirects; self-host tests a named loopback callback.",
      ),
      cloud: httpsCallbackCloud,
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthSavedClientRejection: {
    fixtures: "actors",
    file: "oauth-saved-client-rejection.spec.ts",
    title:
      "A rejected client Executor registered is discarded only in the version the sign-in used, and administrator-registered clients are kept",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer with controlled wire responses."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthErrorResponses: {
    fixtures: "actors",
    file: "oauth-error-responses.spec.ts",
    title:
      "OAuth classifies token and callback error responses, ignores ID tokens it cannot validate on sign-in, and renews when a refreshed ID token names another subject",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer with controlled wire responses."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthDeclaredTokenResponses: {
    fixtures: "actors",
    file: "oauth-provider-token-responses.spec.ts",
    title:
      "Declared OAuth endpoints accept real services' token responses, including Slack, Shopify and Mailchimp shapes and null members, on sign-in and renewal, and reject DPoP",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer with controlled wire responses."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthNestedTokenResponse: {
    fixtures: "actors",
    file: "oauth-provider-token-responses.spec.ts",
    title:
      "A declared nested OAuth token response reads Slack's user-only authed_user grant on sign-in and renewal",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer with controlled wire responses."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthJsonTokenRequests: {
    fixtures: "actors",
    file: "oauth-provider-token-responses.spec.ts",
    title:
      "A declared JSON token request format signs in and renews against a service that reads only JSON token requests",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer with controlled wire responses."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthEmptyTokenScope: {
    fixtures: "actors",
    file: "oauth-provider-token-responses.spec.ts",
    title:
      "An empty OAuth token scope reaches app code on sign-in and replaces the granted scope on renewal",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer with controlled wire responses."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  appWorkerCredentialRotation: {
    fixtures: "actors",
    file: "app-worker-reuse.spec.ts",
    title:
      "app Workers stay loaded across credential rotation without sharing one account's state with another",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("Local key replacement is covered by the local app Worker reuse scenario."),
    },
  },
  appWorkerWorkflowRuns: {
    fixtures: "actors",
    file: "app-worker-reuse.spec.ts",
    title: "workflow runs reuse the app Worker and deliver their own run context",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("Local workflow runs are covered by the local app Worker reuse scenario."),
    },
  },
  credentialHostsRefused: {
    fixtures: "actors",
    file: "credential-hosts.spec.ts",
    title:
      "secret fields reach app code as handles that neither undeclared hosts nor other apps can use",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local runs apps through the same workerd runner and outbound as self-host."),
    },
  },
  appFetchPrivateRefused: {
    fixtures: "actors",
    file: "app-fetch-errors.spec.ts",
    title:
      "an app's fetch to a private address fails as Executor's refusal and never reaches the address",
    serverEnvironment: { EXECUTOR_APPS_ALLOW_PRIVATE_FETCH: "false" },
    targets: {
      "self-host": scheduled,
      cloud: { status: "scheduled", runtime: "attached" },
      local: na("Local lets app code reach private addresses by design."),
    },
  },
  appEgressFailures: {
    fixtures: "actors",
    file: "app-egress-failures.spec.ts",
    title:
      "an app request Executor's network failed to send fails every fetch the app can reach, and only Executor's own failures are reported",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na(
        "Hosted app routes; local runs apps with the same runner and has no outbound network in front of it.",
      ),
    },
  },
  appFetchBrotliUndecoded: {
    fixtures: "actors",
    file: "app-fetch-brotli.spec.ts",
    title:
      "an app's fetch receives a Brotli-encoded response as the bytes the service sent, never decoded by the runtime",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na(
        "Hosted app routes; local runs apps with the same runner and the same compatibility flags.",
      ),
    },
  },
  appFetchUnsupportedOption: {
    fixtures: "actors",
    file: "app-fetch-errors.spec.ts",
    title: "ctx.fetch names a RequestInit option the app runtime does not implement",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na(
        "Hosted app routes; local runs the same framework fetch in the same workerd runner.",
      ),
    },
  },
  credentialHostsRefusedData: {
    fixtures: "actors",
    file: "credential-hosts.spec.ts",
    title: "a data facet's secret fields are handles that undeclared hosts cannot use",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local runs apps through the same workerd runner and outbound as self-host."),
    },
  },
  credentialHostsForm: {
    fixtures: "actors",
    file: "credential-hosts.spec.ts",
    title: "the connect form says where credentials can go and shows plain fields",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("The hosted and local dashboards share the credential form."),
    },
  },
  credentialHostsGranted: {
    fixtures: "actors",
    file: "credential-hosts.spec.ts",
    title:
      "an account sends its secrets only to the hosts it was connected for, in every app that links it",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a loopback service; Cloud app Workers reach only public addresses."),
      local: na("Local runs apps through the same workerd runner and outbound as self-host."),
    },
  },
  credentialHostsProduct: {
    fixtures: "actors",
    file: "credential-hosts.spec.ts",
    title: "a sealed API key reaches the product's own API through the app's outbound network",
    targets: {
      "self-host": scheduled,
      cloud: { status: "scheduled", runtime: "attached" },
      local: na("Local runs apps through the same workerd runner and outbound as self-host."),
    },
  },
  credentialHostsSubstituted: {
    fixtures: "actors",
    file: "credential-hosts.spec.ts",
    title:
      "the outbound network substitutes secret fields for declared hosts and hides echoed values",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a loopback service; Cloud app Workers reach only public addresses."),
      local: na("Local runs apps through the same workerd runner and outbound as self-host."),
    },
  },
  credentialHostsUnderscore: {
    fixtures: "actors",
    file: "credential-hosts.spec.ts",
    title:
      "a provider may declare a host with an underscore, as Docker names containers, and its credentials reach it",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a loopback service; Cloud app Workers reach only public addresses."),
      local: na("Local runs apps through the same workerd runner and outbound as self-host."),
    },
  },
  credentialHostsRestart: {
    fixtures: "actors",
    file: "credential-hosts.spec.ts",
    title:
      "a credential handle app code keeps still opens after a restart with the same encryption key",
    targets: {
      "self-host": scheduled,
      cloud: na("Restarts a runner-owned product; Cloud keeps its handle secret across deploys."),
      local: na("Local derives the handle key the same way through the same workerd runner."),
    },
  },
  credentialPlacementMatched: {
    fixtures: "actors",
    file: "credential-placement.spec.ts",
    title: "placed credentials are substituted only where a request matches their template exactly",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a loopback service; Cloud app Workers reach only public addresses."),
      local: na("Local runs apps through the same workerd runner and outbound as self-host."),
    },
  },
  credentialPlacementDeclared: {
    fixtures: "actors",
    file: "credential-placement.spec.ts",
    title: "a provider's credential placements are checked when it is declared",
    targets: {
      "self-host": scheduled,
      cloud: na("Declarations are evaluated by the same framework on every host."),
      local: na("Declarations are evaluated by the same framework on every host."),
    },
  },
  credentialOutboundOwn: {
    fixtures: "actors",
    file: "credential-placement.spec.ts",
    title:
      "the outbound never sends a credential with TRACE, and its own errors never quote a substituted value",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a loopback service; Cloud app Workers reach only public addresses."),
      local: na("Local runs apps through the same workerd runner and outbound as self-host."),
    },
  },
  credentialManagedOffered: {
    fixtures: "actors",
    file: "credential-placement.spec.ts",
    title:
      "the operator's OAuth client is offered only to providers on its server whose scopes it allows",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Restarts a runner-owned product with the operator's client; managed Cloud has no per-case operator settings.",
      ),
      local: na("Local products have no operator OAuth clients."),
    },
  },
  credentialManagedUnlisted: {
    fixtures: "actors",
    file: "credential-placement.spec.ts",
    title:
      "an unlisted operator client shaped like Executor for Slack renews and reconnects its accounts with its own resource and Slack's nested grant, but signs in no new ones",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Restarts a runner-owned product with the operator's client; managed Cloud has no per-case operator settings.",
      ),
      local: na("Local products have no operator OAuth clients."),
    },
  },
  credentialManagedGoogle: {
    fixtures: "actors",
    file: "credential-placement.spec.ts",
    title:
      "Executor for Google is offered to providers on Google's endpoints whose scopes it allows, once its credentials are set, and a self-host operator's own Google client still signs in gmail.modify",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Restarts a runner-owned product with the client's credentials; Cloud composes the same reviewed definitions.",
      ),
      local: na("Local products have no operator OAuth clients."),
    },
  },
  credentialManagedPlaced: {
    fixtures: "actors",
    file: "credential-placement.spec.ts",
    title:
      "a token from the operator's OAuth client goes only in the operator's header, to its hosts, and nowhere else in a request",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Restarts a runner-owned product with the operator's client; managed Cloud has no per-case operator settings.",
      ),
      local: na("Local products have no operator OAuth clients."),
    },
  },
  credentialManagedKept: {
    fixtures: "actors",
    file: "credential-placement.spec.ts",
    title:
      "app updates, a provider's own placements and older builds cannot widen where a token from the operator's OAuth client goes",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Restarts a runner-owned product with the operator's client; managed Cloud has no per-case operator settings.",
      ),
      local: na("Local products have no operator OAuth clients."),
    },
  },
  credentialManagedEndpoints: {
    fixtures: "actors",
    file: "credential-placement.spec.ts",
    title:
      "the operator's OAuth client signs in, renews and revokes only at the operator's endpoints",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Restarts a runner-owned product with the operator's client; managed Cloud has no per-case operator settings.",
      ),
      local: na("Local products have no operator OAuth clients."),
    },
  },
  credentialManagedTelemetry: {
    fixtures: "actors",
    file: "credential-placement.spec.ts",
    title:
      "the operator's OAuth client's exchange, renewal and revocation spans name the client and its endpoint's host, and record no secret",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Restarts a runner-owned product with the operator's client; managed Cloud has no per-case operator settings.",
      ),
      local: na("Local products have no operator OAuth clients."),
    },
  },
  credentialManagedServiceWords: {
    fixtures: "actors",
    file: "credential-placement.spec.ts",
    title:
      "a sign-in with the operator's OAuth client keeps none of the service's own words, so no part or encoding of its secret, or a token the service minted, reaches the failure",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Restarts a runner-owned product with the operator's client; managed Cloud has no per-case operator settings.",
      ),
      local: na("Local products have no operator OAuth clients."),
    },
  },
  credentialManagedHostPatterns: {
    fixtures: "actors",
    file: "credential-placement.spec.ts",
    title: "the operator's wildcard hosts admit exactly the provider hosts they match",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Restarts a runner-owned product with the operator's client; managed Cloud has no per-case operator settings.",
      ),
      local: na("Local products have no operator OAuth clients."),
    },
  },
  credentialManagedReconnect: {
    fixtures: "actors",
    file: "credential-placement.spec.ts",
    title:
      "a reconnect to the operator's client during a renewal is read as managed by calls, checks and retries already running",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Restarts a runner-owned product with the operator's client; managed Cloud has no per-case operator settings.",
      ),
      local: na("Local products have no operator OAuth clients."),
    },
  },
  credentialManagedHeld: {
    fixtures: "actors",
    file: "credential-placement.spec.ts",
    title:
      "the operator's OAuth client keeps renewing grants that hold a scope it may no longer ask for, refuses sign-ins and reconnects that ask for it before the service, and a reconnect on the user's own client keeps that client",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Restarts a runner-owned product with the operator's client; managed Cloud has no per-case operator settings.",
      ),
      local: na("Local products have no operator OAuth clients."),
    },
  },
  credentialManagedScopes: {
    fixtures: "actors",
    file: "credential-placement.spec.ts",
    title:
      "the operator's OAuth client keeps no grant holding a scope outside its allowed scopes, read with the server's granted-scope separator",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Restarts a runner-owned product with the operator's client; managed Cloud has no per-case operator settings.",
      ),
      local: na("Local products have no operator OAuth clients."),
    },
  },
  credentialManagedSettingsInvalid: {
    fixtures: "actors",
    file: "credential-placement.spec.ts",
    title:
      "an operator OAuth client with only one of its credentials stops the product, naming the missing setting and never a value",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud reads the same settings with the same code; a deploy fails on them before any request.",
      ),
      local: na("Local products have no operator OAuth clients."),
    },
  },
  credentialManagedGoogleCloud: {
    fixtures: "actors",
    file: "credential-placement.spec.ts",
    title:
      "Cloud's own Executor for Google registration refuses before Google a sign-in asking for a scope Google has not approved for it, such as gmail.modify, leading with the user's own client, and still signs in approved scopes",
    targets: {
      "self-host": na(
        "Self-host's operator registers its own Google client, which keeps gmail.modify; the self-host Google scenario covers that.",
      ),
      cloud: managedCloud,
      local: na("Local products have no operator OAuth clients."),
    },
  },
  credentialManagedCloud: {
    fixtures: "actors",
    file: "credential-placement.spec.ts",
    title:
      "Cloud's operator OAuth client signs in, and its outbound sends the token only in the operator's header",
    targets: {
      "self-host": na(
        "Self-host scenarios above restart the product with the operator's client; this one proves Cloud's own configuration path.",
      ),
      cloud: managedCloud,
      local: na("Local products have no operator OAuth clients."),
    },
  },
  appWorkerSharedContexts: {
    fixtures: "actors",
    file: "app-worker-reuse.spec.ts",
    title:
      "tool calls and workflow runs share one account's app Worker, its outbound fetch and no other account's state",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Uses a loopback resource; Cloud app Workers fetch through one fixed service binding.",
      ),
      local: na("Local calls and runs are covered by the local app Worker reuse scenario."),
    },
  },
  localAppWorkerReuse: {
    file: "local-app-worker-reuse.spec.ts",
    title:
      "local key replacement, tool calls and workflow runs reuse one account's app Worker and its outbound fetch",
    targets: {
      local: scheduled,
      "self-host": na("Hosted Worker reuse is covered through organization routes."),
      cloud: na("Hosted Worker reuse is covered through organization routes."),
    },
  },
  appWorkerColdStartFailure: {
    fixtures: "actors",
    file: "app-worker-reuse.spec.ts",
    title:
      "an app Worker whose cold start failed loads on the next call once its build is readable",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud builds are read from R2 through the Cache API, which a scenario cannot make unreadable; the shared runner's recovery is covered on self-host.",
      ),
      local: na(
        "Self-host covers the shared runner's cold start recovery; the local reuse scenario covers local's app Workers.",
      ),
    },
  },
  appBuildLoads: {
    fixtures: "actors",
    file: "app-worker-reuse.spec.ts",
    title:
      "warm app calls load no build, and accounts sharing or neighbouring a Worker keep their own credentials",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na(
        "Self-host covers the shared build loader; the local reuse scenario covers local's app Workers.",
      ),
    },
  },
  appWorkerAttribution: {
    fixtures: "actors",
    file: "app-worker-reuse.spec.ts",
    title: "Cloud app calls attribute their loaded Worker to the calling organization and user",
    targets: {
      "self-host": na("Only Cloud's Worker Loader bills each loaded Worker."),
      cloud: managedCloud,
      local: na("Only Cloud's Worker Loader bills each loaded Worker."),
    },
  },
  appWorkerOAuthRefresh: {
    fixtures: "actors",
    file: "app-worker-reuse.spec.ts",
    title: "OAuth token renewal reuses the app Worker and delivers each renewed token",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  appWorkerReleaseHeld: {
    fixtures: "actors",
    file: "app-worker-budget.spec.ts",
    title: "an app Worker whose release outlives its limit stays loaded until the release settles",
    serverEnvironment: { EXECUTOR_APP_WORKERS: "1" },
    targets: {
      "self-host": scheduled,
      cloud: na("Cloudflare unloads Cloud's app Workers itself."),
      local: na(
        "Self-host covers the shared runner's Worker residency; the local budget scenario covers local's limit.",
      ),
    },
  },
  appDataFacetUnloaded: {
    fixtures: "actors",
    file: "app-worker-budget.spec.ts",
    title:
      "a data facet replaced for other accounts is unloaded, with its supervisor loaded and after it was evicted",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloudflare unloads Cloud's facet Workers itself."),
      local: na(
        "Self-host covers the shared runner's facet unloading; the local budget scenario covers local's limit.",
      ),
    },
  },
  appWorkerGarbageCollected: {
    fixtures: "actors",
    file: "app-worker-budget.spec.ts",
    title:
      "app Workers and data facets collect a call's garbage after it, though their heaps stay small",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloudflare collects Cloud's isolates itself."),
      local: na(
        "Self-host covers the shared runner's bridges; local starts its workerd with the same flags.",
      ),
    },
  },
  appDataFacetBudget: {
    fixtures: "actors",
    file: "app-worker-budget.spec.ts",
    title: "data facets count against the configured app Worker limit as apps with databases grow",
    serverEnvironment: { EXECUTOR_APP_WORKERS: String(appWorkerBudgetLimit) },
    targets: {
      "self-host": scheduled,
      cloud: na("Cloudflare unloads Cloud's facet Workers itself."),
      local: na(
        "Self-host covers the shared runner's Worker residency; the local budget scenario covers local's limit.",
      ),
    },
  },
  oauthRefreshResilience: {
    fixtures: "actors",
    file: "oauth-refresh-resilience.spec.ts",
    title:
      "OAuth renewal keeps the grant through outages and unreadable responses, reconnects only when refused, and traces the cause",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer with controlled token endpoint failures."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthRenewalEndedGrantCodes: {
    fixtures: "actors",
    file: "oauth-refresh-resilience.spec.ts",
    title:
      "OAuth renewal refused with a service's own code for a dead refresh token, at any HTTP status, asks to reconnect, stops renewing, and traces the code",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer with controlled token endpoint failures."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthRenewalAheadOfExpiry: {
    fixtures: "actors",
    file: "oauth-refresh-resilience.spec.ts",
    title:
      "OAuth renewal ahead of expiry that fails transiently uses the still-valid token and traces the failure, renews after recovery, and fails once the token has expired",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer with controlled token endpoint failures."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  accountCacheScope: {
    fixtures: "actors",
    file: "account-cache-scope.spec.ts",
    title:
      "Account cache scopes stay the same across sealed calls, ignore credential size and never share",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local runs apps through the same workerd runner and cache as self-host."),
    },
  },
  oauthCacheScope: {
    fixtures: "actors",
    file: "oauth-cache-scope.spec.ts",
    title: "Account cache scopes survive OAuth renewal and start empty after a reconnect",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer that renews tokens on every use."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthRenewalOnRefusal: {
    fixtures: "actors",
    file: "oauth-refresh-resilience.spec.ts",
    title:
      "OAuth renews a grant without a stated lifetime when the service refuses its token, repeats only queries, and reconnects when renewal is refused",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer and resource with controlled token expiry."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthUnconfirmedReadRenewal: {
    fixtures: "actors",
    file: "oauth-refresh-resilience.spec.ts",
    title:
      "A refused query no kept listing confirms, unlisted or built on apps beta.95, renews the grant without repeating the call, and the next call uses the renewed token",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer and resource with controlled token expiry."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthRenewalFailedAfterWrite: {
    fixtures: "actors",
    file: "oauth-refresh-resilience.spec.ts",
    title:
      "A write whose token the service refuses and whose renewal then fails reports an unknown outcome, while a read keeps the renewal's retry advice",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer, resource and recording service."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthUnnamedKindRenewal: {
    fixtures: "actors",
    file: "oauth-refresh-resilience.spec.ts",
    title:
      "A call without a kind whose app code wrote and then had its token refused is not evaluated again, whether renewal fails or succeeds, in the Worker and the data facet, while a query still renews and repeats",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer, resource and recording service."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthListingRenewalOnRefusal: {
    fixtures: "actors",
    file: "oauth-refresh-resilience.spec.ts",
    title:
      "OAuth tool listing renews a grant the service refuses while the catalog is evaluated, keeps only the renewed listing, and reconnects when renewal is refused",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer and resource with controlled token expiry."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthScheduledRenewal: {
    fixtures: "actors",
    file: "oauth-scheduled-renewal.spec.ts",
    title:
      "Scheduled and approved calls renew a grant without a stated lifetime when the service refuses its token",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer and resource with controlled token expiry."),
      local: na("Exercises the shared scheduler and OAuth lifecycle through hosted APIs."),
    },
  },
  oauthReconnectSchedules: {
    fixtures: "actors",
    file: "oauth-reconnect-schedules.spec.ts",
    title:
      "A schedule whose account is unlinked or must reconnect skips its occurrences without running, shows why, and resumes once resolved",
    targets: {
      "self-host": scheduled,
      cloud: na("Advances the wall clock of a runner-owned product process."),
      local: na("Exercises the shared scheduler and OAuth lifecycle through hosted APIs."),
    },
  },
  oauthRenewalKilledBeforeProvider: {
    fixtures: "actors",
    file: "oauth-renewal-interruption.spec.ts",
    title:
      "OAuth renewal recovers within an execute deadline after the process dies before the service processes it",
    targets: {
      "self-host": scheduled,
      cloud: na("Kills and restarts a runner-owned product process."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthRenewalKilledAfterRotation: {
    fixtures: "actors",
    file: "oauth-renewal-interruption.spec.ts",
    title:
      "OAuth renewal reports an interruption after the process dies holding a rotated token it never saved",
    targets: {
      "self-host": scheduled,
      cloud: na("Kills and restarts a runner-owned product process."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthRenewalKilledInReuseWindow: {
    fixtures: "actors",
    file: "oauth-renewal-interruption.spec.ts",
    title:
      "OAuth renewal recovers after the process dies holding a rotated token while the service still accepts the replaced one",
    targets: {
      "self-host": scheduled,
      cloud: na("Kills and restarts a runner-owned product process."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthRenewalKilledAfterSave: {
    fixtures: "actors",
    file: "oauth-renewal-interruption.spec.ts",
    title: "OAuth renewal keeps a saved rotated token after the process dies",
    targets: {
      "self-host": scheduled,
      cloud: na("Kills and restarts a runner-owned product process."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthRenewalSlowLiveHolder: {
    fixtures: "actors",
    file: "oauth-renewal-interruption.spec.ts",
    title: "OAuth renewal keeps its claim through a slow token response while other calls wait",
    targets: {
      "self-host": scheduled,
      cloud: na("Holds a runner-owned token endpoint response for longer than a lease."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthRenewalAppAccessEnds: {
    fixtures: "actors",
    file: "oauth-renewal-interruption.spec.ts",
    title:
      "a call refuses to run the app once its caller loses app access during a slow OAuth renewal",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer whose token response the scenario holds."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthRenewalCallerDisconnects: {
    fixtures: "actors",
    file: "oauth-renewal-interruption.spec.ts",
    title: "OAuth renewal saves a rotated token after its caller disconnects",
    targets: {
      "self-host": scheduled,
      cloud: na("Holds a runner-owned token endpoint response while its caller disconnects."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthRenewalDiesDuringRecovery: {
    fixtures: "actors",
    file: "oauth-renewal-interruption.spec.ts",
    title: "OAuth renewal converges after the process dies again during its recovery",
    targets: {
      "self-host": scheduled,
      cloud: na("Kills and restarts a runner-owned product process."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthRenewalRecoveredNewestToken: {
    fixtures: "actors",
    file: "oauth-renewal-interruption.spec.ts",
    title: "OAuth renewal recovered after a crash and an outage keeps the newest refresh token",
    targets: {
      "self-host": scheduled,
      cloud: na("Kills and restarts a runner-owned product process."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthBackgroundRenewalAfterBatch: {
    fixtures: "actors",
    file: "oauth-background-renewal.spec.ts",
    title:
      "A skill catalog refreshed in the background after a dashboard batch read saves the OAuth token its renewal rotated",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  appBuildFailureDetails: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "app-failure-details.spec.ts",
    title: "Failed deploys report their build stage, source location and underlying error",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted deploy routes and management app; local shares the workerd build path."),
    },
  },
  appSourceImports: {
    fixtures: "actors",
    file: "app-source-imports.spec.ts",
    title: "Deploys load NodeNext .js imports from TypeScript sources and npm package subpaths",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted deploy routes; local shares the workerd build path."),
    },
  },
  localAppsSource: {
    file: "local-apps-source.spec.ts",
    newFormat: true,
    title:
      "an app that imports apps/source reads this version's own text files by a path chosen at run time and lists a folder, never a secret-named file or the skills folder, and reads the new version's text after a redeploy; an app that does not import it carries none of its text files in its loaded code",
    targets: {
      local: scheduled,
      "self-host": na(
        "The bundling is the app host's build, the same on every host; local reads the stored builds to prove what each carries.",
      ),
      cloud: na(
        "The bundling is the app host's build, the same on every host; local reads the stored builds to prove what each carries.",
      ),
    },
  },
  selfHostAppsSource: {
    fixtures: "actors",
    file: "self-host-apps-source.spec.ts",
    newFormat: true,
    title:
      "on self-host, an app that imports apps/source reads this version's own text files by a path chosen at run time and lists a folder, never a secret-named file or the skills folder, and reads the new version's text after a redeploy",
    targets: {
      "self-host": scheduled,
      local: na("Local has its own scenario: localAppsSource."),
      cloud: na("Cloud waits for an apps release with apps/source (next.2)."),
    },
  },
  localAppsFileLimit: {
    file: "local-apps-file-limit.spec.ts",
    newFormat: true,
    title:
      "a new-format app's own JavaScript or TypeScript file over 2,000,000 bytes that the build compiles, whether the server or only the page imports it, is refused at deploy with today's VersionBuildFailed answer, before esbuild compiles it and with no app left; a file of exactly 2,000,000 bytes, and one over the limit that nothing imports, deploy, as today, on local",
    targets: {
      local: scheduled,
      "self-host": na("Self-host has its own scenario: selfHostAppsFileLimit."),
      cloud: na(
        "The refusal is the control plane's, the same code on every host; local and self-host cover it.",
      ),
    },
  },
  selfHostAppsFileLimit: {
    fixtures: "actors",
    file: "self-host-apps-file-limit.spec.ts",
    newFormat: true,
    title:
      "a new-format app's own JavaScript or TypeScript file over 2,000,000 bytes that the build compiles, whether the server or only the page imports it, is refused at deploy with today's VersionBuildFailed answer, before esbuild compiles it and with no app left; a file of exactly 2,000,000 bytes, and one over the limit that nothing imports, deploy, as today, on self-host",
    targets: {
      "self-host": scheduled,
      local: na("Local has its own scenario: localAppsFileLimit."),
      cloud: na(
        "The refusal is the control plane's, the same code on every host; local and self-host cover it.",
      ),
    },
  },
  compiledFileLimit: {
    fixtures: "actors",
    file: "compiled-file-limit.spec.ts",
    title:
      "Builds refuse an app's own JavaScript or TypeScript file over 2 MB and create no app; a file just under it, a larger JSON import and a package with a larger file build",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud's compiler Worker runs the same compileWorkerApp, and Cloudflare's CPU limit already bounds its compile; self-host covers the shared build.",
      ),
      local: na("Hosted deploy routes; localCompiledFileLimit covers local through the CLI."),
    },
  },
  localCompiledFileLimitImports: {
    file: "local-compiled-file-limit.spec.ts",
    title: "local refuses a file over the compile limit before resolving any import in it",
    targets: {
      local: scheduled,
      "self-host": na(
        "Needs a product started against a registry that holds requests; the shared build is the same.",
      ),
      cloud: na(
        "Needs a product started against a registry that holds requests; the shared build is the same.",
      ),
    },
  },
  compiledFileLimitResponsive: {
    fixtures: "actors",
    file: "compiled-file-limit.spec.ts",
    title:
      "Apps keep answering while a build refuses a 15 MB file: no longer than they wait for one file just under the limit to compile",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud's compiler Worker runs the same compileWorkerApp in its own isolate, so it never holds an app's thread.",
      ),
      local: na(
        "Self-host covers the shared build; local runs it in the same kind of app runtime.",
      ),
    },
  },
  localCompiledFileLimit: {
    file: "local-compiled-file-limit.spec.ts",
    title:
      "apps CLI deploy reports a file over the compile limit with its path, size and the limit",
    targets: {
      local: scheduled,
      "self-host": na("The CLI's hosted path needs a browser OAuth login; local uses an API key."),
      cloud: na("The CLI's hosted path needs a browser OAuth login; local uses an API key."),
    },
  },
  appOperationFailureDetails: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "app-failure-details.spec.ts",
    title: "Failed app operations return the app's own error message to HTTP and MCP callers",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted app routes; the framework failure path is shared with local."),
    },
  },
  importDiagnostics: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "import-diagnostics.spec.ts",
    title: "Agents learn safely when an MCP server needs them to write the app",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a loopback MCP server to exercise the shared importer."),
      local: na("The shared importer is exercised through the hosted import route."),
    },
  },
  oauthRevocation: {
    fixtures: "actors",
    file: "oauth-revocation.spec.ts",
    title:
      "OAuth account deletion revokes the refresh token, succeeds when revocation fails, and the delete dialog says beforehand whether it will",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer that records revocation requests."),
      local: na("Exercises the shared SDK account deletion through hosted APIs."),
    },
  },
  setupDiagnostics: {
    fixtures: "actors",
    file: "setup-diagnostics.spec.ts",
    title: "Setup failures deliver safe catalog and OAuth diagnostics",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer to provoke safe diagnostic failures."),
      local: na("Exercises shared catalog and OAuth instrumentation through hosted APIs."),
    },
  },
  oauthFailureDiagnostics: {
    fixtures: "actors",
    file: "oauth-diagnostics.spec.ts",
    title:
      "OAuth failures deliver safe provider, challenge and callback diagnostics, and a successful discovery fallback records no error",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer to provoke OAuth failures."),
      local: na("Exercises shared OAuth instrumentation through hosted APIs."),
    },
  },
  mcpAuthDiscovery: {
    fixtures: "actors",
    file: "mcp-auth-discovery.spec.ts",
    title:
      "MCP quick add confirms public or OAuth servers, checks OAuth accounts against the server and sends others to agent setup",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback MCP issuer."),
      local: na("Exercises the shared import and OAuth implementation through hosted APIs."),
    },
  },
  mcpAuthDetectionPublic: {
    fixtures: "actors",
    file: "mcp-auth-detection.spec.ts",
    title: "MCP quick add imports public servers and keeps the OAuth a public server also offers",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud egress refuses loopback MCP hosts, so no Cloud scenario imports one."),
      local: na("Exercises the shared importer through the hosted import route."),
    },
  },
  mcpAuthDetectionOAuth: {
    fixtures: "actors",
    file: "mcp-auth-detection.spec.ts",
    title: "MCP quick add imports OAuth servers and connects each with the client it needs",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud egress refuses loopback MCP hosts, so no Cloud scenario imports one."),
      local: na("Exercises the shared importer and OAuth setup through hosted APIs."),
    },
  },
  mcpAuthDetectionSetup: {
    fixtures: "actors",
    file: "mcp-auth-detection.spec.ts",
    title: "MCP quick add explains servers it cannot add with the signals that decided",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud egress refuses loopback MCP hosts, so no Cloud scenario imports one."),
      local: na("Exercises the shared importer and its error view through hosted pages."),
    },
  },
  mcpDetectionUserAgent: {
    fixtures: "actors",
    file: "mcp-detection-user-agent.spec.ts",
    title: "MCP quick add and OAuth discovery send a User-Agent to the server",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud egress refuses loopback MCP hosts, so no Cloud scenario imports one."),
      local: na("Exercises the shared importer and OAuth setup through hosted APIs."),
    },
  },
  appNameValidation: {
    fixtures: "actors",
    file: "app-name-validation.spec.ts",
    title: "App names with control or invisible-only characters are refused with a bad request",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud egress refuses loopback MCP hosts, so no Cloud scenario imports one."),
      local: na("Exercises the shared importer and app rename through hosted APIs."),
    },
  },
  importApprovals: {
    fixtures: "actors",
    file: "import-approvals.spec.ts",
    title: "Imported destructive tools wait for approval through rules in the app's source",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud egress refuses loopback MCP hosts, so no Cloud scenario imports one."),
      local: na("Exercises the hosted import, API key and MCP resume APIs."),
    },
  },
  mcpUrlDefaults: {
    fixtures: "actors",
    file: "mcp-url-defaults.spec.ts",
    title: "Custom MCP imports apply provider tool defaults",
    targets: {
      "self-host": scheduled,
      cloud: na("Import generation is shared; self-host covers it without contacting providers."),
      local: na("Exercises the shared import implementation through hosted APIs."),
    },
  },
  mcpDeferredSetup: {
    fixtures: "actors",
    file: "mcp-deferred-setup.spec.ts",
    title: "MCP outages block quick add with a retry and recover in account setup and tools",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses controlled loopback MCP and OAuth servers through shared product code."),
      local: na(
        "Shared import, connection, and error views are verified through the hosted product.",
      ),
    },
  },
  privateHttpsMcp: {
    fixtures: "actors",
    file: "mcp-auth-detection.spec.ts",
    title: "Private HTTPS MCP import and OAuth require an exact origin opt-in",
    targets: {
      "self-host": scheduled,
      local: na("Exercises self-host operator settings through hosted import and account APIs."),
      cloud: na("Cloud does not permit operator-configured private network origins."),
    },
  },
  oauthUrlPolicy: {
    fixtures: "actors",
    file: "oauth-url-policy.spec.ts",
    title: "OAuth setup honors host URL policy and named loopback callbacks",
    targets: {
      "self-host": scheduled,
      local: na(
        "This journey uses hosted account routes and managed self-host URL policy configuration.",
      ),
      cloud: na("This journey requires explicit managed self-host HTTP origin exceptions."),
    },
  },
  oauthProvisioning: {
    file: "oauth-provisioning.spec.ts",
    title: "OAuth resources are provisioned before client registration",
    targets: { local: scheduled, "self-host": scheduled, cloud: scheduled },
  },
  oauthRegistrationApplicationType: {
    file: "oauth-registration-application-type.spec.ts",
    title:
      "a registration without application_type is native for a loopback or private-use callback, held to the native rules, and web otherwise",
    targets: { local: scheduled, "self-host": scheduled, cloud: scheduled },
  },
  apiDocumentPatterns: {
    file: "api-document-patterns.spec.ts",
    title: "the published API document keeps the string patterns requests must match",
    targets: { local: scheduled, "self-host": scheduled, cloud: scheduled },
  },
  toolIndexRedeploy: {
    fixtures: "actors",
    file: "tool-index-redeploy.spec.ts",
    title: "a deploy changes an app's MCP tools without relinking its accounts",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted app account links and version API scenario"),
    },
  },
  appDeclarations: {
    fixtures: "actors",
    file: "app-declarations.spec.ts",
    title:
      "evaluated app declarations are reused only for identical inputs and never bypass access",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("Hosted members and app access use organization routes; see localAppDeclarations."),
    },
  },
  appDeclarationsOAuth: {
    fixtures: "actors",
    file: "app-declarations-oauth.spec.ts",
    title:
      "kept app declarations and tool listings are refused once an OAuth grant needs reconnecting",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback token service; the grant check is shared SDK code."),
      local: na("Exercises shared OAuth through the hosted API."),
    },
  },
  localAppDeclarations: {
    file: "local-app-declarations.spec.ts",
    title:
      "local app declarations follow credentials and versions and refresh in the background while stale",
    targets: {
      local: scheduled,
      "self-host": na("Hosted declaration reuse is covered by appDeclarations."),
      cloud: na("Hosted declaration reuse is covered by appDeclarations."),
    },
  },
  workspaceSource: {
    fixtures: "actors",
    file: "workspace-source.spec.ts",
    title: "Workspace reads return confirmed source and preserve concurrent writes",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("The shared source contract is exercised through hosted organization routes."),
    },
  },
  workspaceFirstReads: {
    fixtures: "actors",
    file: "workspace-source.spec.ts",
    title: "Concurrent first reads of new apps each return the one initialized source",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("The shared source contract is exercised through hosted organization routes."),
    },
  },
  appPublicFiles: {
    fixtures: "actors",
    file: "app-public-files.spec.ts",
    appOrigin: true,
    title:
      "The apps CLI deploys a directory of binary ui/public files larger than the code budget; they are served byte for byte with their types, ranges and blob ETags, and clone, apps source and copies return them",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("The shared source contract is exercised through hosted organization routes."),
    },
  },
  appPublicFilesRollback: {
    fixtures: "actors",
    file: "app-public-files.spec.ts",
    appOrigin: true,
    title:
      "Binary ui/public files saved through the API as base64 are served per version, an older version serves its own files, reads keep their blobs, and on Cloud a published commit installs with them",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("The shared source contract is exercised through hosted organization routes."),
    },
  },
  workspaceSourceWrites: {
    fixtures: "actors",
    file: "workspace-source-writes.spec.ts",
    title: "Workspace reads return source saved by Git pushes and commits",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("The shared source contract is exercised through hosted organization routes."),
    },
  },
  historicalSource: {
    fixtures: "actors",
    file: "historical-source.spec.ts",
    title: "Historical source deploys without downloading later revisions",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("The shared source contract is exercised through hosted organization routes."),
    },
  },
  appCopies: {
    fixtures: "actors",
    file: "app-copies.spec.ts",
    title: "App copies use running source and remain independent through edits and navigation",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("Hosted role checks use organization actors; local Git is covered separately."),
    },
  },
  lastOrganization: {
    file: "last-organization.spec.ts",
    title: "Last active organization survives entry and rename while stale destinations recover",
    targets: cloudOnboarding,
  },
  providerPhoto: {
    file: "provider-photo.spec.ts",
    title: "Linking Google adds its photo to the account menu and members list",
    targets: cloudOnboarding,
  },
  deploymentLinks: {
    fixtures: "actors",
    file: "deployment-links.spec.ts",
    title: "Cloud product links follow the deployment origin",
    targets: {
      cloud: scheduled,
      "self-host": na("Self-host uses public docs and does not serve the marketing site."),
      local: na("Local uses public docs and does not serve the marketing site."),
    },
  },
  desktopDownloads: {
    fixtures: "actors",
    file: "desktop-downloads.spec.ts",
    title:
      "Homepage desktop downloads link to the newest published v2 release and fall back to the releases page",
    targets: {
      cloud: scheduled,
      "self-host": na("Self-host does not serve the marketing site."),
      local: na("Local does not serve the marketing site."),
    },
  },
  teamCreateRoute: {
    fixtures: "actors",
    file: "team-create-route.spec.ts",
    title: "Team setup routing waits for membership and redirects existing members",
    targets: cloudOnboarding,
  },
  signInEntry: {
    fixtures: "actors",
    file: "sign-in-entry.spec.ts",
    title: "Sign-in completion selects destinations before loading a page",
    targets: cloudOnboarding,
  },
  rootEntryLoading: {
    fixtures: "actors",
    file: "root-entry-loading.spec.ts",
    title:
      "Signed-in root restores Apps at its canonical address without a browser organization lookup or reload",
    targets: cloudOnboarding,
  },
  localQueryState: {
    file: "local-query-state.spec.ts",
    title: "Local forms retain drafts through live read failures and reset for another resource",
    targets: {
      local: scheduled,
      "self-host": na("This journey checks local storage subscriptions and pairing."),
      cloud: na("This journey checks local storage subscriptions and pairing."),
    },
  },
  accountConnectionQuery: {
    fixtures: "actors",
    file: "account-connection-query.spec.ts",
    title: "Account connection stays in the app and loads its tools without a page refresh",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This journey checks hosted account connection and app query invalidation."),
    },
  },
  selfHostAccountLinkReturnOff: {
    fixtures: "actors",
    file: "account-link-return-off.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "on self-host with new-format apps off, a today's-format account connection opened with a return token in its link keeps no token and asks nothing of the app host, and saving lands on the app's accounts as before the build",
    targets: {
      "self-host": scheduled,
      local: na("Local's dashboard has no hosted connection link page."),
      cloud: na("Cloud's web build has its own scenarios."),
    },
  },
  pastedCredentialsNamedAfterSaving: {
    fixtures: "actors",
    file: "account-naming.spec.ts",
    title:
      "Pasted credentials are named in a dialog over the app after saving, default to the first free name, and keep the name when replaced",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local naming is covered by the local account naming scenarios."),
    },
  },
  selfHostAccountCheckOffUnchanged: {
    fixtures: "actors",
    file: "account-check-off-unchanged.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "on self-host with new-format apps off, a today's-format key submit and OAuth sign-in complete with today's account and today's connection state, and no app host is there to check either credential",
    targets: {
      "self-host": scheduled,
      local: na("Local's connection paths are the same SDK; self-host shows the hosted routes."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  accountCheckFailureDetail: {
    fixtures: "actors",
    file: "account-check-failures.spec.ts",
    title:
      "The credential form shows an app check's own failure message with the credential redacted",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("The hosted and local dashboards share the credential form and check contract."),
    },
  },
  connectFormLongLabel: {
    fixtures: "actors",
    file: "connect-form-layout.spec.ts",
    title:
      "The connect form keeps a paragraph-long sign-in method label, an unbroken field title and a long host list inside its dialog at desktop and phone widths, and its submit button says Validate and keeps its accessible name while the form announces the check once",
    targets: {
      "self-host": scheduled,
      cloud: na("Self-host renders the same hosted connect dialog and shared form."),
      local: na("The local dialog has its own scenario."),
    },
  },
  connectFormHostList: {
    fixtures: "actors",
    file: "connect-form-layout.spec.ts",
    title:
      "The connect form names one or two credential hosts, says how many hosts share each domain for a longer list while naming every host on another domain, every wildcard and every host with a port, lists every declared host in order behind a keyboard-operable Show all button, and stays inside its dialog at desktop and phone widths",
    targets: {
      "self-host": scheduled,
      cloud: na("Self-host renders the same hosted connect dialog and shared form."),
      local: na("The local dialog renders the same shared form; its layout has its own scenario."),
    },
  },
  localConnectFormLongLabel: {
    file: "connect-form-layout.spec.ts",
    title:
      "The local connect dialog keeps a paragraph-long sign-in method label and a long host list inside it at desktop and phone widths",
    targets: {
      local: scheduled,
      "self-host": na("The hosted connect dialog has its own scenario."),
      cloud: na(
        "Not run on Cloud: the hosted scenario connectFormLongLabel runs on self-host only.",
      ),
    },
  },
  accountSecretFieldsExact: {
    fixtures: "actors",
    file: "account-secret-fields.spec.ts",
    title:
      "A multi-line secret with plus signs, percent escapes and non-ASCII text pasted into the credential form reaches the app's check exactly as pasted, before and after saving, and the accessibility tree holds none of it",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("The hosted and local dashboards share the credential form and check contract."),
    },
  },
  accountSecretFieldsSummary: {
    fixtures: "actors",
    file: "account-secret-fields.spec.ts",
    title:
      "A paste or drop that spans lines replaces a credential field's value exactly and shows a summary that undo, label clicks and dragging leave unchanged, and Clear returns to the password input",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "The summary is in the shared browser form; the exact-paste scenario covers Cloud's transport.",
      ),
      local: na("The hosted and local dashboards share the credential form and check contract."),
    },
  },
  webhookProviderSigningSecretExact: {
    fixtures: "actors",
    file: "account-secret-fields.spec.ts",
    title:
      "A provider signing secret that spans lines, pasted into a webhook's setup, reaches the webhook's handler exactly as pasted",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local's webhook setup uses the same shared setup form."),
    },
  },
  accountDescriptions: {
    fixtures: "actors",
    file: "account-descriptions.spec.ts",
    title:
      "An account description is set when naming a new account, shown in the account list, edited and cleared",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na(
        "The local dashboard shares the naming and edit forms; its API and MCP have their own scenario.",
      ),
    },
  },
  localAccountOwners: {
    file: "local-account-owners.spec.ts",
    title:
      "local saves apps and connected accounts under owners it assigns, lists one owner's accounts and providers, refuses a listing without an owner, and manages the account in the dashboard",
    targets: {
      local: scheduled,
      "self-host": na("Local assigns owners; hosted derives them from the organization."),
      cloud: na("Local assigns owners; hosted derives them from the organization."),
    },
  },
  localReservedOwners: {
    file: "local-account-owners.spec.ts",
    title:
      "local serves no owner removal, so neither its user's owner nor its Executor app's can be deleted",
    targets: {
      local: scheduled,
      "self-host": na(
        "Local's owners are fixed; hosted removes an organization's owner in process.",
      ),
      cloud: na("Local's owners are fixed; hosted removes an organization's owner in process."),
    },
  },
  localOwnerMigration: {
    legacyStorage: true,
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report" },
    file: "local-owner-migration.spec.ts",
    title:
      "upgrading local moves apps, accounts and connections saved under other owners to local, where the dashboard lists them, their app opens and new connections stay local, and running the step again changes nothing",
    targets: {
      local: scheduled,
      "self-host": na("Only local assigned owners agents named; hosted owners are organizations."),
      cloud: na("Only local assigned owners agents named; hosted owners are organizations."),
    },
  },
  localOwnerMigrationCollision: {
    legacyStorage: true,
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report" },
    file: "local-owner-migration.spec.ts",
    title:
      "upgrading local moves nothing while another owner's app shares a local app's name, names both in the log and on the dashboard, and moves everything once one is renamed",
    targets: {
      local: scheduled,
      "self-host": na("Only local assigned owners agents named; hosted owners are organizations."),
      cloud: na("Only local assigned owners agents named; hosted owners are organizations."),
    },
  },
  localOwnerMigrationOAuth: {
    legacyStorage: true,
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report" },
    file: "local-owner-migration.spec.ts",
    title:
      "upgrading local moves an OAuth client, an account signed in with it, a pending sign-in and a pending approval saved under another owner, after which the sign-in completes, the approval runs, the account renews and local holds the client's credentials, and running the step again changes nothing",
    targets: {
      local: scheduled,
      "self-host": na("Only local assigned owners agents named; hosted owners are organizations."),
      cloud: na("Only local assigned owners agents named; hosted owners are organizations."),
    },
  },
  localOwnerMigrationBlocked: {
    legacyStorage: true,
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report" },
    file: "local-owner-migration.spec.ts",
    title:
      "upgrading local moves nothing while a record it has to read does not decrypt, names it in the log and on the dashboard, never completes the step, and moves everything once the record is removed",
    targets: {
      local: scheduled,
      "self-host": na("Only local assigned owners agents named; hosted owners are organizations."),
      cloud: na("Only local assigned owners agents named; hosted owners are organizations."),
    },
  },
  localOwnerMigrationMalformed: {
    legacyStorage: true,
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report" },
    file: "local-owner-migration.spec.ts",
    title:
      "upgrading local moves nothing while a registered client, a pending sign-in, a pending approval or a connection decrypts but would not be read back, names each with what to do in the log and on the dashboard, and changes no product row",
    targets: {
      local: scheduled,
      "self-host": na("Only local assigned owners agents named; hosted owners are organizations."),
      cloud: na("Only local assigned owners agents named; hosted owners are organizations."),
    },
  },
  localAccountDescriptions: {
    file: "local-account-descriptions.spec.ts",
    title:
      "An account description set through the account API is returned with the account, shown to agents once with the app's linked accounts, kept on rename and removed with null",
    targets: {
      local: scheduled,
      "self-host": na(
        "The local account API and MCP backend; hosted descriptions have their own scenario.",
      ),
      cloud: na(
        "The local account API and MCP backend; hosted descriptions have their own scenario.",
      ),
    },
  },
  setupHelpRefused: {
    fixtures: "actors",
    file: "setup-guides.spec.ts",
    title:
      "deploys refuse setup help with links other than https, raw HTML, images or too much text, naming the requirement, provider, method and field",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Runs the same SDK deploy and connection checks as self-host."),
    },
  },
  setupHelpIdentity: {
    fixtures: "actors",
    file: "setup-guides.spec.ts",
    title:
      "apps that explain one provider differently share its ID and accounts, and editing an app's setup help keeps the provider ID, its links and tool calls",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Runs the same SDK deploy, identity and connection operations as self-host."),
    },
  },
  setupHelpForm: {
    fixtures: "actors",
    file: "setup-guides.spec.ts",
    title:
      "the connect form shows the app's own guide and described fields, and OAuth client entry shows the app's client guide",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Uses a loopback OAuth issuer for client entry; self-host renders the same shared connect form.",
      ),
      local: na("Local connection links have their own scenario."),
    },
  },
  localSetupHelp: {
    file: "setup-guides.spec.ts",
    title: "a local connection link shows the app's guide and field descriptions",
    targets: {
      local: scheduled,
      "self-host": na("Hosted connection links have their own scenario."),
      cloud: na("Not run on Cloud: the hosted scenario setupHelpForm runs on self-host only."),
    },
  },
  localToolMarkdownImages: {
    file: "setup-guides.spec.ts",
    title: "tool descriptions render images as their alt text and link only https addresses",
    targets: {
      local: scheduled,
      "self-host": na("The hosted dashboards render tool descriptions with the same component."),
      cloud: na("The hosted dashboards render tool descriptions with the same component."),
    },
  },
  localPastedCredentialsNamedAfterSaving: {
    file: "local-account-naming.spec.ts",
    title:
      "Local pasted credentials connect only through an app, are named in a dialog on the app's accounts, and keep the name when replaced there",
    targets: {
      local: scheduled,
      "self-host": na("Paired local dashboard; hosted naming has its own scenario."),
      cloud: na("Paired local dashboard; hosted naming has its own scenario."),
    },
  },
  localOAuthNamedAfterReturn: {
    file: "local-account-naming.spec.ts",
    title:
      "A new local OAuth account is named in a dialog after sign-in returns to its app, and a reconnect from the app keeps its name",
    targets: {
      local: scheduled,
      "self-host": na("Paired local dashboard; hosted OAuth naming has its own scenario."),
      cloud: na(
        "Not run on Cloud: paired with the local dashboard; the hosted scenario oauthNameAfterConnect runs on self-host only.",
      ),
    },
  },
  localAppLaunch: {
    file: "local-app-launch.spec.ts",
    title:
      "local app launch opens an authored app straight away with its linked account, explains blocked or missing accounts and opens no-provider apps directly",
    targets: {
      local: scheduled,
      "self-host": na("Not yet run on self-host: no hosted scenario covers app launch."),
      cloud: na("Not yet run on Cloud: no hosted scenario covers app launch."),
    },
  },
  localResources: {
    file: "local-resources.spec.ts",
    title:
      "local tools and workflows use the linked account without a choice, runs keep the account a replaced link started them with, and no-provider apps need no account",
    targets: {
      local: scheduled,
      "self-host": na("Paired local dashboard."),
      cloud: na("Paired local dashboard."),
    },
  },
  groupedResources: {
    fixtures: "actors",
    file: "grouped-resources.spec.ts",
    title:
      "workflow starts follow the caller's linked account, which a new link replaces, while unlinked history stays",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local resource controls have a separate paired-browser scenario."),
    },
  },
  groupedWebhookSources: {
    fixtures: "actors",
    file: "grouped-resources.spec.ts",
    title:
      "webhook sources follow the caller's linked account, each configured on its own, which a new link replaces and unlinking stops",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local resource controls have a separate paired-browser scenario."),
    },
  },
  groupedAccounts: {
    fixtures: "actors",
    file: "grouped-accounts.spec.ts",
    title:
      "the linked account loads the full catalog and runs tool calls, and replacing it switches both",
    targets: {
      local: na("Hosted browser runner; local lifecycle is covered separately."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  appAccountSetupLinks: {
    fixtures: "actors",
    file: "app-account-picker.spec.ts",
    title: "Old app setup links open the Accounts tab, also through sign-in, and settle there",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted app account controls and organization permissions."),
    },
  },
  appAccountPicker: {
    fixtures: "actors",
    file: "app-account-picker.spec.ts",
    title:
      "App accounts list each requirement's choices in place, keep failed links, unlinks and refreshes retryable, and offer to delete an unused account",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted app account controls and organization permissions."),
    },
  },
  appAccountConnect: {
    fixtures: "actors",
    file: "app-account-picker.spec.ts",
    title:
      "App accounts connect a new account and link it to its requirement in one step, offer it to the others, and delete it once unlinked from its last use",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted app account controls and organization permissions."),
    },
  },
  appAccountReplace: {
    fixtures: "actors",
    file: "app-account-picker.spec.ts",
    title:
      "App accounts replace a plain requirement's account in place, fit a phone, show no controls without access to the app, and drop the links of deleted accounts",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted app account controls and organization permissions."),
    },
  },
  oauthClientRecovery: {
    fixtures: "actors",
    file: "oauth-client-recovery.spec.ts",
    title:
      "Rejected OAuth clients remain editable, other failures retry without blaming the client, and replacements commit only after successful sign-in",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Hosted callback routing and saved-client management."),
    },
  },
  oauthStoryboardSetup: {
    fixtures: "actors",
    file: "oauth-connect-storyboard.spec.ts",
    title:
      "OAuth connect storyboard captures setup loading, failure, retry and missing client frames",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer for controlled capture."),
      local: na("Hosted account dialogs and callback recovery."),
    },
  },
  oauthStoryboardConsent: {
    fixtures: "actors",
    file: "oauth-connect-storyboard.spec.ts",
    title:
      "OAuth connect storyboard captures consent, callback recovery and connected account frames",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer for controlled capture."),
      local: na("Hosted account dialogs and callback recovery."),
    },
  },
  oauthStoryboardReconnect: {
    fixtures: "actors",
    file: "oauth-connect-storyboard.spec.ts",
    title:
      "OAuth connect storyboard captures reconnect, client replacement and expired link frames",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer for controlled capture."),
      local: na("Hosted account dialogs and callback recovery."),
    },
  },
  oauthNameAfterConnect: {
    fixtures: "actors",
    file: "oauth-connect-storyboard.spec.ts",
    title:
      "A new OAuth account returns to its app to be named, keeps its default name when closed, and a reconnect from the app keeps its name",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Hosted redirect returns to the app; local OAuth naming has its own scenario."),
    },
  },
  connectionLinkTargetChanged: {
    fixtures: "actors",
    file: "connection-link-target-changed.spec.ts",
    title:
      "A connection link issued before its app switched from OAuth to an API key reports the change without contacting the old sign-in",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer to count registrations."),
      local: na("Local links call the SDK without a read first; they have their own scenario."),
    },
  },
  localConnectionLinkTargetChanged: {
    file: "connection-link-target-changed.spec.ts",
    title:
      "A local connection page opened before its app changed provider replaces its sign-in or key form with the change",
    targets: {
      local: scheduled,
      "self-host": na(
        "Hosted connection routes read the request first; they have their own scenario.",
      ),
      cloud: na(
        "Not run on Cloud: the hosted scenario connectionLinkTargetChanged runs on self-host only.",
      ),
    },
  },
  localConnectionScopeChanged: {
    file: "connection-link-target-changed.spec.ts",
    title:
      "a local connection started for a user requirement that is redeployed as an app requirement is refused on submit and on OAuth return, saving no account and no link",
    targets: {
      local: scheduled,
      "self-host": na("Local connection links; hosted checks the scope in its own access rows."),
      cloud: na("Local connection links; hosted checks the scope in its own access rows."),
    },
  },
  oauthSetupErrors: {
    fixtures: "actors",
    file: "oauth-setup-errors.spec.ts",
    title:
      "OAuth setup explains each discovery failure and preserves recovery on desktop and mobile",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer; hosted presentation is shared."),
      local: na("Local connection-link coverage is in the local OAuth scenario."),
    },
  },
  oauthMicrosoftEntra: {
    fixtures: "actors",
    file: "oauth-interop.spec.ts",
    title:
      "OAuth signs in to Microsoft Entra without a resource indicator or nonce and ignores each tenant's ID token issuer",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Exercises shared OAuth discovery and exchange through the hosted API."),
    },
  },
  oauthEntraRefreshTenant: {
    fixtures: "actors",
    file: "oauth-interop.spec.ts",
    title:
      "OAuth renews a Microsoft Entra multi-tenant grant even when a refreshed ID token names another tenant",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Exercises the shared OAuth refresh through the hosted API."),
    },
  },
  oauthDiscoveryLocations: {
    fixtures: "actors",
    file: "oauth-interop.spec.ts",
    title:
      "OAuth discovery tries MCP's metadata locations in order when one redirects, refuses or is missing",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Exercises shared OAuth discovery through the hosted API."),
    },
  },
  oauthRegistrationInterop: {
    fixtures: "actors",
    file: "oauth-interop.spec.ts",
    title:
      "OAuth registration requests only advertised grant types and explains a refused callback URL",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Exercises shared OAuth registration through the hosted API."),
    },
  },
  oauthResourceRefused: {
    fixtures: "actors",
    file: "oauth-resource-indicator.spec.ts",
    title:
      "OAuth setup reports the resource indicator it will send, and a refused one fails sign-in naming that value and its source",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Exercises shared OAuth discovery and exchange through the hosted API."),
    },
  },
  oauthResourceAudience: {
    fixtures: "actors",
    file: "oauth-resource-indicator.spec.ts",
    title:
      "A token issued for the metadata's resource and refused by the API is renewed with the same resource, and a declared resource fixes it",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Exercises shared OAuth discovery, exchange and renewal through the hosted API."),
    },
  },
  oauthResourceOmitted: {
    fixtures: "actors",
    file: "oauth-resource-indicator.spec.ts",
    title:
      "OAuth setup and a refused sign-in say why no resource indicator was sent, and the app's settings can change it",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses scoped loopback OAuth issuers."),
      local: na("Exercises shared OAuth discovery and exchange through the hosted API."),
    },
  },
  oauthResourceOperator: {
    fixtures: "actors",
    file: "oauth-resource-indicator.spec.ts",
    title:
      "A refused resource indicator from the operator's OAuth client, or its absence, sends recovery to the instance administrator",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Restarts a runner-owned product with the operator's client; managed Cloud has no per-case operator settings.",
      ),
      local: na("Local products have no operator OAuth clients."),
    },
  },
  oauthResourceTransient: {
    fixtures: "actors",
    file: "oauth-resource-indicator.spec.ts",
    title:
      "A rate-limited or unavailable token endpoint that answers invalid_target keeps its own failure and Retry-After",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Exercises shared OAuth exchange through the hosted API."),
    },
  },
  oauthAhrefs: {
    fixtures: "actors",
    file: "oauth-interop.spec.ts",
    title:
      "OAuth signs in to an Ahrefs-style MCP server whose token endpoint refuses a charset on the form media type",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Exercises shared OAuth discovery and exchange through the hosted API."),
    },
  },
  oauthCallbackNewTab: {
    fixtures: "actors",
    file: "oauth-callback-new-tab.spec.ts",
    title: "OAuth completes when the service's sign-in link opens in a new tab",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Covers the hosted callback page; the local page has its own scenario."),
    },
  },
  oauthCallbackOtherUser: {
    fixtures: "actors",
    file: "oauth-callback-new-tab.spec.ts",
    title: "Another member cannot finish a sign-in from its link, and its creator still can",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Local has one owner; hosted connections belong to the member who started them."),
    },
  },
  localOAuthCallbackNewTab: {
    file: "local-oauth-callback-new-tab.spec.ts",
    title: "Local OAuth completes when the service's sign-in link opens in a new tab",
    targets: {
      "self-host": na("Covers the local callback page; hosted has its own scenario."),
      cloud: na(
        "Not run on Cloud: covers the local callback page; the hosted scenario oauthCallbackNewTab runs on self-host only.",
      ),
      local: scheduled,
    },
  },
  localOAuthCallbackFragment: {
    file: "local-oauth-callback-fragment.spec.ts",
    title: "Local OAuth completes when the service appends a fragment to the callback",
    targets: {
      "self-host": na("Hosted rebuilds the callback from its query; this covers the local page."),
      cloud: na("Hosted rebuilds the callback from its query; this covers the local page."),
      local: scheduled,
    },
  },
  oauthMetadataOverride: {
    fixtures: "actors",
    file: "oauth-metadata-override.spec.ts",
    title:
      "OAuth metadata overrides validate the issuer, ID tokens never block sign-in, and MCP challenges select scopes",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Exercises the shared OAuth lifecycle through hosted APIs."),
    },
  },
  oauthDiscoveryFallback: {
    fixtures: "actors",
    file: "oauth-discovery-fallback.spec.ts",
    title: "OAuth discovery falls back to the origin only when path metadata is missing",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Exercises shared OAuth discovery through the hosted API."),
    },
  },
  oauthErrorReport: {
    fixtures: "actors",
    file: "oauth-error-report.spec.ts",
    title: "Cloud tracks an unusable OAuth registration response with safe evidence",
    targets: {
      cloud: managedCloud,
      "self-host": na("Only Cloud records product failures for the Executor team."),
      local: na("Only Cloud records product failures for the Executor team."),
    },
  },
  localCustomImport: {
    file: "local-custom-import.spec.ts",
    title: "Local custom MCP imports generate app source on concurrent first use",
    targets: {
      local: scheduled,
      "self-host": na("Hosted custom MCP imports are covered by the MCP auth discovery scenario."),
      cloud: na("Cloud egress refuses loopback MCP hosts, so no Cloud scenario imports one."),
    },
  },
  localOAuth: {
    file: "local-oauth.spec.ts",
    title: "Local OAuth setup checks preserve grant boundaries and complete machine accounts",
    targets: {
      "self-host": na("Local dashboard and limited connection grants."),
      cloud: na("Local dashboard and limited connection grants."),
      local: scheduled,
    },
  },
  localApprovalResumeKind: {
    file: "local-approval-resume-kind.spec.ts",
    title:
      "An approved call whose token the service refuses is renewed and repeated only when the caller named it a query, not when it named no kind",
    targets: {
      "self-host": na("Hosted products cannot resume an approval over REST."),
      cloud: na("Hosted products cannot resume an approval over REST."),
      local: scheduled,
    },
  },
  localOAuthRenewalInterrupted: {
    file: "local-oauth-renewal-interruption.spec.ts",
    title: "Local dashboard keeps an account signed in after the app stops mid-renewal",
    targets: {
      "self-host": na("Local dashboard sign-in state."),
      cloud: na("Local dashboard sign-in state."),
      local: scheduled,
    },
  },
  oauthPermissionsLayout: {
    fixtures: "actors",
    file: "oauth-permissions-layout.spec.ts",
    title:
      "OAuth permissions collapse and scroll within the connection dialog on desktop and mobile",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Checks the shared OAuth fields through the hosted connection dialog."),
    },
  },
  oauthClientForm: {
    fixtures: "actors",
    file: "oauth-client-credentials.spec.ts",
    title:
      "OAuth forms use provider configuration and recover a completed machine connection after response loss",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback token service."),
      local: na("Hosted modal and organization account reconciliation."),
    },
  },
  oauthClientCredentialsRequestOptions: {
    fixtures: "actors",
    file: "oauth-client-credentials.spec.ts",
    title:
      "Client credentials sends JSON token requests with comma-separated scopes when the provider declares them, on connect and renewal",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback token service."),
      local: na("Exercises shared OAuth through the hosted API."),
    },
  },
  oauthClientCredentials: {
    fixtures: "actors",
    file: "oauth-client-credentials.spec.ts",
    title: "Client credentials connects without redirects and renews tokens with provider settings",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback token service."),
      local: na("Exercises shared OAuth through the hosted API."),
    },
  },
  oauthProviderConfig: {
    fixtures: "actors",
    file: "oauth-provider-config.spec.ts",
    title: "OAuth provider code controls scopes, resources, and client authentication",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Exercises shared OAuth through the hosted API."),
    },
  },
  oauthCompletionReasons: {
    fixtures: "actors",
    file: "oauth-completion-reasons.spec.ts",
    title:
      "OAuth completion names each callback failure, and the callback page offers only the recovery that reason allows",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Hosted callback page and account dialogs."),
    },
  },
  oauthClientAuthentication: {
    fixtures: "actors",
    file: "oauth-client-authentication.spec.ts",
    title:
      "OAuth clients authenticate to services that accept only Basic credentials, read them literally, or read only the request body, through sign-in, registration, refresh and revocation",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Exercises shared OAuth through the hosted API."),
    },
  },
  oauthPkceRefused: {
    fixtures: "actors",
    file: "oauth-pkce-refused.spec.ts",
    title:
      "A service that refuses PKCE from confidential clients signs in and reconnects when its provider declares pkce: false, with secrets of reserved characters unchanged however the client was saved",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Exercises shared OAuth through the hosted API."),
    },
  },
  oauthPkceDefault: {
    fixtures: "actors",
    file: "oauth-pkce-refused.spec.ts",
    title:
      "A provider that declares nothing about PKCE signs in and reconnects with an S256 challenge and its verifier",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Exercises shared OAuth through the hosted API."),
    },
  },
  oauthPkceChanged: {
    fixtures: "actors",
    file: "oauth-pkce-refused.spec.ts",
    title:
      "Turning PKCE off gives a new provider: an account connected before is refused a reconnect and a sign-in in flight fails when it saves, each telling the person to connect again",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Exercises shared OAuth through the hosted API."),
    },
  },
  oauthDeclaredEndpoints: {
    fixtures: "actors",
    file: "oauth-declared-endpoints.spec.ts",
    title:
      "Declared OAuth endpoints accept the service's callback issuer, ignore ID tokens, refresh, and, like discovered servers open to public and secret clients, leave client authentication to the client",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Hosted account dialogs and saved-client management."),
    },
  },
  oauthUserAgent: {
    fixtures: "actors",
    file: "oauth-user-agent.spec.ts",
    title:
      "OAuth discovery names Executor and sign-in completes against an authorization server that refuses requests without a User-Agent",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Exercises shared OAuth through the hosted API."),
    },
  },
  oauthGoogleRenewableGrant: {
    fixtures: "actors",
    file: "oauth-google-renewable-grant.spec.ts",
    title:
      "A Google sign-in asks for an offline grant with fresh consent unless the app declares otherwise",
    targets: {
      "self-host": scheduled,
      cloud: na("Exercises shared OAuth sign-in through the hosted API; self-host covers it."),
      local: na("Exercises shared OAuth sign-in through the hosted API."),
    },
  },
  oauthAuthorizationParams: {
    fixtures: "actors",
    file: "oauth-authorization-params.spec.ts",
    title:
      "OAuth authorization parameters, URL queries and a declared scope separator reach sign-in without replacing protocol parameters",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Exercises shared OAuth through the hosted API."),
    },
  },
  oauthClientMetadataDocument: {
    fixtures: "actors",
    file: "oauth-client-metadata.spec.ts",
    title:
      "a host with a client metadata document signs in without registering a client, and still registers where the server does not accept documents",
    serverEnvironment: {
      EXECUTOR_OAUTH_CLIENT_METADATA_URL: "https://executor.example/oauth/client-metadata.json",
      EXECUTOR_OAUTH_CALLBACK_URL: oauthDocumentOriginCallback,
    },
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Managed Cloud runs on loopback without a public HTTPS origin; deployed stages serve the document.",
      ),
      local: na("Local's loopback callback has no public document; it registers dynamically."),
    },
  },
  oauthClientMetadataDocumentOrigin: {
    fixtures: "actors",
    file: "oauth-client-metadata.spec.ts",
    title:
      "a host whose callback is on another origin than its client metadata document signs in where the server accepts redirect URIs only on the document's origin",
    serverEnvironment: {
      EXECUTOR_OAUTH_CLIENT_METADATA_URL: "https://executor.example/oauth/client-metadata.json",
      EXECUTOR_OAUTH_CALLBACK_URL: oauthRelayCallback,
    },
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Managed Cloud runs on loopback without a public HTTPS origin; the same setting derives a deployed stage's document.",
      ),
      local: na("Local's loopback callback has no public document; it registers dynamically."),
    },
  },
  oauthClientMetadataEnabled: {
    fixtures: "actors",
    file: "oauth-client-metadata.spec.ts",
    title:
      "turning on a client metadata URL keeps the clients owners already registered, and new owners use the document",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Managed Cloud has no public HTTPS origin to serve a document; this restarts a runner-owned self-host with the setting.",
      ),
      local: na("Local's loopback callback has no public document; it registers dynamically."),
    },
  },
  oauthClientMetadataUnset: {
    fixtures: "actors",
    file: "oauth-client-metadata.spec.ts",
    title: "a host without a client metadata URL serves no document and registers a client",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Managed Cloud leaves the setting unset like self-host; one host proves the default.",
      ),
      local: na("Local's loopback callback has no public document; it registers dynamically."),
    },
  },
  oauthClientRegistration: {
    fixtures: "actors",
    file: "oauth-clients.spec.ts",
    title:
      "Administrators register unnamed OAuth clients, usable by everyone by default, that members connect personal accounts with, and removal keeps connected accounts but withdraws the client's details from reconnects",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Hosted organization roles and client audiences."),
    },
  },
  oauthClientMissing: {
    fixtures: "actors",
    file: "oauth-clients.spec.ts",
    title:
      "Without an OAuth client for a service, administrators enter one in the connect form, which registers it before sign-in, keeps it when sign-in fails and edits it for the retry, and members enter their own details for one account",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Hosted organization roles and client audiences."),
    },
  },
  oauthClientAudience: {
    fixtures: "actors",
    file: "oauth-clients.spec.ts",
    title:
      "Members are offered and may use only OAuth clients in the audience chosen at registration or later, and are never told a client is ready that they cannot use",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Hosted organization roles and client audiences."),
    },
  },
  oauthClientEdit: {
    fixtures: "actors",
    file: "oauth-clients.spec.ts",
    title:
      "Administrators edit a registered OAuth client's details and audience in one save, new connections use them, secrets are never returned, and automatic clients are not edited",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Hosted organization roles and client audiences."),
    },
  },
  oauthClientAudienceRecheck: {
    fixtures: "actors",
    file: "oauth-clients.spec.ts",
    title:
      "Narrowing an OAuth client's audience refuses a reconnect that would keep it and a sign-in pending with it, before any code is exchanged",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Hosted organization roles and client audiences."),
    },
  },
  oauthConnectionClients: {
    fixtures: "actors",
    file: "oauth-connection-clients.spec.ts",
    title:
      "A person's further connection to an OAuth service that remembers consent per client registers a client of its own, so the service asks again and the connection acts in the organization chosen, while a first connection and a teammate's keep the shared client, a reconnect keeps its client, and choosing again registers another",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth service with controlled consent."),
      local: na("Hosted organization members are the people the clients are kept apart for."),
    },
  },
  oauthConnectionClientsFallback: {
    fixtures: "actors",
    file: "oauth-connection-clients.spec.ts",
    title:
      "When a service refuses a client of its own for a further connection, or the organization holds as many as Executor keeps there, the connection signs in with the shared client and says the service may skip its chooser until its access is revoked there",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth service with controlled registration."),
      local: na("Hosted organization members are the people the clients are kept apart for."),
    },
  },
  oauthConnectionClientsRefresh: {
    fixtures: "actors",
    file: "oauth-connection-clients.spec.ts",
    title:
      "A connection on a client of its own renews its token with that client and keeps working, after choosing again with the new client and never the superseded one, while a connection on the shared client beside it renews with the shared client",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Uses a scoped loopback OAuth service whose tokens expire within the renewal window.",
      ),
      local: na("Hosted organization members are the people the clients are kept apart for."),
    },
  },
  oauthConnectionClientsRemoval: {
    fixtures: "actors",
    file: "oauth-connection-clients.spec.ts",
    title:
      "Removing a connection deletes the client registered for it alone at the service, never the shared client, and a service that cannot or will not delete it never blocks the removal",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth service with controlled client deletion."),
      local: na("Hosted organization members are the people the clients are kept apart for."),
    },
  },
  oauthClientRemovedPending: {
    fixtures: "actors",
    file: "oauth-clients.spec.ts",
    title:
      "Removing an automatic OAuth client refuses a sign-in pending with it before any code is exchanged, and the next sign-in registers a new client",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Hosted organization roles and client removal."),
    },
  },
  oauthClientEditRevision: {
    fixtures: "actors",
    file: "oauth-clients.spec.ts",
    title:
      "An OAuth client edit made from a stale access revision is refused and changes nothing, in the API and the client manager, and every saved change advances the revision",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Hosted organization roles and client audiences."),
    },
  },
  oauthClientCredentialIdentity: {
    fixtures: "actors",
    file: "oauth-clients.spec.ts",
    title:
      "An OAuth client's details are that client after an edit, so a reconnect or entry with its old details stays under its audience, the same details are never registered twice, and clients sharing a client ID are told apart",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Hosted organization roles and client audiences."),
    },
  },
  oauthClientCredentialsIsolation: {
    fixtures: "actors",
    file: "oauth-clients.spec.ts",
    title:
      "A new client credentials connection asks for its own credentials and machine clients are never shared",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback token service."),
      local: na("Hosted organization connections."),
    },
  },
  oauthClientSetup: {
    fixtures: "actors",
    file: "oauth-client-setup.spec.ts",
    title:
      "OAuth client setup is read-only, cached, and explicit about required clients and failures",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer to inspect registration side effects."),
      local: na("Hosted organization policy and setup UI."),
    },
  },
  appAccountOAuth: {
    fixtures: "actors",
    file: "app-account-picker.spec.ts",
    title:
      "App account sign-in starts OAuth without asking for a name and returns cancellation to the same app",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("Hosted browser sign-in and callback recovery."),
    },
  },
  dashboardRequestVolume: {
    fixtures: "actors",
    file: "dashboard-request-volume.spec.ts",
    title: "App tabs reconcile shared reads periodically only while the page is visible",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local streams its overview; this bound covers hosted organization reads."),
    },
  },
  queryRefresh: {
    fixtures: "actors",
    file: "query-refresh.spec.ts",
    title: "Dashboard refresh preserves drafts through failed reads and recovery",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This journey checks hosted query refresh after organization identity resolution."),
    },
  },
  retainedReturn: {
    fixtures: "actors",
    file: "query-refresh.spec.ts",
    title: "Returning to the apps list shows its apps at once and refreshes them in the background",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na(
        "This journey checks hosted query retention after organization identity resolution.",
      ),
    },
  },
  membersRefresh: {
    fixtures: "actors",
    file: "query-refresh.spec.ts",
    title: "Dashboard members retain their rows and invitation draft through refresh errors",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no hosted organization membership."),
    },
  },
  earlyConsentDecision: {
    fixtures: "actors",
    file: "early-form-submission.spec.ts",
    title:
      "Connect pressed on the MCP consent page before it is interactive is held and approves the client after hydration",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud runs its own early consent scenario, on its role hosts."),
      local: na("Local runs its own early consent scenario."),
    },
  },
  earlyDeviceDecision: {
    fixtures: "actors",
    file: "early-form-submission.spec.ts",
    title:
      "Deny pressed on the device sign-in page before it is interactive is held and denies the request after hydration",
    targets: {
      "self-host": scheduled,
      cloud: na("The device page and the early-submission guard are shared and run on self-host."),
      local: na("Local signs the CLI in with an API key, not a device sign-in."),
    },
  },
  earlyConsentDecisionCloud: {
    fixtures: "actors",
    file: "early-form-submission.spec.ts",
    title:
      "Cloud's MCP consent page holds Connect pressed before it is interactive and approves the client after hydration",
    targets: {
      cloud: scheduled,
      "self-host": na("Self-host runs its own early consent scenario."),
      local: na("Local has no hosted MCP consent page."),
    },
  },
  oneConsentDecision: {
    fixtures: "actors",
    file: "early-form-submission.spec.ts",
    title:
      "The MCP consent page sends only the first of two decisions submitted before it renders again",
    targets: {
      "self-host": scheduled,
      cloud: na("The consent actions are shared; self-host runs this case."),
      local: na("The consent actions are shared; self-host runs this case."),
    },
  },
  earlyFormSubmission: {
    fixtures: "actors",
    file: "early-form-submission.spec.ts",
    title:
      "A form submitted before the page is interactive is held, never sent natively, and completes after hydration",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud sign-in has no password form; the guard is shared and runs on self-host."),
      local: na("Local has no sign-in form."),
    },
  },
  documentRateLimit: {
    fixtures: "actors",
    file: "document-rate-limit.spec.ts",
    title: "Pages render beyond the per-address auth limit while credential routes stay limited",
    targets: {
      "self-host": scheduled,
      cloud: na("Automated Cloud stages disable auth rate limiting to isolate scenarios."),
      local: na("Local has no auth rate limit."),
    },
  },
  cloudAuthRateLimit: {
    file: "cloud-auth-rate-limit.spec.ts",
    title: "Cloud limits sign-in and OAuth client registration per address and says when to retry",
    targets: {
      cloud: rateLimitedCloud,
      "self-host": na("The self-host auth limit is covered by the document rate limit scenario."),
      local: na("Local has no auth rate limit."),
    },
  },
  cloudAuthRateLimitRace: {
    file: "cloud-auth-rate-limit.spec.ts",
    title:
      "Cloud counts two first requests from one address that race, and reports no database fault",
    targets: {
      cloud: rateLimitedCloud,
      "self-host": na("Self-host's Better Auth does not run on Cloud's auth database driver."),
      local: na("Local has no auth rate limit."),
    },
  },
  cloudAuthDatabaseFailureCode: {
    file: "cloud-auth-rate-limit.spec.ts",
    title: "Cloud reports a Better Auth query the database failed with its failure code",
    targets: {
      cloud: rateLimitedCloud,
      "self-host": na("Self-host's Better Auth does not run on Cloud's auth database driver."),
      local: na("Local has no hosted sign-in."),
    },
  },
  cloudTokenRateLimitTelemetry: {
    file: "cloud-auth-rate-limit.spec.ts",
    title: "Cloud records a rate-limited OAuth token request with its grant type",
    targets: {
      cloud: rateLimitedCloud,
      "self-host": na("Cloud OAuth token endpoint instrumentation."),
      local: na("Local has no auth rate limit."),
    },
  },
  serverRenderedDashboard: {
    fixtures: "actors",
    file: "server-rendered-dashboard.spec.ts",
    title:
      "Dashboard pages render on the server behind sign-in, keep their framing protections and hydrate without repeating reads",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na(
        "Local pairs through a URL fragment; the local server-rendered scenario covers it.",
      ),
    },
  },
  serverRenderedAccess: {
    fixtures: "actors",
    file: "server-rendered-access.spec.ts",
    title:
      "An organization page's server render sends its page data only after access succeeds, whatever its reads returned",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "The access check fixture is mounted by the self-host test entry point; the registry and organization boundary are shared with Cloud.",
      ),
      local: na("Local has no organization access check."),
    },
  },
  serverRenderedSkills: {
    fixtures: "actors",
    file: "server-rendered-skills.spec.ts",
    title: "An editable app's server-rendered skills hydrate without reading its source again",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("Hosted authoring scenario; local skills share the same view."),
    },
  },
  localServerRenderedDashboard: {
    file: "local-server-rendered-dashboard.spec.ts",
    title: "Local dashboard pages render on the server and hydrate to the same markup",
    targets: {
      local: scheduled,
      "self-host": na("Hosted pages are covered by the server-rendered dashboard scenario."),
      cloud: na("Hosted pages are covered by the server-rendered dashboard scenario."),
    },
  },
  localAppDetailLoading: {
    file: "local-app-detail-loading.spec.ts",
    title: "Local desktop app navigation keeps a stable loading panel through live reads",
    targets: {
      local: scheduled,
      "self-host": na("This journey checks local pairing and live app reads."),
      cloud: na("This journey checks local pairing and live app reads."),
    },
  },
  appDetailLoading: {
    fixtures: "actors",
    file: "app-detail-loading.spec.ts",
    title: "Desktop app detail navigation preserves its frame while metadata and tools load",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("This journey checks hosted app metadata requests."),
    },
  },
  appDetailLoadingMobile: {
    fixtures: "actors",
    file: "app-detail-loading.spec.ts",
    title: "Mobile app detail navigation preserves its frame while metadata and tools load",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("This journey checks hosted app metadata requests."),
    },
  },
  organizationIcon: {
    fixtures: "actors",
    file: "organization-icon.spec.ts",
    title: "Organization icon uploads and survives a settings reload",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Organization settings are hosted only."),
    },
  },
  settingsLoading: {
    fixtures: "actors",
    file: "settings-loading.spec.ts",
    title: "Settings render on the server and keep their layout while members load in the browser",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Organization settings are hosted only."),
    },
  },
  apiKeysLoading: {
    fixtures: "actors",
    file: "settings-loading.spec.ts",
    title: "Account tokens loading keeps its page identity while tokens load",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Personal tokens are hosted only."),
    },
  },
  dashboardLoading: {
    fixtures: "actors",
    file: "dashboard-loading.spec.ts",
    title: "Dashboard loading shows content skeletons without auth or organization gates",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This journey checks hosted session entry and organization references."),
    },
  },
  routeLoading: {
    fixtures: "actors",
    file: "route-loading.spec.ts",
    title:
      "Before a route's data or code arrives, it shows that route's own heading and loading shape, never another page's",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local renders complete documents and has no hosted sign-in, accounts or groups."),
    },
  },
  signInSettingsStalled: {
    file: "sign-in-settings.spec.ts",
    title:
      "Self-host sign-in renders without waiting for a stalled settings read, the browser reads them itself, and no other page waits for them",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud's sign-in has no instance settings to read."),
      local: na("Local has no hosted sign-in."),
    },
  },
  selfHostSsoUnverifiedEmail: {
    file: "self-host-sso.spec.ts",
    title: "Self-host SSO refuses an email the provider does not verify and says why",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud customer SSO has its own OIDC scenario."),
      local: na("Local has no sign-in or SSO."),
    },
  },
  selfHostSsoExistingAccountOrDomain: {
    file: "self-host-sso.spec.ts",
    title: "Self-host SSO explains a password account it does not link and an unapproved domain",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud customer SSO has its own OIDC scenario."),
      local: na("Local has no sign-in or SSO."),
    },
  },
  selfHostSsoConnectPasswordAccount: {
    file: "self-host-sso.spec.ts",
    title: "Self-host SSO connects to a signed-in password account only for the same email",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud customer SSO has its own OIDC scenario."),
      local: na("Local has no sign-in or SSO."),
    },
  },
  selfHostSsoUserinfoClaims: {
    file: "self-host-sso.spec.ts",
    title:
      "Self-host SSO admits a member whose provider asserts email_verified only at UserInfo, and not when UserInfo names another subject",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud customer SSO uses its own provider registration."),
      local: na("Local has no hosted sign-in."),
    },
  },
  signInSettingsSso: {
    file: "sign-in-settings.spec.ts",
    title:
      "On a self-host instance with SSO, sign-in opened after a session ends draws nothing until its form arrives, and the form fits",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud's sign-in has no instance settings to read."),
      local: na("Local has no hosted sign-in."),
    },
  },
  frameworkDiscovery: {
    fixtures: "actors",
    file: "framework-discovery.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    managementApps: ["owner"],
    title: "framework discovery exposes pinned contracts and linked authoring topics",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted discovery journey; local skills have separate MCP coverage."),
    },
  },
  frameworkReferenceCoverage: {
    fixtures: "actors",
    file: "framework-discovery.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    managementApps: ["owner"],
    title: "framework describe answers every symbol the apps package exports",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted discovery journey; local serves the same framework reference."),
    },
  },
  frameworkNewFormat: {
    fixtures: "actors",
    file: "framework-discovery.spec.ts",
    newFormat: true,
    managementApps: ["owner"],
    title:
      "framework describe answers for apps 2 when new-format apps are on, and as today when they are off",
    targets: {
      "self-host": scheduled,
      cloud: appsPlatformCloud,
      local: na("Hosted discovery journey; local serves the same framework handlers."),
    },
  },
  frameworkAuthoring: {
    fixtures: "actors",
    file: "framework-authoring.spec.ts",
    managementApps: ["owner"],
    appOrigin: true,
    title: "framework discovery deploys its checked example with optimistic updates and rollback",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted discovery-to-browser journey; local skills have separate MCP coverage."),
    },
  },
  appPendingWrites: {
    fixtures: "actors",
    file: "app-pending-writes.spec.ts",
    appOrigin: true,
    title: "closing an app warns about queued optimistic deletes until writes settle",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("The shared browser client is exercised through hosted app authentication."),
    },
  },
  appFailureTelemetry: {
    fixtures: "actors",
    file: "app-failure-telemetry.spec.ts",
    title:
      "an app's failure text reaches its caller but not Executor's spans, logs or incident reports",
    targets: {
      cloud: managedCloud,
      "self-host": scheduled,
      local: na("Hosted app routes; local shares the runtime and telemetry paths."),
    },
  },
  scheduleRunTelemetry: {
    fixtures: "actors",
    file: "schedule-run-telemetry.spec.ts",
    title:
      "scheduled runs record whether the app's code or Executor's runtime failed them, and Cloud's dispatch records the due schedules it found",
    targets: {
      cloud: managedCloud,
      "self-host": scheduled,
      local: na("Hosted app routes; local shares the scheduler and runtime paths."),
    },
  },
  hostApiRevision: {
    fixtures: "actors",
    file: "host-api-revision.spec.ts",
    title:
      "The Executor app keeps no tools from an API document of another revision, in its Worker or its database facet",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Only the self-host test entry point serves another API revision; a Cloud test stage deployed twice checks the rollout itself.",
      ),
      local: na("Local serves no host API to its apps."),
    },
  },
  deferredServerPaths: {
    fixtures: "actors",
    file: "deferred-server-paths.spec.ts",
    title:
      "Hosted API document and authoring skills load on demand and match the installed Executor app",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("The API document and catalog installation are hosted product surfaces."),
    },
  },
  cloudAppQueryAuth: {
    fixtures: "actors",
    file: "cloud-app-query-auth.spec.ts",
    appOrigin: true,
    title:
      "Cloud app queries read current authorization without deleting expired verification records",
    targets: {
      cloud: managedCloud,
      "self-host": na("AppPages has a separate Better Auth adapter only on Cloud."),
      local: na("Local does not serve hosted app origins."),
    },
  },
  appUiApiDocument: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "app-ui.spec.ts",
    title: "the API document and Executor app configuration keep browser-only app routes private",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted Better Auth and organization routes."),
    },
  },
  appUiMcpSearch: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "app-ui.spec.ts",
    title: "MCP search lists the app URL tool without browser-only operations",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted Better Auth and organization routes."),
    },
  },
  appUiMcpFailures: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "app-ui.spec.ts",
    title: "MCP explains why an app has no URL and names the app holding a taken address",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted Better Auth and organization routes."),
    },
  },
  appUiDiscovery: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "app-ui.spec.ts",
    appOrigin: true,
    title: "MCP discovers private app URLs only in the granted organization",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted Better Auth and organization routes."),
    },
  },
  appUiAccess: {
    fixtures: "actors",
    file: "app-ui.spec.ts",
    appOrigin: true,
    title: "private app access revokes live sessions and supports complete DNS labels",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted Better Auth and organization routes."),
    },
  },
  appUiFileProbes: {
    fixtures: "actors",
    file: "app-ui.spec.ts",
    appOrigin: true,
    title: "private app fetches are refused while document navigations reach sign-in",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted app domains."),
    },
  },
  appUiLongSrcset: {
    fixtures: "actors",
    file: "app-ui-srcset.spec.ts",
    appOrigin: true,
    title:
      "an app page whose srcset holds a long run of commas is served as fast as a page of its size and rewritten",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud serves app pages through the same hosted page code that self-host runs."),
      local: na("This scenario uses hosted sign-in; Local rewrites pages with the same code."),
    },
  },
  appUi: {
    fixtures: "actors",
    file: "app-ui.spec.ts",
    appOrigin: true,
    title: "private app bookmarks authenticate and execute through the hosted runtime",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted Better Auth and organization routes."),
    },
  },
  appUiSignedOutOpen: {
    fixtures: "actors",
    file: "app-ui.spec.ts",
    appOrigin: true,
    title: "Opening an app while signed out records sign-in and every return step",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted Better Auth and organization routes."),
    },
  },
  appUiDashboardOpen: {
    fixtures: "actors",
    file: "app-ui.spec.ts",
    appOrigin: true,
    title: "Open app from the dashboard records every sign-in step and a reload in the new tab",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted Better Auth and organization routes."),
    },
  },
  versionApiCompatibility: {
    fixtures: "actors",
    file: "version-api-compatibility.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "hosted API callers using the former deployment paths and field names keep listing, reading and activating versions",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("Local's /v1 API is covered by localVersionApiCompatibility."),
    },
  },
  hostedActivateMissingVersionStale: {
    fixtures: "actors",
    file: "version-api-compatibility.spec.ts",
    newFormat: true,
    title:
      "activating a version a today's-format app does not have, with a stale expected version, answers 404 VersionNotFound as the base does, not that the version changed, and the app keeps its version",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na(
        "Local's activate does not read the version's source first; this pins the hosted handler.",
      ),
    },
  },
  hostedActivateMissingVersion: {
    fixtures: "actors",
    file: "version-api-compatibility.spec.ts",
    newFormat: true,
    title:
      "activating a version an app does not have, made up or another app's, answers 404 VersionNotFound naming the app and the version, and the app keeps its version",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na(
        "Local's activate does not read the version's source first; this pins the hosted handler.",
      ),
    },
  },
  localVersionApiCompatibility: {
    file: "local-version-api-compatibility.spec.ts",
    title:
      "local API callers using the former deployment paths and field names keep listing, reading and activating versions",
    targets: {
      local: scheduled,
      "self-host": na("The hosted API is covered by versionApiCompatibility."),
      cloud: na("The hosted API is covered by versionApiCompatibility."),
    },
  },
  appReload: {
    fixtures: "actors",
    file: "app-reload.spec.ts",
    appOrigin: true,
    title: "hosted apps reload on a new version and recover missed version notifications",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("Local already has a version watcher; this covers hosted app sessions."),
    },
  },
  appTailwind: {
    fixtures: "actors",
    file: "app-tailwind.spec.ts",
    appOrigin: true,
    title: "React app versions compile Tailwind utilities and preserve ordinary styles",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na(
        "This scenario uses hosted deploys and app authentication; local shares the workerd compiler.",
      ),
    },
  },
  appObservability: {
    fixtures: "actors",
    file: "app-observability.spec.ts",
    appOrigin: true,
    title: "app query traces connect browser, streamed host work, runtime and React commits",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted deploys and app authentication."),
    },
  },
  durableEvaluatedResults: {
    fixtures: "actors",
    file: "durable-evaluated-results.spec.ts",
    title:
      "Cloud serves a tool listing its isolate cannot keep from the app's supervisor until an app cache invalidation",
    targets: {
      cloud: managedCloud,
      "self-host": na(
        "Self-host's process store keeps a listing this large; the kept listings scenario reads its supervisor copy after a restart.",
      ),
      local: na(
        "Local's process store keeps a listing this large; the local kept listings scenario reads its supervisor copy after a restart.",
      ),
    },
  },
  buildFrameworkColdLoad: {
    fixtures: "actors",
    file: "build-framework-storage.spec.ts",
    title: "A cold app load links its small build record with the stored framework",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na(
        "Local retains builds through the same SDK storage; its deploys and cold loads run in the local Worker scenarios.",
      ),
    },
  },
  buildFrameworkShared: {
    fixtures: "actors",
    file: "build-framework-storage.spec.ts",
    title: "Apps on the same apps release store its framework once",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na(
        "Local retains builds through the same SDK storage; its deploys and cold loads run in the local Worker scenarios.",
      ),
    },
  },
  buildFrameworkVersions: {
    fixtures: "actors",
    file: "build-framework-storage.spec.ts",
    title: "Builds on two apps releases each link their own stored framework",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na(
        "Local retains builds through the same SDK storage; its deploys and cold loads run in the local Worker scenarios.",
      ),
    },
  },
  executorAppRedeploy: {
    fixtures: "actors",
    legacyStorage: true,
    managementApps: ["owner"],
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report" },
    file: "executor-app-redeploy.spec.ts",
    title:
      "Executor apps built on an apps release before beta.10 are redeployed once with only their pin changed",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud runs the same step from its Worker's cron; the local Worker never reaches it because the earlier framework pin step keeps retrying there without Cloudflare Artifacts.",
      ),
      local: na(
        "Local regenerates its own Executor app from the template at every start whose template changed.",
      ),
    },
  },
  catalogCopyRebuild: {
    fixtures: "actors",
    legacyStorage: true,
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report", EXECUTOR_CATALOG_COPY_REBUILD: "on" },
    file: "catalog-copy-rebuild.spec.ts",
    title:
      "Untouched catalog copies are rebuilt once on beta.140 from their own source, and a report writes nothing",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud runs the same step from its Worker's cron; the local Worker never reaches it because the earlier framework pin step keeps retrying there without Cloudflare Artifacts.",
      ),
      local: na("Local never lists the catalog copy rebuild."),
    },
  },
  catalogCopyRebuildUnreachableRegistry: {
    fixtures: "actors",
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report", EXECUTOR_CATALOG_COPY_REBUILD: "on" },
    file: "catalog-copy-rebuild.spec.ts",
    title:
      "A catalog copy rebuild that cannot reach the npm registry is retried at the next start, not skipped",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud runs the same step from its Worker's cron; the local Worker never reaches it because the earlier framework pin step keeps retrying there without Cloudflare Artifacts.",
      ),
      local: na("Local never lists the catalog copy rebuild."),
    },
  },
  catalogCopyRebuildCompilerUnavailable: {
    fixtures: "actors",
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report", EXECUTOR_CATALOG_COPY_REBUILD: "on" },
    file: "catalog-copy-rebuild.spec.ts",
    title:
      "A catalog copy rebuild whose compiler does not answer is retried at the next start, not skipped",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud runs the same step from its Worker's cron; the local Worker never reaches it because the earlier framework pin step keeps retrying there without Cloudflare Artifacts.",
      ),
      local: na("Local never lists the catalog copy rebuild."),
    },
  },
  catalogCopyRebuildConcurrentActivation: {
    fixtures: "actors",
    legacyStorage: true,
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report", EXECUTOR_CATALOG_COPY_REBUILD: "on" },
    file: "catalog-copy-rebuild.spec.ts",
    title: "A catalog copy rebuild never deploys over a version activated while it builds",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud runs the same step from its Worker's cron; the local Worker never reaches it because the earlier framework pin step keeps retrying there without Cloudflare Artifacts.",
      ),
      local: na("Local never lists the catalog copy rebuild."),
    },
  },
  catalogCopyRebuildInterrupted: {
    fixtures: "actors",
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report", EXECUTOR_CATALOG_COPY_REBUILD: "on" },
    file: "catalog-copy-rebuild.spec.ts",
    title:
      "A catalog copy rebuild stopped after its deploy is finished by the next start, not redeployed",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud runs the same step from its Worker's cron; the local Worker never reaches it because the earlier framework pin step keeps retrying there without Cloudflare Artifacts.",
      ),
      local: na("Local never lists the catalog copy rebuild."),
    },
  },
  catalogCopyRebuildStaged: {
    fixtures: "actors",
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report", EXECUTOR_CATALOG_COPY_REBUILD: "on" },
    file: "catalog-copy-rebuild.spec.ts",
    title:
      "A catalog copy rebuild applies only to its stage's scope, and a wider stage rebuilds the copies left",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud runs the same step from its Worker's cron; the local Worker never reaches it because the earlier framework pin step keeps retrying there without Cloudflare Artifacts.",
      ),
      local: na("Local never lists the catalog copy rebuild."),
    },
  },
  catalogCopyRebuildGivesUp: {
    fixtures: "actors",
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report", EXECUTOR_CATALOG_COPY_REBUILD: "on" },
    file: "catalog-copy-rebuild.spec.ts",
    title:
      "A catalog copy rebuild whose registry never comes back gives up after three starts, and the next stage tries again",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud runs the same step from its Worker's cron; the local Worker never reaches it because the earlier framework pin step keeps retrying there without Cloudflare Artifacts.",
      ),
      local: na("Local never lists the catalog copy rebuild."),
    },
  },
  catalogCopyRebuildPaced: {
    fixtures: "actors",
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report", EXECUTOR_CATALOG_COPY_REBUILD: "on" },
    file: "catalog-copy-rebuild.spec.ts",
    title:
      "A paced catalog copy rebuild starts no more compiler builds per run than its pace, and deploys a copy it stopped after its check at the next run",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud runs the same step from its Worker's cron; the local Worker never reaches it because the earlier framework pin step keeps retrying there without Cloudflare Artifacts.",
      ),
      local: na("Local never lists the catalog copy rebuild."),
    },
  },
  catalogCopyRebuildIntentKept: {
    fixtures: "actors",
    legacyStorage: true,
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report", EXECUTOR_CATALOG_COPY_REBUILD: "on" },
    file: "catalog-copy-rebuild.spec.ts",
    title:
      "A catalog copy rebuild left part way stays to be finished when the app cannot be read, through the retry bound and into a stage that does not name it",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud runs the same step from its Worker's cron; the local Worker never reaches it because the earlier framework pin step keeps retrying there without Cloudflare Artifacts.",
      ),
      local: na("Local never lists the catalog copy rebuild."),
    },
  },
  buildFrameworkMigration: {
    fixtures: "actors",
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report" },
    file: "build-framework-migration.spec.ts",
    title: "Builds stored with an inlined framework are split by a data step at startup",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud runs the same step from its Worker's cron; the local Worker never reaches it because the earlier framework pin step keeps retrying there without Cloudflare Artifacts.",
      ),
      local: na("Local runs the same step at its own startup; see the local scenario."),
    },
  },
  localBuildFrameworkMigration: {
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report" },
    file: "build-framework-migration.spec.ts",
    title: "Builds stored with an inlined framework are split by a data step at local startup",
    targets: {
      local: scheduled,
      "self-host": na("Self-host runs the same step at its startup in the hosted scenario."),
      cloud: na(
        "Not run on Cloud: the hosted scenario buildFrameworkMigration runs on self-host only, and Cloud's Worker never reaches that step; cloudAppFrameworkPin covers only the pin on Cloud.",
      ),
    },
  },
  durableEvaluatedRefresh: {
    fixtures: "actors",
    file: "durable-evaluated-results.spec.ts",
    title:
      "Cloud writes the background refresh of a stale tool listing back to the app's supervisor",
    targets: {
      cloud: managedCloud,
      "self-host": na(
        "Self-host serves these reads from its process store, which keeps them whole.",
      ),
      local: na("Local serves these reads from its process store, which keeps them whole."),
    },
  },
  durableEvaluatedSharedDefinitions: {
    fixtures: "actors",
    file: "durable-evaluated-results.spec.ts",
    title:
      "Cloud keeps each JSON Schema definition a tool listing repeats once, in the isolate and in the app's supervisor",
    targets: {
      cloud: managedCloud,
      "self-host": na(
        "Self-host serves these reads from its process store, which keeps them whole.",
      ),
      local: na("Local serves these reads from its process store, which keeps them whole."),
    },
  },
  durableEvaluatedDistinctDefinitions: {
    fixtures: "actors",
    file: "durable-evaluated-results.spec.ts",
    title:
      "A tool listing whose definitions share a name and length but not their JSON evaluates as fast as one whose definitions have their own names",
    targets: {
      cloud: managedCloud,
      "self-host": scheduled,
      local: na("Hosted app deploy fixture; self-host runs the same listing code in process."),
    },
  },
  durableEvaluatedLongDefinitionNames: {
    fixtures: "actors",
    file: "durable-evaluated-results.spec.ts",
    title:
      "A tool listing whose definition names are long and of one length evaluates as fast as one whose names differ in length",
    targets: {
      cloud: managedCloud,
      "self-host": na(
        "E2E self-host runs the listing code on Bun, whose engine hashes long strings in full; V8's length-only hash is in Cloud's and the released image's workerd.",
      ),
      local: na("Hosted app deploy fixture; self-host runs the same listing code in process."),
    },
  },
  appWorkerModules: {
    fixtures: "actors",
    file: "app-worker-modules.spec.ts",
    title: "a cold app Worker receives only the modules its entry can import",
    targets: {
      cloud: managedCloud,
      "self-host": na("The module counts are read from Cloud's delivered traces."),
      local: na("The module counts are read from Cloud's delivered traces."),
    },
  },
  largeOpenapiApp: {
    fixtures: "actors",
    file: "large-openapi-app.spec.ts",
    title:
      "an OpenAPI app with an 11 MB document builds within the compiler's memory and calls its API",
    targets: {
      "self-host": scheduled,
      cloud: { status: "scheduled", runtime: "attached" },
      local: na("Local builds and runs apps through the same workerd compiler as self-host."),
    },
  },
  largeOpenapiAsciiApp: {
    fixtures: "actors",
    file: "large-openapi-app.spec.ts",
    title:
      "an OpenAPI app with a 13.6 MB document whose prose goes beyond Latin-1, written as ASCII JSON as imported apps write it, builds and calls its API",
    targets: {
      "self-host": scheduled,
      cloud: { status: "scheduled", runtime: "attached" },
      local: na("Local builds and runs apps through the same workerd compiler as self-host."),
    },
  },
  largeOpenapiWideSourceApp: {
    fixtures: "actors",
    file: "large-openapi-app.spec.ts",
    title:
      "an OpenAPI app with a 13.6 MB ASCII document beside source files whose text goes beyond Latin-1, such as a provider's display name, builds, reads back its files exactly and calls its API",
    targets: {
      "self-host": scheduled,
      cloud: { status: "scheduled", runtime: "attached" },
      local: na("Local builds and runs apps through the same workerd compiler as self-host."),
    },
  },
  largeOpenapiExpandableApp: {
    fixtures: "actors",
    file: "large-openapi-app.spec.ts",
    title:
      "an OpenAPI app whose resources expand into one another lists its tools in bounded pages, each tool's schema complete, and MCP search ranks them",
    targets: {
      "self-host": scheduled,
      cloud: { status: "scheduled", runtime: "attached" },
      local: na("Local builds and runs apps through the same workerd compiler as self-host."),
    },
  },
  largeOpenapiAccountsApp: {
    fixtures: "actors",
    file: "large-openapi-app.spec.ts",
    title:
      "an OpenAPI app whose resources expand into one another, linked through several accounts, lists each tool once with one branch for every account and its schemas complete",
    targets: {
      "self-host": scheduled,
      cloud: { status: "scheduled", runtime: "attached" },
      local: na("Local builds and runs apps through the same workerd compiler as self-host."),
    },
  },
  localExpandableOpenapiTools: {
    file: "local-openapi-tools.spec.ts",
    title:
      "the local Tools tab lists an OpenAPI app whose resources expand into one another and shows a selected tool's schemas",
    targets: {
      local: scheduled,
      "self-host": na(
        "Hosted tools pages read the schema-free index; largeOpenapiExpandableApp lists it.",
      ),
      cloud: na(
        "Hosted tools pages read the schema-free index; largeOpenapiExpandableApp lists it.",
      ),
    },
  },
  cloudBuildReuse: {
    fixtures: "actors",
    file: "cloud-build-reuse.spec.ts",
    title: "Cold app Workers read their build in the runner, from the cache the deploy warmed",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host loads retained builds without the Cloud isolate cache."),
      local: na("Local loads retained builds without the Cloud isolate cache."),
    },
  },
  appWarmQueries: {
    fixtures: "actors",
    file: "app-observability.spec.ts",
    appOrigin: true,
    title: "warm app queries export timing",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted deploys and app authentication."),
    },
  },
  appRetryTraces: {
    fixtures: "actors",
    file: "app-observability.spec.ts",
    appOrigin: true,
    title: "app subscription retries retain failed attempts and native trace links",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted deploys and app authentication."),
    },
  },
  appQueryFailureBackoff: {
    fixtures: "actors",
    file: "app-query-failure.spec.ts",
    appOrigin: true,
    title: "a failing app query backs off, shows its failure and recovers by subscribing again",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted deploys and app authentication."),
    },
  },
  appUiOlderRelease: {
    fixtures: "actors",
    file: "app-ui-older-release.spec.ts",
    appOrigin: true,
    title: "an app page built with an apps release from before versions were named loads its data",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted deploys and app authentication."),
    },
  },
  appStreamRevocation: {
    fixtures: "actors",
    file: "app-observability.spec.ts",
    appOrigin: true,
    title: "app query streams and retained assets enforce live access revocation",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted deploys and app authentication."),
    },
  },
  oauthTokenTelemetry: {
    fixtures: "actors",
    file: "oauth-token-telemetry.spec.ts",
    title:
      "Cloud OAuth token requests record their grant type, OAuth error, refresh-family revocation and client family, and registrations their refusal rule, without reporting them",
    targets: {
      cloud: managedCloud,
      "self-host": na("Cloud OAuth token endpoint instrumentation."),
      local: na("Local has no hosted OAuth token endpoint."),
    },
  },
  authObservability: {
    file: "auth-observability.spec.ts",
    title: "Cloud OAuth callbacks report safe failures and verified sessions with stage traces",
    targets: {
      cloud: managedCloud,
      "self-host": na("Cloud social sign-in instrumentation."),
      local: na("Cloud social sign-in instrumentation."),
    },
  },
  authInvocations: {
    fixtures: "actors",
    file: "auth-invocations.spec.ts",
    title: "Concurrent users read their own sessions",
    targets: {
      cloud: scheduled,
      "self-host": na(
        "Self-host serves Better Auth from one process with its own database; Cloud binds each Worker invocation's connection.",
      ),
      local: na("Local has no hosted sign-in sessions."),
    },
  },
  authCleanupAfterResponse: {
    fixtures: "actors",
    file: "auth-cleanup.spec.ts",
    title:
      "A Better Auth query left running past its response finishes on the request's connection",
    targets: {
      cloud: managedCloud,
      "self-host": na(
        "Self-host serves Better Auth from one process with its own long-lived database pool.",
      ),
      local: na("Local has no hosted sign-in sessions."),
    },
  },
  authCleanupTimeout: {
    fixtures: "actors",
    file: "auth-cleanup.spec.ts",
    title: "A Better Auth query held past the request's cleanup bound is cancelled and reported",
    targets: {
      cloud: managedCloud,
      "self-host": na(
        "Self-host serves Better Auth from one process with its own long-lived database pool.",
      ),
      local: na("Local has no hosted sign-in sessions."),
    },
  },
  authCleanupStalled: {
    fixtures: "actors",
    file: "auth-cleanup.spec.ts",
    title:
      "A Better Auth query whose database stops answering is given up within the cleanup window",
    targets: {
      cloud: managedCloud,
      "self-host": na(
        "Self-host serves Better Auth from one process with its own long-lived database pool.",
      ),
      local: na("Local has no hosted sign-in sessions."),
    },
  },
  clientRejectionReporting: {
    fixtures: "actors",
    file: "client-rejection-reporting.spec.ts",
    title: "client request rejections are recorded on their request span, not as server incidents",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na(
        "This scenario uses hosted APIs; Local records rejections through the same telemetry code.",
      ),
    },
  },
  appEvaluationReporting: {
    fixtures: "actors",
    file: "app-evaluation-reporting.spec.ts",
    title: "app evaluation failures explain the likely cause and still report as incidents",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("The hosted Sentry reporter owns this behavior."),
    },
  },
  mcpOrganizationSpans: {
    fixtures: "actors",
    file: "mcp-organization-spans.spec.ts",
    title:
      "Hosted MCP operation and bearer-check spans name only the caller's own organization and the caller by opaque ID, refused and failed ones included",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("Local has no organizations, so its MCP spans name none."),
    },
  },
  securityObservability: {
    fixtures: "actors",
    file: "security-observability.spec.ts",
    title:
      "Hosted request spans record the client, the credential and why a request was refused, and security actions leave audit records, never a credential",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("Local has no hosted sign-in, API keys or organizations to refuse."),
    },
  },
  organizationRequestSpans: {
    fixtures: "actors",
    file: "organization-request-spans.spec.ts",
    title:
      "Hosted management API request spans name only an organization the caller belongs to, and the caller, never one a refused request asks for",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("Local has no organizations, so its request spans name none."),
    },
  },
  cloudMcpForwardOrganization: {
    fixtures: "actors",
    file: "mcp-organization-spans.spec.ts",
    title:
      "Cloud's gateway names an authenticated MCP request's organization and user on its forward even when the session object never answers",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host serves MCP sessions in its server process, with no gateway hop."),
      local: na("Local serves MCP sessions in its server process, with no gateway hop."),
    },
  },
  mcpTelemetryPrivacy: {
    fixtures: "actors",
    file: "mcp-telemetry-privacy.spec.ts",
    title:
      "MCP tool calls deliver their tool name and outcome, never the caller's arguments, results or names",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na(
        "Local serves the same MCP package; the delivered spans are checked on hosted targets.",
      ),
    },
  },
  observabilityOutcomes: {
    fixtures: "actors",
    file: "observability-outcomes.spec.ts",
    title: "observability retains logical failures, large app traces and unsampled requests",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("This scenario uses hosted APIs; the runtime and collector are shared with Local."),
    },
  },
  toolCallOverhead: {
    fixtures: "actors",
    file: "tool-call-overhead.spec.ts",
    title: "a tool call records its Executor time apart from its upstream wait",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("This scenario uses hosted MCP; the runtime and collector are shared with Local."),
    },
  },
  toolCallOverheadParallel: {
    fixtures: "actors",
    file: "tool-call-overhead.spec.ts",
    title: "concurrent upstream waits count once against a tool call's Executor time",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("This scenario uses hosted MCP; the runtime and collector are shared with Local."),
    },
  },
  toolCallOverheadAuthored: {
    fixtures: "actors",
    file: "tool-call-overhead.spec.ts",
    title: "a tool call's Executor time excludes the app's factory, approval policy and handler",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("This scenario uses hosted MCP; the runtime and collector are shared with Local."),
    },
  },
  toolCallOverheadElicitation: {
    fixtures: "actors",
    file: "tool-call-overhead.spec.ts",
    title: "a person's answer is not Executor time, whether the app or its MCP server asked",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("This scenario uses hosted MCP; the runtime and collector are shared with Local."),
    },
  },
  toolCallOverheadStale: {
    fixtures: "actors",
    file: "tool-call-overhead.spec.ts",
    title: "Executor time flags an app isolate whose clock reads more than its caller waited",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("This scenario uses hosted MCP; the runtime and collector are shared with Local."),
    },
  },
  toolCallOverheadFailure: {
    fixtures: "actors",
    file: "tool-call-overhead.spec.ts",
    title: "a failed tool call still records its Executor time",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("This scenario uses hosted MCP; the runtime and collector are shared with Local."),
    },
  },
  toolCallOverheadCancelled: {
    fixtures: "actors",
    file: "tool-call-overhead.spec.ts",
    title: "a cancelled tool call records no Executor time it could not measure",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("This scenario uses hosted MCP; the runtime and collector are shared with Local."),
    },
  },
  toolCallOverheadApproved: {
    fixtures: "actors",
    file: "tool-call-overhead.spec.ts",
    title: "an approved tool call records its Executor time when it resumes",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("This scenario uses hosted MCP; the runtime and collector are shared with Local."),
    },
  },
  toolCallOverheadServiceInUpstream: {
    fixtures: "actors",
    file: "tool-call-overhead.spec.ts",
    title: "Executor time keeps Executor's cache work inside an upstream session",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("This scenario uses hosted MCP; the runtime and collector are shared with Local."),
    },
  },
  toolCallOverheadOneCacheTrip: {
    fixtures: "actors",
    file: "tool-call-overhead.spec.ts",
    title: "A warm call of a cached MCP tool reads its catalog and the tool in one cache command",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("This scenario uses hosted MCP; the runtime and collector are shared with Local."),
    },
  },
  toolCallOverheadWakeStart: {
    fixtures: "actors",
    file: "tool-call-overhead.spec.ts",
    title: "A supervisor start made by a cold call's wake is reported by that call alone",
    targets: {
      "self-host": na(
        "Self-host's supervisors run in the runner's own process, so its runner sends no wake.",
      ),
      cloud: managedCloud,
      local: na(
        "Local's supervisors run in the runner's own process, so its runner sends no wake.",
      ),
    },
  },
  toolCallOverheadLoader: {
    fixtures: "actors",
    file: "tool-call-overhead.spec.ts",
    title: "Executor time excludes an app's cache loader inside Executor's cache",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("This scenario uses hosted MCP; the runtime and collector are shared with Local."),
    },
  },
  toolCallOverheadBackground: {
    fixtures: "actors",
    file: "tool-call-overhead.spec.ts",
    title: "Executor time excludes a stale cache entry's refresh running beside an upstream wait",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("This scenario uses hosted MCP; the runtime and collector are shared with Local."),
    },
  },
  toolCallOverheadLease: {
    fixtures: "actors",
    file: "tool-call-overhead.spec.ts",
    title: "Executor time excludes waiting on another call's load of the same cache entry",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("This scenario uses hosted MCP; the runtime and collector are shared with Local."),
    },
  },
  toolCallOverheadAuthoredCache: {
    fixtures: "actors",
    file: "tool-call-overhead.spec.ts",
    title: "Executor time excludes an app's own cache methods that Executor's catalog calls",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("This scenario uses hosted MCP; the runtime and collector are shared with Local."),
    },
  },
  toolCallOverheadAuthoredCacheReceiver: {
    fixtures: "actors",
    file: "tool-call-overhead.spec.ts",
    title: "Executor's catalog calls an app's own cache methods on the cache itself",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("This scenario uses hosted MCP; the runtime and collector are shared with Local."),
    },
  },
  toolCallOverheadDatabase: {
    fixtures: "actors",
    file: "tool-call-overhead.spec.ts",
    title: "Executor time covers a tool that writes and reads its SQL database",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("This scenario uses hosted MCP; the runtime and collector are shared with Local."),
    },
  },
  toolCallOverheadDatabaseFacets: {
    fixtures: "actors",
    file: "tool-call-overhead.spec.ts",
    title:
      "Executor time counts a fresh facet for each database call that finds it idle, and overlapping calls share one",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("This scenario uses hosted MCP; the runtime and collector are shared with Local."),
    },
  },
  toolCallOverheadStart: {
    fixtures: "actors",
    file: "tool-call-overhead.spec.ts",
    title: "Executor time does not count the app's work while its isolate starts",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("This scenario uses hosted MCP; the runtime and collector are shared with Local."),
    },
  },
  toolCallOverheadDispatch: {
    fixtures: "actors",
    file: "tool-call-overhead.spec.ts",
    title: "Executor time includes the framework's work around the app's call span",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("This scenario uses hosted MCP; the runtime and collector are shared with Local."),
    },
  },
  appDesktopPages: {
    fixtures: "actors",
    file: "app-desktop-pages.spec.ts",
    appOrigin: true,
    title:
      "an app's menu-bar page and icon build beside its main page, are served after app sign-in, are reported by its location and fail the deploy when invalid, including an icon that is not well-formed XML or declares a DOCTYPE, scripts, embedded content, event handlers or links outside itself",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("Local reports and serves the same pages through its own scenario."),
    },
  },
  serverIdentity: {
    file: "server-identity.spec.ts",
    title:
      "every Executor server answers /.well-known/executor with only its stable server ID, its kind and the origins of its dashboard, API and sign-in, the same from its deployment origin, and a local server answers only the host names it serves, uncached",
    targets: { local: scheduled, "self-host": scheduled, cloud: scheduled },
  },
  desktopSignIn: {
    fixtures: "actors",
    file: "desktop-sign-in.spec.ts",
    managementApps: ["owner"],
    title:
      "a desktop OAuth token reads app locations, which hold only an app's address, name, icon and menu-bar page, and mints one-use session links that sign in the desktop's own browser, and nothing else, not even the app's full record, until revoking it signs those browsers out",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("The desktop pairs with local through /auth/pair."),
    },
  },
  desktopSessionLinkBinding: {
    fixtures: "actors",
    file: "desktop-sign-in.spec.ts",
    title:
      "a desktop session link signs in only a browser holding its binding cookie, and any other attempt burns it",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("The desktop pairs with local through /auth/pair."),
    },
  },
  desktopSessionPinned: {
    fixtures: "actors",
    file: "desktop-sign-in.spec.ts",
    title:
      "a browser session a desktop session link signs in reaches only the organization the desktop was consented to: another of the person's organizations is refused, the organization list holds only that one and it can't create another, while the person's own session still reaches both",
    targets: {
      cloud: scheduled,
      "self-host": na("Self-host holds one organization, so there is no other to refuse."),
      local: na("The desktop pairs with local through /auth/pair."),
    },
  },
  desktopGrantBoundaries: {
    fixtures: "actors",
    file: "desktop-sign-in.spec.ts",
    managementApps: ["owner"],
    title:
      "only loopback IP clients get desktop sign-in, only desktop tokens mint session links, and removal from the organization stops minting",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("The desktop pairs with local through /auth/pair."),
    },
  },
  desktopSessionLinkExpiry: {
    fixtures: "actors",
    file: "desktop-sign-in.spec.ts",
    serverEnvironment: { EXECUTOR_DESKTOP_SESSION_LINK_SECONDS: "2" },
    title: "an expired desktop session link signs no one in",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud's stage keeps the 60-second link lifetime; self-host shortens it to wait it out.",
      ),
      local: na("The desktop pairs with local through /auth/pair."),
    },
  },
  appDesktopClient: {
    fixtures: "actors",
    file: "app-desktop-client.spec.ts",
    appOrigin: true,
    title:
      "an app UI's desktop API reports itself unavailable in a browser tab and maps an installed window's bridge calls, shortcut presses and failures",
    targets: {
      "self-host": scheduled,
      cloud: na("The desktop API runs only in the app's browser bundle; self-host serves it."),
      local: na("The desktop API runs only in the app's browser bundle; self-host serves it."),
    },
  },
  appDesktopInstall: {
    fixtures: "actors",
    file: "app-desktop-install.spec.ts",
    appOrigin: true,
    title:
      "the hosted app page shows the app's own icon, installs, opens and uninstalls an app and sets its desktop permissions through the desktop bridge, keeps them current and manageable without a page, shows only its own desktop account and opens the desktop's own account menu from it, and in a browser offers to open it in the desktop app or download it for this computer, or on a phone or tablet says the desktop app is for Mac and Windows",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local shows the same shared view through localAppDesktopInstall."),
    },
  },
  localAppDesktopInstall: {
    file: "local-app-desktop-install.spec.ts",
    title:
      "the local app page shows the app's own icon, installs, opens and uninstalls an app and sets its desktop permissions through the desktop bridge, keeps them current and manageable without a page, shows only its own desktop account and opens the desktop's own account menu from it, and in a browser offers to open it in the desktop app or download it for this computer, or on a phone or tablet says the desktop app is for Mac and Windows",
    targets: {
      local: scheduled,
      "self-host": na("Hosted app pages are checked by appDesktopInstall."),
      cloud: na("Hosted app pages are checked by appDesktopInstall."),
    },
  },
  localAppDesktopPages: {
    file: "local-app-desktop-pages.spec.ts",
    title: "local app details report the menu-bar page and icon, and the app origin serves both",
    targets: {
      local: scheduled,
      "self-host": na("Hosted desktop pages are checked by appDesktopPages."),
      cloud: na("Hosted desktop pages are checked by appDesktopPages."),
    },
  },
  localExecutorAppDetails: {
    file: "local-app-desktop-pages.spec.ts",
    title:
      "the local server's own Executor app page loads its details, without a page, menu-bar page or icon, and shows its overview",
    targets: {
      local: scheduled,
      "self-host": na("Only local installs its own Executor app."),
      cloud: na("Only local installs its own Executor app."),
    },
  },
  appDomainStatus: {
    fixtures: "actors",
    file: "app-domain-status.spec.ts",
    appOrigin: true,
    title: "app domains show pending setup, retry failures and expose only ready links",
    targets: {
      cloud: scheduled,
      "self-host": na("Cloud provisions team certificates; self-host operators manage TLS."),
      local: na("Local app origins do not provision cloud certificates."),
    },
  },
  appUiFailures: {
    fixtures: "actors",
    file: "app-ui-failures.spec.ts",
    appOrigin: true,
    title: "private app failures stay visible and recover without losing drafts",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted app deploys and browser authentication."),
    },
  },
  appUiFailureTelemetry: {
    fixtures: "actors",
    file: "app-ui-failures.spec.ts",
    appOrigin: true,
    title: "private app crash reports reach the host collector before authored telemetry starts",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted app deploys and browser authentication."),
    },
  },
  executorKeyAccount: {
    fixtures: "actors",
    file: "executor-key-account.spec.ts",
    title:
      "Executor installs each user’s managed key and links it for that user, leaving the shared app as it is",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local uses its configured instance API key."),
    },
  },
  executorManagedKeyRenewed: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "executor-managed-key.spec.ts",
    title:
      "Executor app's managed key revoked on the Tokens page is recreated once by the next management calls from an MCP client",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("Local uses its configured instance API key."),
    },
  },
  executorManagedKeyIneligible: {
    fixtures: "actors",
    managementApps: ["admin"],
    file: "executor-managed-key.spec.ts",
    title:
      "Executor app's managed key is not recreated for a member who may no longer hold one, and its refusal says how to replace it",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("Local uses its configured instance API key."),
    },
  },
  executorManagedKeyOtherApp: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "executor-managed-key.spec.ts",
    title:
      "Executor app's managed key is recreated only for the Executor app's own calls, never for another app its account is linked to, and once for a hundred calls at a time",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("Local uses its configured instance API key."),
    },
  },
  executorManagedKeyAccountDeleted: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "executor-managed-key.spec.ts",
    title:
      "Executor app's managed key is never recreated once its account is deleted, however many calls arrive",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("Local uses its configured instance API key."),
    },
  },
  executorManagedKeyTwoOrganizations: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "executor-managed-key.spec.ts",
    title:
      "Executor app's managed key is recreated only in the organization whose app was refused, for a member of two organizations",
    targets: {
      "self-host": na("Self-host has one organization; its members cannot create another."),
      cloud: managedCloud,
      local: na("Local uses its configured instance API key."),
    },
  },
  executorKeyReconnectDuringRenewal: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "executor-managed-key-locks.spec.ts",
    title:
      "A member's own token reconnected into the Executor app's key account while its renewal commits never takes the renewal's generation",
    targets: {
      cloud: managedCloud,
      "self-host": na(
        "Self-host's single PGlite connection runs one transaction at a time, and its database cannot be written beside the server.",
      ),
      local: na("Local uses its configured instance API key."),
    },
  },
  executorKeyNameNotMarking: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "executor-managed-key-locks.spec.ts",
    title:
      "A token that already bears the Executor app's key name stays an ordinary token on the Tokens page and is never recreated",
    targets: {
      cloud: managedCloud,
      "self-host": na(
        "Self-host's single PGlite connection runs one transaction at a time, and its database cannot be written beside the server.",
      ),
      local: na("Local uses its configured instance API key."),
    },
  },
  executorKeyExistingOrFailedRenewal: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "executor-managed-key-locks.spec.ts",
    title:
      "A disabled Executor app key is never recreated, an expired one is recreated once its refusal deletes it, and a renewal that fails after minting leaves no key and is not repeated",
    targets: {
      cloud: managedCloud,
      "self-host": na(
        "Self-host's single PGlite connection runs one transaction at a time, and its database cannot be written beside the server.",
      ),
      local: na("Local uses its configured instance API key."),
    },
  },
  executorKeyOrganizationChecked: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "executor-managed-key.spec.ts",
    title:
      "Executor app's managed key replacement is refused when its organization is a name or out of the token's reach",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("Local uses its configured instance API key."),
    },
  },
  executorCustomization: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "executor-customization.spec.ts",
    title: "Executor customization preserves personal accounts through the browser and MCP",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("Local uses its configured instance API key."),
    },
  },
  executorOrganizationDefault: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "executor-organization-default.spec.ts",
    title: "Executor platform operations default to the managed key's organization over MCP",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local management routes have no organization."),
    },
  },
  teamInstallationFromRequest: {
    fixtures: "actors",
    provisioning: "observed",
    file: "team-installation.spec.ts",
    title: "A new Cloud team's Executor app is installed with nothing left pending",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host installs teams from its own provisioning worker."),
      local: na("Local uses its configured instance and has no teams."),
    },
  },
  teamInstallationConcurrent: {
    fixtures: "actors",
    file: "team-installation.spec.ts",
    title:
      "Request and workflow attempts at one team leave one Executor app and one linked key each",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host runs each provisioning job once, on its single worker."),
      local: na("Local uses its configured instance and has no teams."),
    },
  },
  executorInstallationLoading: {
    fixtures: "actors",
    file: "executor-key-account.spec.ts",
    title: "Executor installation shows progress and preserves search through failure and retry",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local uses its configured instance API key."),
    },
  },
  executorAppCardAccount: {
    fixtures: "actors",
    file: "executor-key-account.spec.ts",
    title: "Executor app card shows the current user's linked account",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local uses its configured instance API key."),
    },
  },
  executorKeyUnlinkSticks: {
    fixtures: "actors",
    file: "executor-key-account.spec.ts",
    managementApps: ["admin"],
    title: "A member's unlinked managed Executor key stays unlinked through reads and redeploys",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("Local uses its configured instance API key."),
    },
  },
  executorAppSetupLeavesVersion: {
    fixtures: "actors",
    legacyStorage: true,
    file: "executor-key-account.spec.ts",
    managementApps: ["owner", "admin"],
    title:
      "A member joining links their Executor key without redeploying the organization's Executor app",
    targets: {
      "self-host": scheduled,
      cloud: na("Recording Executor's installed version writes the runner-owned product database."),
      local: na("Local uses its configured instance API key."),
    },
  },
  sharedAuthorization: {
    fixtures: "actors",
    file: "shared-authorization.spec.ts",
    title: "API grants enforce exact tool selection and audience boundaries",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario checks hosted API and MCP parity."),
    },
  },
  apiGrantRestrictions: {
    fixtures: "actors",
    file: "api-grant-restrictions.spec.ts",
    title: "API grants retain exact selections through deploys, refresh and live narrowing",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("Hosted OAuth grant scenario"),
    },
  },
  liveGrantRestrictions: {
    fixtures: "actors",
    file: "mcp-grant-restrictions.spec.ts",
    title: "MCP grants retain exact selections through deploys and live narrowing",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("This scenario checks hosted API and MCP parity."),
    },
  },
  grantEntryAccounts: {
    fixtures: "actors",
    file: "mcp-grant-restrictions.spec.ts",
    title: "MCP grants check each tool and its accounts against the same entry",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local grants come from scoped connections, which list each app once."),
    },
  },
  grantEntryManyAccounts: {
    fixtures: "actors",
    file: "mcp-grant-restrictions.spec.ts",
    title:
      "MCP discovery lists a grant entry's tools only while the entry permits every linked account a call uses",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local grants come from scoped connections, which list each app once."),
    },
  },
  scopedConnectionAccess: {
    fixtures: "actors",
    file: "mcp-connections.spec.ts",
    title:
      "Scoped connections issue their own MCP URL and follow live edits, read-only rules and revocation",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local connections are covered by the local scoped connection scenario."),
    },
  },
  scopedConnectionAccounts: {
    fixtures: "actors",
    file: "mcp-connections.spec.ts",
    title: "Scoped connections run apps only as the selected accounts and link bare accounts",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted app account links and account sharing."),
    },
  },
  scopedConnectionLinkSwappedMidExecution: {
    fixtures: "actors",
    file: "mcp-connections.spec.ts",
    title:
      "a scoped connection refuses a call that runs with an account linked in place of the granted one during an execution, as the grant not allowing that account",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local covers the same case with its own MCP connection routes."),
    },
  },
  scopedConnectionConsent: {
    fixtures: "actors",
    file: "mcp-connections.spec.ts",
    title: "Scoped connection consent rejects other users and other organizations",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has one operator and no organizations."),
    },
  },
  scopedConnectionDashboard: {
    fixtures: "actors",
    file: "mcp-connections.spec.ts",
    title: "Members create and revoke a scoped connection from the dashboard",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("The shared connections page is exercised through the hosted dashboard."),
    },
  },
  grantChoiceConnection: {
    fixtures: "actors",
    file: "mcp-grant-choice.spec.ts",
    title:
      "Sign-in chooses a connection at the plain MCP URL, and its grant reaches only that connection at any address",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local consent with grant settings is covered by localGrantChoice."),
    },
  },
  grantChoiceBrowserMode: {
    fixtures: "actors",
    file: "mcp-grant-choice.spec.ts",
    title:
      "Sign-in chooses browser approval at the plain MCP URL, and an address naming model mode still asks in the browser",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local consent with grant settings is covered by localGrantChoice."),
    },
  },
  grantChoiceRefusals: {
    fixtures: "actors",
    file: "mcp-grant-choice.spec.ts",
    title:
      "Grant settings naming another user's, a revoked or another organization's connection, or an API grant, are refused",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has one operator and no organizations."),
    },
  },
  mcpWhoamiHosted: {
    fixtures: "actors",
    file: "mcp-grant-choice.spec.ts",
    title:
      "MCP whoami describes an all-apps grant and a PAT, and answers without a credential with the MCP challenge",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local whoami is covered by localGrantChoice."),
    },
  },
  signInPageDefault: {
    fixtures: "actors",
    file: "mcp-sign-in-page.spec.ts",
    title:
      "The sign-in page shows organization, access and approvals as rows, and approves every app automatically by default",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local sign-in offers no access choice; localSignInPage covers its page."),
    },
  },
  signInPageConnection: {
    fixtures: "actors",
    file: "mcp-sign-in-page.spec.ts",
    title:
      "Choosing a connection on the sign-in page lists its apps by name, and the credential reaches only that connection",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local sign-in offers no access choice; localSignInPage covers its page."),
    },
  },
  signInPageBrowserApprovals: {
    fixtures: "actors",
    file: "mcp-sign-in-page.spec.ts",
    title:
      "Choosing In your browser on the sign-in page sends the credential's approvals to the browser",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local sign-in offers no access choice; localSignInPage covers its page."),
    },
  },
  signInPageConnectionUrl: {
    fixtures: "actors",
    file: "mcp-sign-in-page.spec.ts",
    title:
      "A connection's URL preselects it on the sign-in page, and the person can choose another",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local sign-in offers no access choice; localSignInPage covers its page."),
    },
  },
  signInPageNewConnection: {
    fixtures: "actors",
    file: "mcp-sign-in-page.spec.ts",
    title:
      "New connection opens the editor in a new tab, and the connection created there is chosen on return",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local sign-in offers no access choice; localSignInPage covers its page."),
    },
  },
  signInPageDevice: {
    fixtures: "actors",
    file: "mcp-sign-in-page.spec.ts",
    title:
      "The device page offers the sign-in page's access and approval choices, and the device's credential follows them",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local sign-in offers no access choice; localSignInPage covers its page."),
    },
  },
  signInPageConnectionsLoading: {
    fixtures: "actors",
    file: "mcp-sign-in-page.spec.ts",
    title:
      "The sign-in page shows the Access value while connections load in its menu, shows a failure with retry in the menu, keeps choices and still connects with the preselected access",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local sign-in offers no access choice; localSignInPage covers its page."),
    },
  },
  localEarlyConsentDecision: {
    file: "local-mcp-sign-in-page.spec.ts",
    title:
      "Local's MCP consent page holds Connect pressed before it is interactive and approves the client after hydration",
    targets: {
      local: scheduled,
      "self-host": na("Self-host runs its own early consent scenario."),
      cloud: na("Cloud runs its own early consent scenario, on its role hosts."),
    },
  },
  localSignInPage: {
    file: "local-mcp-sign-in-page.spec.ts",
    title:
      "Local sign-in shows its access as a plain row and its approvals as a menu, with Cancel and Connect",
    targets: {
      local: scheduled,
      "self-host": na("Hosted sign-in is covered by the signInPage scenarios."),
      cloud: na("Hosted sign-in is covered by the signInPage scenarios."),
    },
  },
  localGrantChoice: {
    file: "local-mcp-grant-choice.spec.ts",
    title:
      "Local consent accepts grant settings, the grant reaches only its chosen connection at any address, and whoami describes it",
    targets: {
      local: scheduled,
      "self-host": na("Hosted grant settings are covered by the grantChoice scenarios."),
      cloud: na("Hosted grant settings are covered by the grantChoice scenarios."),
    },
  },
  grantModeBackfill: {
    fixtures: "actors",
    legacyStorage: true,
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report" },
    file: "mcp-grant-modes.spec.ts",
    title:
      "An MCP grant stored without an approval mode serves its consent's mode, and data step 11 stores it",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
      local: na("Local grants without a mode are covered by localGrantModeBackfill."),
    },
  },
  localGrantModeBackfill: {
    legacyStorage: true,
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report" },
    file: "local-mcp-grant-modes.spec.ts",
    title:
      "A local MCP grant stored without an approval mode serves its consent's mode, and data step 11 stores it",
    targets: {
      local: scheduled,
      "self-host": na("Hosted grants without a mode are covered by grantModeBackfill."),
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
    },
  },
  localScopedConnections: {
    file: "local-mcp-connections.spec.ts",
    title: "Local scoped connections limit an OAuth client to their tools and revoke it",
    targets: {
      local: scheduled,
      "self-host": na("Hosted connections are covered by the hosted scoped connection scenarios."),
      cloud: na("Hosted connections are covered by the hosted scoped connection scenarios."),
    },
  },
  localScopedSearch: {
    file: "local-mcp-connections.spec.ts",
    title:
      "Local scoped connections search only the tools they name, and pages count no hidden tool",
    targets: {
      local: scheduled,
      "self-host": na(
        "Hosted grants narrow search the same way; scopedConnectionAccess searches under a read-only rule.",
      ),
      cloud: na(
        "Hosted grants narrow search the same way; scopedConnectionAccess searches under a read-only rule.",
      ),
    },
  },
  localScopedLazyReach: {
    file: "local-mcp-connections.spec.ts",
    title:
      "Local scoped connections reach no hidden tool through CodeMode's search() or dynamic access to tools",
    targets: {
      local: scheduled,
      "self-host": na(
        "Hosted grants narrow listings and search the same way; the lazy paths are shared.",
      ),
      cloud: na(
        "Hosted grants narrow listings and search the same way; the lazy paths are shared.",
      ),
    },
  },
  localOAuthTokenLimit: {
    file: "local-oauth-token-limit.spec.ts",
    title:
      "A local MCP client whose token requests keep failing does not stop another local client getting its tokens",
    targets: {
      local: scheduled,
      "self-host": na("Self-host limits token requests by each caller's own address."),
      cloud: na("Cloud limits token requests by each caller's own address."),
    },
  },
  localMcpOAuthWithoutResource: {
    file: "local-mcp-connections.spec.ts",
    title: "Local MCP OAuth without a resource parameter grants the plain /mcp URL",
    targets: {
      local: scheduled,
      "self-host": na("Hosted consent is covered by mcpOAuthWithoutResource."),
      cloud: na("Hosted consent is covered by mcpOAuthWithoutResource."),
    },
  },
  localMcpOfflineGrantOutlivesSession: {
    file: "local-mcp-connections.spec.ts",
    title:
      "Local MCP clients with offline access keep working after the session that approved them expires",
    targets: {
      local: scheduled,
      "self-host": na("Hosted's own scenario is mcpOfflineGrantOutlivesSession."),
      cloud: na(
        "Not run on Cloud: the hosted scenario mcpOfflineGrantOutlivesSession advances the wall clock and runs on self-host only.",
      ),
    },
  },
  bearerAuthRefusals: {
    fixtures: "actors",
    file: "bearer-auth-refusals.spec.ts",
    title: "MCP and API bearer authentication refuses every stored state Better Auth refuses",
    targets: {
      cloud: managedCloud,
      "self-host": na(
        "Stored-row cases write the product database directly; self-host's PGlite lives inside its workerd product object. Both hosts run the same bearer statement.",
      ),
      local: na("Local uses its instance credential."),
    },
  },
  bearerAuthStatements: {
    fixtures: "actors",
    file: "bearer-auth-statements.spec.ts",
    title: "MCP and API bearer authentication reads its grant in one SQL statement",
    targets: {
      "self-host": scheduled,
      cloud: na("This scenario reads SQL spans from the self-host collector."),
      local: na("Local uses its instance credential."),
    },
  },
  searchStatements: {
    fixtures: "actors",
    file: "search-statements.spec.ts",
    title:
      "MCP search reads every app's discovery state in statements that do not grow with the apps",
    targets: {
      "self-host": scheduled,
      cloud: na("This scenario reads SQL spans from the self-host collector."),
      local: na("Local has no hosted organization policies."),
    },
  },
  selfHostAppsTodayPageRequests: {
    fixtures: "actors",
    file: "self-host-apps-today-page-and-git.spec.ts",
    newFormat: true,
    title:
      "on self-host, a today's-format app's dashboard page makes the base's API requests and asks the app host nothing, and neither does a today's app saved but never deployed, nor the Apps page while the organization has only today's apps",
    targets: {
      "self-host": fromSourceOnly(
        "The released image runs no telemetry collector, and this scenario counts the page's statements from its requests' spans.",
      ),
      local: na(
        "Local's dashboard reads the app host only for format next, pinned by localAppsAccountHookFailures.",
      ),
      cloud: na("Cloud's page is cloudAppsDashboardFormat."),
    },
  },
  selfHostAppsTodayDistInGit: {
    fixtures: "actors",
    file: "self-host-apps-today-page-and-git.spec.ts",
    newFormat: true,
    title:
      "on self-host, a today's-format app that commits ui/dist/ to its Git source gets the base's answers to the commit and the deploy, with the same reads of its source, for text files and for a binary one",
    targets: {
      "self-host": fromSourceOnly(
        "The released image runs no telemetry collector, and this scenario compares its reads of the source from the request's spans.",
      ),
      local: na("Local reads Git source through the same reader; self-host proves it."),
      cloud: na("Cloud's Git reader is cloudflare-git, proven by its own comparison."),
    },
  },
  selfHostAppsRemoveStaleClaim: {
    fixtures: "actors",
    file: "self-host-apps-remove-stale-claim.spec.ts",
    newFormat: true,
    appOrigin: true,
    title:
      "on self-host, removing an app that has both a version in today's format and a running new-format deployment, as a rollback to the last release leaves it, rings its linked account's unlink hook, leaves nothing loaded or waking on the app host, and its address answers as one that names no app",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_SKIP_FORMAT_CLAIM: "true" },
    targets: {
      "self-host": fromSourceOnly(
        "The released image does not read the e2e switch that stands in for the last release (EXECUTOR_TEST_APPS_HOST_SKIP_FORMAT_CLAIM, read only by self-host's Bun entry), so it refuses the stale claim this scenario has to make.",
      ),
      local: na("Self-host proves the removal; local runs the same app host wrapper."),
      cloud: na("Cloud's app host has no switch that stands in for the last release."),
    },
  },
  selfHostAppsTodayWithoutHost: {
    fixtures: "actors",
    file: "self-host-apps-today-without-host.spec.ts",
    newFormat: true,
    appOrigin: true,
    title:
      "with the app host unreachable, a today's-format app with a version lists, opens, serves its page at its own address, takes a tool call and deploys a new version, asking nothing of the app host",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_UNREACHABLE: "true" },
    targets: {
      "self-host": fromSourceOnly(
        "The released image reads neither the e2e switch that makes its app host unreachable (EXECUTOR_TEST_APPS_HOST_UNREACHABLE, read only by self-host's Bun entry) nor a telemetry collector, and this scenario needs both.",
      ),
      cloud: na("Cloud's app host is a Worker binding, not a process this switch reaches."),
      local: na("Local's app host has its own unreachable scenario."),
    },
  },
  localAppsToolCallStatements: {
    file: "local-apps-tool-call-statements.spec.ts",
    newFormat: true,
    title:
      "on local, a warm call of a new-format app's tool and of a today's-format app's tool, and the first new-format call after its deploy, each with its statements inside the call and for its whole request",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsToolCallStatements counts self-host."),
      cloud: na("A count from the local collector's spans."),
    },
  },
  localAppsDeployedShown: {
    file: "apps-deployed-shown.spec.ts",
    newFormat: true,
    title:
      "on local, every road that shows an app or a list of apps names a deployed new-format app's deployment in hostDeployment and leaves its activeVersion null, the deploy answer keeping its version, a today's app's entry is unchanged, and a new-format app's two account lists answer in today's shape while a today's app's answer as before",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsDeployedShown is the self-host scenario."),
      cloud: na("A local and self-host check of what each road shows."),
    },
  },
  selfHostAppsGraphqlMembers: {
    fixtures: "actors",
    file: "self-host-apps-graphql.spec.ts",
    newFormat: true,
    title:
      "an app's GraphQl.tools part introspects as each member: two members of one organisation each find through search only the root fields their own key sees, a query and a mutation run with the caller's key and never introspect, and a member cannot call a field only the owner's key has",
    targets: {
      "self-host": scheduled,
      local: na("A member is a self-host concept; local has one operator."),
      cloud: na("Cloud has its own scenario: cloudAppsGraphqlMembers."),
    },
  },
  cloudAppsGraphqlMembers: {
    fixtures: "actors",
    appOrigin: true,
    file: "cloud-apps-graphql.spec.ts",
    newFormat: true,
    title:
      "on Cloud an app's GraphQl.tools part introspects as each member: two members of one organisation each find through search only the root fields their own key sees on an endpoint served by another app, a query and a mutation run with the caller's key and never introspect, and a member cannot call a field only the owner's key has",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsGraphqlTools covers local."),
      "self-host": na("selfHostAppsGraphqlMembers covers self-host."),
    },
  },
  localAppsGraphqlTools: {
    file: "local-apps-graphql.spec.ts",
    newFormat: true,
    title:
      "an app's GraphQl.tools part: the operator links a key, finds the endpoint's queries and mutations through search, and calls a query with a selection and a mutation, each sent with the linked key and neither introspecting; in automatic mode a query the app asks about is asked and reaches nothing before it is approved",
    targets: {
      local: scheduled,
      "self-host": na("Self-host covers GraphQl.tools with two members."),
      cloud: na("Cloud has its own scenario: cloudAppsGraphqlMembers."),
    },
  },
  cloudAppsOpenapiTools: {
    fixtures: "actors",
    file: "cloud-apps-openapi.spec.ts",
    newFormat: true,
    appOrigin: true,
    title:
      "on Executor Cloud a Stripe-shaped new-format app's OpenAPI document becomes its tools: the deploy fetches and stores the document once from a stand-in app, and a member's agent finds only the allowed operations and calls a GET and a POST with the app account's key, never fetching the document again, while a redirect to another app's origin reaches nothing there",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsHostOpenapiTools is the local twin."),
      "self-host": na("selfHostAppsOpenapiTools is the self-host twin."),
    },
  },
  selfHostAppsOpenapiTools: {
    fixtures: "actors",
    file: "self-host-apps-openapi.spec.ts",
    newFormat: true,
    title:
      "a Stripe-shaped new-format app's OpenAPI document becomes its tools on self-host: the deploy fetches and stores the document once, and a member's agent finds only the allowed operations and calls a GET and a POST with the app account's key, never fetching the document again, while a redirect to another origin reaches nothing there",
    targets: {
      "self-host": scheduled,
      local: na("localAppsHostOpenapiTools covers local."),
      cloud: na("cloudAppsOpenapiTools is the Cloud twin."),
    },
  },
  selfHostAppsMemberListsApart: {
    fixtures: "actors",
    file: "self-host-apps-member-lists.spec.ts",
    newFormat: true,
    title:
      "two members of one organisation each reach only their own remote MCP tools through search, describe and call, and two members with the same list have it stored once",
    targets: {
      "self-host": scheduled,
      local: na("A member is a self-host concept; local has one operator."),
      cloud: na("Cloud's own scenario keeps two organisations' lists apart."),
    },
  },
  cloudAppsMemberListShowsWhatFits: {
    fixtures: "actors",
    file: "cloud-apps-member-list-fits.spec.ts",
    newFormat: true,
    title:
      "on Cloud, a member's list of 10,001 tools under the default caps shows 10,000 in search and says one is not shown, and the 10,001st, not found by search, is called by name and answers from the upstream",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsHostMemberListShowsWhatFits covers local."),
      "self-host": na("selfHostAppsMemberListShowsWhatFits covers self-host."),
    },
  },
  cloudAppsMemberListsTwoOrganisations: {
    fixtures: "actors",
    file: "cloud-apps-member-lists.spec.ts",
    newFormat: true,
    title:
      "members of two organisations whose apps front the same remote MCP server, kept in a third organisation, each search, describe and call only their own tools, and neither organisation's search finds the other's",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Two organisations are a Cloud scenario; local has one operator."),
      "self-host": na(
        "Self-host keeps two members of one organisation apart; Cloud keeps two organisations apart.",
      ),
    },
  },
  selfHostAppsPerCallApprovalEvicted: {
    fixtures: "actors",
    file: "self-host-apps-member-lists.spec.ts",
    newFormat: true,
    title:
      "in automatic mode a remote tool the app asks about is asked when it is called by its exact name, through call and through execute, both before the member's tools are listed and after another member's list has evicted the member's, and nothing reaches the remote before it is approved",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_MEMBER_LIST_LIMITS: JSON.stringify({
        toolsPerList: 5_000,
        bytesPerList: 4 * 1024 * 1024,
        listsPerDeployment: 64,
        bytesPerDeployment: 256 * 1024 * 1024,
        membersPerDeployment: 1,
      }),
    },
    targets: {
      "self-host": scheduled,
      local: na(
        "Eviction needs two members; localAppsHostPerCallApprovalUnlisted covers the cold call on local.",
      ),
      cloud: na(
        "Approvals and the member caps are the gateway's and the control plane's, shared by every host; self-host covers them.",
      ),
    },
  },
  selfHostAppsMemberRowsEvicted: {
    fixtures: "actors",
    file: "self-host-apps-member-lists.spec.ts",
    newFormat: true,
    title:
      "with one member row allowed per deployment, a second member's list evicts the least recently used member's row and its now unused list, and that member's next search lists their own tools again",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_MEMBER_LIST_LIMITS: JSON.stringify({
        toolsPerList: 5_000,
        bytesPerList: 4 * 1024 * 1024,
        listsPerDeployment: 64,
        bytesPerDeployment: 256 * 1024 * 1024,
        membersPerDeployment: 1,
      }),
    },
    targets: {
      "self-host": scheduled,
      local: na("Eviction needs two members; local has one operator."),
      cloud: na("The caps are the control plane's, shared by every host; self-host covers them."),
    },
  },
  selfHostAppsMemberListsEvicted: {
    fixtures: "actors",
    file: "self-host-apps-member-lists.spec.ts",
    newFormat: true,
    title:
      "with one distinct list allowed per deployment, a second member's different list evicts the least recently used list and the member rows naming it, and that member's next search lists their own tools again",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_MEMBER_LIST_LIMITS: JSON.stringify({
        toolsPerList: 5_000,
        bytesPerList: 4 * 1024 * 1024,
        listsPerDeployment: 1,
        bytesPerDeployment: 256 * 1024 * 1024,
        membersPerDeployment: 2_000,
      }),
    },
    targets: {
      "self-host": scheduled,
      local: na("Eviction needs two members; local has one operator."),
      cloud: na("The caps are the control plane's, shared by every host; self-host covers them."),
    },
  },
  selfHostAppsPerCallApprovalLate: {
    fixtures: "actors",
    file: "self-host-apps-member-lists.spec.ts",
    newFormat: true,
    title:
      "on the self-host image, where the app runs beside Executor, a listed read whose approval function answers allow only after the five seconds Executor waits is offered for approval in automatic mode, and nothing reaches the remote",
    targets: {
      "self-host": scheduled,
      local: na("localAppsHostPerCallApprovalLate runs it on local."),
      cloud: na("Approvals are the gateway's, shared by every host; local and self-host cover it."),
    },
  },
  selfHostAppsMemberListWrittenWhileEvicting: {
    fixtures: "actors",
    file: "self-host-apps-member-lists.spec.ts",
    newFormat: true,
    title:
      "a member's list stored while another member's list is stored and evicts keeps its contents: the first member's next search uses the stored list and does not list again",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_MEMBER_POINTER_PAUSE: "6 seconds" },
    targets: {
      "self-host": scheduled,
      local: na("Two members storing at once needs two members; local has one operator."),
      cloud: na(
        "The member lists are the control plane's, shared by every host; self-host covers them.",
      ),
    },
  },
  selfHostAppsMemberListIndexedAfterEviction: {
    fixtures: "actors",
    file: "self-host-apps-member-lists.spec.ts",
    newFormat: true,
    title:
      "a member's refresh that finds its list already stored, while another member's list evicts that list before the refresh writes it again, leaves the list searchable: the first member's next search shows their tools",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_MEMBER_REFRESH_MS: "1000",
      EXECUTOR_TEST_APPS_HOST_MEMBER_REFRESH_PAUSE: "8 seconds",
      EXECUTOR_TEST_APPS_HOST_MEMBER_LIST_LIMITS: JSON.stringify({
        toolsPerList: 5_000,
        bytesPerList: 4 * 1024 * 1024,
        listsPerDeployment: 1,
        bytesPerDeployment: 256 * 1024 * 1024,
        membersPerDeployment: 2_000,
      }),
    },
    targets: {
      "self-host": scheduled,
      local: na("Eviction by another member needs two members; local has one operator."),
      cloud: na(
        "The member lists are the control plane's, shared by every host; self-host covers them.",
      ),
    },
  },
  selfHostAppsMemberListShowsWhatFits: {
    fixtures: "actors",
    file: "self-host-apps-member-lists.spec.ts",
    newFormat: true,
    title:
      "on self-host, a member's list of 10,001 tools under the default caps shows 10,000 in search and says one is not shown, and the 10,001st, not found by search, is called by name and reaches the upstream",
    targets: {
      "self-host": scheduled,
      local: na("localAppsHostMemberListShowsWhatFits covers local."),
      cloud: na("cloudAppsMemberListShowsWhatFits covers Cloud."),
    },
  },
  selfHostAppsPerCallAllowCapped: {
    fixtures: "actors",
    file: "self-host-apps-member-lists.spec.ts",
    newFormat: true,
    title:
      "on self-host, a write a new-format app's per-call approval allows runs unasked for a caller whose approvals the model answers, and is still asked for a caller whose approvals must be answered in Executor, as a grant that requires approval in Executor makes them",
    targets: {
      "self-host": scheduled,
      local: na(
        "A grant that requires approval in Executor is an organisation's policy; self-host covers it.",
      ),
      cloud: na("Approvals are the gateway's, shared by every host; self-host covers the policy."),
    },
  },
  selfHostAppsMemberListsEvictedByBytes: {
    fixtures: "actors",
    file: "self-host-apps-member-lists.spec.ts",
    newFormat: true,
    title:
      "with one byte of member lists allowed per deployment, a second member's list is kept and evicts the least recently used list and the member rows naming it, and that member's next search lists their own tools again",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_MEMBER_LIST_LIMITS: JSON.stringify({
        toolsPerList: 10_000,
        bytesPerList: 4 * 1024 * 1024,
        listsPerDeployment: 512,
        bytesPerDeployment: 1,
        membersPerDeployment: 10_000,
      }),
    },
    targets: {
      "self-host": scheduled,
      local: na("Eviction needs two members; local has one operator."),
      cloud: na("The caps are the control plane's, shared by every host; self-host covers them."),
    },
  },
  selfHostAppsRelinkedAccount: {
    fixtures: "actors",
    file: "self-host-apps-relinked.spec.ts",
    newFormat: true,
    title:
      "once a member replaces their linked account, .of(userId) resolves the new one at once for a tool, a new workflow and a workflow rerun with appRuns.rerun, and a completed workflow asked again by its id answers the result it stored",
    targets: {
      "self-host": scheduled,
      local: na("A member is a self-host concept; local has one operator."),
      cloud: na("A self-host reproduction."),
    },
  },
  selfHostAppsDeployedShown: {
    fixtures: "actors",
    file: "apps-deployed-shown.spec.ts",
    newFormat: true,
    title:
      "on self-host, every road that shows an app or a list of apps names a deployed new-format app's deployment in hostDeployment and leaves its activeVersion null, the deploy answer keeping its version, a today's app's entry is unchanged, and a new-format app's two account lists answer in today's shape while a today's app's answer as before",
    targets: {
      "self-host": scheduled,
      local: na("localAppsDeployedShown is the local scenario."),
      cloud: na("A local and self-host check of what each road shows."),
    },
  },
  selfHostAppsToolCallStatements: {
    fixtures: "actors",
    file: "self-host-apps-tool-call-statements.spec.ts",
    newFormat: true,
    title:
      "a warm call of a new-format app's tool makes six statements, taking its deployment from its request's discovery, reads no row twice and writes only the key's last use and its own record, the same with twenty new-format apps in the organization as with one",
    targets: {
      "self-host": fromSourceOnly(
        "The released image runs no telemetry collector, and this scenario counts a call's statements from the request's spans.",
      ),
      cloud: na("This scenario reads SQL spans from the self-host collector."),
      local: na("Local has no hosted organization policies."),
    },
  },
  selfHostAppsToolCallRefusals: {
    fixtures: "actors",
    file: "self-host-apps-tool-call-statements.spec.ts",
    newFormat: true,
    title:
      "a new-format app called by its name or its id by a member without access or through a grant that leaves it out gets exactly an unknown app's answer and statements, the call after access is removed is refused, answering an approval after access is removed gets a deleted app's answer and statements, a question as many statements and the same answer, with today's access read the one that differs, and a question answered after a restart an unknown app's answer, and a grant of only read-only tools takes the full check",
    targets: {
      "self-host": fromSourceOnly(
        "The released image runs no telemetry collector, and this scenario compares refused calls' statements from the request's spans.",
      ),
      cloud: na("This scenario reads SQL spans from the self-host collector."),
      local: na("Local has no hosted organization policies."),
    },
  },
  toolCallStatements: {
    fixtures: "actors",
    file: "tool-call-statements.spec.ts",
    title:
      "An MCP tool call checks its access and links in one statement and its caller in one more",
    targets: {
      "self-host": scheduled,
      cloud: na("This scenario reads SQL spans from the self-host collector."),
      local: na("Local has no hosted organization policies."),
    },
  },
  toolCallHeldCheck: {
    fixtures: "actors",
    file: "tool-call-held-check.spec.ts",
    title:
      "a tool call whose read-only check waits on the app runs the links and credentials saved meanwhile",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Holds the app's listing on a loopback resource; Cloud app Workers fetch through one fixed service binding.",
      ),
      local: na("Local has no hosted organization policies."),
    },
  },
  toolCallHeldAccess: {
    fixtures: "actors",
    file: "tool-call-held-check.spec.ts",
    title:
      "a tool call runs the links and the key or OAuth account saved while its access check waits",
    targets: {
      "self-host": scheduled,
      cloud: na("The statement hold is mounted by the self-host test entry point."),
      local: na("Local has no hosted organization policies."),
    },
  },
  toolCallHeldKindSwap: {
    fixtures: "actors",
    file: "tool-call-held-check.spec.ts",
    title:
      "a read-only grant refuses a call whose linked account is replaced, while its check waits, by one with which the tool is a mutation, and the mutation does not run",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Holds the app's listing on a loopback resource; Cloud app Workers fetch through one fixed service binding.",
      ),
      local: na("Local has no hosted organization policies."),
    },
  },
  protocol12UserAccounts: {
    fixtures: "actors",
    file: "app-accounts-upgrade.spec.ts",
    title:
      "a protocol-12 app's accounts are user requirements: each member's call runs with their linked account and a manager cannot link an account to it for everyone",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Hosts read protocol-12 requirements in the shared SDK; Cloud's older-protocol builds share the same adapters.",
      ),
      local: na("Hosted members and managers; Local has its own scenario."),
    },
  },
  localProtocol12UserAccounts: {
    file: "app-accounts-upgrade.spec.ts",
    title:
      "a local protocol-12 app's accounts are user requirements: the call runs with the linked account and linking it as an app link is refused",
    targets: {
      local: scheduled,
      "self-host": na("Hosted members and managers have their own scenario."),
      cloud: na(
        "Not run on Cloud: the hosted scenario protocol12UserAccounts runs on self-host only.",
      ),
    },
  },
  appAccountsStorageUpgrade: {
    fixtures: "actors",
    legacyStorage: true,
    file: "app-accounts-upgrade.spec.ts",
    title:
      "upgrading hosted storage from before app accounts keeps members' links, schedule copies and runs as they were, links nothing for the app, and links an app account afterwards",
    targets: {
      "self-host": scheduled,
      local: na("Local keeps links in its own table; it has its own scenario."),
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
    },
  },
  localAppAccountsStorageUpgrade: {
    legacyStorage: true,
    file: "app-accounts-upgrade.spec.ts",
    title:
      "upgrading local storage from before app accounts keeps the app's links, schedule and runs as they were, links nothing for the app, and links an app account afterwards",
    targets: {
      local: scheduled,
      "self-host": na("Hosted keeps links in its own table; it has its own scenario."),
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
    },
  },
  scopedConnectionAppAccount: {
    fixtures: "actors",
    file: "mcp-connections.spec.ts",
    title:
      "a scoped connection that runs an app without user accounts calls a tool with the account its managers linked for everyone, and neither connections nor grants list that account",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na(
        "Hosted app managers link app accounts through organization routes; local covers its own MCP app link scenario.",
      ),
    },
  },
  toolCallHeldEntrySwap: {
    fixtures: "actors",
    file: "tool-call-held-check.spec.ts",
    title:
      "a grant whose entries permit a tool with one account and another tool with a second refuses the call when the link is replaced by the second while its check waits",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Holds the app's listing on a loopback resource; Cloud app Workers fetch through one fixed service binding.",
      ),
      local: na("Local has no hosted organization policies."),
    },
  },
  cloudMcpObjectPool: {
    fixtures: "actors",
    file: "cloud-database-placement.spec.ts",
    title:
      "Cloud MCP session objects' database pool runs a callback once, holds one connection, and settles abandoned statements off the caller's path",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host uses PGlite, not this PostgreSQL pool."),
      local: na("Local uses PGlite, not this PostgreSQL pool."),
    },
  },
  cloudDatabaseConnectionRepeat: {
    fixtures: "actors",
    file: "cloud-database-placement.spec.ts",
    title:
      "Cloud's database pool runs a statement whose connection the far end dropped once more on a fresh connection, unless it may have changed data or is in a transaction",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host uses PGlite, not this PostgreSQL pool."),
      local: na("Local uses PGlite, not this PostgreSQL pool."),
    },
  },
  toolCallBatch: {
    fixtures: "actors",
    file: "tool-call-batch.spec.ts",
    title:
      "an MCP tool call sends its checks and reads in one batch, reads changed links in one more, and waits for a grant renewed meanwhile",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Reads SQL spans from the self-host collector; cloud-tool-call-batch.spec.ts covers Cloud's batch.",
      ),
      local: na("Local has no hosted organization policies."),
    },
  },
  cloudMcpConcurrentRecheck: {
    fixtures: "actors",
    file: "cloud-concurrent-recheck.spec.ts",
    title:
      "Cloud MCP tool calls made at once with a key whose last use is stale all answer, also the calls that read the key again",
    targets: {
      cloud: na(
        "Its round's contention is not yet certain on a database other scenarios share; see #4420.",
      ),
      "self-host": na("Self-host runs a batch under PGlite's lock, not on a multiplexed pool."),
      local: na("Local MCP sessions use the local database."),
    },
  },
  cloudExportHang: {
    fixtures: "actors",
    file: "cloud-export-hang.spec.ts",
    title:
      "Cloud requests answer and release their database connections while the telemetry export endpoint hangs",
    targets: {
      cloud: managedCloud,
      "self-host": na(
        "Self-host serves its database in-process; it holds no connection to release.",
      ),
      local: na("Local runs no Worker event pool."),
    },
  },
  cloudMcpCallBatch: {
    fixtures: "actors",
    file: "cloud-tool-call-batch.spec.ts",
    title:
      "Cloud MCP tool calls send their checks and reads in one socket write and one snapshot, alone and in parallel, read again in order when a batch fails, and export a log write that outlasts the call without holding a streamed response, also beside a listen stream",
    targets: {
      cloud: managedCloud,
      "self-host": na(
        "Self-host runs a batch under PGlite's lock, which no table lock can stop partway; tool-call-batch.spec.ts covers its batches.",
      ),
      local: na("Local MCP sessions use the local database."),
    },
  },
  toolCallReadAhead: {
    fixtures: "actors",
    file: "tool-call-read-ahead.spec.ts",
    title:
      "an MCP tool call sends its independent reads together and uses none of them before its checks pass",
    targets: {
      "self-host": scheduled,
      cloud: na("The statement hold is mounted by the self-host test entry point."),
      local: na("Local has no hosted organization policies."),
    },
  },
  localMcpGrantRefusals: {
    file: "local-mcp-connections.spec.ts",
    title: "Local MCP names the tool, runs-as target or app a narrowed connection excludes",
    targets: {
      local: scheduled,
      "self-host": na("Hosted grant restrictions are covered by liveGrantRestrictions."),
      cloud: na("Hosted grant restrictions are covered by liveGrantRestrictions."),
    },
  },
  connectionLinkReadAgain: {
    fixtures: "actors",
    file: "connection-link.spec.ts",
    title:
      "agents read a pending connection's sign-in link back, are told to connect a new account after a provider change, and another organization's admin cannot read the link",
    managementApps: ["owner"],
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local issues signed bearer links, not hosted connections."),
    },
  },
  appManagementContractsHosted: {
    fixtures: "actors",
    file: "app-management-contracts.spec.ts",
    title:
      "hosted agents read the apps release, are refused create without files, deploy the documented two-file app, get commit and deploy results as objects, and learn the tool-only app has no UI",
    managementApps: ["owner"],
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("Local runs the same agent programs in its own scenario."),
    },
  },
  appManagementSavesHosted: {
    fixtures: "actors",
    file: "app-management-contracts.spec.ts",
    title:
      "hosted agents see the files a save removed and restore them, are refused a file inside a file or a path that is not Unicode, and get bounded lists of many removed files",
    managementApps: ["owner"],
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("Local runs the same agent programs in its own scenario."),
    },
  },
  appManagementContractsLocal: {
    file: "app-management-contracts.spec.ts",
    title:
      "local agents read the apps release, are refused create without files, deploy the documented two-file app, get commit and deploy results as objects, see the files a commit removed, and are refused a file inside a file",
    targets: {
      local: scheduled,
      "self-host": na("Hosted organizations run the same agent programs in their own scenario."),
      cloud: na("Hosted organizations run the same agent programs in their own scenario."),
    },
  },
  patMcp: {
    fixtures: "actors",
    file: "pat-mcp.spec.ts",
    title: "PATs authenticate MCP in model and native modes with organization access",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local uses its instance credential."),
    },
  },
  patMcpRoles: {
    fixtures: "actors",
    file: "pat-mcp.spec.ts",
    title: "PAT MCP clients recheck current organization roles without reconnecting",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("Local has no personal access tokens."),
    },
  },
  patMcpApprovals: {
    fixtures: "actors",
    file: "pat-mcp.spec.ts",
    title: "PAT MCP approvals bind continuations to the token and enforce live revocation",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no personal access tokens."),
    },
  },
  localMcpResumeAcrossSessions: {
    file: "local-mcp-connections.spec.ts",
    title: "Local MCP model-mode resume continues from a new MCP session of the same grant only",
    targets: {
      local: scheduled,
      "self-host": na("Hosted products cover the same partition in patMcpResumeAcrossSessions."),
      cloud: na("Hosted products cover the same partition in patMcpResumeAcrossSessions."),
    },
  },
  patMcpResumeAcrossSessions: {
    fixtures: "actors",
    file: "pat-mcp.spec.ts",
    title: "PAT MCP model-mode resume continues from a new MCP session of the same token only",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no personal access tokens."),
    },
  },
  patMcpRenamedOrganization: {
    fixtures: "actors",
    file: "pat-mcp.spec.ts",
    title: "PAT MCP calls keep their organization when its slug is renamed mid-request",
    targets: {
      "self-host": na(
        "Self-host permits one organization, which every parallel scenario shares; renaming it would move theirs.",
      ),
      cloud: scheduled,
      local: na("Local has no organizations."),
    },
  },
  patMcpExpiry: {
    fixtures: "actors",
    file: "pat-mcp.spec.ts",
    title: "PAT expiry rejects new requests and existing MCP clients",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no personal access tokens."),
    },
  },
  mcpExecuteApprovalAfterRefresh: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title: "Hosted MCP approvals are requested without waiting for background cache refreshes",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted self-host covers the shared execution driver."),
    },
  },
  mcpResumeReasons: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title:
      "Hosted MCP resume reports an approved call's own failure and why a request cannot be answered",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("Hosted self-host covers the shared execution manager and SDK resume."),
    },
  },
  mcpResumeContextUnconfirmed: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title:
      "Hosted MCP resume reports a storage failure while checking an approved call's context as unconfirmed, not changed",
    targets: {
      "self-host": scheduled,
      cloud: na("The storage fault is mounted by the self-host test entry point."),
      local: na("Hosted self-host covers the shared SDK resume and execution manager."),
    },
  },
  mcpExecuteRefreshNotAwaited: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title: "Hosted MCP executions return without waiting for background cache refreshes",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted self-host covers the shared execution driver."),
    },
  },
  mcpExecuteUnavailableApp: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title: "MCP calls into an app that could not load report why it is unavailable",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted account selection covers the shared catalog diagnostics."),
    },
  },
  mcpFailureReference: {
    fixtures: "actors",
    file: "mcp-failure-reference.spec.ts",
    title:
      "MCP failures name their cause, the phase they stopped and the request's trace on search, call and execute",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "The failing MCP server is a loopback listener; the shared MCP diagnostics are covered on self-host.",
      ),
      local: na("Hosted self-host covers the shared MCP diagnostics."),
    },
  },
  mcpFailureReferenceMatchedLimit: {
    fixtures: "actors",
    file: "mcp-failure-reference.spec.ts",
    title:
      "MCP failures call a runtime limit matched from an app Worker's own error a cause Executor has not confirmed",
    targets: {
      "self-host": na(
        "The scenario above asserts the same unconfirmed match for the forged rejection on self-host.",
      ),
      cloud: managedCloud,
      local: na("Hosted Cloud covers the shared runtime presentation."),
    },
  },
  mcpExecuteAppThrew: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title: "MCP discovery reports the error an app threw with its code and fields",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses the shared app runtime error mapping that self-host covers."),
      local: na("Hosted self-host covers the shared catalog diagnostics."),
    },
  },
  mcpExecuteInputShape: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title: "MCP calls with misshaped input name the keys and alternatives the input expects",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted self-host covers the shared app runtime input formatting."),
    },
  },
  mcpExecuteToolBlocked: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title: "MCP calls an app's approval policy denies say why and not to retry them unchanged",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na(
        "Hosted self-host covers the shared MCP execute error presentation; the local tool runner covers the local dashboard.",
      ),
    },
  },
  mcpExecuteApprovalSize: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title:
      "MCP approvals show exact arguments wherever they fit, shorten the saved prompt, offer requests far over 100,000 bytes whole and run once approved",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted self-host covers the shared execution driver."),
    },
  },
  mcpExecuteServerRefused: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title: "MCP apps whose server refuses connections report the MCP failure",
    targets: {
      "self-host": scheduled,
      cloud: na("The refusing MCP server is a loopback listener."),
      local: na("Hosted self-host covers the shared app runtime error mapping."),
    },
  },
  mcpExecuteCallRefused: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title: "MCP tool calls report the JSON-RPC error their server answered with",
    targets: {
      "self-host": scheduled,
      cloud: na("The refusing MCP server is a loopback listener."),
      local: na("Hosted self-host covers the shared app runtime error mapping."),
    },
  },
  mcpAccountChoice: {
    fixtures: "actors",
    file: "mcp-account-choice.spec.ts",
    title:
      "MCP calls use the one linked account, which connecting another replaces, and refuse $accounts with AccountChoiceUnsupported before running",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local runs the same journey in its own scenario."),
    },
  },
  localMcpAccountChoice: {
    file: "mcp-account-choice.spec.ts",
    title:
      "Local MCP calls run with the account that replaced the earlier link and refuse $accounts with AccountChoiceUnsupported before running",
    targets: {
      local: scheduled,
      "self-host": na("Hosted links are covered by the hosted account choice scenario."),
      cloud: na("Hosted links are covered by the hosted account choice scenario."),
    },
  },
  mcpExecuteCallTimedOut: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title: "MCP tool calls their server never answers tell the agent not to repeat them",
    targets: {
      "self-host": scheduled,
      cloud: na("The silent MCP server is a loopback listener."),
      local: na("Hosted self-host covers the shared app runtime error mapping."),
    },
  },
  mcpExecuteCallDropped: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title:
      "MCP tool calls whose connection closes after the server ran them are not offered as retries",
    targets: {
      "self-host": scheduled,
      cloud: na("The dropping MCP server is a loopback listener."),
      local: na("Hosted self-host covers the shared app runtime error mapping."),
    },
  },
  mcpExecuteHintedReadTimedOut: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title: "MCP tools their server labels read-only are offered as retries after they time out",
    targets: {
      "self-host": scheduled,
      cloud: na("The silent MCP server is a loopback listener."),
      local: na("Hosted self-host covers the shared app runtime error mapping."),
    },
  },
  mcpExecuteToolReportedError: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title: "MCP tool results that say the tool failed are listed as failed calls",
    targets: {
      "self-host": scheduled,
      cloud: na("The reporting MCP server is a loopback listener."),
      local: na("Hosted self-host covers the shared execute path."),
    },
  },
  mcpExecuteRejectedPromiseAll: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title:
      "MCP programs stopped while calls still run report each call, and how to keep the others when a call rejected",
    targets: {
      "self-host": scheduled,
      cloud: na("Hosted self-host covers the shared execute path."),
      local: na("Hosted self-host covers the shared execute path."),
    },
  },
  mcpExecutePendingWriteRefused: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title: "Writes refused while their change is still pending tell agents not to repeat them",
    targets: {
      "self-host": scheduled,
      cloud: na("The recording service is a loopback listener."),
      local: na("Hosted self-host covers the shared tool error path."),
    },
  },
  mcpExecuteNestedMcpAfterWrite: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title: "Writes whose MCP connection fails after they wrote tell agents not to repeat them",
    targets: {
      "self-host": scheduled,
      cloud: na("The recording service and closed MCP server are loopback listeners."),
      local: na("Hosted self-host covers the shared tool error path."),
    },
  },
  mcpExecuteResolveWrote: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title:
      "Writes whose app code wrote before reporting a configuration, cache or MCP argument failure are not offered as retries",
    targets: {
      "self-host": scheduled,
      cloud: na("The recording service is a loopback listener."),
      local: na("Hosted self-host covers the shared tool error path."),
    },
  },
  mcpExecuteWriteFailureSurfaces: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title:
      "Every error a write reports after its app code received the call leads with the write warning over REST, MCP, the dashboard and traces, in the Worker and the data facet",
    targets: {
      "self-host": scheduled,
      cloud: na("Self-host runs the same runner and data facet code in both modes."),
      local: na("Hosted self-host covers the shared tool error path and both runner modes."),
    },
  },
  mcpExecuteApprovalSaveFailed: {
    fixtures: "actors",
    legacyStorage: true,
    file: "mcp-execute-failures.spec.ts",
    title:
      "A write whose approval request Executor cannot save reports a storage failure that records the write and is not offered as a retry, over REST and MCP",
    targets: {
      "self-host": scheduled,
      cloud: na("Storage faults need a runner-owned database; Cloud cases share one."),
      local: na("Hosted self-host covers the shared tool call path."),
    },
  },
  mcpSearchRowsUnsaved: {
    fixtures: "actors",
    legacyStorage: true,
    file: "mcp-execute-failures.spec.ts",
    title:
      "A search whose app's search rows cannot be saved reports the app unavailable with why, instead of a page without its tools, even after the program called or described one of them, and its tools stay callable",
    targets: {
      "self-host": scheduled,
      cloud: na("Storage faults need a runner-owned database; Cloud cases share one."),
      local: na("Hosted self-host covers the shared search path."),
    },
  },
  mcpExecuteUnnamedKindWrote: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title:
      "A call that names no kind keeps the write warning after the catalog names its tool a query, when it fails or its approval policy asks for approval, and is not repeated",
    targets: {
      "self-host": scheduled,
      cloud: na("The recording service is a loopback listener."),
      local: na("Hosted self-host covers the shared tool call path."),
    },
  },
  mcpExecuteColdQueryNotReevaluated: {
    fixtures: "actors",
    file: "mcp-execute-failures.spec.ts",
    title:
      "A query that fails before its app's tools were listed is reported as possibly written without evaluating the app again",
    targets: {
      "self-host": scheduled,
      cloud: na("The recording service is a loopback listener."),
      local: na("Hosted self-host covers the shared tool call path."),
    },
  },
  patMcpInFlight: {
    fixtures: "actors",
    file: "pat-mcp-in-flight.spec.ts",
    title: "Revocation between tool calls stops an already running MCP execute",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "The controlled upstream is loopback-only; hosted request authorization is shared.",
      ),
      local: na("Local uses its instance credential."),
    },
  },
  mcpProtocolVersions: {
    fixtures: "actors",
    file: "mcp-protocol-versions.spec.ts",
    title: "Hosted MCP negotiates older protocol versions and explains rejected requests",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na(
        "Local negotiates through the same MCP server code; its other MCP scenarios cover that code.",
      ),
    },
  },
  mcpSessionBoundWork: {
    fixtures: "actors",
    file: "mcp-protocol-versions.spec.ts",
    title:
      "Self-host MCP keeps a session that owns a pending approval prompt, a running call or a browser program waiting for approval when 256 newer sessions open",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud sets no session bound; its session objects keep their own stored sessions."),
      local: na("Local keeps one protocol server for the process and sets no session bound."),
    },
  },
  mcpClientsIdleForgotten: {
    fixtures: "actors",
    file: "mcp-client-bound.spec.ts",
    title:
      "Self-host MCP admits a new client past its client bound by forgetting the least recently used idle one, whose session is told to initialize again",
    serverEnvironment: mcpClientBoundEnvironment,
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Each Cloud MCP client is its own session object; there is no shared list to bound.",
      ),
      local: na("Local keeps one protocol server for the process and sets no client bound."),
    },
  },
  mcpClientsPerUser: {
    fixtures: "actors",
    file: "mcp-client-bound.spec.ts",
    title:
      "Self-host MCP admits a member's client past their share by forgetting that member's own oldest idle client, not another member's",
    serverEnvironment: mcpClientBoundEnvironment,
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Each Cloud MCP client is its own session object; there is no shared list to bound.",
      ),
      local: na("Local keeps one protocol server for the process and sets no client bound."),
    },
  },
  mcpClientsOwningWork: {
    fixtures: "actors",
    file: "mcp-client-bound.spec.ts",
    title:
      "Self-host MCP never forgets a client whose approval prompt waits or whose program is paused, and refuses a new client with 503 when none can be",
    serverEnvironment: mcpClientBoundEnvironment,
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Each Cloud MCP client is its own session object; there is no shared list to bound.",
      ),
      local: na("Local keeps one protocol server for the process and sets no client bound."),
    },
  },
  mcpSessionBound: {
    fixtures: "actors",
    file: "mcp-protocol-versions.spec.ts",
    title:
      "Self-host MCP keeps a caller's 256 most recently used protocol sessions and tells a forgotten session's client to initialize again",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud session objects keep at most 64 stored sessions by last use, covered by cloudMcpSessionRestore.",
      ),
      local: na("Local keeps one protocol server for the process and sets no session bound."),
    },
  },
  mcpCancelledCalls: {
    fixtures: "actors",
    file: "mcp-protocol-versions.spec.ts",
    title: "Hosted MCP ends a cancelled call without a result and keeps serving the session",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("Cancellation is a hosted MCP session behavior."),
    },
  },
  mcpToolInput: {
    fixtures: "actors",
    file: "mcp-tool-input.spec.ts",
    title:
      "Hosted MCP model, browser and automatic modes return an account-free tool's input request and resume it with the answer, and automatic mode skips its approval",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local runs the same flow in localMcpToolInput."),
    },
  },
  localMcpToolInput: {
    file: "mcp-tool-input.spec.ts",
    title:
      "Local MCP model, browser and automatic modes return an account-free tool's input request and resume it with the answer, and automatic mode skips its approval",
    targets: {
      local: scheduled,
      "self-host": na("Hosted products run the same flow in mcpToolInput."),
      cloud: na("Hosted products run the same flow in mcpToolInput."),
    },
  },
  accountSettings: {
    fixtures: "actors",
    file: "account-settings.spec.ts",
    title:
      "Account settings rename the signed-in user, list and revoke their sessions, and change the self-host password",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local pairs a device instead of signing a user in."),
    },
  },
  namedApiKeys: {
    fixtures: "actors",
    file: "named-api-keys.spec.ts",
    title: "Personal access tokens inherit user permissions and support expiry and revocation",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local uses its instance key."),
    },
  },
  accountConnectionOwnerRefusal: {
    file: "connection-owner-refusal.spec.ts",
    newFormat: true,
    title:
      "an account connection that names another owner's app is refused at create, and a completion that would link one owner's account to another's app is refused",
    targets: {
      local: scheduled,
      "self-host": na(
        "The probe runs the SDK's account connections on PGlite in memory, with no host; one target covers it.",
      ),
      cloud: na(
        "The probe runs the SDK's account connections on PGlite in memory, with no host; one target covers it.",
      ),
    },
  },
  webhookSourceOrder: {
    file: "webhook-source-order.spec.ts",
    title:
      "Pending webhook sources are served first in, first out, and the lease lets one sweep serve a source and loses no link made meanwhile",
    targets: {
      "self-host": scheduled,
      local: na(
        "The probe runs webhook-source reconciliation on PGlite in memory; one target covers it.",
      ),
      cloud: na(
        "The probe runs webhook-source reconciliation on PGlite in memory; one target covers it.",
      ),
    },
  },
  runtimeConnectRepeat: {
    file: "runtime-connect-repeat.spec.ts",
    title:
      "An exchange with the local app runtime that never connected is repeated once, and nothing that may have reached it is",
    targets: {
      "self-host": scheduled,
      local: na("The probe runs the runtime's exchanges against stubs; one target covers it."),
      cloud: na("Cloud's apps do not run in a local workerd."),
    },
  },
  buildRetainStorage: {
    file: "build-retain-storage.spec.ts",
    title:
      "A build whose framework write storage refused answers try again, concurrent builds share one write, and an app that does not compile still fails",
    targets: {
      "self-host": scheduled,
      local: na("The probe runs the deploy path against a stand-in store; one target covers it."),
      cloud: na("The probe runs the SDK's deploy path and Cloud's write retry in one process."),
    },
  },
  appsOffRefusalChangesNothing: {
    file: "off-refusal-sequence.spec.ts",
    newFormat: true,
    title:
      "with new-format apps off, refusing a new-format redeploy of an existing app, by files or by a saved commit, changes nothing of the app: its deploy order is as before the refusal",
    targets: {
      local: scheduled,
      "self-host": na(
        "The probe runs the SDK's deploy path with the off wrapper in one process; one target covers it.",
      ),
      cloud: na("Cloud has its own scenario: cloudAppsOffRefusalChangesNothing."),
    },
  },
  cloudAppsOAuthAppResourceOff: {
    fixtures: "actors",
    file: "cloud-apps-platform-off-pins.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud with new-format apps off, OAuth authorization for an app's MCP URL is refused as no resource, as before the build, while Executor's own MCP URL still reaches consent",
    targets: {
      cloud: appsPlatformOffCloud(
        "Only a stage deployed with EXECUTOR_APPS_PLATFORM unset has new-format apps off.",
      ),
      local: na("Local has its own scenario: localAppsOAuthAppResourceOff."),
      "self-host": na("Self-host has its own scenario: selfHostAppsOAuthAppResourceOff."),
    },
  },
  cloudAppsOffRefusalChangesNothing: {
    fixtures: "actors",
    file: "cloud-apps-platform-off-pins.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud with new-format apps off, refusing a new-format redeploy of an existing app, by files or by a saved commit, changes nothing of the app: its active version and its versions are as before the refusal",
    targets: {
      cloud: appsPlatformOffCloud(
        "Only a stage deployed with EXECUTOR_APPS_PLATFORM unset has new-format apps off.",
      ),
      local: na("Local has its own scenario: appsOffRefusalChangesNothing."),
      "self-host": na(
        "Not yet run on self-host: no self-host scenario refuses a redeploy of an existing app with it off.",
      ),
    },
  },
  cloudAppsOffSourceRule: {
    fixtures: "actors",
    file: "cloud-apps-platform-off-pins.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud with new-format apps off, creating or saving a source holds it to the base's rule: a binary file under ui/dist/ is refused as an invalid source and nothing is saved, even when its package.json names apps 2",
    targets: {
      cloud: appsPlatformOffCloud(
        "Only a stage deployed with EXECUTOR_APPS_PLATFORM unset has new-format apps off.",
      ),
      local: na("Local has its own scenario: localAppsOffSourceRule."),
      "self-host": na(
        "Not yet run on self-host: no scenario refuses a binary file under ui/dist there.",
      ),
    },
  },
  runtimeHopShape: {
    file: "runtime-hop-shape.spec.ts",
    title: "A failed exchange with the local app runtime records how far it got, as shapes only",
    targets: {
      "self-host": scheduled,
      local: na("The probe runs the runtime hops' recording against stubs; one target covers it."),
      cloud: na("Cloud's apps do not run in a local workerd."),
    },
  },
  apiKeyStorageOutage: {
    fixtures: "actors",
    file: "api-key-storage-outage.spec.ts",
    title: "A database failure while verifying an API key answers 503 on MCP and the API, not 401",
    targets: {
      cloud: managedCloud,
      "self-host": {
        status: "not-run",
        reason:
          "Self-host verifies keys the same way, but its database runs inside the product's Worker, where the runner cannot fail its writes.",
      },
      local: na("Local uses its instance key."),
    },
  },
  apiKeyConcurrentUse: {
    fixtures: "actors",
    file: "api-key-storage-outage.spec.ts",
    title: "Requests that use one API key together all succeed and record its use once",
    targets: {
      cloud: managedCloud,
      "self-host": {
        status: "not-run",
        reason:
          "Self-host runs one database connection, so its requests never contend for a key, and the runner cannot reach that database.",
      },
      local: na("Local uses its instance key."),
    },
  },
  organizationApiKeys: {
    fixtures: "actors",
    file: "organization-api-keys.spec.ts",
    title: "Deleting an organization revokes its managed and personal API keys",
    targets: {
      cloud: scheduled,
      "self-host": na("Self-host does not expose organization deletion."),
      local: na("Local has no organizations."),
    },
  },
  memberApiKeys: {
    fixtures: "actors",
    file: "member-api-keys.spec.ts",
    title: "Organization membership removal permanently revokes pinned API keys",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organization memberships."),
    },
  },
  userApiKey: {
    fixtures: "actors",
    file: "user-api-key.spec.ts",
    title: "User API keys are private and independent of dashboard sessions",
    targets: {
      "self-host": scheduled,
      cloud: {
        status: "not-run",
        reason: "This session lifecycle scenario uses self-host password login.",
      },
      local: na("Local uses its configured instance API key."),
    },
  },
  warmRequestAuth: {
    fixtures: "actors",
    file: "warm-request-auth.spec.ts",
    title: "Dashboard requests refuse signed-out sessions and removed members immediately",
    targets: {
      "self-host": scheduled,
      cloud: {
        status: "not-run",
        reason: "This session lifecycle scenario uses self-host password login.",
      },
      local: na("Local has no dashboard sessions or organization memberships."),
    },
  },
  workflowEngineCalls: {
    fixtures: "actors",
    file: "workflow-engine-calls.spec.ts",
    title:
      "a run's sleep whose engine call failed is called again, a run whose sleep keeps failing records why for its owner, and neither an app's own failure nor a step whose answer was lost is repeated",
    serverEnvironment: { EXECUTOR_TEST_WORKFLOW_ENGINE_FAULTS: JSON.stringify(engineCallFaults) },
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("Self-host covers the Node-hosted runtime that local shares."),
    },
  },
  localWorkflows: {
    file: "local-workflows.spec.ts",
    title: "local app workflows execute through the authenticated SDK HTTP surface",
    targets: {
      local: scheduled,
      "self-host": na("Hosted workflow coverage uses organization routes."),
      cloud: na("Hosted workflow coverage uses organization routes."),
    },
  },
  localAccountChoice: {
    file: "local-account-choice.spec.ts",
    title:
      "the local Accounts tab links, replaces and unlinks accounts: a plain requirement uses its one linked account, many() every linked one, and replaced accounts stay saved",
    targets: {
      local: scheduled,
      "self-host": na("Local pairing journey."),
      cloud: na("Local pairing journey."),
    },
  },
  localAccountChoiceUnsupported: {
    file: "local-account-choice.spec.ts",
    title:
      "local agents cannot choose accounts per call: SDK routes and code mode refuse them with AccountChoiceUnsupported, and an account saved elsewhere is used once linked",
    targets: {
      local: scheduled,
      "self-host": na("Local's raw SDK routes and administrative MCP key."),
      cloud: na("Local's raw SDK routes and administrative MCP key."),
    },
  },
  codeFormattingSource: {
    fixtures: "actors",
    file: "code-formatting.spec.ts",
    title: "code blocks format deployed source and copy without changing stored content",
    targets: {
      local: na("Shared source viewer covered through hosted."),
      "self-host": scheduled,
      cloud: sourceStorageCloud,
    },
  },
  codeFormattingWorkspace: {
    fixtures: "actors",
    file: "code-formatting.spec.ts",
    title: "code blocks format workspace source and copy without changing stored content",
    targets: {
      local: na("Shared source viewer covered through hosted."),
      "self-host": scheduled,
      cloud: sourceStorageCloud,
    },
  },
  codeFormattingLarge: {
    fixtures: "actors",
    file: "code-formatting.spec.ts",
    title:
      "code blocks load a large file formatted on its own and copy without changing stored content",
    targets: {
      local: na("Shared source viewer covered through hosted."),
      "self-host": scheduled,
      cloud: sourceStorageCloud,
    },
  },
  sourceDisplayBudget: {
    fixtures: "actors",
    file: "source-display-budget.spec.ts",
    title: "source display budgets bound inline content and preserve complete stored files",
    targets: {
      local: na("Hosted source display budgets."),
      "self-host": scheduled,
      cloud: sourceStorageCloud,
    },
  },
  webhookSourceStatus: {
    fixtures: "actors",
    file: "webhook-source-status.spec.ts",
    title: "webhook source setup stays invisible until provider registration fails",
    targets: {
      local: na("Hosted shared-view journey."),
      "self-host": scheduled,
      cloud: na("Uses a loopback provider fixture."),
    },
  },
  webhookSourceRetryBackoff: {
    fixtures: "actors",
    legacyStorage: true,
    file: "webhook-source-retry-backoff.spec.ts",
    title:
      "a webhook source whose account's OAuth renewal the service keeps refusing waits twice as long after each failure in a row, and configuring it runs at once and starts the count again",
    targets: {
      local: na("Hosted link and webhook source routes."),
      "self-host": scheduled,
      cloud: na("Advances the wall clock and reads stored rows of a runner-owned product process."),
    },
  },
  webhookSourceReconnectWait: {
    fixtures: "actors",
    legacyStorage: true,
    file: "webhook-source-retry-backoff.spec.ts",
    title:
      "a webhook source whose account must reconnect checks it again after twice as long each time it still waits, and reconnecting the account resumes it at once",
    targets: {
      local: na("Hosted link and webhook source routes."),
      "self-host": scheduled,
      cloud: na("Advances the wall clock and reads stored rows of a runner-owned product process."),
    },
  },
  webhookSourceSetupWait: {
    fixtures: "actors",
    legacyStorage: true,
    file: "webhook-source-retry-backoff.spec.ts",
    title:
      "a webhook source waiting for its manual setup tries again after twice as long each time it still waits, and completing the setup runs it at once",
    targets: {
      local: na("Hosted link and webhook source routes."),
      "self-host": scheduled,
      cloud: na("Advances the wall clock and reads stored rows of a runner-owned product process."),
    },
  },
  webhookSourceEditors: {
    fixtures: "actors",
    file: "webhook-source-status.spec.ts",
    title: "only a webhook source's actor or an app manager sees and edits its configuration",
    targets: {
      local: na("Local has no organization members or app managers."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  webhookSourceRelink: {
    fixtures: "actors",
    file: "webhook-source-handover.spec.ts",
    title: "a webhook source registers again after its account is relinked",
    targets: {
      local: na("Uses hosted link routes and organization members."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  webhookSourceAccountChoice: {
    fixtures: "actors",
    file: "webhook-source-status.spec.ts",
    title:
      "a webhook source uses its own account and its actor's current link for the app's other requirement, with no saved choice",
    targets: {
      local: na("Hosted actor and manager journey."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  webhookSourceAppAccess: {
    fixtures: "actors",
    file: "webhook-source-handover.spec.ts",
    title: "a webhook callback is refused while its actor cannot use the app",
    targets: {
      local: na("Local has no app access audiences."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  webhookSourceConcurrentLinks: {
    fixtures: "actors",
    file: "webhook-source-handover.spec.ts",
    title:
      "a concurrent last unlink and link in the other scope, between the account's app link and user link, keep its webhook source",
    targets: {
      local: na("Uses hosted link routes."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  webhookSourceRemovalAccounts: {
    fixtures: "actors",
    file: "webhook-source-handover.spec.ts",
    title: "removing a webhook registration uses the accounts it registered with",
    targets: {
      local: na("Uses hosted webhook and link routes."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  localHistoricalSkillAccounts: {
    file: "linked-accounts.spec.ts",
    title:
      "an earlier version's skill reads with that version's requirements on Local, and a renamed requirement needs its own link",
    targets: {
      local: scheduled,
      "self-host": na("Hosted members link accounts and have their own scenario."),
      cloud: na("Hosted members link accounts and have their own scenario."),
    },
  },
  webhookSourceConfigureExpected: {
    file: "linked-accounts.spec.ts",
    title: "a webhook source changes only while it is still the source the caller read",
    targets: {
      local: scheduled,
      "self-host": na(
        "The SDK HTTP surface is served by Local; hosted routes call the same operation.",
      ),
      cloud: na("The SDK HTTP surface is served by Local; hosted routes call the same operation."),
    },
  },
  webhookRegistrationActor: {
    fixtures: "actors",
    file: "webhook-source-handover.spec.ts",
    title:
      "a member's webhook registration is removed as that member, or waits for a manager's confirmation once they leave",
    targets: {
      local: na("Local has no organization members."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  webhookSourceLookup: {
    fixtures: "actors",
    file: "webhook-source-lookup.spec.ts",
    title:
      "saving an account beside 100,000 accounts, links and webhook sources reads no table at more than a lookup's cost",
    targets: {
      local: na("Local has no hosted webhook sources linked through members."),
      "self-host": na(
        "The query plans are read from Cloud's Postgres; self-host's PGlite runs inside its server.",
      ),
      cloud: managedCloud,
    },
  },
  accountLinking: {
    fixtures: "actors",
    file: "app-account-links.spec.ts",
    title:
      "connecting accounts from an app's Accounts tab links each only to the requirement it was connected for and discards cancelled drafts, so a plain requirement and a many() requirement sharing its provider run with their own links",
    targets: {
      local: na("Local has its own link scenarios; this is the hosted member journey."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedSkillAccountChoice: {
    fixtures: "actors",
    file: "hosted-app-accounts.spec.ts",
    title: "MCP skill reads use the linked accounts and refuse an accounts choice",
    targets: {
      local: na("Hosted members link accounts; local MCP skills have their own scenario."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedHistoricalSkillAccounts: {
    fixtures: "actors",
    file: "hosted-app-accounts.spec.ts",
    title:
      "an earlier version's skill reads with that version's account requirements, and a renamed requirement needs its own link",
    targets: {
      local: na("Hosted members link accounts; local has its own scenario."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  accountSetDeclarations: {
    fixtures: "actors",
    file: "app-account-links.spec.ts",
    title:
      "many() uses every linked account: connecting or linking another adds it and unlinking one narrows tool calls and skills",
    targets: {
      local: na("Hosted links change through the Accounts tab; local covers its own links."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  accountChoice: {
    fixtures: "actors",
    file: "app-account-links.spec.ts",
    title:
      "replacing a plain requirement's account in the Accounts tab, by linking a saved account or connecting a new one, keeps the old one saved, runs later calls as the new one and leaves other members' links alone",
    targets: {
      local: na("Hosted browser authority journey."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  accountAppTabs: {
    fixtures: "actors",
    file: "app-account-links.spec.ts",
    appOrigin: true,
    title:
      "authored app pages open bookmarks directly and run with the caller's linked accounts, whatever accounts the page names, until unlinking narrows them",
    targets: {
      local: na("Hosted browser authority journey."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  accountVersion: {
    fixtures: "actors",
    file: "app-account-links.spec.ts",
    title: "open tool tabs follow a version and keep running with the linked accounts",
    targets: {
      local: na("Hosted browser authority journey."),
      "self-host": scheduled,
      cloud: sourceStorageCloud,
    },
  },
  localAccountPickerDeepLink: {
    file: "local-app-account-picker.spec.ts",
    title:
      "a local app deep link opens straight in the app with its linked account, keeping path, query and fragment, and the host account picker is gone",
    targets: {
      local: scheduled,
      "self-host": na("Hosted uses its organization member scenario."),
      cloud: na("Hosted uses its organization member scenario."),
    },
  },
  hostedAppAccounts: {
    fixtures: "actors",
    file: "hosted-app-accounts.spec.ts",
    title:
      "hosted app account links belong to each member, and unlinking keeps the account for relinking",
    targets: {
      local: na("Hosted membership only."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAppAccountRoutes: {
    fixtures: "actors",
    file: "hosted-app-accounts.spec.ts",
    title:
      "hosted app account link routes are idempotent, keep unlinked accounts, list a requirement's linkable accounts and reject unusable accounts, other providers and undeclared requirements",
    targets: {
      local: na("Hosted member link routes; Local link routes have their own scenarios."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAppAccountsManagerBrowser: {
    fixtures: "actors",
    file: "app-accounts-tab.spec.ts",
    title:
      "someone who can edit the app picks its plain App account with a radio, clears and checks a many() account of their own, and unlinks from the menu, and the link API agrees after each",
    targets: {
      local: na("Hosted app editors; Local links in its own scenario."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAppAccountsMemberBrowser: {
    fixtures: "actors",
    file: "app-accounts-tab.spec.ts",
    title:
      "a member sees the App accounts greyed out and read-only with the linked account's name, and the app link routes other than the list refuse them",
    targets: {
      local: na("Local has one subject."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAppAccountListedBrowser: {
    fixtures: "actors",
    file: "app-accounts-tab.spec.ts",
    title:
      "an account linked for everyone is named on the app's card for a member who linked none, and its owner's account row lists the app",
    targets: {
      local: na("Local has one subject; its overview's app links are read in its own scenario."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAppSchedulesBrowser: {
    fixtures: "actors",
    file: "app-accounts-tab.spec.ts",
    title:
      "the Schedules tab marks an app schedule as the app's with no approval choice, a member's controls are disabled and refused, and a manager enables and pauses it",
    targets: {
      local: na("Local has one subject; its app schedule controls have their own scenario."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAppAccountReconnectBrowser: {
    fixtures: "actors",
    file: "app-accounts-tab.spec.ts",
    title:
      "a member's call needing an app account that must reconnect says someone who can edit the app must reconnect it and offers the member no reconnect, while the editor's App accounts section marks it Needs sign-in and offers Reconnect",
    targets: {
      local: na("Hosted members and managers only."),
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback issuer whose token endpoint ends the grant."),
    },
  },
  localAppAccountsBrowser: {
    file: "local-app-accounts-tab.spec.ts",
    title:
      "the local Accounts tab links a saved App account with a radio and unlinks it, keeping it saved, clears and checks a many() account, and the Schedules tab enables and pauses the app schedule with no approval choice",
    targets: {
      local: scheduled,
      "self-host": na("Hosted managers and members have their own scenarios."),
      cloud: na("Hosted managers and members have their own scenarios."),
    },
  },
  hostedManyAccounts: {
    fixtures: "actors",
    file: "hosted-app-accounts.spec.ts",
    title:
      "hosted many() calls use every linked account and the rest once one is unlinked, while a plain requirement sharing the provider uses only its own link",
    targets: {
      local: na("Hosted membership only."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAppLinks: {
    fixtures: "actors",
    file: "app-account-app-links.spec.ts",
    title:
      "hosted app requirements use the accounts managers link for everyone; members list those app links without upstream identity but cannot read a requirement's choices, change or override them, and unlinking needs an app link again",
    targets: {
      local: na("Hosted managers and members; Local app links have their own scenario."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAppLinkConnections: {
    fixtures: "actors",
    file: "app-account-app-links.spec.ts",
    title:
      "a hosted app requirement links for everyone only the manager's own account, not a member's, even for the organization's owner, and a connection for one completes only in the scope it started in",
    targets: {
      local: na(
        "Hosted managers and personal accounts; Local connections have their own scenario.",
      ),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAppLinkOAuthConnections: {
    fixtures: "actors",
    file: "app-account-app-links.spec.ts",
    title:
      "a hosted OAuth connection reports a completion retargeted to another scope, and links after a new sign-in once the requirement is back in its scope",
    targets: {
      local: na("Hosted managers and members."),
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
    },
  },
  hostedAppLinkHeldAccess: {
    fixtures: "actors",
    file: "app-account-link-held-access.spec.ts",
    title:
      "an app link or unlink waiting for the app's lock is refused when the admin is demoted meanwhile, and goes through when nothing changed",
    targets: {
      "self-host": scheduled,
      cloud: na("The statement hold is mounted by the self-host test entry point."),
      local: na("Local has no organization roles."),
    },
  },
  hostedDepartedMemberAppLink: {
    fixtures: "actors",
    file: "departed-member-app-links.spec.ts",
    title:
      "an app link to a member's account stops filling the app's requirement when the member leaves and stays listed for its managers, while another member's account linked beside it keeps serving",
    targets: {
      local: na("Hosted members leave organizations; Local has one owner."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  accountFirstChecksTogether: {
    fixtures: "actors",
    file: "account-check-concurrency.spec.ts",
    title:
      "two first checks of an account that write its check row at the same moment both record it and report the account healthy",
    targets: {
      cloud: managedCloud,
      "self-host": na(
        "Self-host's single PGlite connection runs one transaction at a time, so the scenario's held row cannot wait beside the server's writes.",
      ),
      local: na("Local's single PGlite connection, as on self-host."),
    },
  },
  hostedAppLinkRoleLock: {
    fixtures: "actors",
    file: "app-account-link-role-lock.spec.ts",
    title:
      "an app link that waits for the admin's membership while a demotion commits is refused with the committed role",
    targets: {
      cloud: managedCloud,
      "self-host": na(
        "Self-host's single PGlite connection runs one transaction at a time, so a demotion cannot commit while a link waits on the membership.",
      ),
      local: na("Local has no organization roles."),
    },
  },
  hostedMcpLinkHeldAccess: {
    fixtures: "actors",
    file: "app-account-link-held-access.spec.ts",
    title:
      "an MCP connection that links its account target while waiting for the app's lock is refused when the app stops being shared meanwhile, and links when nothing changed",
    targets: {
      "self-host": scheduled,
      cloud: na("The statement hold is mounted by the self-host test entry point."),
      local: na("Local has no app audiences."),
    },
  },
  hostedAppAccountWebhooks: {
    fixtures: "actors",
    file: "app-account-webhooks.spec.ts",
    title:
      "an app-linked account is the app's webhook source without an actor, serving the webhooks of the requirements it is linked to",
    targets: {
      local: na("Hosted managers and members; Local app-account webhooks have their own scenario."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAppAccountWebhookUnlinkOne: {
    fixtures: "actors",
    file: "app-account-webhooks.spec.ts",
    title:
      "unlinking an app's account from one of its requirements stops only that requirement's webhook and keeps the other's",
    targets: {
      local: na("Hosted managers and members; Local app-account webhooks have their own scenario."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAppAccountWebhookBothScopes: {
    fixtures: "actors",
    file: "app-account-webhooks.spec.ts",
    title:
      "an account linked for the app and by its owner for themselves stays one source serving its app link, and only its owner may link it for themselves",
    targets: {
      local: na("Hosted managers and members; Local app-account webhooks have their own scenario."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAppAccountWebhookMovesSource: {
    fixtures: "actors",
    file: "app-account-webhooks.spec.ts",
    title:
      "linking the owner's own account for the app moves its webhook source to the app link, and unlinking it hands the source back to the owner",
    targets: {
      local: na("Hosted managers and members; Local app-account webhooks have their own scenario."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAppAccountWebhookCommandSpans: {
    fixtures: "actors",
    file: "app-account-webhooks.spec.ts",
    title:
      "each app-account webhook command's runtime span names its app and the part of the webhook's life it ran",
    targets: {
      local: na("Hosted managers and members; Local app-account webhooks have their own scenario."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAppAccountWebhookHandBack: {
    fixtures: "actors",
    file: "app-account-webhooks.spec.ts",
    title:
      "an app's account hands its source to the owner's user link when its last app link goes, and unlinking that link removes the source",
    targets: {
      local: na("Hosted managers and members; Local app-account webhooks have their own scenario."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedUserWebhookRequirements: {
    fixtures: "actors",
    file: "app-account-webhooks.spec.ts",
    title:
      "a member's user-account webhook source serves only the requirements its account is linked to, among requirements of one provider, and registers and stops their webhooks as those links change",
    targets: {
      local: na("Hosted members; Local user-account webhooks have their own scenario."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAppAccountWebhookRemoval: {
    fixtures: "actors",
    file: "app-account-webhooks.spec.ts",
    title:
      "unlinking an app link removes its app-account webhook with the account while the app could still use it, and leaves a departed member's for a manager to open and confirm its manual removal",
    targets: {
      local: na("Local has no organization members to depart."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAppAccountWebhookManualSetup: {
    fixtures: "actors",
    file: "app-account-webhooks.spec.ts",
    title:
      "an app manager without use of an app-account webhook's account opens, completes, removes and confirms the removal of its manual setup, and a member's own webhook stays refused to them",
    targets: {
      local: na("Hosted managers and members; Local has no organization roles."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAccountWebhookDependencies: {
    fixtures: "actors",
    file: "account-webhook-dependencies.spec.ts",
    title:
      "deleting an account a live webhook registration ran with is refused naming that subscription over REST, until the registration stops",
    targets: {
      local: na("This scenario uses the hosted organization fixture and its routes."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAccountWebhookDependenciesAgent: {
    fixtures: "actors",
    file: "account-webhook-dependencies.spec.ts",
    title:
      "an agent deleting an account a live webhook registration ran with through the Executor app is refused naming that subscription",
    targets: {
      local: na("This scenario uses the hosted organization fixture and its routes."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAccountWebhookStrandedRegistration: {
    fixtures: "actors",
    file: "account-webhook-dependencies.spec.ts",
    title:
      "a webhook registration Executor could not remove after its source's owner left waits disabled and does not hold the account it registered with",
    targets: {
      local: na("Local has no organization members to depart."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAccountWebhookManualSource: {
    fixtures: "actors",
    file: "account-webhook-dependencies.spec.ts",
    title:
      "a disabled manual webhook holds its source account, naming itself in the refusal, until its removal is confirmed",
    targets: {
      local: na("This scenario uses the hosted organization fixture and its routes."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAccountWebhookHiddenDependents: {
    fixtures: "actors",
    file: "account-webhook-dependencies.spec.ts",
    title:
      "someone deleting their account refused for webhook subscriptions they can't see is told how many, never which apps or subscriptions, and can delete it once those are removed",
    targets: {
      local: na("Local has one user, who sees every app and subscription."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedManualWebhookAcrossDeploys: {
    fixtures: "actors",
    file: "app-account-webhooks.spec.ts",
    title:
      "a manual app-account webhook keeps its subscription, callback URL and secret across deploys that keep its setup, a deploy that changes the setup replaces it, and a caller's create is refused as app-managed",
    targets: {
      local: na("Hosted managers and app links; Local has no organization roles."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedManualWebhookRollback: {
    fixtures: "actors",
    file: "app-account-webhooks.spec.ts",
    title:
      "activating an earlier version moves a carried manual webhook back to it, so its deliveries run the active code, and activating the later version moves it forward again",
    targets: {
      local: na("Hosted managers and app links; Local has no organization roles."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedManualWebhookStateSchema: {
    fixtures: "actors",
    file: "app-account-webhooks.spec.ts",
    title:
      "a manual webhook keeps its setup when a deploy reorders its state fields, and a deploy that changes what they accept replaces it in either direction",
    targets: {
      local: na("Hosted managers and app links; Local has no organization roles."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedManualWebhookStateReference: {
    fixtures: "actors",
    file: "app-account-webhooks.spec.ts",
    title:
      "a deploy that reorders the anyOf branches a manual webhook's state schema references by position replaces its setup",
    targets: {
      local: na("Hosted managers and app links; Local has no organization roles."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedManualWebhookNestedRequired: {
    fixtures: "actors",
    file: "app-account-webhooks.spec.ts",
    title:
      "a manual webhook keeps its setup when a deploy reorders a list of field names nested anywhere in its state schema, such as a Draft 7 dependency's required fields",
    targets: {
      local: na("Hosted managers and app links; Local has no organization roles."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedManualWebhookDeepStateSchema: {
    fixtures: "actors",
    file: "app-account-webhooks.spec.ts",
    title:
      "a manual webhook keeps its setup across a deploy when its state schema nests 64 levels deep, and a deploy of an unchanged schema 65 or more levels deep replaces it instead of leaving its source pending",
    targets: {
      local: na("Hosted managers and app links; Local has no organization roles."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedManualWebhookDeepConfiguration: {
    fixtures: "actors",
    file: "app-account-webhooks.spec.ts",
    title:
      "a manual webhook keeps its setup across a deploy when its configuration nests 64 levels deep, and a deploy of an unchanged configuration 65 or more levels deep replaces it instead of leaving its source pending",
    targets: {
      local: na("Hosted managers and app links; Local has no organization roles."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedManualWebhookWideSetup: {
    fixtures: "actors",
    file: "app-account-webhooks.spec.ts",
    title:
      "a manual webhook keeps its setup across a deploy when the setup it compares is as long as the comparison allows, and a deploy of an unchanged setup one character longer replaces it",
    targets: {
      local: na("Hosted managers and app links; Local has no organization roles."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedManualWebhookNestedWideSetup: {
    fixtures: "actors",
    file: "app-account-webhooks.spec.ts",
    title:
      "a deploy of an unchanged manual webhook setup whose configuration nests wide lists in each other, each fitting the comparison alone, replaces it",
    targets: {
      local: na("Hosted managers and app links; Local has no organization roles."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedManualWebhookConcurrentActivations: {
    fixtures: "actors",
    file: "app-account-webhooks.spec.ts",
    title:
      "a webhook source reconciling for an activation that another supersedes, also one back to the same version, is ready only once its manual and registered webhooks run the active version",
    targets: {
      local: na("Hosted managers and app links; Local has no organization roles."),
      "self-host": scheduled,
      cloud: managedCloud,
    },
  },
  hostedAppSchedules: {
    fixtures: "actors",
    file: "app-schedules.spec.ts",
    title:
      "a hosted app schedule replaces members' copies, only managers control it, and it runs without a caller with the account linked for everyone or waits for one",
    targets: {
      local: na("Hosted managers and members; Local app schedules have their own scenario."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAppScopeWorkflows: {
    fixtures: "actors",
    file: "app-schedules.spec.ts",
    title:
      "a workflow an app schedule starts runs without a caller, and its history needs the captured app account still linked for everyone",
    targets: {
      local: na("Hosted app-scope workflow history checks."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAppScopeWorkflowUnlinked: {
    fixtures: "actors",
    file: "app-schedules.spec.ts",
    title:
      "an app-scope workflow step whose captured app account was unlinked while the run slept fails as a revoked credential",
    targets: {
      local: na("Hosted app-scope workflow history checks."),
      "self-host": scheduled,
      cloud: na(
        "Cloud's remote app runner turns a step's credentials failure into a retryable engine failure, for user accounts too; pre-existing in main.",
      ),
    },
  },
  hostedRetainedWorkflowScopes: {
    fixtures: "actors",
    file: "app-account-workflow-history.spec.ts",
    title:
      "a retained workflow run is read by the scope each captured account had on its version: an app account by its app link, a user account by the caller's use",
    targets: {
      local: na("Hosted members' workflow runs and app links."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAppRequirementScopes: {
    fixtures: "actors",
    file: "app-account-app-links.spec.ts",
    title: "a hosted deploy naming one requirement in both the app and user scopes is refused",
    targets: {
      local: na("Local deploys have their own scope scenario."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  hostedAccountScheduling: {
    fixtures: "actors",
    file: "hosted-account-scheduling.spec.ts",
    title: "hosted schedules and workflows run as their actor with the actor's linked accounts",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted membership and account links only."),
    },
  },
  hostedStaticSchedules: {
    fixtures: "actors",
    file: "hosted-account-scheduling.spec.ts",
    title: "hosted schedule controls do not depend on dynamic tool discovery",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Exercises hosted schedule routes."),
    },
  },
  hostedScheduleConcurrentOwners: {
    fixtures: "actors",
    file: "hosted-account-scheduling.spec.ts",
    title:
      "two members configuring a schedule at once each get their own copy, and one member's concurrent requests one",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has one subject."),
    },
  },
  hostedScheduleMemberCopies: {
    fixtures: "actors",
    file: "hosted-account-scheduling.spec.ts",
    title:
      "each member has one copy of a hosted schedule that runs as them with their linked account, and pausing, running or removing one copy leaves the other's",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has one subject."),
    },
  },
  hostedScheduleFollowsLinks: {
    fixtures: "actors",
    file: "hosted-account-scheduling.spec.ts",
    title:
      "a hosted schedule copy runs with the account its member links now: a replacement changes the next run, and with none linked it reports and shows that an account is required",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted membership and account links only."),
    },
  },
  hostedScheduleAccountRequiredSkips: {
    fixtures: "actors",
    file: "hosted-account-scheduling.spec.ts",
    title:
      "a hosted schedule copy whose member has no linked account skips due occurrences without running and runs once one is linked",
    targets: {
      "self-host": scheduled,
      cloud: na("Advances the wall clock of a runner-owned product process."),
      local: na("Hosted membership and account links only."),
    },
  },
  hostedScheduleActorLosesApp: {
    fixtures: "actors",
    file: "hosted-account-scheduling.spec.ts",
    title: "the scheduler refuses a due occurrence whose actor can no longer use the app",
    targets: {
      "self-host": scheduled,
      cloud: na("Advances the wall clock of a runner-owned product process."),
      local: na("Hosted membership and app access only."),
    },
  },
  hostedScheduleReconcilePerActor: {
    fixtures: "actors",
    file: "hosted-account-scheduling.spec.ts",
    title:
      "a redeploy checks each member's schedule against the app evaluated with that member's own accounts",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Hosted members as actors; local covers its linked account separately."),
    },
  },
  hostedAppAccountRevocation: {
    fixtures: "actors",
    file: "hosted-app-accounts.spec.ts",
    title:
      "hosted app account links drop a deleted account without substituting another, administrators cannot delete a member's account, and an app made private stops its members' calls",
    targets: {
      local: na("Hosted membership only."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  linkedAccounts: {
    file: "linked-accounts.spec.ts",
    title:
      "local calls use every linked many() account and the plain requirement's one link, linking another plain account replaces it, and SDK routes refuse an account choice",
    targets: {
      local: scheduled,
      "self-host": na("Hosted app account links have their own scenarios."),
      cloud: na("Hosted app account links have their own scenarios."),
    },
  },
  workflowActors: {
    fixtures: "actors",
    file: "workflow-actors.spec.ts",
    title: "approval-resumed workflow controls stay inside the caller's own runs",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted memberships, API keys and MCP."),
    },
  },
  workflowControls: {
    fixtures: "actors",
    file: "workflow-controls.spec.ts",
    title:
      "in-app workflow controls answer apps built before the version rename and refuse an over-long key before starting a run",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted app management routes."),
    },
  },
  workflowStartReadBack: {
    fixtures: "actors",
    file: "workflow-controls.spec.ts",
    title:
      "an in-app workflow start whose saved run cannot be read back names the run, is not retryable, and starting again as advised makes no second run",
    targets: {
      "self-host": scheduled,
      cloud: na("The storage fault is mounted by the self-host test entry point."),
      local: na("This scenario uses hosted app management routes."),
    },
  },
  workflowStartCommit: {
    fixtures: "actors",
    file: "workflow-controls.spec.ts",
    title:
      "an in-app workflow start whose commit is refused, times out or loses its answer says the run may exist without offering a retry, and answers with the run once it reads it back",
    targets: {
      "self-host": scheduled,
      cloud: na("The storage fault is mounted by the self-host test entry point."),
      local: na("This scenario uses hosted app management routes."),
    },
  },
  interactiveAccountLifecycle: {
    fixtures: "actors",
    legacyStorage: true,
    file: "interactive-account-lifecycle.spec.ts",
    title:
      "interactive account retirement enforces deletion authority, replacement and concurrent claims",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a loopback backend through the shared hosted server."),
      local: na("Uses hosted account deletion authority and links."),
    },
  },
  interactiveAccountDeletionEligibility: {
    fixtures: "actors",
    file: "interactive-account-lifecycle.spec.ts",
    title: "interactive account retirement refuses active app work before removing credentials",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a loopback backend through the shared hosted server."),
      local: na("Uses hosted account deletion authority and links."),
    },
  },
  interactiveAccountRemovalCallback: {
    fixtures: "actors",
    file: "interactive-account-callback.spec.ts",
    title:
      "interactive removal calls the same server authenticated API without holding its database",
    targets: {
      "self-host": scheduled,
      cloud: na("Proves same-process PGlite re-entry on an isolated self-host."),
      local: na("Uses hosted account links and authentication."),
    },
  },
  provisionedRadio: {
    fixtures: "actors",
    legacyStorage: true,
    file: "provisioned-link-boundary.spec.ts",
    title: "account radio linking cannot replace a provisioned plain-slot account",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses isolated account fixtures."),
      local: na("Uses hosted HTTP endpoints."),
    },
  },
  provisionedAgent: {
    fixtures: "actors",
    legacyStorage: true,
    file: "provisioned-link-boundary.spec.ts",
    title: "agent connection creation and updates cannot replace provisioned account links",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses isolated account fixtures."),
      local: na("Uses hosted HTTP endpoints."),
    },
  },
  accountDisplayProviderPrivacy: {
    fixtures: "actors",
    file: "account-display-privacy.spec.ts",
    title: "provider health and unsaved credential checks reject encoded identity secrets",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses loopback provider health."),
      local: na("Uses hosted HTTP endpoints."),
    },
  },
  accountDisplayEncodedPrivacy: {
    fixtures: "actors",
    legacyStorage: true,
    file: "account-display-privacy.spec.ts",
    title: "encoded credentials and references cannot enter account display status",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses isolated account fixtures."),
      local: na("Uses hosted HTTP endpoints."),
    },
  },
  accountDisplayIdentityPrivacy: {
    fixtures: "actors",
    file: "account-display-privacy.spec.ts",
    title: "account identity strings reject raw and encoded credentials with or without status",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses isolated account fixtures."),
      local: na("Uses hosted HTTP endpoints."),
    },
  },
  accountStatusStorage: {
    fixtures: "actors",
    legacyStorage: true,
    file: "account-status-storage.spec.ts",
    title:
      "account status preserves the previous storage version and retained identity across restarts",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses isolated PGlite metadata."),
      local: na("Uses hosted HTTP endpoints."),
    },
  },
  accountStatusPrivacy: {
    fixtures: "actors",
    legacyStorage: true,
    file: "account-status-privacy.spec.ts",
    title:
      "account status rejects credential and opaque reference strings before storage and hides short-secret collisions",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses isolated loopback account fixtures."),
      local: na("Uses hosted account HTTP endpoints."),
    },
  },
  accountStatusFactory: {
    fixtures: "actors",

    file: "account-status-factory.spec.ts",
    title: "dynamic interactive factories fall back when optional checks are absent",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses isolated loopback account fixtures."),
      local: na("Uses hosted account HTTP endpoints."),
    },
  },
  provisionedMixed: {
    fixtures: "actors",
    legacyStorage: true,
    file: "provisioned-mixed.spec.ts",
    title: "mixed providers cannot replace provisioned links through manual or OAuth completion",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses isolated loopback account fixtures."),
      local: na("Uses hosted account HTTP endpoints."),
    },
  },
  accountDisplayStatus: {
    fixtures: "actors",
    file: "account-status.spec.ts",
    title:
      "app-acquired account checks publish bounded status, render it in account rows, and classify failures",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a loopback credential backend and the shared hosted dashboard."),
      local: na("Exercises hosted account checks and rows."),
    },
  },
  provisionedAccounts: {
    fixtures: "actors",
    legacyStorage: true,
    file: "provisioned-accounts.spec.ts",
    title:
      "host-provisioned accounts keep working and offer automatic setup without connect or credential replacement",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a retained host-provisioned credential fixture in an isolated database."),
      local: na("Exercises the hosted Accounts tab."),
    },
  },
  accountAcquisition: {
    fixtures: "actors",
    file: "account-acquisition.spec.ts",
    title:
      "hosted driver accounts enforce caller ownership and retry deletion without changing its operation",
    targets: {
      "self-host": scheduled,
      local: na("Local has no organization actors or hosted account authorization."),
      cloud: na(
        "Requires a process-owned public product composition and loopback credential service.",
      ),
    },
  },
  accountAcquisitionStartPrivacy: {
    fixtures: "actors",
    file: "account-acquisition-cleanup.spec.ts",
    title: "driver reconnect instructions refuse raw and encoded saved references",
    targets: {
      "self-host": scheduled,
      local: na("Exercises shared SDK start persistence through hosted Connect APIs."),
      cloud: na("Requires process-owned registration and a loopback credential service."),
    },
  },
  accountAcquisitionFailurePrivacy: {
    fixtures: "actors",
    file: "account-acquisition-cleanup.spec.ts",
    title: "driver reconnect failures redact raw and encoded references before retaining messages",
    targets: {
      "self-host": scheduled,
      local: na("Exercises shared SDK failure persistence through hosted Connect APIs."),
      cloud: na("Requires process-owned registration and a loopback credential service."),
    },
  },
  accountAcquisitionOwnerPurge: {
    legacyStorage: true,
    file: "account-acquisition-owner-purge.spec.ts",
    title:
      "driver owner purge retains receipts through storage failure without applying individual deletion policy",
    targets: {
      "self-host": scheduled,
      local: na("Local intentionally excludes the owner-purge SDK API."),
      cloud: na("Uses a complete loopback SDK host with real PGlite and workerd adapters."),
    },
  },
  accountAcquisitionIdentity: {
    fixtures: "actors",
    file: "account-acquisition-cleanup.spec.ts",
    title: "driver acquisition labels never expose raw or encoded references",
    targets: {
      "self-host": scheduled,
      local: na("Exercises the shared SDK output guard through hosted Connect APIs."),
      cloud: na("Requires process-owned registration and a loopback credential service."),
    },
  },
  accountAcquisitionCleanup: {
    fixtures: "actors",
    file: "account-acquisition-cleanup.spec.ts",
    title: "driver reconnect cleanup releases stale attempts without revoking the newer credential",
    targets: {
      "self-host": scheduled,
      local: na("Exercises shared SDK cleanup through hosted Connect APIs."),
      cloud: na("Requires process-owned registration and a loopback credential service."),
    },
  },
  accountAcquisitionHealth: {
    fixtures: "actors",
    file: "account-acquisition-health.spec.ts",
    title: "driver health stays private, survives app removal and rejects stale credential results",
    targets: {
      "self-host": scheduled,
      local: na("Exercises the shared SDK health writer through hosted account APIs."),
      cloud: na("Requires process-owned registration and a loopback credential service."),
    },
  },
  accountAcquisitionLocal: {
    file: "account-acquisition-local.spec.ts",
    title: "local driver accounts survive app removal and restart and reconnect in place",
    targets: {
      local: scheduled,
      "self-host": na("Hosted account authority has a separate scenario."),
      cloud: na(
        "Requires a process-owned public product composition and loopback credential service.",
      ),
    },
  },
  interactiveAccounts: {
    fixtures: "actors",
    file: "interactive-accounts.spec.ts",
    title:
      "interactive accounts connect device and paste flows, keep sessions private, and retire app-bound references",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "This scenario uses a loopback credential backend and the shared hosted server through self-host.",
      ),
      local: na("This scenario exercises hosted connection and account-link permissions."),
    },
  },
  interactiveAccountResume: {
    fixtures: "actors",
    file: "interactive-account-resume.spec.ts",
    title:
      "pending interactive connections restart failed and expired attempts and switch to secrets or OAuth",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses loopback sign-in and OAuth backends through the shared hosted server."),
      local: na("Uses hosted pending connection HTTP routes."),
    },
  },
  interactiveAccountDialog: {
    fixtures: "actors",
    file: "interactive-account-dialog.spec.ts",
    title:
      "the Connect dialog shows an app-owned sign-in's code and link, takes a pasted address, starts a refused sign-in again, and confirms before unlinking deletes the account",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "This scenario uses a loopback credential backend and the shared hosted dashboard through self-host.",
      ),
      local: na("This scenario exercises the hosted Accounts tab."),
    },
  },
  appCallerIdentity: {
    fixtures: "actors",
    file: "app-caller-identity.spec.ts",
    title: "shared app handlers and cached dynamic tools retain each caller's stable identity",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no hosted organization members to share an app with."),
    },
  },
  localAppCallerIdentity: {
    file: "local-app-caller-identity.spec.ts",
    title: "Local app handlers receive the stable caller independently of accounts and tool input",
    targets: {
      local: scheduled,
      "self-host": na("Hosted caller identity has a separate shared-app scenario."),
      cloud: na("Hosted caller identity has a separate shared-app scenario."),
    },
  },
  workflowStarts: {
    fixtures: "actors",
    file: "workflows.spec.ts",
    title:
      "app workflow starts enforce permissions, input and idempotency keys in isolated app code",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted app and account management routes."),
    },
  },
  workflowsInUse: {
    fixtures: "actors",
    file: "workflows.spec.ts",
    title: "running app workflows keep their account and app from deletion",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted app and account management routes."),
    },
  },
  workflows: {
    fixtures: "actors",
    file: "workflows.spec.ts",
    title: "app workflows pin versions and accounts and retry steps",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("This scenario uses hosted app and account management routes."),
    },
  },
  workflowHistory: {
    fixtures: "actors",
    file: "workflows.spec.ts",
    title: "app workflows launch from handlers and isolate paginated history",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted app and account management routes."),
    },
  },
  workflowFailures: {
    fixtures: "actors",
    file: "workflows.spec.ts",
    title: "app workflow runs report approval and execution failure reasons",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted app and account management routes."),
    },
  },
  workflowFailureDetails: {
    fixtures: "actors",
    file: "workflows.spec.ts",
    title: "errored app workflow runs name the failing step and redact account credentials",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted app and account management routes."),
    },
  },
  workflowStepTimeout: {
    fixtures: "actors",
    file: "workflows.spec.ts",
    title: "app workflow step timeouts roll back the step's writes",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted app and account management routes."),
    },
  },
  workflowTermination: {
    fixtures: "actors",
    file: "workflows.spec.ts",
    title: "terminating an app workflow requires permission and stops later steps",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted app and account management routes."),
    },
  },
  workflowTimeout: {
    fixtures: "actors",
    file: "workflow-durability.spec.ts",
    title: "a timed-out workflow step keeps its committed write exactly once across retries",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted app management routes."),
    },
  },
  workflowSleep: {
    fixtures: "actors",
    file: "workflow-durability.spec.ts",
    title: "workflow sleep preserves completed mutations and resumes execution",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted app management routes."),
    },
  },
  appDataMigrationHistory: {
    fixtures: "actors",
    file: "app-data-limits.spec.ts",
    title:
      "applied app SQL migrations cannot be edited, renamed, removed or replaced, and a misnamed migration file is refused",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted app deploy and tool call routes."),
    },
  },
  appDataMigrationApply: {
    fixtures: "actors",
    file: "app-data-limits.spec.ts",
    title:
      "an app SQL migration that fails applies none of the deploy's migrations, and a migration's trailing comments change nothing",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted app deploy and tool call routes."),
    },
  },
  appDataWithoutDatabase: {
    fixtures: "actors",
    file: "app-data-limits.spec.ts",
    title:
      "an app without migrations has no database, and reactivating a version from before its migrations does not let a later deploy drop them",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted app deploy and tool call routes."),
    },
  },
  appDataQueries: {
    fixtures: "actors",
    file: "app-data-limits.spec.ts",
    title:
      "app SQL queries never commit, settings and transactions cannot be loosened, and large reads, writes and lists are not capped",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted app deploy and tool call routes."),
    },
  },
  mcpEvents: {
    fixtures: "actors",
    file: "mcp-events.spec.ts",
    title:
      "an MCP client lists the one event every caller is offered, subscribes to an app's event with a verified webhook and receives signed, retried, filtered deliveries until it unsubscribes or loses access",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted account, webhook and personal access token routes."),
    },
  },
  mcpEventChanges: {
    fixtures: "actors",
    file: "mcp-events-changes.spec.ts",
    title:
      "a refresh after a redeploy removed a subscription's filter or event is refused with -32014 or -32011 and stops that subscription",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted personal access token and webhook routes."),
    },
  },
  mcpEventExpiresAfterRetention: {
    fixtures: "actors",
    file: "mcp-events-changes.spec.ts",
    title:
      "a today's app's event whose deliveries keep being refused until it is older than events are kept is dropped, as at the base, and never delivered after",
    serverEnvironment: {
      EXECUTOR_TEST_EVENT_RETENTION_MS: "60000",
      EXECUTOR_APPS_PLATFORM: "false",
    },
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud's event retention is not shortened for a test."),
      local: na("This scenario uses hosted personal access token and webhook routes."),
    },
  },
  mcpEventsAppRemoval: {
    fixtures: "actors",
    file: "mcp-events-app-removal.spec.ts",
    title:
      "removing an app ends its event subscriptions, and a subscription to a new app with the same name binds to the new app",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted personal access token and webhook routes."),
    },
  },
  mcpEventsAppHidden: {
    fixtures: "actors",
    file: "mcp-events-app-removal.spec.ts",
    title:
      "a refresh by a caller who can no longer see the event's app is refused as an unknown event",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted personal access token and webhook routes."),
    },
  },
  mcpEventSelections: {
    fixtures: "actors",
    file: "mcp-events-selections.spec.ts",
    title:
      "the one listed event selects every app's events, one app's or one event's with its filters, as separate subscriptions whose deliveries name their app and event, including an app deployed after subscribing",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted personal access token and webhook routes."),
    },
  },
  mcpEventGrants: {
    fixtures: "actors",
    file: "mcp-events-grants.spec.ts",
    title:
      "an OAuth grant selects an app's events beside its tools, all by default or by name, and selecting none refuses subscribing and stops its deliveries, while a selection of every app keeps delivering the apps the grant still includes",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted OAuth grant narrowing and webhook routes."),
    },
  },
  localMcpEvents: {
    file: "local-mcp-events.spec.ts",
    title:
      "local delivers MCP events to a verified loopback receiver, retries a refused delivery, stops after unsubscribing and delivers a selection of every app with each event's app and name",
    targets: {
      local: scheduled,
      "self-host": na("Self-host and Cloud cover events in the MCP events scenarios."),
      cloud: na("Self-host and Cloud cover events in the MCP events scenarios."),
    },
  },
  mcpEventAccounts: {
    fixtures: "actors",
    file: "mcp-events-accounts.spec.ts",
    title:
      "an event reaches only subscribers who may use every account its invocation used, and a grant limited to some accounts only those that used them",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has one user, who may use every account."),
    },
  },
  appCallbacks: {
    fixtures: "actors",
    file: "app-callbacks.spec.ts",
    title:
      "an app with storage answers its webhook verification and other calls while one call waits",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted account and webhook management routes."),
    },
  },
  appContext: {
    fixtures: "actors",
    file: "app-context.spec.ts",
    title: "standalone app handlers receive fresh accounts and scoped storage",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario uses hosted account and webhook management routes."),
    },
  },
  invitationRoles: {
    fixtures: "actors",
    file: "invitation-roles.spec.ts",
    title: "invitation roles cannot grant owner authority through native auth routes",
    targets: {
      local: na("Hosted organization invitations."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  invitationDialog: {
    fixtures: "actors",
    file: "invitation-dialog.spec.ts",
    title: "sending an invitation shows a success view with its link",
    targets: {
      local: na("Hosted organization invitations."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  invitationReaccept: {
    fixtures: "actors",
    file: "invitation-reaccept.spec.ts",
    title: "reopening an accepted invitation says the member already joined",
    targets: {
      local: na("Hosted organization invitations."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  invitationPrivacy: {
    fixtures: "actors",
    file: "invitation-security.spec.ts",
    title: "invitation secrets are available only to current organization administrators",
    targets: {
      local: na("Hosted organization invitations."),
      "self-host": scheduled,
      cloud: scheduled,
    },
  },
  invitationRedemption: {
    fixtures: "actors",
    file: "invitation-redemption.spec.ts",
    title: "self-host invitation links admit the intended role exactly once",
    targets: {
      local: na("Self-host invitation signup."),
      "self-host": scheduled,
      cloud: na("Cloud requires a verified recipient instead of password registration."),
    },
  },
  invitationInviterAuthority: {
    fixtures: "actors",
    file: "invitation-inviter-authority.spec.ts",
    legacyStorage: true,
    title:
      "self-host invitations left pending after their inviter lost the role to invite are neither accepted nor registered",
    targets: {
      local: na("Hosted organization invitations."),
      "self-host": scheduled,
      cloud: na("cloud-invitation-inviter-authority.spec.ts writes Cloud's own database."),
    },
  },
  invitationInviterResend: {
    fixtures: "actors",
    file: "invitation-inviter-authority.spec.ts",
    legacyStorage: true,
    title:
      "self-host invitations left pending after their inviter lost the role to invite are accepted once an owner resends them",
    targets: {
      local: na("Hosted organization invitations."),
      "self-host": scheduled,
      cloud: na("cloud-invitation-inviter-authority.spec.ts writes Cloud's own database."),
    },
  },
  cloudInvitationInviterResend: {
    fixtures: "actors",
    file: "cloud-invitation-inviter-authority.spec.ts",
    title:
      "Cloud invitations left pending after their inviter lost the role to invite are accepted once an owner resends them",
    targets: {
      local: na("Hosted organization invitations."),
      "self-host": na("invitation-inviter-authority.spec.ts writes self-host's own database."),
      cloud: managedCloud,
    },
  },
  cloudInvitationInviterAuthority: {
    fixtures: "actors",
    file: "cloud-invitation-inviter-authority.spec.ts",
    title:
      "Cloud invitations left pending after their inviter lost the role to invite are neither accepted nor offered at entry",
    targets: {
      local: na("Hosted organization invitations."),
      "self-host": na("invitation-inviter-authority.spec.ts writes self-host's own database."),
      cloud: managedCloud,
    },
  },
  invitationReadmission: {
    fixtures: "actors",
    file: "invitation-redemption.spec.ts",
    title:
      "self-host invitations readmit a former admin as a member only with their password and die with their inviter's membership",
    targets: {
      local: na("Self-host invitation signup."),
      "self-host": scheduled,
      cloud: na("Cloud requires a verified recipient instead of password registration."),
    },
  },
  lanHttpDashboard: {
    file: "lan-http-dashboard.spec.ts",
    title:
      "a self-host dashboard served over plain HTTP at a LAN address sets up, copies, adds apps, starts workflows and connects without a secure context",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud is served only over HTTPS."),
      local: na("Local is served only on loopback, which browsers treat as a secure context."),
    },
  },
  appUiWithoutAppDomain: {
    file: "app-ui-without-app-domain.spec.ts",
    title: "a self-host with no app domain says an app UI has no address because of the domain",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud always has an app domain."),
      local: na(
        "Local serves app UIs from its own origin; only self-host starts a scenario-owned server.",
      ),
    },
  },
  mcpOAuthPrivateHttpOrigin: {
    file: "mcp-oauth-private-http-origin.spec.ts",
    title:
      "MCP OAuth at a private plain-HTTP origin names one issuer in discovery, the authorization response and the token",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud is served over HTTPS only."),
      local: na(
        "Local serves MCP on loopback, whose HTTP issuer was never rewritten; only self-host starts a scenario-owned server at another origin.",
      ),
    },
  },
  remoteRegistryFailures: {
    file: "registry-failures.spec.ts",
    title:
      "Public app catalog refuses registry redirects, reports distinct registry failures and leaves out listings it cannot read",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud serves the registry from its own database instead of a remote origin."),
      local: na(
        "Local uses the same registry client; only self-host starts a scenario-owned server.",
      ),
    },
  },
  idlePollTraces: {
    file: "idle-poll-traces.spec.ts",
    title:
      "An idle server's checks for due runs, queued jobs and event deliveries export no traces",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud dispatches on alarms and requests, not by polling."),
      local: na(
        "Local runs the same scheduler and event loops; only self-host starts a scenario-owned server.",
      ),
    },
  },
  telemetryViewer: {
    file: "telemetry-viewer.spec.ts",
    title:
      "The local collector serves the trace viewer: its trace list, a trace, a reload, an unknown trace and the logs filters",
    targets: {
      local: scheduled,
      "self-host": na(
        "The image's collector has no address a browser can reach, so it serves no viewer.",
      ),
      cloud: na("Cloud exports to its own collector, not the bundled one."),
    },
  },
  telemetryPartialTrace: {
    file: "telemetry-partial-trace.spec.ts",
    title:
      "A trace the collector answers in part fails a check that reads it and stays marked in evidence",
    targets: {
      "self-host": scheduled,
      local: na(
        "The suite's span reader is the same on every target; the self-host run covers it.",
      ),
      cloud: na("Attached Cloud reads Axiom, which answers no trace in part."),
    },
  },
  telemetryStoreIdleAtBound: {
    file: "telemetry-store-bound.spec.ts",
    title:
      "The bundled collector at its size bound keeps its traces while an idle server's exports trickle in",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud exports to its own collector, not the bundled one."),
      local: na("Local ships the same collector bundle; the self-host run covers it."),
    },
  },
  failedPollTraces: {
    legacyStorage: true,
    file: "idle-poll-traces.spec.ts",
    title:
      "A failing check for due runs, queued jobs or event deliveries exports which statement failed",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud dispatches on alarms and requests, not by polling."),
      local: na(
        "Local runs the same scheduler and event loops; only self-host starts a scenario-owned server.",
      ),
    },
  },
  remoteRegistryReleasedClients: {
    file: "registry-failures.spec.ts",
    title:
      "Clients released before publisher scopes find a remote registry's listings by the names they were shown, are refused a name two listings share, and copy only the commit they were shown",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud serves the registry from its own database instead of a remote origin."),
      local: na(
        "Local uses the same registry client; only self-host starts a scenario-owned server.",
      ),
    },
  },
  telemetryBackpressure: {
    file: "telemetry-backpressure.spec.ts",
    title:
      "Crash reports a shedding collector refuses are resent after its Retry-After, within budget",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud's Worker reads its collector address at start; only self-host starts a scenario-owned server.",
      ),
      local: na("Local uses the same relay; only self-host starts a scenario-owned server."),
    },
  },
  appTelemetryBurst: {
    file: "telemetry-backpressure.spec.ts",
    title: "A burst of app calls behind a shedding collector delivers every call's app telemetry",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud's Worker reads its collector address at start; only self-host starts a scenario-owned server.",
      ),
      local: na("Local uses the same relay; only self-host starts a scenario-owned server."),
    },
  },
  addAppRegistry: {
    file: "add-app-registry.spec.ts",
    title: "Add app lists catalog apps and never reads the public registry",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud serves the registry from its own database instead of a remote origin."),
      local: na(
        "Local uses the same registry client; only self-host starts a scenario-owned server.",
      ),
    },
  },
  selfHostOnboarding: {
    file: "self-host-onboarding.spec.ts",
    title: "Self-host administrator setup connects accounts and an agent before Apps",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud has its own team creation journey."),
      local: na("Local uses device pairing instead of administrator setup."),
    },
  },
  selfHostUpdateCheck: {
    file: "self-host-update-check.spec.ts",
    title:
      "Self-host asks its npm registry once for a newer release, with only a plain client's headers, and shows owners and admins how to update, never members",
    targets: updateCheckTargets,
  },
  selfHostUpdateCheckChannels: {
    file: "self-host-update-check.spec.ts",
    title:
      "Self-host offers a stable instance only a stable release, and a beta instance a newer stable release",
    targets: updateCheckTargets,
  },
  selfHostUpdateCheckDaily: {
    file: "self-host-update-check.spec.ts",
    title:
      "Self-host asks its npm registry for a newer release at most once a day whatever the answer or restarts, and keeps showing the release it last heard of through an outage",
    targets: updateCheckTargets,
  },
  selfHostUpdateCheckRecord: {
    file: "self-host-update-check.spec.ts",
    title:
      "Self-host asks nothing for a newer release and warns once a start when it cannot record the attempt, and asks once it can",
    targets: updateCheckTargets,
  },
  selfHostUpdateCheckMirror: {
    file: "self-host-update-check.spec.ts",
    title:
      "Self-host reads a private plain-HTTP mirror for a newer release as app installs do, directly whatever the proxy variables say",
    targets: updateCheckTargets,
  },
  selfHostUpdateCheckOff: {
    file: "self-host-update-check.spec.ts",
    title: "Self-host shows no update and asks nothing when its update check is turned off",
    targets: updateCheckTargets,
  },
  selfHostUpdateCheckAirGapped: {
    file: "self-host-update-check.spec.ts",
    title: "Self-host shows no update and no error when its npm registry cannot be reached",
    targets: updateCheckTargets,
  },
  selfHostUpdateCheckUnanswered: {
    file: "self-host-update-check.spec.ts",
    title:
      "Self-host starts, sets up and serves without an update while its npm registry never answers",
    targets: updateCheckTargets,
  },
  selfHostCatalogFeed: {
    file: "self-host-catalog-feed.spec.ts",
    title:
      "Self-host onboarding, Add app and the agent's catalog tool say why official apps are missing when the app feed cannot be read or is turned off",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud's deploy sets its feed and cannot turn it off; the listing code is shared."),
      local: na("Local has no onboarding account step; the listing and notice are shared code."),
    },
  },
  onboardingGoogle: {
    file: "cloud-onboarding.spec.ts",
    title: "Cloud onboarding with Google opens prepared team confirmation",
    targets: cloudOnboarding,
  },
  onboardingAssistant: {
    file: "cloud-onboarding.spec.ts",
    title:
      "Cloud onboarding's assistant step notices any MCP client, and Claude's guide calls connected only an assistant that connects over MCP after it opens",
    targets: cloudOnboarding,
  },
  onboardingGithub: {
    file: "cloud-onboarding.spec.ts",
    title: "Cloud onboarding with GitHub retains edited team details through a failed confirmation",
    targets: cloudOnboarding,
  },
  onboardingGuideRevisit: {
    file: "cloud-onboarding.spec.ts",
    title:
      "Cloud onboarding's Claude guide on a phone keeps its screen and connection check through reloads, history and links",
    targets: cloudOnboarding,
  },
  onboardingEmail: {
    file: "cloud-onboarding.spec.ts",
    title:
      "Cloud onboarding from Get started signs up by email, registers a passkey and uses it for returning sign-in",
    targets: cloudOnboarding,
  },
  onboardingSkip: {
    file: "cloud-onboarding.spec.ts",
    title:
      "Cloud onboarding can skip a passkey and returning email sign-in keeps the existing team",
    targets: cloudOnboarding,
  },
  onboardingAssistantFirst: {
    file: "cloud-onboarding-experiment.spec.ts",
    title:
      "Cloud onboarding experiment's winning order connects the assistant, then accounts, then reaches the first prompt",
    targets: { ...cloudOnboarding, cloud: managedCloud },
  },
  onboardingOrderIgnored: {
    file: "cloud-onboarding-experiment.spec.ts",
    title:
      "Cloud onboarding experiment has ended: a new team opens on the assistant step even when PostHog answers accounts_first, and the order flag is never asked for or exposed",
    targets: { ...cloudOnboarding, cloud: managedCloud },
  },
  onboardingExperimentUnavailable: {
    file: "cloud-onboarding-experiment.spec.ts",
    title:
      "Cloud onboarding experiment serves the assistant first, then accounts, without an exposure when flags are unavailable",
    targets: { ...cloudOnboarding, cloud: managedCloud },
  },
  onboardingRequired: {
    file: "cloud-onboarding-skip-experiment.spec.ts",
    title:
      "Cloud onboarding skip experiment required keeps setup, the assistant then accounts, until both steps are done",
    targets: { ...cloudOnboarding, cloud: managedCloud },
  },
  onboardingSkippable: {
    file: "cloud-onboarding-skip-experiment.spec.ts",
    title: "Cloud onboarding skip experiment skippable still skips both steps to the dashboard",
    targets: { ...cloudOnboarding, cloud: managedCloud },
  },
  v1McpForward: {
    fixtures: "actors",
    file: "cloud-v1-mcp-forward.spec.ts",
    title:
      "Cloud accepts MCP requests v1 forwards for a moved workspace, with a new signed bearer for each request of a session, scopes a toolkit's bearer to the caller's own copy and runs its calls under it, also for a copy the import recorded under another id, and refuses a wrong signature, an expired or too long-lived bearer, an account, organization or toolkit copy the import never mapped, and a toolkit claim without its connection",
    targets: { ...cloudOnboarding, cloud: managedCloud },
  },
  v1HandoffSignIn: {
    fixtures: "actors",
    file: "cloud-v1-session-handoff.spec.ts",
    title:
      "Cloud v1 session handoff hands a moved workspace's member from their v1 session to v2: the handoff starts a session for the user the import mapped and opens the organization with no referrer, a browser signed in as them is only redirected to the organization it last used while still a member, one signed in as another member keeps its session, and a used token opens sign-in",
    targets: { ...cloudOnboarding, cloud: managedCloud },
  },
  v1HandoffRefusals: {
    fixtures: "actors",
    file: "cloud-v1-session-handoff.spec.ts",
    title:
      "Cloud v1 session handoff opens v2 sign-in without a session for a handoff with a wrong signature, an expired or too long-lived token, another audience or version, a WorkOS user the import never mapped, or a member who has left the organization",
    targets: { ...cloudOnboarding, cloud: managedCloud },
  },
  v1ShutdownMcpUrls: {
    fixtures: "actors",
    file: "cloud-v1-shutdown.spec.ts",
    title:
      "Cloud's edge serves v1's MCP URLs after v1 shuts down: discovery names each URL and v2's issuer, an AuthKit token or none gets that URL's challenge, a v2 grant signed in for a v1 slug reaches the organization it moved to though its v2 slug differs and another team holds the v1 slug, merged organizations' slugs and the org_ id reach the same one, and an unknown slug, a non-member and a key that names no organization are refused",
    targets: { ...cloudOnboarding, cloud: managedCloud },
  },
  v1ShutdownToolkitUrls: {
    fixtures: "actors",
    file: "cloud-v1-shutdown.spec.ts",
    title:
      "Cloud's edge serves v1's toolkit URLs after v1 shuts down: a grant signed in for one is bound to the caller's own copy, with or without the organization in the URL, a key there is narrowed to the copy, a member without a copy is refused, and another grant is sent to sign in for the toolkit",
    targets: { ...cloudOnboarding, cloud: managedCloud },
  },
  v1ShutdownSdkSignIn: {
    fixtures: "actors",
    file: "cloud-v1-shutdown.spec.ts",
    title:
      "An MCP SDK client holding AuthKit's registration and tokens for a v1 URL rediscovers v2's authorization server once it is refused, signs in there once and lists its tools",
    targets: { ...cloudOnboarding, cloud: managedCloud },
  },
  v1ShutdownConsentPage: {
    fixtures: "actors",
    file: "cloud-v1-shutdown.spec.ts",
    title:
      "A person approves a client for one of v1's MCP URLs on Cloud's consent page in the browser, and the grant lists the URL's tools",
    targets: { ...cloudOnboarding, cloud: managedCloud },
  },
  v1ShutdownEdgePages: {
    fixtures: "actors",
    file: "cloud-v1-shutdown.spec.ts",
    title:
      "Cloud's edge serves v1's client ID metadata documents byte for byte and the site's own terms, privacy and Google OAuth pages after v1 shuts down, redirects v1's dashboards to the organizations they moved to and v1's sign-in to v2's, shows a page for a connected-account sign-in v1 started, and answers 410 for the rest of v1's API",
    targets: { ...cloudOnboarding, cloud: managedCloud },
  },
  v1ShutdownAuthKitHost: {
    fixtures: "actors",
    file: "cloud-v1-shutdown.spec.ts",
    title:
      "Cloud answers v1's AuthKit sign-in host after v1 shuts down: its metadata is gone, a refresh there is a dead grant, a revocation succeeds, its sign-in page tells the person how to reconnect without showing what the request carried, and nothing else is served there",
    targets: { ...cloudOnboarding, cloud: managedCloud },
  },
  v1ShutdownApiKeyCapture: {
    fixtures: "actors",
    file: "cloud-v1-shutdown.spec.ts",
    title:
      "Cloud validates a v1 WorkOS API key it does not hold against v1's WorkOS on its first use, stores it as a native key of its owner pinned to the organization it moved to, and then serves it on v1's URLs, v2's MCP and v2's API with WorkOS refusing every call; an unknown key is refused and not asked about again soon, an unanswered WorkOS is a retryable 503, and a key of an organization that did not move, or one its owner deleted in v2, is not stored",
    targets: { ...cloudOnboarding, cloud: managedCloud },
  },
  slowAutumnDeadlines: {
    file: "cloud-autumn-slow.spec.ts",
    title:
      "Cloud's billing overview sends one Autumn read while Autumn is slow, and says it is unavailable within its own deadline",
    targets: { ...cloudOnboarding, cloud: managedCloud },
  },
  localSkills: {
    file: "local-skills.spec.ts",
    title: "local MCP skills follow configured copies and app versions",
    targets: {
      local: scheduled,
      "self-host": na(
        "Local bearer access is covered here; hosted OAuth skills use the hosted scenario.",
      ),
      cloud: na(
        "Local bearer access is covered here; hosted OAuth skills use the hosted scenario.",
      ),
    },
  },
  localAppsHost: {
    file: "local-apps-host-1.spec.ts",
    newFormat: true,
    title:
      "a new-format app deploys to local Executor and an agent reaches it through search, describe, call, execute and skills",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  cloudAppsDeployRefusesBadSetupHelp: {
    fixtures: "actors",
    file: "cloud-apps-setup-help.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, a new-format deploy whose credential setup help the Formatter Worker refuses (a link that is not https, raw HTML, an image) or that is too long is refused in today's words, naming the requirement, provider, method and field, and leaves no app; good help deploys",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local's setup help check is localAppsDeployRefusesBadSetupHelp."),
      "self-host": na("Self-host's setup help check is selfHostAppsDeployRefusesBadSetupHelp."),
    },
  },
  selfHostAppsDeployRefusesBadSetupHelp: {
    fixtures: "actors",
    file: "self-host-apps-provider-options.spec.ts",
    newFormat: true,
    title:
      "on self-host, a new-format deploy whose credential setup help has a link that is not https, raw HTML, an image, a guide or client guide over 4,000 characters or a field description over 1,000 is refused in today's words, naming the requirement, provider, method and field, and leaves no app; good help deploys",
    targets: {
      "self-host": scheduled,
      local: na("Local's setup help check is localAppsDeployRefusesBadSetupHelp."),
      cloud: na("Cloud reads setup help with its Formatter Worker; its own scenario covers that."),
    },
  },
  selfHostAppsAccountsOAuthOptions: {
    fixtures: "actors",
    file: "self-host-apps-provider-options.spec.ts",
    newFormat: true,
    title:
      "on self-host, a member links a new-format app's provider declared with Provider.oauth2's tokenRequestFormat \"json\" through the organization's OAuth client, its token request goes as JSON, and the app reads the token",
    targets: {
      "self-host": scheduled,
      local: na("Local's OAuth options scenario is localAppsAccountsOAuthOptions."),
      cloud: na("The OAuth stand-in runs beside the server; local and self-host cover the option."),
    },
  },
  localAppsDeployRefusesBadSetupHelp: {
    file: "local-apps-setup-help.spec.ts",
    newFormat: true,
    title:
      "a new-format deploy whose credential setup help has a link that is not https, raw HTML, an image, a guide or client guide over 4,000 characters or a field description over 1,000 is refused in today's words, naming the requirement, provider, method and field, and leaves no app; good help deploys",
    targets: {
      local: scheduled,
      "self-host": na("Self-host's setup help check is its own scenario, in an organization."),
      cloud: na("Cloud reads setup help with its Formatter Worker; its own scenario covers that."),
    },
  },
  localAppsAccountsMachineInUserSlot: {
    file: "local-apps-oauth-options.spec.ts",
    newFormat: true,
    title:
      "as in today's format, a new-format app whose user account is a client_credentials provider deploys, a member links it with their own client and no browser, and the app reads that member's token",
    targets: {
      local: scheduled,
      "self-host": na(
        "The grant's handling is the shared OAuth code; local covers a user slot's machine credential.",
      ),
      cloud: na(
        "The token stand-in runs beside the server; local covers a user slot's machine credential.",
      ),
    },
  },
  localAppsAccountsOAuthOptions: {
    file: "local-apps-oauth-options.spec.ts",
    newFormat: true,
    title:
      "a new-format app's provider declared with Provider.oauth2's tokenRequestFormat \"json\" is linked through OAuth with its token request sent as JSON, and the app reads the token",
    targets: {
      local: scheduled,
      "self-host": na(
        "Self-host's OAuth options scenario is its own, with an organization's member.",
      ),
      cloud: na("The OAuth stand-in runs beside the server; local and self-host cover the option."),
    },
  },
  localAppsAccounts: {
    file: "local-apps-accounts.spec.ts",
    newFormat: true,
    title:
      "a new-format app declares accounts and settings, a person links them, and the app gets real tokens, owners, renewal on rejection and reconnection",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  selfHostAppsHostReadFails: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host, when the app host's read fails at an app's address, a today's app, deployed or never deployed, gets today's answer byte for byte",
    targets: {
      "self-host": fromSourceOnly(
        "The app host's read is made to fail through an e2e-only request header, which only an e2e start reads.",
      ),
      local: na("localAppsHostTodayReadFails holds the same on local."),
      cloud: na(
        "Not yet run on Cloud: no scenario fails a Cloud app host read and checks today's answer stays byte for byte.",
      ),
    },
  },
  selfHostAppsHostAmongVersioned: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host, while every app has a version in today's format a search and a call ask the app host nothing; once a new-format app with none is deployed it is found and reached among them, a search lists the app host's apps in one narrow statement and reads the apps it searches in at most one more, and a call into an app in today's format makes only the narrow listing",
    targets: {
      "self-host": fromSourceOnly(
        "The released image runs no telemetry collector, and this scenario counts the app host's statements from the request's spans.",
      ),
      local: na("localAppsHostAmongVersioned holds the same on local."),
      cloud: na("Cloud's twin is cloudAppsHostAmongVersioned."),
    },
  },
  selfHostAppsHost: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "a new-format app deploys to self-host and a member's agent reaches it through search, describe, call, execute and skills, beside an app in today's format",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has its own scenario for the app host."),
      cloud: na("The app host is not wired into Cloud yet."),
    },
  },
  selfHostAppsRemoteQuestion: {
    fixtures: "actors",
    file: "self-host-apps-remote-question.spec.ts",
    newFormat: true,
    title:
      "on self-host, a member's remote MCP server that asks a question mid-call has it put to that member and their answer returned as one call, another member cannot answer it and the remote never hears from them, and a question answered after a redeploy is refused as a call on a version that changed and is not sent to the remote again",
    targets: {
      "self-host": scheduled,
      local: na(
        "A question bound to one of several members is self-host's; local has one operator.",
      ),
      cloud: na("Questions are the gateway's, shared by every host; self-host covers the members."),
    },
  },
  selfHostAppsQuestionAnswered: {
    fixtures: "actors",
    file: "apps-question-answered.spec.ts",
    newFormat: true,
    title:
      "two members each answer the question a new-format app asked them through the gateway's call, and each call gets its own answer",
    targets: {
      "self-host": scheduled,
      cloud: appsPlatformCloud,
      local: na("Local's clear_notes scenario answers a question for its one operator."),
    },
  },
  selfHostAppsConnectionCompleter: {
    fixtures: "actors",
    file: "apps-connection-completer.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "true" },
    title:
      "on self-host only the member who started an account connection completes it: another member of the organisation is refused and nothing is linked",
    targets: {
      "self-host": scheduled,
      local: na(
        "Local has one operator, so no second member or organisation can complete a connection.",
      ),
      cloud: na("Not yet run on Cloud."),
    },
  },
  selfHostAppsConnectionCompleterRecordedTarget: {
    fixtures: "actors",
    legacyStorage: true,
    file: "apps-connection-completer.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "true" },
    title:
      "on self-host a completion whose recorded app, requirement or scope is not the connection's own is refused, and nothing is linked",
    targets: {
      "self-host": fromSourceOnly(
        "No route records a connection whose app, requirement or scope differs from its own, so the scenario rewrites the record in the product database; the released image keeps that database inside workerd, where the runner cannot write.",
      ),
      local: na(
        "Local has one operator, so no second member or organisation can complete a connection.",
      ),
      cloud: na("Not yet run on Cloud."),
    },
  },

  selfHostAppsAccountCheckFailures: {
    fixtures: "actors",
    file: "self-host-apps-account-check.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "true" },
    title:
      "on self-host, an account whose provider's check fails is shown with the check's own kind and message, the credential it was handed replaced, and a check that does not finish in 10 s could not verify the account and asks nobody to reconnect",
    targets: {
      "self-host": scheduled,
      local: na("The local scenario is localAppsAccountCheckFailures."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  localAppsAccountCheckFailures: {
    file: "local-apps-account-check.spec.ts",
    newFormat: true,
    title:
      "on local, an account whose provider's check fails is shown with the check's own kind and message, the credential it was handed replaced, and a check that does not finish in 10 s could not verify the account and asks nobody to reconnect",
    targets: {
      local: scheduled,
      "self-host": na("The self-host scenario is selfHostAppsAccountCheckFailures."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  selfHostAppsAccountCheckAtLink: {
    fixtures: "actors",
    file: "self-host-apps-account-check-at-link.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "true" },
    title:
      "on self-host, a new-format app's check runs on a key before it is saved: a key it calls unauthorized is refused in the form with the app's own message, the key replaced, nothing saved and the connection still open, a rate-limited key saves with the warning, and a check that does not finish in 10 s saves as could not verify",
    targets: {
      "self-host": scheduled,
      local: na("The local scenario is localAppsAccountCheckAtLink."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  selfHostAppsAccountCheckOAuthAtLink: {
    fixtures: "actors",
    file: "self-host-apps-account-check-oauth.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "true" },
    title:
      "on self-host, a new-format app's check runs on an OAuth sign-in before the account is saved: one the check calls unauthorized is refused with the app's own message, the token replaced, and nothing is saved or linked",
    targets: {
      "self-host": scheduled,
      local: na("Local's OAuth completion runs the same check before saving; self-host shows it."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  localAppsAccountCheckAtLink: {
    file: "local-apps-account-check-at-link.spec.ts",
    newFormat: true,
    title:
      "on local, a new-format app's check runs on a key before it is saved: a key it calls unauthorized is refused with the app's own message, the key replaced, nothing saved and the connection still open, a rate-limited key saves with the warning, and a check that does not finish in 10 s saves as could not verify",
    targets: {
      local: scheduled,
      "self-host": na("The self-host scenario is selfHostAppsAccountCheckAtLink."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  localAccountConnectOffNoReread: {
    file: "local-account-connect-off.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "on local with new-format apps off, saving a key in a today's-format app's connection link shows the account connected without reading the connection again, as before the build",
    targets: {
      local: scheduled,
      "self-host": na("Self-host's connection dialog is selfHostAccountLinkReturnOff."),
      cloud: na("Cloud's web build has its own scenarios."),
    },
  },
  localAppsOAuthAppResourceOff: {
    file: "local-apps-oauth-app-resource.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "on local with new-format apps off, OAuth authorization for an app's MCP URL is refused as no resource, as before the build, while Executor's own MCP URL still reaches consent",
    targets: {
      local: scheduled,
      "self-host": na("The self-host scenario is selfHostAppsOAuthAppResourceOff."),
      cloud: na("Cloud has its own scenario: cloudAppsOAuthAppResourceOff."),
    },
  },
  localAppsOAuthConsentAfterOff: {
    file: "local-apps-oauth-app-resource.spec.ts",
    newFormat: true,
    title:
      "on local, a consent page for a new-format app's MCP URL opened while new-format apps are on and submitted after a restart with them off is refused as no resource: no code or grant is made and the client's earlier grant is kept",
    targets: {
      local: scheduled,
      "self-host": na("The consent hook is shared; local proves it."),
      cloud: na("The consent hook is shared; local proves it."),
    },
  },
  localAppsOAuthAppResourceOn: {
    file: "local-apps-oauth-app-resource.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "true" },
    title:
      "on local with new-format apps on, OAuth authorization for the MCP URL of a slug that is no new-format app is refused as no resource, and a deployed new-format app's reaches consent",
    targets: {
      local: scheduled,
      "self-host": na("The self-host scenario is selfHostAppsOAuthAppResourceOn."),
      cloud: na("Cloud's twin is cloudAppsOAuthAppResourceOn."),
    },
  },
  selfHostAppsOAuthAppResourceOff: {
    fixtures: "actors",
    file: "apps-oauth-app-resource.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "on self-host with new-format apps off, OAuth authorization for an app's MCP URL is refused as no resource, as before the build, while Executor's own MCP URL still reaches consent",
    targets: {
      "self-host": scheduled,
      local: na("The local scenario is localAppsOAuthAppResourceOff."),
      cloud: na("Cloud has its own scenario: cloudAppsOAuthAppResourceOff."),
    },
  },
  selfHostAppsOAuthAppResourceOn: {
    fixtures: "actors",
    file: "apps-oauth-app-resource.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "true" },
    title:
      "on self-host with new-format apps on, OAuth authorization for the MCP URL of a slug that is no new-format app is refused as no resource, a deployed new-format app's reaches consent, and before sign-in a served slug is answered exactly as an unknown one",
    targets: {
      "self-host": scheduled,
      local: na("The local scenario is localAppsOAuthAppResourceOn."),
      cloud: na("Cloud's twin is cloudAppsOAuthAppResourceOn."),
    },
  },
  selfHostAppsAppGrantTokenEndpoint: {
    fixtures: "actors",
    legacyStorage: true,
    file: "apps-app-grant-binding.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "true" },
    title:
      "on self-host with new-format apps on, the token endpoint refuses an app's code exchanged after another app took its slug, and refuses to refresh an app grant that has no binding to its app",
    targets: {
      "self-host": fromSourceOnly(
        "No route makes an app grant without its binding, so the scenario removes the binding in the product database; the released image keeps that database inside workerd, where the runner cannot write.",
      ),
      local: na("Local shares the token endpoint's plugin; self-host covers it."),
      cloud: na("cloudAppsAppGrantBinding covers Cloud's binding."),
    },
  },
  selfHostAppsAppGrantBinding: {
    fixtures: "actors",
    file: "apps-app-grant-binding.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "true" },
    title:
      "on self-host with new-format apps on, an OAuth grant for an app's MCP URL reaches only that app: after the app is removed or renamed and another app takes its slug, the old grant is refused there, and a removed app's grant can no longer be refreshed",
    targets: {
      "self-host": scheduled,
      local: na("Local shares the pass-through admission; self-host covers it."),
      cloud: na("cloudAppsAppGrantBinding covers Cloud."),
    },
  },
  cloudAppsAppGrantBinding: {
    fixtures: "actors",
    file: "cloud-apps-app-grant-binding.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud with new-format apps on, an OAuth grant for an app's MCP URL is bound to that app at consent: it reaches the app and refreshes, after the app is removed or renamed and another app takes its slug the old grant is refused there and at refresh, and consent for another organization's app slug binds nothing and is refused",
    targets: {
      cloud: appsPlatformCloud,
      local: na("selfHostAppsAppGrantBinding covers the binding on self-host."),
      "self-host": na("selfHostAppsAppGrantBinding covers self-host."),
    },
  },
  selfHostAppsCallersApart: {
    fixtures: "actors",
    file: "apps-callers-apart.spec.ts",
    newFormat: true,
    title:
      "two members calling one new-format app in turn and at once each get their own identity, and a member cannot answer another's question nor use it up",
    targets: {
      "self-host": scheduled,
      cloud: appsPlatformCloud,
      local: na("Local Executor has one operator, so there is no second caller."),
    },
  },
  selfHostAppsWorkflowChangedAsleep: {
    fixtures: "actors",
    file: "apps-changed-while-running.spec.ts",
    newFormat: true,
    title:
      "a deploy while workflow runs sleep, changing each body a different way (an activity added after or before the point reached, one passed renamed, two passed reordered, the sleep made longer or shorter), with what each waking run did",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Measured on self-host's workerd; the replay rule is Effect's, the same on every host.",
      ),
      local: na("Local runs the same workerd app host as self-host from source."),
    },
  },
  selfHostAppsRollbackAfterMigration: {
    fixtures: "actors",
    file: "apps-changed-while-running.spec.ts",
    newFormat: true,
    title:
      "an earlier version activated again, or its source deployed again, after a later one's migrations ran, with what its queries meet, what the owner reads, and whether the later migrations run twice when the later one comes back",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Measured on self-host's workerd; activation and migrations are the same code on every host.",
      ),
      local: na("Local runs the same workerd app host as self-host from source."),
    },
  },
  selfHostAppsHostIdentity: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "two members of one organization each reach a new-format app as themselves, with their name, email and role",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has one operator and no organizations."),
      cloud: na("The app host is not wired into Cloud yet."),
    },
  },
  selfHostAppsHostAudience: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "a new-format app restricted to a group refuses everyone else on its own address and in call, sends nobody signed in to sign in, and serves its public path with no identity",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has one operator and no audiences."),
      cloud: na("The app host is not wired into Cloud yet."),
    },
  },
  selfHostAppsBuiltPage: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "a new-format app deployed with a built page in ui/dist is served as it is on self-host, binary files included, and nothing of the app's build runs",
    targets: {
      "self-host": scheduled,
      local: na("localAppsBuiltPage covers local."),
      cloud: na("The app host is not wired into Cloud yet."),
    },
  },
  localAppsNoServiceWorker: {
    file: "local-apps-pages.spec.ts",
    newFormat: true,
    title:
      "an app's page cannot register a service worker at the app's address, so nothing of it outlives the app in a browser",
    targets: {
      local: scheduled,
      "self-host": na("The address's refusal is the same code on every host; local proves it."),
      cloud: na("The address's refusal is the same code on every host; local proves it."),
    },
  },
  localAppsPublicPathRateLimit: {
    file: "local-apps-pages.spec.ts",
    newFormat: true,
    title:
      "on local, Executor rate-limits writes to an app's public path: from one address ten a minute reach the app, and the next one past that, allowing for what the limit refills while they are sent, is refused with 429, a retry-after and RateLimited",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsPublicPathRateLimit covers self-host."),
      cloud: na("cloudAppsPublicPathRateLimit covers Cloud."),
    },
  },
  selfHostAppsPublicPathRateLimit: {
    fixtures: "actors",
    file: "self-host-apps-public-rate-limit.spec.ts",
    newFormat: true,
    title:
      "on self-host, Executor rate-limits writes to an app's public path: from one address ten a minute reach the app, and the next one past that, allowing for what the limit refills while they are sent, is refused with 429, a retry-after and RateLimited",
    targets: {
      "self-host": scheduled,
      local: na("localAppsPublicPathRateLimit covers local."),
      cloud: na("cloudAppsPublicPathRateLimit covers Cloud."),
    },
  },
  selfHostAppsSessionCookieHeld: {
    fixtures: "actors",
    file: "self-host-apps-session-cookie.spec.ts",
    newFormat: true,
    title:
      "on self-host, an app's own answer cannot set the host's app session cookie: a member whose browser is handed another person's session by the app is still served as the member",
    targets: {
      "self-host": scheduled,
      local: na("Local has one person; the cookie filter is the same code."),
      cloud: na("Cloud's address answers through the same cookie filter; self-host proves it."),
    },
  },
  selfHostAppsSiblingAppHeldOff: {
    fixtures: "actors",
    file: "self-host-apps-sibling-app.spec.ts",
    newFormat: true,
    title:
      "on self-host, another app of the same organization cannot frame an app's page or make it run a signed-in member's request from its own page",
    targets: {
      "self-host": scheduled,
      local: na(
        "Local's app addresses are separate sites, so a sibling's request is cross-site, which the address refuses.",
      ),
      cloud: na("Cloud's addresses share the same headers and checks; self-host proves them."),
    },
  },
  selfHostAppsPageForms: {
    fixtures: "actors",
    file: "self-host-apps-page-forms.spec.ts",
    newFormat: true,
    title:
      "on self-host, a plain HTML form on an app's page posts with the app's own origin and reaches the app, on a public page and on a member's page, while a form posted from another app's origin is refused before the app is called",
    targets: {
      "self-host": scheduled,
      local: na("localAppsPageForms covers local."),
      cloud: na("cloudAppsPageForms covers Cloud."),
    },
  },
  selfHostAppsBuiltInPageOverMcp: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host, an app with a page and no build configuration of its own, deployed purely through Executor's MCP tools with nothing built beforehand, is built by Executor itself and served: React, a Tailwind stylesheet, apps/theme.css and a file from ui/public/",
    targets: {
      "self-host": scheduled,
      local: na("localAppsBuiltInPageOverMcp covers local."),
      cloud: na("cloudAppsBuiltInPageOverMcp covers Cloud."),
    },
  },
  selfHostAppsDashboard: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "the self-host dashboard shows a new-format app as deployed with its page, setup notice, runs, calls, versions and tools; an admin sees every member's runs and calls, and a member who only uses it sees their own and cannot control runs or read versions",
    targets: {
      "self-host": scheduled,
      local: na("localAppsDashboard covers local, which has one operator."),
      cloud: na("The app host is not wired into Cloud yet."),
    },
  },
  selfHostAppsRecordsReaders: {
    fixtures: "actors",
    file: "self-host-apps-records.spec.ts",
    newFormat: true,
    title:
      "a new-format app's records are read in full by a member who may manage the app, and only as far as their own calls by a member who may only use it",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has one operator, who manages every app."),
      cloud: na("The app host is not wired into Cloud yet."),
    },
  },
  localAppsAccountsWakeBudget: {
    file: "local-apps-accounts.spec.ts",
    newFormat: true,
    title:
      "a new-format app out of wakes for the hour still has its link hook delivered, not refused, and the delivery starts no wake for newly due work, only lets work already in flight continue",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "0",
      EXECUTOR_TEST_APPS_HOST_WAKES_PER_HOUR: "3",
      EXECUTOR_TEST_APPS_HOST_WAKE_SPACING_MS: "20000",
    },
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsAccountsRemovalOrder: {
    file: "local-apps-accounts.spec.ts",
    newFormat: true,
    title:
      "removing an account that a today's-format app still uses is refused before any new-format app unlinks it",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsAccountsDeliveryResumes: {
    file: "local-apps-accounts.spec.ts",
    newFormat: true,
    title:
      "a link hook cut off by an Executor restart in the middle is delivered again afterwards and runs to the end",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsAccountsControlCallHeld: {
    file: "local-apps-accounts.spec.ts",
    newFormat: true,
    title:
      "a link hook whose first read of due account events gets no answer from the control plane is delivered after that read times out, not held until it answers",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_EVENTS_DUE_HOLD_MS: "120000" },
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The control plane's hold is a local test switch."),
    },
  },
  localAppsAccountsNamedClient: {
    file: "local-apps-accounts.spec.ts",
    newFormat: true,
    title:
      "a provider with no discovery links through the one OAuth client registered for it once the caller names that client, and is refused without one",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  selfHostAppsSessionStaysWithApp: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host a member's session reaches a new-format app's code only as the host's identity: the app sees no cookie, Authorization or forged identity, and the member's app cookie is refused at another app's address and by the product's API",
    targets: {
      "self-host": scheduled,
      local: na("localAppsSessionStaysWithApp covers local."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  selfHostAppsConnectOAuthFromApp: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host, the owner of an organisation with its own OAuth client for the provider, starting an OAuth link from a new-format app's own address, gets the dashboard's connection dialog with its account setup loaded within seconds, not a lasting placeholder",
    targets: {
      "self-host": scheduled,
      local: na(
        "Local's connection page is its own; localAppsAccounts covers OAuth linking there.",
      ),
      cloud: na("Accounts are not on Cloud yet."),
    },
  },
  selfHostAppsConnectReturnsToApp: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host a member who starts linking an account from a new-format app's own address finishes on the dashboard's connection page and is sent back to that app's page, signed in, with the account linked",
    targets: {
      "self-host": scheduled,
      local: na("Local returns through connectionToken already; localAppsAccounts covers it."),
      cloud: na("Cloud wires its own return with the same token."),
    },
  },
  localAppsAccountsDescribed: {
    file: "local-apps-accounts.spec.ts",
    newFormat: true,
    title:
      "a new-format app's deploy answer, its read and the app list name the same declared accounts under accounts, with the Accounts page, while today's requirements.accounts stays empty, the SDK holds no version for it, and today's link endpoints link, read and connect it",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsAccountsModelAndSecrets: {
    file: "local-apps-accounts.spec.ts",
    newFormat: true,
    title:
      "an app's model account reaches the fake upstream from a tool and a workflow step with the account's key and its uses name who called, and an app waiting for a secret starts once it is set",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsAccountsOutgrownLinks: {
    file: "local-apps-accounts-renewal.spec.ts",
    newFormat: true,
    title:
      "a deploy whose account asks for a scope a link was neither granted nor asked for, or signs in somewhere else, names it as needing reconnection, and the Accounts page and the next call say so; one that asks for a scope granted in Google's, Slack's or GitHub's form, asks for less, or renames the provider leaves the link working",
    targets: {
      local: scheduled,
      "self-host": na(
        "The app host compares a deploy's accounts the same way on every host; local covers it.",
      ),
      cloud: na(
        "The app host compares a deploy's accounts the same way on every host; local covers it.",
      ),
    },
  },
  localAppsAccountsGrantKept: {
    file: "local-apps-accounts-renewal.spec.ts",
    newFormat: true,
    title:
      "an OAuth link keeps the scopes the service says it granted: with the token answer naming more scopes than the provider asked for, the stored account holds that scope beside its access token",
    targets: {
      local: scheduled,
      "self-host": na(
        "The app host stores an account's fields the same way on every host; local covers it.",
      ),
      cloud: na(
        "The app host stores an account's fields the same way on every host; local covers it.",
      ),
    },
  },
  localAppsAccountsRenewalKeepsGrant: {
    file: "local-apps-accounts-renewal.spec.ts",
    newFormat: true,
    title:
      "a token the service stops accepting is renewed with a reply that carries no new refresh token, as Google answers, and the call is retried and succeeds; the account keeps its link and its refresh token, and a later refusal of the renewed token is renewed again",
    targets: {
      local: scheduled,
      "self-host": na("The app host's renewal is the same code on every host; local covers it."),
      cloud: na("The app host's renewal is the same code on every host; local covers it."),
    },
  },
  localAppsAccountsRenewalRotatesThenRefused: {
    file: "local-apps-accounts-renewal.spec.ts",
    newFormat: true,
    title:
      "a renewal that returns a new refresh token replaces the old one, and only a renewal the service refuses (invalid_grant) marks the account as needing reconnection",
    targets: {
      local: scheduled,
      "self-host": na("The app host's renewal is the same code on every host; local covers it."),
      cloud: na("The app host's renewal is the same code on every host; local covers it."),
    },
  },
  cloudAppsAccountsRecheck: {
    fixtures: "actors",
    file: "cloud-apps-accounts-twins.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, opening the accounts panel re-checks stale accounts through waitUntil, once each with two panels together; a member's panel checks only the member's own account and none of the owner's; a Check pressed during a re-check runs at most one extra check",
    targets: {
      cloud: appsPlatformCloudRecheck,
      local: na("Local has its own scenario: localAppsAccountsRecheck."),
      "self-host": na("Self-host has its own scenario: selfHostAppsAccountsRecheck."),
    },
  },
  cloudAppsAccountsUses: {
    fixtures: "actors",
    file: "cloud-apps-accounts-twins.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, an account's uses say what each call was (the link hook, a check Executor ran, a member's tool call, background work), and one organisation's uses are never listed to another, whose read of them is refused",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local has its own scenario: localAppsAccountsUses."),
      "self-host": na("Self-host has its own scenario: selfHostAppsAccountsUses."),
    },
  },
  selfHostAppsAccountsUsedByAnotherMember: {
    fixtures: "actors",
    file: "self-host-apps-accounts-uses.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "true" },
    title:
      "on self-host, when an app's tool called by one member uses another member's link with .of, the account's owner sees that use in its uses with the calling member's tool call as where it came from",
    targets: {
      "self-host": scheduled,
      local: na("Local has one operator, so there is no second member."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  selfHostAppsAccountsUses: {
    fixtures: "actors",
    file: "self-host-apps-accounts-uses.spec.ts",
    newFormat: true,
    title:
      "on self-host, an account's uses say what each call was: the link hook, a check Executor ran, a member's tool call with that member, and work the app starts on its own as outside any call, never blank",
    targets: {
      "self-host": scheduled,
      local: na("Local has its own scenario: localAppsAccountsUses."),
      cloud: na("Cloud has its own scenario: cloudAppsAccountsUses."),
    },
  },
  selfHostAppsAccountsRecheck: {
    fixtures: "actors",
    file: "self-host-apps-accounts-recheck.spec.ts",
    newFormat: true,
    title:
      "on self-host, opening the accounts panel re-checks stale accounts in the background, once each, even with two panels and a Check press together; a member's panel re-checks only the account the member may check and runs no check of another's",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_RECHECK_AFTER_MS: "15000" },
    targets: {
      "self-host": scheduled,
      local: na("Local has its own scenario: localAppsAccountsRecheck."),
      cloud: na("Cloud has its own scenario: cloudAppsAccountsRecheck."),
    },
  },
  localAppsAccountsUses: {
    file: "local-apps-accounts-uses.spec.ts",
    newFormat: true,
    title:
      "an account's uses say what each call was: a link hook's use is recorded as the hook, a check Executor ran as the check, a member's tool call as that tool with the member, and work the app starts on its own as outside any call, never blank",
    targets: {
      local: scheduled,
      "self-host": na("Self-host has its own scenario: selfHostAppsAccountsUses."),
      cloud: na("The uses record is the app host's code on every host; local covers it."),
    },
  },
  localAppsAccountsRecheck: {
    file: "local-apps-accounts-recheck.spec.ts",
    newFormat: true,
    title:
      "opening the accounts panel re-checks each linked account whose last check is older than the re-check window, in the background so the panel answers before the checks finish, in single and Provider.many slots alike, and two panels opened together, with Check pressed on one account meanwhile, check each account once, never twice at once",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_RECHECK_AFTER_MS: "15000" },
    targets: {
      local: scheduled,
      "self-host": na("Self-host has its own scenario: selfHostAppsAccountsRecheck."),
      cloud: na("The re-check is the app host's code on every host; local covers it."),
    },
  },
  localAppsAccountsMany: {
    file: "local-apps-accounts-many.spec.ts",
    newFormat: true,
    title:
      "a Provider.many slot holds several accounts of one member: none linked lists as empty, a second link adds beside the first, each lists with Executor's id and label, pick reads each one's own token and answers NotLinked with the link for an id not theirs, all streams them, each link hook gets its own id, a single slot beside it still replaces, its panel lists each account with its own Unlink and offers Add another, unlinking one there or by id leaves the other with only that one's unlink hook run, four links racing into the single slot end with one, and a deploy that makes the slot single keeps the most recently linked account, unlinks the rest with their hook and warns with the count",
    targets: {
      local: scheduled,
      "self-host": na(
        "The app host's links are the same code on every host; local covers them until many-mailboxes runs there.",
      ),
      cloud: na(
        "The app host's links are the same code on every host; local covers them until many-mailboxes runs there.",
      ),
    },
  },
  localAppsAccountsRemovals: {
    file: "local-apps-accounts.spec.ts",
    newFormat: true,
    title:
      "removing a new-format app runs its unlink hooks first and waits for a hook in flight, and ending a member's links in one app runs their unlink hook and keeps their other links",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  selfHostAppsAddressMethods: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host every method reaches a new-format app's public path with no session, a path that is not public refuses every method with no session before the app sees it, a member's request of any method arrives, a 4 MB body and a chunked body stream through, and the app's records hold exactly those requests; and a POST to a public path with no session and no Origin reaches the app, while a path that is not public refuses it with no session, with a member's session and another site's Origin, and with a session and no Origin",
    targets: {
      "self-host": scheduled,
      local: na("localAppsAddressMethods covers local."),
      cloud: na("The app host is not wired into Cloud yet."),
    },
  },
  selfHostAppsBunEntryPageBuild: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on the self-host Bun entry only, a new-format app deployed with an unbuilt ui/ has its page built on the host and served (the released image builds none)",
    targets: {
      "self-host": fromSourceOnly(
        "The released self-host image builds no pages, by ruling; this scenario is about the Bun entry's page builder.",
      ),
      local: na("Local page builds are covered by localAppsPages and localAppsSandboxedPageBuild."),
      cloud: na("The app host is not wired into Cloud yet."),
    },
  },
  selfHostAppsPageBuildConfined: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on the self-host Bun entry, a member's new-format page is built confined: a vite.config.ts that reads a file outside its directory, writes outside it or reads the server's environment is refused each time, and its page is still built and served",
    targets: {
      "self-host": fromSourceOnly(
        "The released self-host image builds no pages, by ruling; this is the Bun entry's page builder.",
      ),
      local: na("localAppsSandboxedPageBuild is local's."),
      cloud: na(
        "Cloud never runs an app's own Vite build or page install: it makes the page from the shipped page surface in its builder, which cloudAppsBuiltInPageOverMcp and cloudAppsPageSurfaceImports cover.",
      ),
    },
  },
  selfHostAppsGitRetainedMemory: {
    fixtures: "actors",
    file: "self-host-apps-git-retained-memory.spec.ts",
    newFormat: true,
    title:
      "on self-host from source, deploying a commit that retains 120 MB of public files beside a small prebuilt page grows the server by less than those files: the deploy reads only its page",
    targets: {
      "self-host": fromSourceOnly(
        "It reads the server process's resident memory, which the released image's runner does not offer.",
      ),
      local: na("The deploy path is the app host's shared code; self-host proves it."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  selfHostAppsHostRestart: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host, a new-format app's workflow asleep across a restart of the server wakes and finishes, and the app's files are still there",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has its own restart scenario for the app host."),
      cloud: na("The app host is not wired into Cloud yet."),
    },
  },
  selfHostAppsHostEgress: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "with private fetch off, a new-format app on self-host is refused loopback, a name for it, link-local, private and internal addresses, redirects to them from an origin the operator allowed, and the host's own ports, as local's expectEgressClosed checks, and this machine's private address; the allowed origin itself is reached",
    serverEnvironment: { EXECUTOR_APPS_ALLOW_PRIVATE_FETCH: "false" },
    targets: {
      "self-host": scheduled,
      local: na("Local lets apps reach private addresses by design."),
      cloud: na("The app host is not wired into Cloud yet."),
    },
  },
  selfHostAppsHostApprovals: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host, a member approves a new-format tool that is not read-only through call, a batch and execute, each runs once, and each run is in the organization's tool-call log",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has its own approval scenario for the app host."),
      cloud: na("The app host is not wired into Cloud yet."),
    },
  },
  selfHostAppsHostQuestionRestart: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host, a question a new-format tool asked is answered after a restart of the server by the same caller",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has its own question scenario for the app host."),
      cloud: na("The app host is not wired into Cloud yet."),
    },
  },
  selfHostAppsHostAccounts: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host, members link only their own accounts to a new-format app, only a manager links the app's account or unlinks another member's, each sees only their own links and accounts, and a member's account used in another member's request shows that use to its owner only",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has one operator, who owns every account and link."),
      cloud: na("The app host is not wired into Cloud yet."),
    },
  },
  localAppsAgentAccounts: {
    file: "local-apps-agent-accounts.spec.ts",
    newFormat: true,
    title:
      "on local an agent asks for the link for a new-format app's account through today's tool, the person completes it, the agent sees it completed, lists it and unlinks it, running the app's unlink hook, and a saved account the app's check calls unauthorized is refused with the app's message while a good one links",
    targets: {
      local: scheduled,
      "self-host": na("Self-host has its own scenarios for the same tools."),
      cloud: na("Cloud has its own twins of the self-host scenarios: cloudAppsAgentAccounts*."),
    },
  },
  localTodaysAccountAnswers: {
    file: "todays-account-answers.spec.ts",
    newFormat: true,
    title:
      "on local a today's-format app's account lists, requirement read, links, unlinks and their refusals answer exactly as at the base",
    targets: {
      local: scheduled,
      "self-host": na("Self-host has its own pin of the same answers."),
      cloud: na(
        "Today's account routes on Cloud are the same hosted code that self-host pins against the base; Cloud's own today's suite covers it.",
      ),
    },
  },
  selfHostTodaysAccountAnswers: {
    fixtures: "actors",
    file: "todays-account-answers.spec.ts",
    newFormat: true,
    title:
      "on self-host a today's-format app's account lists, requirement read, links, unlinks and their refusals answer exactly as at the base",
    targets: {
      "self-host": scheduled,
      local: na("Local has its own pin of the same answers."),
      cloud: na(
        "Today's account routes on Cloud are the same hosted code that self-host pins against the base; Cloud's own today's suite covers it.",
      ),
    },
  },
  localAppsAgentAccountsPin: {
    file: "local-apps-agent-accounts.spec.ts",
    newFormat: true,
    title:
      "on local an MCP connection that pins an account for a new-format app calls with exactly that account, and once the account is no longer linked answers not linked rather than the new link, as on self-host",
    targets: {
      local: scheduled,
      "self-host": na("Self-host has its own pin scenarios."),
      cloud: na("Cloud has its own twin."),
    },
  },
  selfHostAppsAgentAccountsList: {
    fixtures: "actors",
    file: "self-host-apps-agent-accounts.spec.ts",
    newFormat: true,
    title:
      "on self-host an agent lists a new-format app's linked accounts and reads its requirements through today's appAccounts tools, in today's shapes",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has its own scenario for the same tools."),
      cloud: na("Cloud has its own scenario: cloudAppsAgentAccountsList."),
    },
  },
  selfHostAppsAgentAccountsConnect: {
    fixtures: "actors",
    file: "self-host-apps-agent-accounts.spec.ts",
    newFormat: true,
    title:
      "on self-host an agent asks for the link for a new-format app's account through today's tool, the person completes it, and the agent sees it completed, lists it and unlinks it and the app's account, each unlink running the app's unlink hook",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has its own scenario for the same tools."),
      cloud: na("Cloud has its own scenario: cloudAppsAgentAccountsConnect."),
    },
  },
  selfHostAppsAgentAccountsLinkChecked: {
    fixtures: "actors",
    file: "self-host-apps-agent-accounts.spec.ts",
    newFormat: true,
    title:
      "on self-host an agent links a saved account to a new-format app through today's tool after the app's check on it: a key the check calls unauthorized is refused with the app's message and nothing linked, as the app's own panel refuses it, a busy one links with its warning, and a good one links",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has its own scenario for the same tools."),
      cloud: na("Cloud has its own scenario: cloudAppsAgentAccountsLinkChecked."),
    },
  },
  selfHostAppsAgentAccountsStillUsable: {
    fixtures: "actors",
    legacyStorage: true,
    file: "self-host-apps-agent-accounts.spec.ts",
    newFormat: true,
    title:
      "on self-host today's userList leaves out a member's link to a new-format app once the member can no longer use its account, exactly as for a today's-format app",
    targets: {
      "self-host": fromSourceOnly(
        "its today's-format twin comes from the app-links fixture, which reads spans through Telemetry, and the released image runs no collector",
      ),
      local: na("Local has one operator, who uses every account."),
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
    },
  },
  selfHostAppsAgentAccountsPin: {
    fixtures: "actors",
    file: "self-host-apps-agent-accounts.spec.ts",
    newFormat: true,
    title:
      "on self-host an MCP connection that pins a member's own saved account for a new-format app links it for them and their calls use exactly that account, and a pin to an account the member may not use is refused exactly as for a today's-format app",
    targets: {
      "self-host": fromSourceOnly(
        "its today's-format twin comes from the app-links fixture, which reads spans through Telemetry, and the released image runs no collector",
      ),
      local: na(
        "Local's pin is the same rule over local's own links; localAppsAgentAccounts covers local's tools.",
      ),
      cloud: na("Cloud has its own scenario: cloudAppsAgentAccountsPin."),
    },
  },
  selfHostAppsAgentAccountsPinHeld: {
    fixtures: "actors",
    file: "self-host-apps-agent-accounts.spec.ts",
    newFormat: true,
    title:
      "on self-host a connection pinning an account for a new-format app keeps using exactly that account, and once it is no longer linked answers not linked rather than the member's new link, the uses record names the pin, and a pin header sent from outside the host is ignored",
    targets: {
      "self-host": fromSourceOnly(
        "it signs in through the browser and reads the app session cookie",
      ),
      local: na("Local's pin is the same broker rule; its grants are the operator's own."),
      cloud: na("Cloud has its own scenario: cloudAppsAgentAccountsPinHeld."),
    },
  },
  selfHostAppsAgentAccountsUseOnly: {
    fixtures: "actors",
    file: "self-host-apps-agent-accounts.spec.ts",
    newFormat: true,
    title:
      "on self-host a member who may only use a new-format app is refused reading, linking, unlinking and connecting its app account through today's routes exactly as for a today's-format app's app account",
    targets: {
      "self-host": fromSourceOnly(
        "its today's-format twin comes from the app-links fixture, which reads spans through Telemetry, and the released image runs no collector",
      ),
      local: na("Local Executor has one operator, who manages every app."),
      cloud: na("Cloud has its own scenario: cloudAppsAgentAccountsUseOnly."),
    },
  },
  cloudAppsAgentAccountsList: {
    fixtures: "actors",
    file: "cloud-apps-agent-accounts.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud an agent lists a new-format app's linked accounts and reads its requirements through today's appAccounts tools, in today's shapes",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local Executor has its own scenario for the same tools."),
      "self-host": na("Self-host has its own scenario: selfHostAppsAgentAccountsList."),
    },
  },
  cloudAppsAgentAccountsConnect: {
    fixtures: "actors",
    file: "cloud-apps-agent-accounts.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud an agent asks for the link for a new-format app's account through today's tool, the person completes it, and the agent sees it completed, lists it and unlinks it and the app's account, each unlink running the app's unlink hook",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local Executor has its own scenario for the same tools."),
      "self-host": na("Self-host has its own scenario: selfHostAppsAgentAccountsConnect."),
    },
  },
  cloudAppsAgentAccountsLinkChecked: {
    fixtures: "actors",
    file: "cloud-apps-agent-accounts.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud an agent links a saved account to a new-format app through today's tool after the app's check on it: a key the check calls unauthorized is refused with the app's message and nothing linked, as the app's own panel refuses it, a busy one links with its warning, and a good one links",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local Executor has its own scenario for the same tools."),
      "self-host": na("Self-host has its own scenario: selfHostAppsAgentAccountsLinkChecked."),
    },
  },
  cloudAppsAgentAccountsPinHeld: {
    fixtures: "actors",
    appOrigin: true,
    file: "cloud-apps-agent-accounts.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud a connection pinning an account for a new-format app keeps using exactly that account, and once it is no longer linked answers not linked rather than the member's new link, the uses record names the pin, and a pin header sent from outside the host is ignored",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local's pin is the same broker rule; its grants are the operator's own."),
      "self-host": na("Self-host has its own scenario: selfHostAppsAgentAccountsPinHeld."),
    },
  },
  cloudAppsAgentAccountsPin: {
    fixtures: "actors",
    file: "cloud-apps-agent-accounts.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud an MCP connection that pins a member's own saved account for a new-format app links it for them and their calls use exactly that account, and a pin to an account the member may not use is refused exactly as for a today's-format app",
    targets: {
      cloud: appsPlatformCloud,
      local: na(
        "Local's pin is the same rule over local's own links; localAppsAgentAccounts covers local's tools.",
      ),
      "self-host": na("Self-host has its own scenario: selfHostAppsAgentAccountsPin."),
    },
  },
  cloudAppsAgentAccountsUseOnly: {
    fixtures: "actors",
    file: "cloud-apps-agent-accounts.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud a member who may only use a new-format app is refused reading, linking, unlinking and connecting its app account through today's routes exactly as for a today's-format app's app account",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local Executor has one operator, who manages every app."),
      "self-host": na("Self-host has its own scenario: selfHostAppsAgentAccountsUseOnly."),
    },
  },
  selfHostAppsMcpConnectionOwnAccounts: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host a new-format app's MCP connection runs as the app, using each member's own linked accounts, an account target pins the member's own account without writing to today's link tables, and today's requirement reads answer the app's requirements",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has one operator; the refusal is the same code."),
      cloud: na("The hosted code is shared; self-host covers it."),
    },
  },
  selfHostAppsConnectPageCheck: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host the connect page for a new-format app's account offers a check when its provider declares a profile, and not when it does not",
    targets: {
      "self-host": scheduled,
      local: na("Local's connect page reads the same answer; self-host covers the hosted one."),
      cloud: appsPlatformCloud,
    },
  },
  selfHostAppsOAuthDirectoryDeclared: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host the admin's OAuth-client directory lists a provider that only a new-format app declares",
    targets: {
      "self-host": scheduled,
      local: na("Local has no admin OAuth-client directory."),
      cloud: na("The hosted code is shared; self-host covers it."),
    },
  },
  selfHostAppsDeclaredAccountsShown: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host a new-format app's card and overview name the accounts it declares, the overview says which are missing for you until you link them, and its tools are not held back behind accounts",
    targets: {
      "self-host": scheduled,
      local: na("The dashboard component is shared; self-host covers it."),
      cloud: na(
        "Cloud's app page tells a new-format app apart through Api's dashboard view, which Cloud does not run yet; schedule this when it does.",
      ),
    },
  },
  selfHostAppsHostAccountPages: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host, only a manager reads, writes and checks a new-format app's settings and no answer holds a secret, a member checks only their own account's health, and the app's link page signs a member in and opens the connection while refusing a return address off the app",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has one operator, who manages every app."),
      cloud: na("The app host is not wired into Cloud yet."),
    },
  },
  selfHostAppsHostMemberDeparture: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host, a member removed from the organization has every link they made to its new-format apps ended, each app's unlink hook runs for them, and the apps' next scheduled runs no longer see their accounts",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has one operator and no members to remove."),
      cloud: na("The app host is not wired into Cloud yet."),
    },
  },
  selfHostAppsHookFailureText: {
    fixtures: "actors",
    file: "apps-hook-failure-text.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "true" },
    title:
      "on self-host, a link hook that fails with an exception printing the account's token leaves neither the token nor the exception's text on the accounts page or in the hook's record, only the error's tag and the failed call's id",
    targets: {
      "self-host": scheduled,
      local: na("The hook boundary is the same app host on local; self-host proves it."),
      cloud: na("The hook boundary is the same app host on Cloud; self-host proves it."),
    },
  },
  selfHostAppsAccountHttpRedirect: {
    fixtures: "actors",
    file: "self-host-apps-account-http-redirect.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "true" },
    title:
      "on self-host, a member's account.http refuses a redirect to a host its provider does not declare before anything reaches it, keeps the token within the origin it started on, and reaches another declared host without the token and without counting that host's refusal against the token",
    targets: {
      "self-host": scheduled,
      local: na("The same account client runs on every host; self-host shows its redirects."),
      cloud: na("Cloud's apps cannot reach the test's loopback origins."),
    },
  },
  selfHostAppsAccountRemovedWhileOff: {
    fixtures: "actors",
    file: "self-host-apps-account-removed-while-off.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "true" },
    title:
      "on self-host, a member who removes a linked account while new-format apps are off is not refused, and once they are on again the app's unlink hook runs once with cause removed, naming the account by its label and external id, with its credential answering NotLinked, and the link ends",
    targets: {
      "self-host": scheduled,
      local: na(
        "Local runs the same app host broker and sweep; self-host switches the setting in one scenario.",
      ),
      cloud: na("Cloud's app host has its own scenarios."),
    },
  },
  selfHostAppsAccountUnlinkHookAfterLostRings: {
    fixtures: "actors",
    file: "self-host-apps-unlink-hook.spec.ts",
    serverEnvironment: {
      EXECUTOR_APPS_PLATFORM: "true",
      EXECUTOR_TEST_APPS_HOST_DROP_UNLINK_RINGS: "4",
      EXECUTOR_TEST_APPS_HOST_OVERDUE_MS: "20000",
    },
    title:
      "on self-host, a member who leaves the organization has their unlink hook run once, past a minute, even when its ring and the next three sweeps' rings never reached the app host; inside it their credential works, the hook completes and is recorded as run, and the link ends after it",
    targets: {
      "self-host": scheduled,
      local: na("The local scenario is localAppsAccountUnlinkHookAfterLostRings."),
      cloud: na("Cloud has no test switch that loses a ring."),
    },
  },
  selfHostAppsCredentialMethod: {
    fixtures: "actors",
    file: "apps-credential-method.spec.ts",
    newFormat: true,
    title:
      "on self-host, a new-format app's provider with two sign-in methods hands each account the method it was linked by and the name it was given: oauth for one linked by signing in, key for one linked by a pasted key, and reading both from the caller's credential asks the host once",
    targets: {
      "self-host": scheduled,
      local: na("The local scenario is localAppsCredentialMethod."),
      cloud: na("The Cloud scenario is cloudAppsCredentialMethod."),
    },
  },
  cloudAppsCredentialMethod: {
    fixtures: "actors",
    file: "apps-credential-method.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, a new-format app's provider with two sign-in methods hands each account the method it was linked by and the name it was given: oauth for one linked by signing in, key for one linked by a pasted key, and reading both from the caller's credential asks the host once",
    targets: {
      cloud: appsPlatformCloud,
      local: na("The local scenario is localAppsCredentialMethod."),
      "self-host": na("The self-host scenario is selfHostAppsCredentialMethod."),
    },
  },
  selfHostAppsDepartureCleanup: {
    fixtures: "actors",
    file: "apps-departure-cleanup.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "true" },
    title:
      "on self-host, when a member is removed from the organization, their unlink hook gets their credential and removes the watch it registered at the provider, while a tool call, a job and a second app asking for that member's credential in the same moments are each refused with NotLinked",
    targets: {
      "self-host": scheduled,
      local: na("Local has one operator, who never leaves an organization."),
      cloud: na("The Cloud scenario is cloudAppsDepartureCleanup."),
    },
  },
  selfHostAppsDepartureCleanupLate: {
    fixtures: "actors",
    file: "apps-departure-cleanup.spec.ts",
    serverEnvironment: {
      EXECUTOR_APPS_PLATFORM: "true",
      EXECUTOR_TEST_APPS_HOST_DEPARTED_CREDENTIAL_MS: "1",
    },
    title:
      "on self-host, a removed member's unlink hook that runs after the window for their credential is refused it, the watch it registered stays at the provider, and the app's accounts record that the cleanup may not have happened",
    targets: {
      "self-host": scheduled,
      local: na("Local has one operator, who never leaves an organization."),
      cloud: na("Cloud has no test switch that shortens the window."),
    },
  },
  cloudAppsDepartureCleanup: {
    fixtures: "actors",
    file: "apps-departure-cleanup.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, when a member is removed from the organization, their unlink hook gets their credential and removes the watch it registered at the provider, while a tool call, a job and a second app asking for that member's credential in the same moments are each refused with NotLinked",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local has one operator, who never leaves an organization."),
      "self-host": na(
        "The self-host scenarios are selfHostAppsDepartureCleanup and selfHostAppsDepartureCleanupLate.",
      ),
    },
  },
  selfHostAppsMemberDepartureRetried: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_FAIL_MEMBER_DEPARTURES: "1" },
    title:
      "on self-host a member's removal answers as it does without the app platform even when ending their links to new-format apps fails at first, and their unlink hook runs later",
    targets: {
      "self-host": scheduled,
      local: na("Local has one operator, who never leaves an organization."),
      cloud: na(
        "Cloud runs the same wrapper on its request's background; a stage cannot fail one departure's links on purpose.",
      ),
    },
  },
  selfHostAppsDepartureAnswerUnchanged: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host a member removed from the organization, and a member who leaves it, get the same answer byte for byte, ids and times aside, whether ending their links to new-format apps works or fails",
    targets: {
      "self-host": scheduled,
      local: na("Local has one operator, who never leaves an organization."),
      cloud: na("A Cloud stage cannot fail one departure's links on purpose."),
    },
  },
  selfHostAppsDepartedLinkUnused: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_FAIL_MEMBER_DEPARTURES: "99",
      EXECUTOR_TEST_APPS_HOST_OVERDUE_MS: "90000",
    },
    title:
      "on self-host a departed member's account linked to a new-format app is never given to the app, by a tool asking for it or a scheduled run with nobody present, even while ending the link keeps failing, and the sweep ends the link later",
    targets: {
      "self-host": scheduled,
      local: na("Local has one operator, who never leaves an organization."),
      cloud: na(
        "Cloud runs the same broker check and sweep; a stage cannot fail one departure's links on purpose.",
      ),
    },
  },
  selfHostAppsHostWakes: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host, a new-format workflow asleep on a durable clock wakes on time with no redeploy and through two redeploys during its sleep, and the app's scheduled job runs after them",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has its own wake scenarios for the app host."),
      cloud: na("The app host is not wired into Cloud yet."),
    },
  },
  selfHostAppsHostRetryWakes: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host, two workflows a scheduled job started, each asleep in a retry pause after a failed first attempt, wake and complete through two redeploys of new versions sent at once during the pause, three times over",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has its own wake scenarios for the app host."),
      cloud: na("The app host is not wired into Cloud yet."),
    },
  },
  selfHostAppsHostWakesAfterHostRestart: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host from source, a new-format workflow asleep on a durable clock still wakes on time after the app host's own workerd is killed and restarted, with nothing reaching the app until after its wake time",
    targets: {
      "self-host": fromSourceOnly(
        "The released runtime runs the app host inside its one workerd, so there is no separate app host process to kill.",
      ),
      local: na("Local Executor has its own runtime restart scenario."),
      cloud: na("The app host is not wired into Cloud yet."),
    },
  },
  selfHostAppsHostShippedVendorSets: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host, a new-format app deployed under one library pair still starts after an upgrade that ships another pair, and a deploy whose pair the release ships builds nothing",
    targets: {
      "self-host": scheduled,
      local: na("localAppsHostShippedVendorSets covers local's release."),
      cloud: na("Cloud prepares its own sets at its deploy."),
    },
  },
  selfHostAppsHostBusyApp: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host, while one new-format app computes without yielding, and then never returns, how long another app's tool call, its scheduled job, the app host's control and the product itself wait, and whether the busy app answers again after a restart",
    targets: {
      "self-host": {
        status: "not-run",
        reason:
          "A measurement: it holds the instance for over a minute, then kills and restarts the server. Set it to scheduled to run it on request.",
      },
      local: na(
        "Local Executor has one operator; the question is about one organisation's apps beside another's.",
      ),
      cloud: na(
        "Not yet run on Cloud as this scenario: cloudAppsNeighbourStopped covers a neighbour stopped for CPU on Cloud, not this busy app's own answers.",
      ),
    },
  },
  selfHostAppsHostBusyTodaysApp: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host, while one app in today's format computes without yielding, and then never returns, how long another app's tool call, its scheduled job, the app host's control and the product itself wait, and whether the busy app answers again after a restart",
    targets: {
      "self-host": {
        status: "not-run",
        reason:
          "A measurement: it holds the instance for over a minute, then kills and restarts the server. Set it to scheduled to run it on request.",
      },
      local: na(
        "Local Executor has one operator; the question is about one app beside the others.",
      ),
      cloud: na(
        "Not yet run on Cloud as this scenario: cloudAppsNeighbourStopped covers a neighbour stopped for CPU on Cloud, not a busy today's-format app.",
      ),
    },
  },
  selfHostAppsHostUnlistedTool: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host, a tool a new-format app adds while it runs can be called through call before its listing is refreshed",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has its own changing-tools scenario for the app host."),
      cloud: na("The app host is not wired into Cloud yet."),
    },
  },
  localAppsRecords: {
    file: "local-apps-records.spec.ts",
    newFormat: true,
    title:
      "a new-format app's calls, traces and runs are recorded on local Executor, and an agent reads them, cancels a run, runs one again and queries the app's database",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  selfHostAppsDigest: {
    fixtures: "actors",
    file: "self-host-apps-digest.spec.ts",
    newFormat: true,
    title:
      "on self-host, a Friday digest app posts two members' merged pull requests to Slack at the set time in each one's zone through two redeploys, each member reads only their own runs, and a manager finds one member's failed digest, reads why, deploys a fix and runs that digest again",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has one member; localAppsDigest covers it."),
      cloud: na("The app host is not wired into Cloud yet."),
    },
  },
  localAppsRecordsCap: {
    file: "local-apps-records-cap.spec.ts",
    newFormat: true,
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_RECORDS_BYTES: "2000000" },
    title:
      "a new-format app's records past their size cap are trimmed back under it, ordinary successes before failures across calls, traces and ended runs, never anything still going, and a trimmed run or trace says it was trimmed for space",
    targets: {
      local: scheduled,
      "self-host": na(
        "Self-host runs the same app host code; selfHostAppsRecordsReaders shows the released image's default cap.",
      ),
      cloud: na("The app host's Cloud wiring is on its own branch."),
    },
  },
  localAppsDigestOnSchedule: {
    file: "local-apps-digest.spec.ts",
    newFormat: true,
    title:
      "with no Run Now, the Friday digest's own schedule, moved to the next minute in a copy of the app whose one cron line is the app's real Friday schedule, starts the job, which posts the member's digest once and is recorded as started by the schedule",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsDigestOnSchedule runs it on self-host with two members."),
      cloud: na("cloudAppsDigestOnSchedule runs it on Cloud."),
    },
  },
  selfHostAppsDigestOnSchedule: {
    fixtures: "actors",
    file: "self-host-apps-digest.spec.ts",
    newFormat: true,
    title:
      "on self-host, with no Run Now, the Friday digest's own schedule, moved to the next minute in a copy of the app whose one cron line is the app's real Friday schedule, starts the job, which posts one digest for each of two linked members and is recorded as started by the schedule",
    targets: {
      "self-host": scheduled,
      local: na("localAppsDigestOnSchedule runs it on local Executor."),
      cloud: na("cloudAppsDigestOnSchedule runs it on Cloud."),
    },
  },
  selfHostAppsWebhookSubscriptions: {
    fixtures: "actors",
    file: "self-host-apps-pull-requests.spec.ts",
    newFormat: true,
    title:
      "on self-host, Webhooks.make gives each member who links GitHub one webhook on their own repository, kept across two deploys; a signed pull_request delivery reaches only that member, a wrongly signed one is refused before it is parsed, and unlinking removes that member's hook and address and leaves the other's",
    targets: {
      "self-host": scheduled,
      local: na(
        "Local Executor has one member; the package tests cover one member's subscription.",
      ),
      cloud: na("cloudAppsWebhookSubscriptions runs it on Cloud."),
    },
  },
  selfHostAppsWebhookRoute: {
    fixtures: "actors",
    file: "self-host-apps-x-webhook-route.spec.ts",
    newFormat: true,
    title:
      "on self-host, Webhooks.make with route gives the app one X webhook for every member, answers X's CRC with the app's client secret, hands each direct message only to the member whose X account it names, refuses a delivery not signed with that secret, and unlinking unsubscribes that member alone",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has one member; the package tests cover routing between members."),
      cloud: na("cloudAppsWebhookRoute runs it on Cloud."),
    },
  },
  localAppsWebhookEvents: {
    file: "local-apps-pull-request-events.spec.ts",
    newFormat: true,
    legacyStorage: true,
    title:
      "on local, an event a Webhooks.make delivery emits inside its transaction reaches Executor's event store once, though GitHub delivers it twice, and one whose transaction rolls back is answered 500 and reaches it not at all",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsWebhookEvents runs it on self-host."),
      cloud: na("This scenario runs on local and self-host first."),
    },
  },
  selfHostAppsWebhookEvents: {
    fixtures: "actors",
    file: "self-host-apps-pull-request-events.spec.ts",
    newFormat: true,
    title:
      "on self-host, an event a Webhooks.make delivery emits inside its transaction is the linked member's: it reaches their subscription once, though GitHub delivers it twice, and not a colleague's on the same repository, and one whose transaction rolls back is answered 500 and reaches no one",
    targets: {
      "self-host": fromSourceOnly(
        "The webhook receiver's subscription is awaited through its spans, and the released image runs no telemetry collector.",
      ),
      local: na(
        "localAppsWebhookEvents runs it on local, which has one operator and no subscriptions.",
      ),
      cloud: na("This scenario runs on local and self-host first."),
    },
  },
  cloudAppsWebhookRoute: {
    fixtures: "actors",
    file: "cloud-apps-x-webhook-route.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, Webhooks.make with route gives the app one X webhook for every member, X's own CRC to the app's address is answered, X's deliveries reach only the member whose X account they name, a delivery not signed with the app's secret is refused, and the other member keeps receiving after one unlinks",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local Executor has one member; the package tests cover routing between members."),
      "self-host": na("selfHostAppsWebhookRoute runs it on self-host."),
    },
  },
  cloudAppsWebhookSubscriptions: {
    fixtures: "actors",
    file: "cloud-apps-pull-requests.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, Webhooks.make gives each member who links GitHub one webhook on their own repository, kept across two deploys; GitHub's signed pull_request deliveries reach only the member they are for, and unlinking removes that member's hook and leaves the other's",
    targets: {
      cloud: appsPlatformCloud,
      local: na(
        "Local Executor has one member; the package tests cover one member's subscription.",
      ),
      "self-host": na("selfHostAppsWebhookSubscriptions runs it on self-host."),
    },
  },
  cloudAppsDigestOnSchedule: {
    fixtures: "actors",
    file: "cloud-apps-digest.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, with no Run Now, the Friday digest's own schedule, moved to the next minute in a copy of the app whose one cron line is the app's real Friday schedule, starts the job, which posts one digest for each of two linked members and is recorded as started by the schedule",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsDigestOnSchedule runs it on local Executor."),
      "self-host": na("selfHostAppsDigestOnSchedule runs it on self-host."),
    },
  },
  localAppsDigest: {
    file: "local-apps-digest.spec.ts",
    newFormat: true,
    title:
      "a Friday digest app posts each member's merged pull requests to Slack at the set time in their zone through two redeploys, and an agent finds a member's failed digest, reads why, deploys a fix and runs that digest again",
    targets: {
      local: scheduled,
      "self-host": na("Written for local first; self-host follows with two members."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsJobSettings: {
    file: "local-apps-job-settings.spec.ts",
    newFormat: true,
    title:
      "a scheduled job reads a setting a person changed, whether it runs in a loaded app, in an app woken cold by its schedule, or by hand",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "0",
    },
    targets: {
      local: scheduled,
      "self-host": na("Written for local first, where the settings route and run-now are wired."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsRecordsOutcomes: {
    file: "local-apps-records.spec.ts",
    newFormat: true,
    title:
      "a new-format app's calls that fail are recorded by how they ended: a tool's error result, a reply that broke, and a call cut off by a deploy",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostActivation: {
    file: "local-apps-host-1.spec.ts",
    newFormat: true,
    title:
      "a new-format deploy whose last write fails is made to agree with the running version at start-up",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_FAIL_ACTIVATION_WRITE: "2" },
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostFormatRace: {
    file: "local-apps-host-1.spec.ts",
    newFormat: true,
    title: "a fresh app deployed in today's format and the new format at once ends in exactly one",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostFiles: {
    file: "local-apps-host-1.spec.ts",
    newFormat: true,
    title:
      "a new-format app keeps its own files: upload, download, isolation, contained paths, limits and removal",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_FILE_WRITE_BYTES: "1048576" },
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostChangingTools: {
    file: "local-apps-host-1.spec.ts",
    newFormat: true,
    title:
      "a new-format app whose tool list changes is reached through call and execute before its listing knows the new tool, and is listed again after the list's time-to-live",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_REFRESH_EVERY_MS: "500" },
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostNeedsSetup: {
    file: "local-apps-host-1.spec.ts",
    newFormat: true,
    title: "a new-format app that cannot start until a setting is set deploys as needing setup",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostQuestions: {
    file: "local-apps-host-1.spec.ts",
    newFormat: true,
    title:
      "a new-format tool that asks a question is paused through call and execute and resumed with the answer",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostWakeLimit: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "a new-format app whose job always fails is woken at most the hourly limit, and the refused wake is recorded",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "0",
      EXECUTOR_TEST_APPS_HOST_WAKES_PER_HOUR: "3",
      EXECUTOR_TEST_APPS_HOST_WAKE_SPACING_MS: "20000",
    },
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostWakeDelayed: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "a new-format app whose job asks for more wakes than the hourly limit is warned at deploy, and the run a refused wake held back runs later",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "0",
      EXECUTOR_TEST_APPS_HOST_WAKES_PER_HOUR: "3",
      EXECUTOR_TEST_APPS_HOST_WAKE_SPACING_MS: "20000",
    },
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostNewIsolateAfterRestart: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "when the app host itself restarts and starts the app's next copy in a different isolate, the app's records still say it started in a new isolate",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "0",
    },
    targets: {
      local: scheduled,
      "self-host": na("The same app host code records it on self-host; local covers it."),
      cloud: na(
        "Cloud's Worker Loader chooses its isolates; cloudAppsNeighbourStopped reads the record there.",
      ),
    },
  },
  localAppsHostNewIsolateRecorded: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "when the app host starts a copy in a different isolate from the one its last copy ran in, the app's records say it started in a new isolate and name it",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "0",
      EXECUTOR_TEST_APPS_HOST_NEW_ISOLATE_AFTER_STOP: "100",
    },
    targets: {
      local: scheduled,
      "self-host": na("The same app host code records it on self-host; local covers it."),
      cloud: na(
        "Cloud's Worker Loader chooses its isolates; cloudAppsNeighbourStopped reads the record there.",
      ),
    },
  },
  localAppsHostSameIsolateNotRecorded: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "when the app host starts a copy in the same isolate its last copy ran in, nothing about the isolate is recorded",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "0",
    },
    targets: {
      local: scheduled,
      "self-host": na("The same app host code records it on self-host; local covers it."),
      cloud: na("Cloud's Worker Loader chooses its isolates; local covers the record."),
    },
  },
  localAppsHostStartsAtOnce: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "more new-format apps due in the same second than may start at once all run their slot, and no more than the bound start together",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_STARTS_AT_ONCE: "2",
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "0",
    },
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostStartsAtOnceHttp: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "with one new-format app allowed to start at a time, the start permit is held through the first app's first call until it answers or reaches its first-response deadline; the neighbour starts once it has answered, its two requests share one admitted start with no second start alongside, and its wait for the permit is not charged to its own first-response limit",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_STARTS_AT_ONCE: "1",
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "0",
    },
    targets: {
      local: scheduled,
      "self-host": na("The cold-start gate scenarios run on local first."),
      cloud: na("Cloud binds no start gate."),
    },
  },
  localAppsHostStartsAtOnceAfterFailure: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "with one new-format app allowed to start at a time, a call that fails after its start was admitted gives the start permit back, so another app's cold start does not wait",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_STARTS_AT_ONCE: "1",
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "0",
      EXECUTOR_TEST_APPS_HOST_ADMITTED_FAILING: "1",
    },
    targets: {
      local: scheduled,
      "self-host": na("The cold-start gate scenarios run on local first."),
      cloud: na("Cloud binds no start gate."),
    },
  },
  localAppsBuildRegistryStall: {
    file: "local-apps-build-registry-stall.spec.ts",
    newFormat: true,
    title:
      "a new-format build whose registry sends a dependency's metadata headers and then goes silent is refused once the registry has sent nothing for 45 seconds, saying so, and a small build queued behind it then runs. The installer's own registry reads, after this check, cannot be aborted from the build: a refusal ends the build and frees the queue, and the read itself is left to the installer's own limits",
    targets: {
      local: scheduled,
      "self-host": na(
        "The build route is the same worker module on self-host; this runs on local first.",
      ),
      cloud: na("Not yet run on Cloud."),
    },
  },
  localAppsBuildRegistrySlow: {
    file: "local-apps-build-registry-stall.spec.ts",
    newFormat: true,
    title:
      "a new-format build whose registry sends a dependency's metadata slowly but never falls silent for 45 seconds, finishing after more than 45 seconds, still builds",
    targets: {
      local: scheduled,
      "self-host": na(
        "The build route is the same worker module on self-host; this runs on local first.",
      ),
      cloud: na("Not yet run on Cloud."),
    },
  },
  localAppsBuildRegistryEndless: {
    file: "local-apps-build-registry-stall.spec.ts",
    newFormat: true,
    title:
      "a new-format build whose registry keeps sending a dependency's metadata without ever finishing is refused at the preflight's 120-second total deadline, saying so",
    targets: {
      local: scheduled,
      "self-host": na(
        "The build route is the same worker module on self-host; this runs on local first.",
      ),
      cloud: na("Cloud covers its build in its own scenarios."),
    },
  },
  localAppsBuildTarballStall: {
    file: "local-apps-build-registry-stall.spec.ts",
    newFormat: true,
    title:
      "a new-format build whose dependency has valid metadata but a tarball that sends its headers and then stops is refused when the installer's own 60-second request timeout ends that read, saying so, and a small build queued behind it then runs",
    targets: {
      local: scheduled,
      "self-host": na(
        "The build route is the same worker module on self-host; this runs on local first.",
      ),
      cloud: na("Cloud covers its build in its own scenarios."),
    },
  },
  localAppsHostQueuedStartAfterRedeploy: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "with one new-format app allowed to start at a time, a cold start that waited for the permit while its app was redeployed is refused once it gets the permit, and the next request is answered by the new version",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_STARTS_AT_ONCE: "1",
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "0",
    },
    targets: {
      local: scheduled,
      "self-host": na("The cold-start gate scenarios run on local first."),
      cloud: na("Cloud binds no start gate."),
    },
  },
  localAppsHostQueuedStartAfterSettingsSave: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "with one new-format app allowed to start at a time, a cold start that waited for the permit while its app's settings were saved goes ahead once it has the permit, and the copy it starts reads the saved setting",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_STARTS_AT_ONCE: "1",
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "0",
    },
    targets: {
      local: scheduled,
      "self-host": na("The cold-start gate scenarios run on local first."),
      cloud: na("Cloud binds no start gate."),
    },
  },
  localAppsHostIdleHeld: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "with local's idle gap, twenty new-format apps called once answer after a 15 second pause from the copy that answered first, and the evidence records the app host's memory and each call's time",
    targets: {
      local: scheduled,
      "self-host": na("Self-host takes the same idle gap as local; local measures it."),
      cloud: na("Cloud keeps a 2 second idle gap."),
    },
  },
  localAppsHostIdleLetGo: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "with Cloud's idle gap of 2 seconds and no quiet hold, twenty new-format apps called once answer after a 15 second pause from a new copy, and the evidence records the app host's memory and each call's time",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "0",
    },
    targets: {
      local: scheduled,
      "self-host": na("Self-host takes the same idle gap as local; local measures it."),
      cloud: na("Cloud's 2 second gap is measured by its call-time scenario."),
    },
  },
  localAppsHostLoadedLimit: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "with more busy new-format apps than the loaded-apps limit, the least recently used idle one is let go and is reached again, and whenever the limit is passed an app is let go within seconds, to the end of the run",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_LOADED_APPS: "2" },
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostCliDeploy: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "an author's new-format app directory with apps and effect installed in node_modules deploys through the CLI and nothing under node_modules is uploaded, and a link outside node_modules is refused with a plain message",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostApprovalPaths: {
    file: "local-apps-host-1.spec.ts",
    newFormat: true,
    title:
      "a new-format tool that is not read-only is approved inside execute through resume, and runs without a prompt in automatic mode through call and execute",
    targets: {
      local: scheduled,
      "self-host": na("Self-host runs this on its own wiring."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostVendorPoison: {
    file: "local-apps-host-1.spec.ts",
    newFormat: true,
    title:
      "a new-format app deployed with a doctored library cannot supply the shared library another app loads, and dependencies that are not registry ranges or uploaded node_modules are refused",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostToolFailures: {
    file: "local-apps-host-1.spec.ts",
    newFormat: true,
    title:
      "a new-format tool that fails as it declares, or dies, is a failed call through call, a batch, execute and a call resumed after approval, with its declared fields and no advice, and one that dies is said to have maybe changed data only when it is not read-only",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostToolFailureNotAdvised: {
    file: "local-apps-host-1.spec.ts",
    newFormat: true,
    title:
      "a new-format tool's failure with a field its author named recovery reaches the agent with its name and fields, that field shown like any other, and nothing of the app host's own: no recovery of Executor's and no advice",
    targets: {
      local: scheduled,
      "self-host": na("The gateway's failure answer is shared by every host; local covers it."),
      cloud: na("The gateway's failure answer is shared by every host; local covers it."),
    },
  },
  localAppsHostSlowBuild: {
    file: "local-apps-host-1.spec.ts",
    newFormat: true,
    title:
      "a new-format app's first deploy through a registry that answers slowly still builds and deploys",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostUnreachable: {
    file: "local-apps-host-1.spec.ts",
    newFormat: true,
    title:
      "a deploy whose app host does not answer is refused as AppHostUnavailable, retryable, with the request that failed",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_UNREACHABLE: "true" },
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  selfHostAppsNewFormatRest: {
    fixtures: "actors",
    file: "apps-new-format-rest.spec.ts",
    newFormat: true,
    title:
      "on self-host a new-format app's REST tool call and skill reads answer as they do: a call, an unknown tool, a call that needs approval, an app never deployed, an unknown skill, and a member refused",
    targets: {
      "self-host": scheduled,
      local: na("Local's API has no organization tool routes; its tool calls go through MCP."),
      cloud: na("cloudAppsNewFormatRest is the Cloud twin."),
    },
  },
  cloudAppsNewFormatRest: {
    fixtures: "actors",
    file: "apps-new-format-rest.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud a new-format app's REST tool call and skill reads answer as they do: a call, an unknown tool, a call that needs approval, an app never deployed, an unknown skill, and a member refused",
    targets: {
      cloud: appsPlatformCloud,
      "self-host": na("selfHostAppsNewFormatRest is the self-host twin."),
      local: na("Local's API has no organization tool routes; its tool calls go through MCP."),
    },
  },
  localAppsRecordsOff: {
    file: "local-apps-records-off.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "on local with the apps platform off, nothing of an app's records is mounted: every records and runs path answers as a path that never existed, and the management document lists none",
    targets: {
      local: scheduled,
      "self-host": na(
        "selfHostAppsPlatformOff holds self-host's off build: no app-host directory, process or address.",
      ),
      cloud: na("Cloud's platform-off build is held byte for byte by today-workers-table.sh."),
    },
  },
  localAppsOffBaseReads: {
    file: "apps-off-base-reads.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "on local with the apps platform off, reading a today's app saved but never deployed makes the base's reads: no second read from the described list and nothing from the app host's tables",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsOffBaseReads is the self-host twin."),
      cloud: na("Cloud's platform-off build is held byte for byte by today-workers-table.sh."),
    },
  },
  selfHostAppsPlatformOff: {
    fixtures: "actors",
    file: "self-host-apps-platform-off.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "on self-host with new-format apps off, a today's app deploys, a new-format deploy is refused with the operator's sentence and creates nothing, the new format's MCP address is not mounted, and no app-host directory or process exists",
    targets: {
      "self-host": fromSourceOnly(
        "It reads the host's /proc, where a container hides the image's processes; docker-release-apps-platform-off.spec.ts holds the image.",
      ),
      local: na("localAppsPlatformOff is the local twin."),
      cloud: na("Cloud's own setting, EXECUTOR_APPS_PLATFORM, has its own pins."),
    },
  },
  selfHostAppsPlatformOffAfterOn: {
    fixtures: "actors",
    file: "self-host-apps-platform-off.spec.ts",
    newFormat: true,
    title:
      "on self-host, an app deployed in the new format while EXECUTOR_APPS_PLATFORM was on, with it then off, stays listed with no active version and answers its own read, lists and calls no tool, runs nothing, refuses a redeploy with the operator's sentence, and with it on again answers with the rows it had",
    targets: {
      "self-host": fromSourceOnly(
        "It restarts the server with another setting and reads the host's /proc, which the released image's runner does not offer.",
      ),
      local: na("localAppsPlatformOffAfterOn is the local twin."),
      cloud: na("Cloud's setting is chosen when the stage is built, not at a start."),
    },
  },
  selfHostAppsOffSourceRule: {
    fixtures: "actors",
    file: "self-host-apps-platform-off.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "on self-host with new-format apps off, creating or saving a source holds it to the base's rule: a binary file under ui/dist/ is refused as an invalid source and nothing is saved, even when its package.json names apps 2, while that source's text files save",
    targets: {
      "self-host": fromSourceOnly(
        "It runs the server with new-format apps off, which the released image's runner does not set.",
      ),
      local: na("localAppsOffSourceRule is the local twin."),
      cloud: na(
        "Not yet run on Cloud: no scenario refuses a binary file under ui/dist with the platform off.",
      ),
    },
  },
  selfHostAppsFormatHeldAcrossTheSetting: {
    fixtures: "actors",
    file: "self-host-apps-platform-off.spec.ts",
    newFormat: true,
    title:
      "on self-host, a new-format app into which today's format is deployed while EXECUTOR_APPS_PLATFORM is off is today's format everywhere once it is on again: list and get name the same version, and MCP calls today's tool and no longer the new-format one",
    targets: {
      "self-host": fromSourceOnly(
        "It restarts the server with another setting, which the released image's runner does not offer.",
      ),
      local: na("localAppsFormatHeldAcrossTheSetting is the local twin."),
      cloud: na("Cloud's setting is chosen when the stage is built, not at a start."),
    },
  },
  selfHostAppsOffBaseReads: {
    fixtures: "actors",
    file: "apps-off-base-reads.spec.ts",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    title:
      "on self-host with the apps platform off, reading a today's app saved but never deployed makes the base's reads: no second read from the described list and nothing from the app host's tables",
    targets: {
      "self-host": fromSourceOnly(
        "It reads the request's spans, and the released image runs no collector.",
      ),
      local: na("localAppsOffBaseReads is the local twin."),
      cloud: na("Cloud's platform-off build is held byte for byte by today-workers-table.sh."),
    },
  },
  localAppsLinkReturnConfined: {
    file: "apps-link-return-confined.spec.ts",
    newFormat: true,
    appOrigin: true,
    title:
      "on local a signed-out request for a today's app's account-link path is answered as every other host-owned path is, as before the app platform, and a new-format app's account-link page sends the member to sign in",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsLinkReturnConfined is the self-host twin."),
      cloud: na("Cloud's app sign-in takes the same return-path rule from the hosted server."),
    },
  },
  selfHostAppsLinkReturnConfined: {
    fixtures: "actors",
    file: "apps-link-return-confined.spec.ts",
    newFormat: true,
    appOrigin: true,
    title:
      "on self-host a signed-out request for a today's app's account-link path is answered as every other host-owned path is, as before the app platform, and a new-format app's account-link page sends the member to sign in",
    targets: {
      "self-host": scheduled,
      local: na("localAppsLinkReturnConfined is the local twin."),
      cloud: na("Cloud's app sign-in takes the same return-path rule from the hosted server."),
    },
  },
  localAppsEntryExport: {
    file: "local-apps-entry-export.spec.ts",
    newFormat: true,
    title:
      "a new-format app whose index.ts still has a default export and no app is refused at deploy with a sentence that names the export to write, and runs nothing, while the same app exporting app deploys",
    targets: {
      local: scheduled,
      "self-host": na("The entry is generated by the one build every host runs; local pins it."),
      cloud: na("The entry is generated by the one build every host runs; local pins it."),
    },
  },
  localAppsHostLookupsFailed: {
    file: "local-apps-host-lookups-failed.spec.ts",
    newFormat: true,
    title:
      "with every lookup of the app host failing, the API's app list and reads, the dashboard overview, an MCP search, a call of a today's app and a call of a today's app saved but never deployed answer byte for byte as they do with the lookups working",
    targets: {
      local: scheduled,
      "self-host": na(
        "The lookup fault is read only by local's app host; self-host's listing goes through the same gateway, which this pins.",
      ),
      cloud: na("The lookup fault is read only by local's app host."),
    },
  },
  localAppsHostWakesAfterHostRestart: {
    file: "local-apps-host-1.spec.ts",
    newFormat: true,
    title:
      "a new-format workflow asleep on a durable clock wakes on time after the app host's own workerd is killed, with no request reaching the app, and the restart leaves a line and a row",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "0",
    },
    targets: {
      local: scheduled,
      "self-host": na("The self-host twin is selfHostAppsHostWakesAfterHostRestart."),
      cloud: na("Cloud has no app host process of its own."),
    },
  },
  localAppsHostWakeTouchRetried: {
    file: "local-apps-host-1.spec.ts",
    newFormat: true,
    title:
      "after the app host's workerd restarts, a due wake whose touch fails is kept and tried again, so the sleeping workflow still wakes, and the failure leaves a row",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "0",
      EXECUTOR_TEST_APPS_HOST_FAILED_TOUCHES: "2",
    },
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("Cloud has no app host process of its own."),
    },
  },
  localAppsHostFailedPushKeepsSpans: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "a new-format call's spans reach its trace when the app's telemetry push to the app host fails, because the app keeps a batch it could not hand over",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_INGEST_FAILING: "1000" },
    targets: {
      local: scheduled,
      "self-host": na("The app host's test settings are wired into local Executor only so far."),
      cloud: na("Cloud has no app host process of its own."),
    },
  },
  localAppsHostLateWakeKeepsRecords: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "a workflow that ends inside a wake whose answer comes after the app host stopped waiting for it still shows completed in its runs, with the step that ran inside that wake",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_WAKE_LATE: "1" },
    targets: {
      local: scheduled,
      "self-host": na("The app host's test settings are wired into local Executor only so far."),
      cloud: na("Cloud has no app host process of its own."),
    },
  },
  localAppsHostLateSettleKeepsRecords: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "an app's status answer that comes after the app host stopped waiting for it is still recorded, so a workflow started by a call shows asleep in its runs before it wakes",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_SETTLE_LATE: "1" },
    targets: {
      local: scheduled,
      "self-host": na("The app host's test settings are wired into local Executor only so far."),
      cloud: na("Cloud has no app host process of its own."),
    },
  },
  localAppsHostWakeNotSet: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "a workflow asleep on a durable clock still wakes on time when every alarm write of the app host fails for ten seconds from the app's first request for a wake at least ten seconds ahead, with no request reaching the app, and the failures leave a row",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_ALARM_WRITES_FAILING_MS: "10000" },
    targets: {
      local: scheduled,
      "self-host": na("The app host's test settings are wired into local Executor only so far."),
      cloud: na("Cloud has no app host process of its own."),
    },
  },
  localAppsEventSubscribeRefusedAtAppAddress: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "an events/subscribe sent to a new-format app's own address, where its MCP server is public, is refused by Executor, naming its MCP endpoint, and never reaches the app",
    targets: {
      local: scheduled,
      "self-host": na("The address router is shared with self-host; local covers it."),
      cloud: na("Cloud's app addresses go through the same router code; local covers it."),
    },
  },
  localAppsEventFromOutgoingBuildKept: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "an event a version declared and emitted, still in the outbox when a redeploy drops that event, is judged against the version that emitted it and kept, not refused for good against the version now active",
    legacyStorage: true,
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_EVENTS_REFUSED_ON_FIRST_BUILD: "1" },
    targets: {
      local: scheduled,
      "self-host": na("The sink and the outbox are shared with self-host; local covers them."),
      cloud: na("The sink and the outbox are shared with Cloud; local covers them."),
    },
  },
  localAppsEventHeldPastEarlierRecord: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "an earlier redeploy recorded after a later one has started holds no sway over the later version's events: they stay held until the later version is recorded, and every one is kept",
    legacyStorage: true,
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_RECORD_PAUSE_MS: "8000" },
    targets: {
      local: scheduled,
      "self-host": na(
        "The app host's hold and Executor's record are shared with self-host; local covers them.",
      ),
      cloud: na(
        "The app host's hold and Executor's record are shared with Cloud; local covers them.",
      ),
    },
  },
  localAppsEventFromFirstWakeKept: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "an event a redeployed version declares and emits in its first wakes, before Executor has recorded that version, is kept and judged against the version that emitted it, not the one before",
    legacyStorage: true,
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_RECORD_PAUSE_MS: "6000" },
    targets: {
      local: scheduled,
      "self-host": na(
        "The app host's hold and Executor's record are shared with self-host; local covers them.",
      ),
      cloud: na(
        "The app host's hold and Executor's record are shared with Cloud; local covers them.",
      ),
    },
  },
  localAppsEventOnce: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "an event a new-format tool emits reaches Executor's event store once, and a second emit with the same id adds no row",
    legacyStorage: true,
    targets: {
      local: scheduled,
      "self-host": na("This scenario reads local Executor's own database."),
      cloud: na("Cloud has no app host process of its own."),
    },
  },
  localAppsEventsDroppedRecorded: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "events an app drops from its outbox because Executor had not taken them three days after they were written are recorded once in the app's records, with how many and the oldest's time",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_EVENTS_DROPPED: "3" },
    targets: {
      local: scheduled,
      "self-host": na("The app host's test settings are wired into local Executor only so far."),
      cloud: na("Cloud has no app host process of its own."),
    },
  },
  localAppsEventsRefusedSentAgainWhileIdle: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "an event whose handoff to Executor is refused is handed over again by the app host within a minute even when the app is let go as idle at once, with no other call, wake or records read reaching the app",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_EVENTS_REFUSED: "2",
      EXECUTOR_TEST_APPS_HOST_EVENTS_RETRY_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "0",
    },
    targets: {
      local: scheduled,
      "self-host": na("The app host's test settings are wired into local Executor only so far."),
      cloud: na("Cloud has no app host process of its own."),
    },
  },
  localAppsEventsRefusedSentAgain: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "an event whose handoff from the app host to Executor is refused is handed over again by the app host within a minute, with no other call, wake or records read reaching the app",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_EVENTS_REFUSED: "1" },
    targets: {
      local: scheduled,
      "self-host": na("The app host's test settings are wired into local Executor only so far."),
      cloud: na("Cloud has no app host process of its own."),
    },
  },
  cloudAppsEventsIsolated: {
    fixtures: "actors",
    file: "cloud-apps-events.spec.ts",
    newFormat: true,
    title:
      "on Cloud a new-format app's event emitted twice with one id reaches its organisation's subscriber once, through the app host's sink, and nothing of one organisation's events reaches a subscriber in another organisation whose app has the same name, while that organisation still receives its own; within one organisation, an event emitted for one member reaches only that member's subscription, and one emitted for no member reaches each member's subscription once",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local has one organisation; localAppsEventOnce covers one row per id."),
      "self-host": na(
        "selfHostAppsEventToEveryone and selfHostAppsEventForMember cover who receives an event on self-host.",
      ),
    },
  },
  selfHostAppsEventSubscribedThroughPassThrough: {
    fixtures: "actors",
    file: "self-host-apps-events.spec.ts",
    newFormat: true,
    title:
      "an event subscription made through an app's own MCP endpoint at /mcp/apps/<slug> is Executor's, for the connection's grant: it is the same subscription as one to <slug>.<event> on /mcp, its event is delivered, and unsubscribing there ends it",
    targets: {
      "self-host": fromSourceOnly(
        "It reads the events fixtures' callback through the from-source entry, as the other app-event scenarios do.",
      ),
      local: na("The same pass-through answers on local; self-host covers it."),
      cloud: na("Not yet run on Cloud with two organisations."),
    },
  },
  selfHostAppsEventTypesListed: {
    fixtures: "actors",
    file: "self-host-apps-events.spec.ts",
    newFormat: true,
    title:
      "with new-format apps on, Executor's events/list names each new-format app's event as <slug>.<event>, with its description, its filters as input, its payload, and webhook delivery, after executor.app_event",
    targets: {
      "self-host": fromSourceOnly(
        "It reads the events fixtures' callback through the from-source entry, as the other app-event scenarios do.",
      ),
      local: na("The same Executor endpoint lists them on local; self-host covers it."),
      cloud: na("Not yet run on Cloud with two organisations."),
    },
  },
  selfHostAppsEventToEveryone: {
    fixtures: "actors",
    file: "self-host-apps-events.spec.ts",
    newFormat: true,
    title:
      "a new-format app's event emitted for no named member, from one member's call, reaches every matching subscription of everyone who may use the app, the colleague's as well as the caller's, as MCP events do",
    targets: {
      "self-host": fromSourceOnly(
        "The webhook receiver's subscription is awaited through its spans, and the released image runs no telemetry collector.",
      ),
      local: na(
        "Local Executor has no event subscriptions; localAppsEventOnce reads its event store.",
      ),
      cloud: na("This scenario runs on self-host first; cloudAppsEventsIsolated covers Cloud."),
    },
  },
  selfHostAppsEventForMember: {
    fixtures: "actors",
    file: "self-host-apps-events.spec.ts",
    newFormat: true,
    title:
      "in one app, an event emitted for a named member reaches only that member's subscription and an event emitted for no member reaches both members', each once",
    targets: {
      "self-host": fromSourceOnly(
        "The webhook receiver's subscription is awaited through its spans, and the released image runs no telemetry collector.",
      ),
      local: na(
        "Local Executor has no event subscriptions; localAppsEventOnce reads its event store.",
      ),
      cloud: na("This scenario runs on self-host first; cloudAppsEventsIsolated covers Cloud."),
    },
  },
  selfHostAppsEventMemberOutsideRefused: {
    fixtures: "actors",
    file: "self-host-apps-events.spec.ts",
    newFormat: true,
    title:
      "an event emitted for a member who is not in the app's organisation is refused, written to the app's records with its reason, and reaches no subscription",
    targets: {
      "self-host": fromSourceOnly(
        "The webhook receiver's subscription is awaited through its spans, and the released image runs no telemetry collector.",
      ),
      local: na(
        "Local Executor has no event subscriptions; localAppsEventOnce reads its event store.",
      ),
      cloud: na("This scenario runs on self-host first; cloudAppsEventsIsolated covers Cloud."),
    },
  },
  selfHostAppsEventMemberLostAccess: {
    fixtures: "actors",
    file: "self-host-apps-events.spec.ts",
    newFormat: true,
    title:
      "an event emitted for a member who loses access to the app before it is delivered reaches nobody, though it was recorded for them",
    targets: {
      "self-host": fromSourceOnly(
        "The webhook receiver's subscription is awaited through its spans, and the released image runs no telemetry collector.",
      ),
      local: na(
        "Local Executor has no event subscriptions; localAppsEventOnce reads its event store.",
      ),
      cloud: na("This scenario runs on self-host first; cloudAppsEventsIsolated covers Cloud."),
    },
  },
  selfHostAppsEventRolledBackOrFiltered: {
    fixtures: "actors",
    file: "self-host-apps-events.spec.ts",
    newFormat: true,
    title:
      "a new-format app's event emitted in a transaction that rolls back reaches no one, an event for another repository does not reach a subscription filtered to one repository, and a kept matching event does",
    targets: {
      "self-host": fromSourceOnly(
        "The webhook receiver's subscription is awaited through its spans, and the released image runs no telemetry collector.",
      ),
      local: na(
        "Local Executor has no event subscriptions; localAppsEventOnce reads its event store.",
      ),
      cloud: na("This scenario runs on self-host first."),
    },
  },
  selfHostAppsEventDeferredWhileOff: {
    fixtures: "actors",
    file: "self-host-apps-events.spec.ts",
    newFormat: true,
    title:
      "a new-format app's event whose delivery is waiting to be retried is not sent while new-format apps are switched off, and is delivered once they are on again; it is emitted for no named member, so its subscriber needs no linked account",
    targets: {
      "self-host": fromSourceOnly(
        "It restarts the server with another setting, and the webhook receiver's subscription is awaited through its spans.",
      ),
      local: na("Local Executor has no event subscriptions."),
      cloud: na("Cloud's setting is chosen when the stage is built, not at a start."),
    },
  },
  selfHostAppsEventDeferredPastRetention: {
    fixtures: "actors",
    file: "self-host-apps-events.spec.ts",
    newFormat: true,
    title:
      "a new-format app's event whose delivery is waiting to be retried, held while new-format apps are switched off for longer than events are kept, is delivered once they are on again, not dropped as expired",
    serverEnvironment: { EXECUTOR_TEST_EVENT_RETENTION_MS: "60000" },
    targets: {
      "self-host": fromSourceOnly(
        "It restarts the server with another setting, and the webhook receiver's subscription is awaited through its spans.",
      ),
      local: na("Local Executor has no event subscriptions."),
      cloud: na("Cloud's setting is chosen when the stage is built, not at a start."),
    },
  },
  selfHostAppsEventAccessLost: {
    fixtures: "actors",
    file: "self-host-apps-events.spec.ts",
    newFormat: true,
    title:
      "a member who receives a new-format app's events through their subscription has its refresh refused as an unknown event once the app no longer lets them use it",
    targets: {
      "self-host": fromSourceOnly(
        "The webhook receiver's subscription is awaited through its spans, and the released image runs no telemetry collector.",
      ),
      local: na("Local Executor has one operator and no app audiences."),
      cloud: na("This scenario runs on self-host first."),
    },
  },
  selfHostAppsEventNoAccountDelivered: {
    fixtures: "actors",
    file: "self-host-apps-events.spec.ts",
    newFormat: true,
    title:
      "a member's event from a new-format app with no accounts, emitted for no named member, reaches the subscription, and the app's records hold no refusal of it",
    targets: {
      "self-host": fromSourceOnly(
        "The webhook receiver's subscription is awaited through its spans, and the released image runs no telemetry collector.",
      ),
      local: na(
        "Local Executor has no event subscriptions; localAppsEventOnce reads its event store.",
      ),
      cloud: na("This scenario runs on self-host first; cloudAppsEventsIsolated covers Cloud."),
    },
  },
  localAppsHostAnswerOnOpenStream: {
    file: "local-apps-host-1.spec.ts",
    newFormat: true,
    title:
      "a new-format tool whose answer arrives on an event stream the app then keeps open is answered to the caller at once, not when the stream ends",
    targets: {
      local: scheduled,
      "self-host": na("The gateway that reads an app's MCP answers is the same code on self-host."),
      cloud: na("The gateway that reads an app's MCP answers is the same code on Cloud."),
    },
  },
  localAppsHostStatusCheckBacksOff: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "when the app host's status check of an app keeps failing, the host asks again later and later, up to a ceiling, not every second, and each failure leaves a row",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_SETTLE_FAILING: "1" },
    targets: {
      local: scheduled,
      "self-host": na("The app host's test settings are wired into local Executor only so far."),
      cloud: na("Cloud has no app host process of its own."),
    },
  },
  localAppsHostWakeAfterDatabaseFull: {
    file: "local-apps-host-1.spec.ts",
    newFormat: true,
    title:
      "a workflow whose wake falls due while its app's database is full stays asleep while nothing reaches the app, and wakes within seconds once a manager's look at its records finds the database under its limit again",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_DATABASE_FULL_MS: "150000" },
    targets: {
      local: scheduled,
      "self-host": na("The app host's test settings are wired into local Executor only so far."),
      cloud: na("Cloud has no app host process of its own."),
    },
  },
  localAppsHostCleanupRetryNotHurried: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "while an app's database is full and the platform's cleanup is refused, other work reaching the app every few seconds does not bring the cleanup forward: it is tried again about every 30 s, and each refusal is recorded",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_DATABASE_FULL_MS: "150000",
      EXECUTOR_TEST_APPS_HOST_CLEANUP_FAILING: "1",
    },
    targets: {
      local: scheduled,
      "self-host": na("The app host's test settings are wired into local Executor only so far."),
      cloud: na("Cloud has no app host process of its own."),
    },
  },
  localAppsHostWakeAfterCleanupFailed: {
    file: "local-apps-host-1.spec.ts",
    newFormat: true,
    title:
      "a workflow whose wake falls due while its app's database is full and the platform's cleanup is refused still wakes by itself once the database is under its limit, with no manager looking at its records",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_DATABASE_FULL_MS: "150000",
      EXECUTOR_TEST_APPS_HOST_CLEANUP_FAILING: "1",
    },
    targets: {
      local: scheduled,
      "self-host": na("The app host's test settings are wired into local Executor only so far."),
      cloud: na("Cloud has no app host process of its own."),
    },
  },
  localAppsHostShippedVendorSets: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "a new-format app deployed under one library pair still starts after an upgrade that ships another pair, and a deploy whose pair a release ships builds nothing",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsHostShippedVendorSets covers the self-host image."),
      cloud: na("Cloud prepares its own sets at its deploy."),
    },
  },
  localAppsHostShippedShortcut: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "with no registry reachable, a new-format app whose versions the shipped set holds deploys and runs that effect, and one whose lockfile pins another version is refused with the shipped versions and the registry named; an app with other dependencies installs only those, and is refused before anything is fetched when one needs another effect or they are too large to build",
    targets: {
      local: scheduled,
      "self-host": na("The same compile serves the self-host image; its scenario is local's."),
      cloud: na("Cloud prepares its own sets and is not given the shipped manifest."),
    },
  },
  localAppsHostShippedBothSubpaths: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "with no registry reachable, a new-format app that imports both apps/openapi and apps/graphql deploys from a shipped set that holds both subpaths: it lists its OpenAPI tools and a call to one reaches the API",
    targets: {
      local: scheduled,
      "self-host": na("The same compile serves the self-host image; its scenario is local's."),
      cloud: na(
        "Cloud publishes the same sets and the same build picks one; local covers the choice with no registry to fall back on.",
      ),
    },
  },
  localAppsHostShippedOpenapi: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "with no registry reachable, a new-format app that imports apps/openapi deploys from the shipped set for that subpath: it lists its OpenAPI tools from the fetched document and a call to one reaches the API",
    targets: {
      local: scheduled,
      "self-host": na("The same compile serves the self-host image; its scenario is local's."),
      cloud: na("Cloud prepares its own sets and is not given the shipped manifest."),
    },
  },
  localAppsHostOutboundUpload: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "a new-format app's 100 MiB upload through its own fetch arrives whole and is not held in the app host's memory",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("Cloud's outbound runs on Cloudflare's network."),
    },
  },
  localAppsHostControlBursts: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "changing a new-format app's setting and reading its records straight after, many times over, are all answered: no request to the app host is reset",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostRedeployAfterIdle: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "a new-format app redeployed after its host sat idle long enough to be put away runs the new version: the route the new version adds answers, not the earlier version's 404",
    targets: {
      local: scheduled,
      "self-host": na(
        "Self-host runs the same app host Durable Object; the local scenario proves the host code.",
      ),
      cloud: na("Cloud's app host is the same Durable Object code; local and self-host prove it."),
    },
  },
  localAppsHostUnreadBody: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_PUBLIC_WRITES_PER_MINUTE: "1000" },
    title:
      "a new-format app route that answers a POST without reading its body leaves the next requests answered, not reset",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostSharedBuildId: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "two new-format apps deployed under one build id, with Workers loaded by name, each answer as themselves",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_BUILD_ID: "bld_shared",
      EXECUTOR_TEST_APPS_HOST_NAMED_LOADER: "true",
    },
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostLockedEffectRefused: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "a new-format app whose lockfile pins an effect version apps does not work with is refused with a message that names the lockfile and its pin, not only package.json",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostRegistryReadLost: {
    file: "local-apps-host-2.spec.ts",
    newFormat: true,
    title:
      "a new-format app's build whose registry read loses its connection with no answer sends the read once more and deploys",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostStreamCutByDeploy: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format app's streamed response cut off by a redeploy ends as an abort the client sees, never as a complete answer",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  cloudAppsDeployDrain: {
    fixtures: "actors",
    file: "cloud-apps-deploy-drain.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, a redeploy while a new-format app holds a short and a long stream open and a call in flight: the short stream arrives whole, the long one ends cleanly after the 5 s drain and before the redeploy answers with only the old version's lines, a call in flight answers from the old version or, still running when the drain ends, is cut off and recorded so, never answered by the new version, and the new version serves straight after",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local's drain is localAppsHostDeployDrain."),
      "self-host": na("The drain is the same AppHost code; local and Cloud cover it."),
    },
  },
  localAppsHostDeployDrain: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a redeploy waits 5 s for a new-format app's open responses: a stream that ends within that arrives whole, and one still open after it is cut as an abort no sooner",
    targets: {
      local: scheduled,
      "self-host": na(
        "The drain is the same AppHost code; self-host's own run of it is not written yet.",
      ),
      cloud: na("Cloud has its own scenario: cloudAppsDeployDrain."),
    },
  },
  localAppsHostRichResults: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format tool's image reaches an agent through call as today's apps' images do, and its resource link arrives beside the value",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostCallCutByDeploy: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format tool call still running when a redeploy's drain ends is answered that the app was being deployed again and the call was cut off before the app answered, and its row is cut_off",
    targets: {
      local: scheduled,
      "self-host": na("The worker's answer is shared by every host; local covers it."),
      cloud: na(
        "The worker's answer is shared by every host; cloudAppsDeployDrain sees it on Cloud.",
      ),
    },
  },
  localAppsHostCallFirstResponseStatus: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format tool call that takes longer than the first-response limit answers the agent with the stop's own 504, the status its row records",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_FIRST_RESPONSE_MS: "2000" },
    targets: {
      local: scheduled,
      "self-host": na("The gateway's answer is shared by every host; local covers it."),
      cloud: na("The gateway's answer is shared by every host; local covers it."),
    },
  },
  localAppsHostFirstResponseLimit: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format app that takes longer than the first-response limit to answer gets a 504 that names the limit and how to raise it, and its row says so",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_FIRST_RESPONSE_MS: "2000" },
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostFirstResponseDeclared: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format app that declares a longer first-response limit is given it, and one that declares past the host's ceiling is held to the ceiling and told so",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_FIRST_RESPONSE_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_FIRST_RESPONSE_CEILING_MS: "6000",
    },
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostAccountHooksAtDeploy: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format app's deploy answer says how many account hooks run when an account is linked or unlinked",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  cloudAppsPageSurfaceImports: {
    fixtures: "actors",
    file: "cloud-apps-page-surface-imports.spec.ts",
    newFormat: true,
    title:
      "on Cloud, a page within the page surface deploys, and each import outside it is refused by name: an inline module script importing what the surface lacks, a stylesheet of a surface package other than apps/theme.css, and a relative import that reaches a file of a surface package",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local has its own scenario: localAppsPageSurfaceImports."),
      "self-host": na(
        "Self-host builds pages with the shipped files as a fallback; local and Cloud cover the surface.",
      ),
    },
  },
  localAppsPageSurfaceImports: {
    file: "local-apps-page-surface-imports.spec.ts",
    newFormat: true,
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_PAGE_MODE: "surface" },
    title:
      "building pages only against the page surface, as Executor Cloud does, a page within the surface deploys, and each import outside it is refused by name: an inline module script importing what the surface lacks, a stylesheet of a surface package other than apps/theme.css, and a relative import that reaches a file of a surface package",
    targets: {
      local: scheduled,
      "self-host": na(
        "Self-host builds pages with the shipped files as a fallback; the surface-only build is local's with the setting, and Cloud's.",
      ),
      cloud: na("Cloud has its own scenario: cloudAppsPageSurfaceImports."),
    },
  },
  localAppsBuiltInPageInlineModule: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "a page whose document holds an inline module script that imports a file of the page is built like a module script with a src: the document loads a built script from assets/ that holds what the inline module imported, and no import is left for the browser to resolve",
    targets: {
      local: scheduled,
      "self-host": na("The page build is the same code on every host; local covers it."),
      cloud: na("The page build is the same code on every host; local covers it."),
    },
  },
  localAppsBuiltPageThroughAppManagement: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "an agent with no shell deploys a page it wrote itself through appManagement.deploy: files under ui/dist, a binary image as base64, are served at the app's address as they are, and nothing is built",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "none" },
    targets: {
      local: scheduled,
      "self-host": na(
        "appManagement.deploy and ui/dist are the same code on every host; local proves it.",
      ),
      cloud: na(
        "appManagement.deploy and ui/dist are the same code on every host; local proves it.",
      ),
    },
  },
  localAppsPublicPageOnlyItsOwn: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "an app that declares a public page shares that page, its files under assets/ and the root files it declares, and nothing else: a private route under /assets/, a root file it did not declare and an HTML document not declared public, whatever its extension's case, are not reached anonymously",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "none" },
    targets: {
      local: scheduled,
      "self-host": na("The page's access rules are the same code on every host; local proves it."),
      cloud: na("The page's access rules are the same code on every host; local proves it."),
    },
  },
  localAppsPublicPageUndeclaredFile: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a public page that refers to a root file the app did not declare public deploys, the file is refused to an anonymous visitor, and the deploy's answer names it with the line that shares it",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "none" },
    targets: {
      local: scheduled,
      "self-host": na("The page's access rules are the same code on every host; local proves it."),
      cloud: na("The page's access rules are the same code on every host; local proves it."),
    },
  },
  localAppsAddressFailureWords: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "when the app host stops while a request to an app's public path waits, the anonymous caller is answered 502 AppUnreachable with a stable reason and fixed words, and nothing of the failure's cause",
    targets: {
      local: notOnWindows("The scenario stops the app host's workerd with kill -KILL."),
      "self-host": na("The forwarder is the same code on every host; local proves it."),
      cloud: na("The forwarder is the same code on every host; local proves it."),
    },
  },
  localAppsPageRevalidation: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a page file carries an ETag and answers a revalidation 304 with no body, a byte range 206 with just those bytes, a range past its end 416 and a stale If-Range with the whole file, and a redeploy changes its ETag, the ETag follows the file's bytes so a redeploy that keeps them keeps it, and a file the deployer named under assets/ is revalidated rather than cached for a year, even when its name looks content-hashed, so new bytes under that name reach a browser that had the old",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "none" },
    targets: {
      local: scheduled,
      "self-host": na(
        "Page files are answered by the same forwarder on every host; local proves it.",
      ),
      cloud: na("Page files are answered by the same forwarder on every host; local proves it."),
    },
  },
  localAppsPageLeaveWhileWriting: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "on an app's page, leaving or reloading while a write the page sent through apps/page is still in flight asks the person first, and once the write is done it asks nothing",
    targets: {
      local: scheduled,
      "self-host": na(
        "The warning is the page's own code, the same on every host; local proves it.",
      ),
      cloud: na("The warning is the page's own code, the same on every host; local proves it."),
    },
  },
  localAppsPageFallbackKeepsRoutes: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "a page that imports something the page surface does not have is built on local from the shipped files instead, and after that deploy the app's own HTTP API route is still matched and answers an anonymous caller with the error it declares, not 404",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsPageFallbackKeepsRoutes holds self-host's."),
      cloud: na(
        "Executor Cloud builds only against the page surface and refuses an import outside it by name; it has no fallback to the shipped files.",
      ),
    },
  },
  selfHostAppsPageFallbackKeepsRoutes: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host, a page that imports something the page surface does not have is built from the shipped files instead, and after that deploy the app's own HTTP API route is still matched and answers an anonymous caller with the error it declares, not 404",
    targets: {
      "self-host": scheduled,
      local: na("localAppsPageFallbackKeepsRoutes holds local's."),
      cloud: na(
        "Executor Cloud builds only against the page surface and refuses an import outside it by name; it has no fallback to the shipped files.",
      ),
    },
  },
  cloudAppsKeptAssetsStayTheirs: {
    fixtures: "actors",
    appOrigin: true,
    file: "cloud-apps-kept-assets.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud a file under assets/ from an earlier private page, or from a deploy that was refused, is not served to anyone outside the app once a later page is public, the active public page's own files still are, and after a further redeploy the previous public page's files are still served",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsKeptAssetsStayTheirs covers local."),
      "self-host": na(
        "Self-host stores and serves retained page files with the same code as local.",
      ),
    },
  },
  localAppsKeptAssetUnderPublicRoute: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "a file kept from an app's earlier private page is not served to someone outside the app when the current version declares a public HTTP route covering its address: the request reaches the current version, which answers it",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsKeptAssetUnderPublicRoute is the self-host twin."),
      cloud: na("cloudAppsKeptAssetUnderPublicRoute is the Cloud twin."),
    },
  },
  cloudAppsKeptAssetUnderPublicRoute: {
    fixtures: "actors",
    appOrigin: true,
    file: "cloud-apps-kept-assets.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, a file kept from an app's earlier private page is not served to someone outside the app when the current version declares a public HTTP route covering its address: the request reaches the current version, which answers it",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsKeptAssetUnderPublicRoute is the local twin."),
      "self-host": na("selfHostAppsKeptAssetUnderPublicRoute is the self-host twin."),
    },
  },
  selfHostAppsKeptAssetUnderPublicRoute: {
    fixtures: "actors",
    file: "self-host-apps-host.spec.ts",
    newFormat: true,
    title:
      "on self-host, a file kept from an app's earlier private page is not served to someone outside the app when the current version declares a public HTTP route covering its address: the request reaches the current version, which answers it",
    targets: {
      "self-host": scheduled,
      local: na("localAppsKeptAssetUnderPublicRoute is the local twin."),
      cloud: na("cloudAppsKeptAssetUnderPublicRoute is the Cloud twin."),
    },
  },
  localAppsHostLateActivationKeepsNewer: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "a new-format deploy whose activation write fails for a while, and whose retry keeps trying in the background, does not become the active version over a later deploy that went live meanwhile",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_FAIL_ACTIVATION_WRITE: "2",
      EXECUTOR_TEST_APPS_HOST_FAIL_ACTIVATION_WRITE_MS: "10000",
    },
    targets: {
      local: scheduled,
      "self-host": na("Activation is the app host's shared control plane; local proves it."),
      cloud: na("Not yet run on Cloud: no Cloud stage fails an activation write on purpose."),
    },
  },
  localAppsHostRecoveredActivationKeepsPage: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "a new-format version with a public page that the start-up check makes active, because its deploy's last write failed, keeps its page's files served after the next deploy, as a version made active by its own deploy does",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_FAIL_ACTIVATION_WRITE: "2" },
    targets: {
      local: scheduled,
      "self-host": na(
        "Self-host stores and serves retained page files with the same code as local.",
      ),
      cloud: na("Not yet run on Cloud: no Cloud stage fails an activation write on purpose."),
    },
  },
  localAppsKeptAssetsStayTheirs: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "a file under assets/ from an earlier private page, or from a deploy that was refused, is not served to anyone outside the app once a later page is public, the active public page's own files still are, and after a further redeploy the previous public page's files are still served to a page loaded from it",
    targets: {
      local: scheduled,
      "self-host": na(
        "Self-host stores and serves retained page files with the same code as local.",
      ),
      cloud: na("cloudAppsKeptAssetsStayTheirs covers Cloud."),
    },
  },
  localAppsPageOutlivesItsSet: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "a page Executor built against its shipped page vendor set keeps serving the same files under the same names after that set is replaced by another and the old one is gone, and a redeploy builds against the new set",
    targets: {
      local: scheduled,
      "self-host": na(
        "Self-host stores a page's files as local does, from the same control plane; local swaps the shipped directory with a restart, which the image cannot.",
      ),
      cloud: na(
        "Cloud stores a page's files in R2 through the same control plane; replacing Cloud's shipped set means deploying Executor, which no scenario does.",
      ),
    },
  },
  localAppsPageFilesCollide: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a page whose ui/public/ holds a file at the same path as one of the page's built files is refused at deploy, naming the path, rather than one silently replacing the other",
    targets: {
      local: scheduled,
      "self-host": na(
        "The page's files are checked by the same code on every host; local proves it.",
      ),
      cloud: na("The page's files are checked by the same code on every host; local proves it."),
    },
  },
  localAppsPageLeaveTwoClients: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "on an app's page with two apps/page clients, leaving while one client's write is still in flight asks the person first even after the other client's write has finished",
    targets: {
      local: scheduled,
      "self-host": na(
        "The warning is the page's own code, the same on every host; local proves it.",
      ),
      cloud: na("The warning is the page's own code, the same on every host; local proves it."),
    },
  },
  localAppsPageEncodedName: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a page file whose name a browser percent-encodes, declared public by its own name, is served to anyone when requested in the encoded spelling, and an undeclared one is not",
    targets: {
      local: scheduled,
      "self-host": na(
        "The page's paths are matched by the same code on every host; local proves it.",
      ),
      cloud: na("The page's paths are matched by the same code on every host; local proves it."),
    },
  },
  localAppsHostDeployFacts: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format app's deploy answers the same facts whichever way it is deployed: an unbuilt page, its account changes, its account hooks and the paths it makes public, through apps.deploy and through appManagement.deploy",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "none" },
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsGmailPage holds the self-host redeploy's answer."),
      cloud: na("Cloud has its own commits-and-deploy scenario."),
    },
  },
  localAppsOpenapiDeclaredErrorNoAdvice: {
    file: "local-apps-openapi.spec.ts",
    newFormat: true,
    title:
      "a new-format app's OpenAPI tool whose API answers a declared error with its own recovery gives the agent the failure and its status over MCP with no advice: neither the recovery the API stated nor Executor's",
    targets: {
      local: scheduled,
      "self-host": na("The MCP answer is built the same way on self-host; local covers it."),
      cloud: na("The MCP answer is built the same way on Cloud; local covers it."),
    },
  },
  localAppsHostOpenapiCancel: {
    file: "local-apps-openapi.spec.ts",
    newFormat: true,
    title:
      "when an agent stops a call to an imported OpenAPI operation whose answer has sent its headers and is still arriving, the app host cancels the upstream request: the API sees its connection closed while its body is still held open",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsOpenapiCancel is the self-host twin."),
      cloud: na("cloudAppsOpenapiCancel is the Cloud twin."),
    },
  },
  cloudAppsOpenapiCancel: {
    fixtures: "actors",
    appOrigin: true,
    file: "cloud-apps-openapi-cancel.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, when a member's agent stops a call to an imported OpenAPI operation whose answer has sent its first part and is still arriving, the app's request ends at the stop; the upstream answer already streaming may run on until it ends or reaches its own deadline, since Cloud's outbound path hands the response on and the stop does not always reach it",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsHostOpenapiCancel is the local twin."),
      "self-host": na("selfHostAppsOpenapiCancel is the self-host twin."),
    },
  },
  selfHostAppsOpenapiCancel: {
    fixtures: "actors",
    file: "self-host-apps-openapi.spec.ts",
    newFormat: true,
    title:
      "on self-host, when a member's agent stops a call to an imported OpenAPI operation whose answer has sent its headers and is still arriving, the app host cancels the upstream request: the API sees its connection closed while its body is still held open",
    targets: {
      "self-host": scheduled,
      local: na("localAppsHostOpenapiCancel is the local twin."),
      cloud: na("cloudAppsOpenapiCancel is the Cloud twin."),
    },
  },
  localAppsHostOpenapiTools: {
    file: "local-apps-openapi.spec.ts",
    newFormat: true,
    title:
      "a Stripe-shaped new-format app's OpenAPI document becomes its tools: the deploy fetches and stores the document once and Executor stores summaries of them, only the allowed operations are found, search finds a summarised tool by its description and describe fills in its full schema, and a member's calls (a read-only GET that runs unasked and a POST that asks first) reach the API with the app account's key and never fetch the document again; in automatic mode a read the app asks about is asked and reaches nothing before it is approved, while a redirect to another origin reaches nothing there",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsOpenapiTools covers self-host."),
      cloud: na("cloudAppsOpenapiTools is the Cloud twin."),
    },
  },
  cloudAppsSkillCatalogMembersApart: {
    fixtures: "actors",
    file: "cloud-apps-skills.spec.ts",
    newFormat: true,
    appOrigin: true,
    title:
      "on Executor Cloud two members of one organisation each read an app's skills from one private GitHub repository with their own token, through a stand-in GitHub app on the stage, and each sees only their own private skill: nothing of one member's reaches the other",
    targets: {
      cloud: appsPlatformCloud,
      local: na("A member is a self-host and Cloud concept; local has one operator."),
      "self-host": na("selfHostAppsSkillCatalogMembersApart is the self-host twin."),
    },
  },
  cloudAppsSkillCatalog: {
    fixtures: "actors",
    file: "cloud-apps-skills.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud a new-format app with no tools serves two skills through its own MCP server's skill catalog, and a member's agent finds both with Executor's skills tool and reads one, and a file of it",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsHostSkillCatalog is the local twin."),
      "self-host": na("selfHostAppsSkillCatalog is the self-host twin."),
    },
  },
  selfHostAppsSkillCatalogMembersApart: {
    fixtures: "actors",
    file: "self-host-apps-skills.spec.ts",
    newFormat: true,
    title:
      "on self-host two members of one organisation each read an app's skills from one private GitHub repository with their own token, and each sees only their own private skill: nothing of one member's reaches the other",
    targets: {
      "self-host": scheduled,
      local: na("A member is a self-host concept; local has one operator."),
      cloud: na("cloudAppsSkillCatalogMembersApart is the Cloud twin."),
    },
  },
  selfHostAppsSkillCatalog: {
    fixtures: "actors",
    file: "self-host-apps-skills.spec.ts",
    newFormat: true,
    title:
      "on self-host a new-format app with no tools serves two skills through its own MCP server's skill catalog, and a member's agent finds both with Executor's skills tool and reads one, and a file of it",
    targets: {
      "self-host": scheduled,
      local: na("localAppsHostSkillCatalog is the local twin."),
      cloud: na("cloudAppsSkillCatalog is the Cloud twin."),
    },
  },
  localAppsHostSkillCatalogFails: {
    file: "local-apps-host-skills.spec.ts",
    newFormat: true,
    title:
      "while the GitHub a new-format app's skills come from fails, Executor's skills tool still lists the app's deployed skill and names the app's failing source with its reason, a read from that source answers the failure, and once GitHub answers the served skills list again",
    targets: {
      local: scheduled,
      "self-host": na("Local covers a failing source; self-host covers members apart."),
      cloud: na("Uses a loopback GitHub stand-in."),
    },
  },
  localAppsHostSkillReadAcrossRedeploy: {
    file: "local-apps-host-skills.spec.ts",
    newFormat: true,
    title:
      "a skill read under way when its new-format app is redeployed answers one version whole: its description, its file and its version label all come from the same deployment",
    targets: {
      local: scheduled,
      "self-host": na("The catalog read is the gateway's, shared by every host; local covers it."),
      cloud: na("The catalog read is the gateway's, shared by every host; local covers it."),
    },
  },
  localAppsHostSkillCatalog: {
    file: "local-apps-host-skills.spec.ts",
    newFormat: true,
    title:
      "a new-format app with no tools serves two skills through its own MCP server's skill catalog, and an agent finds both with Executor's skills tool and reads one, and a file of it, as the caller; the catalog's refunds replaces the app's packaged skills/refunds, which is listed once and read as the catalog's",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsSkillCatalog is the self-host twin."),
      cloud: na("cloudAppsSkillCatalog is the Cloud twin."),
    },
  },
  localAppsHostMemberListOwn: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format app whose tool list needs a caller deploys, and its caller's search, describe and call reach the tools of that caller's own linked account, stored once under the list's digest",
    targets: {
      local: scheduled,
      "self-host": na("Local covers one member; two members are a self-host and Cloud scenario."),
      cloud: na("Local covers one member; two members are a self-host and Cloud scenario."),
    },
  },
  localAppsHostMemberListFollowsLinks: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a member's tool list follows their links at once: after linking an account its tools are found, after unlinking they are gone and the app's connect tool is listed in their place, and after linking another account that account's tools replace them, with no wait for a refresh",
    targets: {
      local: scheduled,
      "self-host": na(
        "Local covers one member's links; two members are a self-host and Cloud scenario.",
      ),
      cloud: na("Local covers one member's links; two members are a self-host and Cloud scenario."),
    },
  },
  localAppsHostIcons: {
    file: "local-apps-icons.spec.ts",
    newFormat: true,
    title:
      "a new-format app's tool icons, from data URIs and fetched from their URLs, are checked and kept by hash at listing and served from Executor's own origin at /dashboard/api/apps-host/icons/<hash> with fixed headers; an oversized icon, bytes that are not an image and an icon behind a redirect to another host are left out without failing the listing, the app's built icon.svg and then its MCP server's own icon reach the dashboard's icon field, in that order, inline from the stored bytes on local's http: origin, and the app's own address never answers that path with a stored icon; an SVG icon with a <script> element or an event handler, from a tool or from the MCP server, is left out, an SVG icon's answer carries a sandboxing Content-Security-Policy with no script source, and Executor's own page still shows it in an <img>; the MCP server's light and dark icons reach the dashboard's icon field with their themes, each is served, and the dashboard's app card shows the light one in the light theme and the dark one in the dark theme",
    targets: {
      local: scheduled,
      "self-host": na("Self-host has its own scenario: selfHostAppsHostIcons."),
      cloud: na("Cloud has its own scenario: cloudAppsHostIcons."),
    },
  },
  selfHostAppsHostIcons: {
    fixtures: "actors",
    file: "self-host-apps-icons.spec.ts",
    newFormat: true,
    title:
      "on self-host a new-format app's icons, its tools' and its MCP server's own, from data URIs and fetched from their URLs, are kept by hash at listing and served from Executor's origin at /dashboard/api/apps-host/icons/<hash> with fixed headers, and an oversized icon, bytes that are not an image and an icon behind a redirect to another host are left out; the MCP server's light and dark icons are each kept and served",
    targets: {
      "self-host": scheduled,
      local: na("Local has its own scenario: localAppsHostIcons."),
      cloud: na("Cloud has its own scenario: cloudAppsHostIcons."),
    },
  },
  cloudAppsHostIcons: {
    fixtures: "actors",
    appOrigin: true,
    file: "cloud-apps-icons.spec.ts",
    newFormat: true,
    title:
      "on Cloud a new-format app's icons are kept by hash and served only from Executor's own origin at /dashboard/api/apps-host/icons/<hash> with fixed headers, the bad ones left out; on Cloud's https: origin the dashboard's icon field lists those addresses, the built icon.svg first and the MCP server's light and dark icons with their themes, each serving its bytes, and the app's own address never answers that path with a stored icon",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local has its own scenario: localAppsHostIcons."),
      "self-host": na("Self-host has its own scenario: selfHostAppsHostIcons."),
    },
  },
  localAppsHostMemberConnectAnswer: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a member who has not linked an app's user account is listed the app's connect tool in place of that account's tools: search lists the tools they can use and connect, call and execute of connect answer the secure link to link it, a call by name to one of the account's tools still answers NotLinked carrying that link, and once linked the next search lists the account's tools and no connect",
    targets: {
      local: scheduled,
      "self-host": na(
        "Local covers one member's connect answer; two members are a self-host and Cloud scenario.",
      ),
      cloud: na(
        "Local covers one member's connect answer; two members are a self-host and Cloud scenario.",
      ),
    },
  },
  localAppsHostMemberListWithinCaps: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a member's list of 3,000 remote tools is within the caps: it is stored once, every tool is searchable, the last is found by name and described, and the evidence records the time and size",
    targets: {
      local: scheduled,
      "self-host": na(
        "The caps are the control plane's, shared by every host; local covers a list's size.",
      ),
      cloud: na(
        "The caps are the control plane's, shared by every host; local covers a list's size.",
      ),
    },
  },
  localAppsHostMemberListShowsWhatFits: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a member's list of 10,001 tools under the default caps shows 10,000 in search and says one is not shown, and the 10,001st, not found by search, is called by name and reaches the upstream",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsMemberListShowsWhatFits covers self-host."),
      cloud: na("cloudAppsMemberListShowsWhatFits covers Cloud."),
    },
  },
  localAppsHostMemberListOutlastsWait: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a member's list whose remote answers after the search has stopped waiting is still listed and stored: the first search goes without it, and a later one shows every tool without listing the remote again",
    targets: {
      local: scheduled,
      "self-host": na(
        "Member lists are the control plane's, shared by every host; local covers it.",
      ),
      cloud: na("Member lists are the control plane's, shared by every host; local covers it."),
    },
  },
  localAppsHostPartUnavailable: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format app's listing that marks one part as not listed stores the rest: its deploy succeeds and its warnings name the part and its message, search shows the other tools and not the marker, names the part that did not list and that the rest are listed, and a later search lists the app again",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_REFRESH_EVERY_MS: "1000" },
    targets: {
      local: scheduled,
      "self-host": na(
        "The listing and search are the control plane's, shared by every host; local covers them.",
      ),
      cloud: na(
        "The listing and search are the control plane's, shared by every host; local covers them.",
      ),
    },
  },
  localAppsHostMemberListOverCap: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a member's list over the bytes a list may hold is not stored: search shows none of its tools and says how many it has, its size, what the cap is, and that they can still be called by name, and a call by name reaches the upstream",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_MEMBER_LIST_LIMITS: JSON.stringify({
        toolsPerList: 10_000,
        bytesPerList: 4 * 1024,
        listsPerDeployment: 64,
        bytesPerDeployment: 256 * 1024 * 1024,
        membersPerDeployment: 2_000,
      }),
    },
    targets: {
      local: scheduled,
      "self-host": na(
        "The caps are the control plane's, shared by every host; local covers a list's size.",
      ),
      cloud: na(
        "The caps are the control plane's, shared by every host; local covers a list's size.",
      ),
    },
  },
  localAppsHostMemberListUpstreamChanges: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a tool the upstream adds is callable at once and found by search within the once-a-minute refresh, and a tool the upstream removes fails cleanly, naming it, and is gone from search within the same refresh",
    targets: {
      local: scheduled,
      "self-host": na("Refresh is the control plane's, shared by every host; local covers it."),
      cloud: na("Refresh is the control plane's, shared by every host; local covers it."),
    },
  },
  localAppsHostMemberListKeyRefused: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "when the remote server refuses a member's linked key, search names that part as unauthorized, with the remote's answer, and still lists the app's own tools",
    targets: {
      local: scheduled,
      "self-host": na(
        "The same gateway and marker handling serve self-host; local covers the part's fact.",
      ),
      cloud: na("The same gateway and marker handling serve Cloud; local covers the part's fact."),
    },
  },
  localAppsHostMemberListFailedSaysWhy: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "when a member's remote server refuses to list its tools, search says why for that app, and a call to one of its tools by name still reaches the upstream, as do a call and an execute made first while every listing is held",
    targets: {
      local: scheduled,
      "self-host": na("Listing is the control plane's, shared by every host; local covers it."),
      cloud: na("Listing is the control plane's, shared by every host; local covers it."),
    },
  },
  localAppsHostMemberListReadWhileStored: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a member's search while their list is still being stored finds the whole list, never a list whose search rows are missing",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_MEMBER_STORE_PAUSE: "6 seconds" },
    targets: {
      local: scheduled,
      "self-host": na("Storing is the control plane's, shared by every host; local covers it."),
      cloud: na("Storing is the control plane's, shared by every host; local covers it."),
    },
  },
  localAppsHostMemberReadOnlyGoesStale: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a member's stored read-only flag is trusted only while the member's list is fresh: after the remote turns a read into a write and the list is older than its window, a call asks first and nothing reaches the remote",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_MEMBER_REFRESH_MS: "2000" },
    targets: {
      local: scheduled,
      "self-host": na(
        "Approval of member tools is the gateway's, shared by every host; local covers it.",
      ),
      cloud: na(
        "Approval of member tools is the gateway's, shared by every host; local covers it.",
      ),
    },
  },
  localAppsHostPerCallApproval: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a remote tool with a per-call approval function is decided before its call: a write the function allows runs unasked, a read it asks about is asked, a failing function asks, a write it leaves alone is asked as today, and each check is recorded as a check on the same version as its call, and in automatic mode a tool the app asks about is still asked while a write left to the host runs",
    targets: {
      local: scheduled,
      "self-host": na("Approvals are the gateway's, shared by every host; local covers it."),
      cloud: na("Approvals are the gateway's, shared by every host; local covers it."),
    },
  },
  localAppsHostPerCallApprovalUnlisted: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "in automatic mode a remote tool the app asks about is still asked when it is called by its exact name before the member's tools are listed, through call and through execute, and nothing reaches the remote before it is approved",
    targets: {
      local: scheduled,
      "self-host": na("Approvals are the gateway's, shared by every host; local covers it."),
      cloud: na("Approvals are the gateway's, shared by every host; local covers it."),
    },
  },
  localAppsHostPerCallApprovalLate: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "in automatic mode a listed read whose approval function answers allow only after the five seconds Executor waits is offered for approval, and nothing reaches the remote",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsPerCallApprovalLate runs it on the self-host image."),
      cloud: na("Approvals are the gateway's, shared by every host; local and self-host cover it."),
    },
  },
  localAppsHostToolRevisionSent: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format tool listed with its revision of its definition is called with that revision in the call context, so a part can refuse a call to a definition that has changed since it was listed",
    targets: {
      local: scheduled,
      "self-host": na("The call context is the gateway's, shared by every host; local covers it."),
      cloud: na("The call context is the gateway's, shared by every host; local covers it."),
    },
  },
  localAppsHostMemberRelinkNotTrusted: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "after a member relinks to an account whose remote serves a write under the name a read had, a call by that name is not classified by the list stored for the old account: it is asked as a write, and nothing reaches the remote before it is approved",
    targets: {
      local: scheduled,
      "self-host": na(
        "Member lists are the control plane's, shared by every host; local covers it.",
      ),
      cloud: na("Member lists are the control plane's, shared by every host; local covers it."),
    },
  },
  localAppsHostApprovalBoundToRevision: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "an approval is bound to the revision of the tool's definition it was given for: a call accepted after the tool's definition changed and was listed again does not run the new definition, and a call whose app decided on one revision is sent with that revision when the definition changes before it is sent",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_REFRESH_EVERY_MS: "1000" },
    targets: {
      local: scheduled,
      "self-host": na("Approvals are the gateway's, shared by every host; local covers it."),
      cloud: na("Approvals are the gateway's, shared by every host; local covers it."),
    },
  },
  localAppsHostConnectReservedWarning: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a deploy of an app that declares a member account and has its own tool named connect warns that Executor lists its connect tool in place of the app's own while an account is unlinked",
    targets: {
      local: scheduled,
      "self-host": na(
        "Deploy warnings are the control plane's, shared by every host; local covers them.",
      ),
      cloud: na(
        "Deploy warnings are the control plane's, shared by every host; local covers them.",
      ),
    },
  },
  localAppsHostMemberRefreshesInOrder: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "two refreshes of one member's list that finish out of order keep the newer list: an earlier refresh finishing last does not put back an older one",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_MEMBER_REFRESH_MS: "1000",
      EXECUTOR_TEST_APPS_HOST_MEMBER_REFRESH_PAUSE: "8 seconds",
    },
    targets: {
      local: scheduled,
      "self-host": na(
        "Member lists are the control plane's, shared by every host; local covers it.",
      ),
      cloud: na("Member lists are the control plane's, shared by every host; local covers it."),
    },
  },
  localAppsHostOrdinaryListedOnce: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format app whose tools are the same for every caller is listed once at deploy, with no caller, and searching and describing it list it no more",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostCopyReasons: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "each fresh copy of a new-format app is recorded with why it started: after the earlier copy was let go while idle, and after the app host's process was killed while a copy was loaded",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "0",
    },
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("Cloud's app host process is the platform's; local can kill its own."),
    },
  },
  localAppsHostQuietHoldEnds: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format app's copy that stays quiet is let go once its idle hold has passed since its last call, though the app host looks at it again when the hold ends",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "4000",
    },
    targets: {
      local: scheduled,
      "self-host": na(
        "The local scenario covers the app host's idle hold, which self-host shares.",
      ),
      cloud: na("Cloud holds an idle copy for no time, so it has no hold to end."),
    },
  },
  localAppsHostCallCutByRestart: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format tool call running when the app host's workerd dies tells the agent the app host restarted and the call may have partly run, and its row says the same from the moment it started",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_RESTART_SWEEP_DELAY: "15 seconds" },
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("Cloud has no app host process of its own; cloudAppsCpu holds Cloud's CPU stop."),
    },
  },
  localAppsHostRefusedVersionChangesNothing: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a redeploy that is refused, for an export that is not the app's Layer or for an account declaration Executor does not accept, runs none of its migrations, and the running version keeps its data",
    targets: {
      local: scheduled,
      "self-host": na("The deploy order is the app host's, shared by every host; local covers it."),
      cloud: na("The deploy order is the app host's, shared by every host; local covers it."),
    },
  },
  localAppsHostRedirectNotFollowed: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format app's redirect goes back to its caller as it is: the host does not follow it to another app or to its own control routes",
    targets: {
      local: scheduled,
      "self-host": na(
        "The host hop is the Node host's, shared by local and self-host; local covers it.",
      ),
      cloud: na("Cloud's hop to the app host is a service binding; the Cloud scenario covers it."),
    },
  },
  localAppsAddressRouteChangedDuringDeploy: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "an anonymous request admitted on the route a redeploy makes public, while the version where it is private still runs, never runs that version's handler: the running version refuses it 401 or the new version answers it, and once the redeploy lands the route answers anonymously",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_DEPLOY_PAUSE_MS: "6000" },
    targets: {
      local: scheduled,
      "self-host": na(
        "The address router and the host's build check are shared with self-host; local covers it.",
      ),
      cloud: na("Cloud has its own twin."),
    },
  },
  localAppsHostWrongBuildMigratesNothing: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a redeploy whose copy reports another build is refused before that copy migrates or wakes: its new migration never runs, no lifecycle row is added, and the version before keeps serving",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_WRONG_APP_BUILD: "2" },
    targets: {
      local: scheduled,
      "self-host": na("The build check is the same app host code on every host; local covers it."),
      cloud: na("The build check is the same app host code on every host; local covers it."),
    },
  },
  localAppsHostDeployRefusesWrongBuild: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a redeploy whose new copy reports a build other than the one Executor loaded is refused, naming both builds, and the version before keeps serving",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_WRONG_APP_BUILD: "2" },
    targets: {
      local: scheduled,
      "self-host": na(
        "The build check is the app host's own, shared by every host; local covers it.",
      ),
      cloud: na("The build check is the app host's own, shared by every host; local covers it."),
    },
  },
  localAppsHostQueuedDeploysOneAtATime: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "two redeploys queued behind a third run one after the other, each migrating only once the one before it has finished, and the version Executor lists as active is the one the app host serves",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_DEPLOY_PAUSE_MS: "6000" },
    targets: {
      local: scheduled,
      "self-host": na("The deploy order is the app host's, shared by every host; local covers it."),
      cloud: na("The deploy order is the app host's, shared by every host; local covers it."),
    },
  },
  localAppsHostListingFailsAfterMigration: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a redeploy whose migrations ran but whose tools cannot be listed stays live: the deploy is not refused, the earlier version is not put back over the migrated data, and search says why the tools are not listed",
    targets: {
      local: scheduled,
      "self-host": na("The deploy order is the app host's, shared by every host; local covers it."),
      cloud: na("The deploy order is the app host's, shared by every host; local covers it."),
    },
  },
  localAppsHostFailedMigrationAppliesNothing: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a redeploy whose last pending migration fails is refused with that migration's error, none of its earlier migrations stay applied, and the running version keeps its data",
    targets: {
      local: scheduled,
      "self-host": na("Migrations run in the app's own database on every host; local covers it."),
      cloud: na("Migrations run in the app's own database on every host; local covers it."),
    },
  },
  localAppsHostPublicViaOnlyFromAddress: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a request comes into a new-format app as public only when it arrived anonymously at the app's address: the host's own listing and an agent's call never do",
    targets: {
      local: scheduled,
      "self-host": na(
        "The call context is the Node host's, shared by local and self-host; local covers it.",
      ),
      cloud: na("The call context is set by the same host client on every host; local covers it."),
    },
  },
  localAppsHostApprovalBoundToVersion: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "an approval asked for one version of a new-format app's tool never runs another: approved after a redeploy, it is refused saying the app changed",
    targets: {
      local: scheduled,
      "self-host": na(
        "Approvals and dispatch are the gateway's, shared by every host; local covers it.",
      ),
      cloud: na("Approvals and dispatch are the gateway's, shared by every host; local covers it."),
    },
  },
  localAppsHostCallBoundToVersion: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a call admitted as one version's read-only tool never runs a redeploy's write: it is refused, unrun, saying the app changed version",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_DEPLOY_PAUSE_MS: "6000" },
    targets: {
      local: scheduled,
      "self-host": na(
        "Approvals and dispatch are the gateway's, shared by every host; local covers it.",
      ),
      cloud: na("Approvals and dispatch are the gateway's, shared by every host; local covers it."),
    },
  },
  localAppsHostAppCannotImpersonateHost: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format app cannot answer as the host: a response carrying the host's platform-stop, host-failure or body-framing headers reaches its caller as the app's own answer, without them",
    targets: {
      local: scheduled,
      "self-host": na(
        "The response boundary is the app host's, shared by every host; local covers it.",
      ),
      cloud: na("The response boundary is the app host's, shared by every host; local covers it."),
    },
  },
  localAppsHostWakeFailureIsNotSuccess: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format deploy whose first start fails after a clean description is live with that failure recorded, and search says the app could not start rather than that it did",
    targets: {
      local: scheduled,
      "self-host": na(
        "The deploy's start is the app host's, shared by every host; local covers it.",
      ),
      cloud: na("The deploy's start is the app host's, shared by every host; local covers it."),
    },
  },
  localAppsHostDeadlineCancelsHandler: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "when a new-format app's first-response limit answers its caller, the handler it answered for is cancelled and writes nothing afterwards",
    targets: {
      local: scheduled,
      "self-host": na("The deadline is the app host's, shared by every host; local covers it."),
      cloud: na("The deadline is the app host's, shared by every host; local covers it."),
    },
  },
  localAppsHostRemovalKeepsAppWhenFilesStay: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "removing a new-format app whose files cannot be deleted yet is done at once: the app is gone, and its files go once they can, by the removal's own retry, though the app host restarted in between (decided on 2026-11-29: a removal recorded in the app's own object is no longer refused, and is finished by its retries)",
    targets: {
      local: scheduled,
      "self-host": na(
        "The file store and the removal are the Node host's, shared by local and self-host; local covers it.",
      ),
      cloud: na(
        "Cloud's twin runs alone on a stage deployed with EXECUTOR_APPS_PURGE_REFUSED_FOR_TEST=true, whose R2 purge stops after its first delete batch.",
      ),
    },
  },
  localAppsHostRemovalInFlightCall: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "removing a new-format app while a call to it is still streaming is done: the call ends, and the app is gone",
    targets: {
      local: scheduled,
      "self-host": na(
        "The removal is the Node host's, shared by local and self-host; local covers it.",
      ),
      cloud: na("Cloud's app host removes the same way; local covers it."),
    },
  },
  localAppsHostRemovalRefusedKeepsServing: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format app whose removal could not be recorded is refused and kept whole: its database still holds what it wrote, its files stay, and its copy is let go while idle as any other's (decided on 2026-11-29: a removal is refused only before it is recorded, and nothing of the app is touched before that)",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "0",
      EXECUTOR_TEST_APPS_HOST_REMOVAL_MARK_FAILING: "1",
    },
    targets: {
      local: scheduled,
      "self-host": na(
        "The removal is the Node host's, shared by local and self-host; local covers it.",
      ),
      cloud: na("Cloud's app host removes the same way; local covers the refusal."),
    },
  },
  selfHostAppsHostDeployDiesAfterMigrate: {
    fixtures: "actors",
    file: "self-host-apps-deploy-dies-after-migrate.spec.ts",
    newFormat: true,
    title:
      "on self-host, a new-format redeploy whose app host dies after the new version's migrate and before it is made active is refused saying which migrations changed the database, the old version still answers over them with health and the records warning of them, and a redeploy succeeds and clears the warning",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_DEPLOY_PAUSE_MS: "20000" },
    targets: {
      "self-host": fromSourceOnly(
        "Killing the app host's workerd needs the from-source server's own process group.",
      ),
      local: na("Local's run of it is localAppsHostDeployDiesAfterMigrate."),
      cloud: na(
        "Killing a process is not something a Cloud stage allows; local and self-host cover it.",
      ),
    },
  },
  localAppsHostRedeployKeepsLivePage: {
    file: "local-apps-host-page-race.spec.ts",
    newFormat: true,
    title:
      "two redeploys of one new-format app, each held after its page is published and before it is made active, leave the version that ends up live serving its own page and its own asset. Not covered: a deploy whose activation write keeps failing for longer than the seven minutes its page is kept, while another deploy of the app records and retires normally; nothing shows that happening, so the background retry has no limit and does not publish the page again.",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_DEPLOY_PAUSE_MS: "20000" },
    targets: {
      local: scheduled,
      "self-host": na(
        "The page store's retirement is the app host's shared control plane; local proves it.",
      ),
      cloud: na("Not yet run on Cloud: no scenario holds two redeploys of one app there."),
    },
  },
  localAppsHostDeployDiesAfterMigrate: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format redeploy whose app host dies after the new version's migrate and before it is made active is refused saying which migrations changed the database, the old version still answers over them with health and the records warning of them, and a redeploy succeeds and clears the warning",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_DEPLOY_PAUSE_MS: "20000" },
    targets: {
      local: scheduled,
      "self-host": na(
        "Not yet run on self-host: killing the app host's workerd is local's own process, and no self-host scenario does it.",
      ),
      cloud: na("Not yet run on Cloud: no scenario kills the app host after migrate there."),
    },
  },
  localAppsHostRedeployWhileTicking: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "sixty redeploys of a new-format app whose workflow wakes it every second all succeed, and after each the version the deploy answered for is the one that answers",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_DEPLOYS_PER_HOUR: "1000" },
    targets: {
      local: scheduled,
      "self-host": na(
        "The drain and the deploy's answer are the same app host code that local runs; self-host has no arm of its own.",
      ),
      cloud: na(
        "Not yet run on Cloud: no Cloud arm exists yet, and sixty redeploys in a minute pass the deploy limit of sixty an hour unless a test stage raises it.",
      ),
    },
  },
  localAppsHostDeployAnswerLost: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format redeploy the app host finished but whose answer was lost says it succeeded, and its version is the one that answers",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_DEPLOY_ANSWER_LOST: "2" },
    targets: {
      local: scheduled,
      "self-host": na(
        "The deploy's answer is chosen by the same control plane code that local runs; self-host has no arm of its own.",
      ),
      cloud: na(
        "Not yet run on Cloud: no Cloud arm exists, and losing the app host's answer needs the app host's DEPLOY_ANSWER_LOST_FOR_TEST, which no Cloud setting binds.",
      ),
    },
  },
  localAppsHostDeployRejectedRetried: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format redeploy whose request the app host rejects before it starts, with the old build still answering, is tried once more and succeeds, and its version is the one that answers",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_DEPLOY_REJECTED: "2" },
    targets: {
      local: scheduled,
      "self-host": na(
        "The retry is the same control plane code that local runs; self-host has no arm of its own.",
      ),
      cloud: na(
        "Not yet run on Cloud: no Cloud arm exists, and rejecting the request needs the app host's DEPLOY_REJECTED_FOR_TEST, which no Cloud setting binds.",
      ),
    },
  },
  localAppsHostListingAbortedBeforeBegin: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "a new-format deploy whose tool listing meets the app host's reset before it begins lists the tools again and succeeds, and the app's tools answer",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_ABORT_CALL: "listing-before-begin" },
    targets: {
      local: scheduled,
      "self-host": na(
        "The listing's resend is the same control plane code that local runs; no arm of its own on self-host, and not yet run on Cloud.",
      ),
      cloud: na(
        "Not yet run on Cloud as a scenario: met once on a deployed run as a storage reset, answered by the same resend.",
      ),
    },
  },
  localAppsHostActivateRefused: {
    file: "local-apps-host-3.spec.ts",
    newFormat: true,
    title:
      "activating a version a new-format app never had answers that Executor could not find that version, not that the app has no active version, and changes nothing about the app",
    targets: {
      local: scheduled,
      "self-host": na("The refusal is the same withAppsHost code on every host."),
      cloud: na("The refusal is the same withAppsHost code on every host."),
    },
  },
  localAppsHostAmongVersioned: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "on local, a request to a today's app's own address never asks the app host; while every app has a version in today's format a search and a call ask it nothing, and once a new-format app with none is deployed, a search or a call into an app in today's format asks it in at most one statement",
    targets: {
      local: fromSourceOnly(
        "A packaged local build runs no telemetry collector, and this scenario counts the app host's statements from the request's spans.",
      ),
      "self-host": na("selfHostAppsHostAmongVersioned holds the same on self-host."),
      cloud: na("The statements are read from the collector of a local or self-host server."),
    },
  },
  localAppsHostAlarmWaitsForOpenCall: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "an app host alarm that fires while a new-format call is open goes into the app only when a wake or account events are due, and records when it does: with nothing due it waits for the call",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_ALARM_DURING_CALLS_MS: "1000" },
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na(
        "Not yet run on Cloud as a scenario: the guard is the same AppHost code, and Cloud's reset was measured once on a stage.",
      ),
    },
  },
  localAppsHostApprovedResend: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "a read-only call the app asks about, approved, whose answer was lost is sent again under the same approval without asking again; if the app changes version before the resend, the resend is refused as a change of version and does not run under the old approval",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_ANSWERS_LOST: "1",
      EXECUTOR_TEST_APPS_HOST_RESEND_PAUSE_MS: "20000",
    },
    targets: {
      local: scheduled,
      "self-host": na(
        "The resend and the version check are the same gateway and app host code that local runs; self-host has no arm of its own.",
      ),
      cloud: na(
        "Cloud's read-only resend runs alone on a stage with EXECUTOR_APPS_ANSWERS_LOST_FOR_TEST=1, and no Cloud setting holds the resend so the app can change version first.",
      ),
    },
  },
  localAppsHostAnswerLost: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "a new-format call the app answered but whose answer was lost on its way is sent again once when its tool is read-only, and otherwise told it ran and was not delivered, with its record saying the answer was not delivered",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_ANSWERS_LOST: "1" },
    targets: {
      local: scheduled,
      "self-host": na(
        "The resend is the same gateway and app host code; self-host's own run is not written yet.",
      ),
      cloud: na(
        "Cloud's read-only resend runs alone on a stage deployed with EXECUTOR_APPS_ANSWERS_LOST_FOR_TEST=1, which loses the first answer of every new-format app's tool calls.",
      ),
    },
  },
  cloudAppsRemovalPurgeRefusedPartway: {
    fixtures: "actors",
    appOrigin: true,
    file: "cloud-apps-removal-purge.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, removing a new-format app whose file purge is refused partway, after its first delete batch, is done at once: the app is gone and not served, its retry empties its files, and no attempt runs after that",
    targets: {
      cloud:
        process.env.EXECUTOR_APPS_PURGE_REFUSED_FOR_TEST === "true"
          ? appsPlatformCloud
          : na(
              "Only a stage deployed with EXECUTOR_APPS_PURGE_REFUSED_FOR_TEST=true refuses the second delete batch of an app's first file purge, so this runs alone on that stage.",
            ),
      local: na(
        "localAppsHostRemovalKeepsAppWhenFilesStay covers local, with a file that cannot be deleted yet.",
      ),
      "self-host": na(
        "The file store and the removal are the Node host's, shared by local and self-host; local covers it.",
      ),
    },
  },

  cloudAppsReadOnlyResend: {
    fixtures: "actors",
    file: "cloud-apps-read-only-resend.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, a read-only call whose app answered but whose answer was lost is sent again once and answered: its first row says the answer was not delivered, the resend is a row of its own, and the next call is sent once",
    targets: {
      cloud:
        process.env.EXECUTOR_APPS_ANSWERS_LOST_FOR_TEST === "1"
          ? appsPlatformCloud
          : na(
              "Only a stage deployed with EXECUTOR_APPS_ANSWERS_LOST_FOR_TEST=1 loses the first answer of every new-format app's tool calls, so this runs alone on that stage.",
            ),
      local: na("Local has its own scenario: localAppsHostAnswerLost."),
      "self-host": na(
        "The resend is the same gateway and app host code; local's answer-lost scenario covers it off Cloud.",
      ),
    },
  },

  localAppsHostTodayReadFails: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "when local's read of today's app fails at an app's address, a new-format app answers 503 unavailable and a today's app's caller sees today's answer byte for byte; when the app host's read fails, every today's app, deployed or not, gets today's answer byte for byte",
    targets: {
      local: scheduled,
      "self-host": na(
        "Self-host reads today's app in its own request read; this choice is local's versionedInToday.",
      ),
      cloud: na(
        "Cloud chooses through its own apps control; this choice is local's versionedInToday.",
      ),
    },
  },
  localAppsHostAnswerEmptied: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "a new-format call answered 200 whose response ends without a complete MCP message is an answer that did not arrive: sent again once when its tool is read-only, otherwise told it ran and was not delivered, with its record saying so",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_ANSWERS_EMPTIED: "1" },
    targets: {
      local: scheduled,
      "self-host": na(
        "The resend is the same gateway and app host code that local runs; no arm of its own on self-host, and not yet run on Cloud.",
      ),
      cloud: na(
        "Cloud's read-only resend runs alone on a stage deployed with EXECUTOR_APPS_ANSWERS_LOST_FOR_TEST=1, which loses the first answer of every new-format app's tool calls.",
      ),
    },
  },
  localAppsHostRowsClosedFromAnswer: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "a new-format call whose row the app host left running is closed from the answer the caller got: ok for an answer, tool_error for a tool's own failure, never left running",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_CLOSES_LOST: "2" },
    targets: {
      local: scheduled,
      "self-host": na(
        "The close is the same gateway and app host code that local runs; no arm of its own on self-host, and not yet run on Cloud.",
      ),
      cloud: na(
        "Cloud's read-only resend runs alone on a stage deployed with EXECUTOR_APPS_ANSWERS_LOST_FOR_TEST=1, which loses the first answer of every new-format app's tool calls.",
      ),
    },
  },
  localAppsHostCallAbortedBeforeBegin: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "a new-format call whose app host is aborted before the call's row is durably begun is sent once more under the same key, a tool that is not read-only included, and its effect is seen exactly once",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_ABORT_CALL: "before-begin" },
    targets: {
      local: scheduled,
      "self-host": na(
        "The fence is the same app host code that local and Cloud run; self-host has no arm of its own.",
      ),
      cloud: na("Cloud has its own scenario: cloudAppsCallAbortedBeforeBegin."),
    },
  },
  localAppsPlatformOffAfterOn: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "an app deployed in the new format while EXECUTOR_APPS_PLATFORM was on, with it then off, stays listed with no active version and answers its own read, lists and calls no tool, runs nothing, refuses a redeploy with the operator's sentence, and with it on again answers with the rows it had",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsPlatformOffAfterOn is the self-host twin."),
      cloud: na("Cloud's setting is chosen when the stage is built, not at a start."),
    },
  },
  localAppsPlatformOff: {
    file: "local-apps-host-4.spec.ts",
    title:
      "with new-format apps off (EXECUTOR_APPS_PLATFORM unset), local creates nothing of the app host and starts no workerd for it, mounts no new-format MCP address, and a today's app deploys as on the base",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    targets: {
      local: scheduled,
      "self-host": na("The self-host off pins hold self-host from source and the released image."),
      cloud: na("Cloud's own setting, EXECUTOR_APPS_PLATFORM, has its own pins."),
    },
  },
  localAppsOffSourceRule: {
    file: "local-apps-host-4.spec.ts",
    title:
      "with new-format apps off, creating or saving a source holds it to the base's rule: a binary file under ui/dist/ is refused as an invalid source and nothing is saved, even when its package.json names apps 2, while that source's text files save as on the base",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "false" },
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsOffSourceRule is the self-host twin."),
      cloud: na("Cloud has its own scenario: cloudAppsOffSourceRule."),
    },
  },
  localAppsHostCallAbortedAfterBegin: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "a new-format call whose app host is aborted after its row was durably begun keeps that row, is not sent again when its tool is not read-only, and is sent once more when it is",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_ABORT_CALL: "after-begin" },
    targets: {
      local: scheduled,
      "self-host": na(
        "The fence is the same app host code that local and Cloud run; self-host has no arm of its own.",
      ),
      cloud: na("Cloud has its own scenario: cloudAppsCallAbortedAfterBegin."),
    },
  },
  cloudAppsCallAbortedBeforeBegin: {
    fixtures: "actors",
    file: "cloud-apps-call-abort.spec.ts",
    newFormat: true,
    title:
      "on Cloud, a new-format call whose app host is aborted before the call's row is durably begun is sent once more under the same key, a tool that is not read-only included, and its effect is seen exactly once",
    targets: {
      cloud:
        process.env.EXECUTOR_APPS_ABORT_CALL_FOR_TEST === "before-begin"
          ? appsPlatformCloud
          : na(
              "Only a stage deployed with EXECUTOR_APPS_ABORT_CALL_FOR_TEST=before-begin aborts the call, and it aborts every call there, so this runs alone on that stage.",
            ),
      local: na("Local has its own scenario: localAppsHostCallAbortedBeforeBegin."),
      "self-host": na(
        "The fence is the same app host code that local and Cloud run; self-host has no arm of its own.",
      ),
    },
  },
  cloudAppsCallAbortedAfterBegin: {
    fixtures: "actors",
    file: "cloud-apps-call-abort.spec.ts",
    newFormat: true,
    title:
      "on Cloud, a new-format call whose app host is aborted after its row was durably begun keeps that row, is not sent again when its tool is not read-only, and is sent once more when it is",
    targets: {
      cloud:
        process.env.EXECUTOR_APPS_ABORT_CALL_FOR_TEST === "after-begin"
          ? appsPlatformCloud
          : na(
              "Only a stage deployed with EXECUTOR_APPS_ABORT_CALL_FOR_TEST=after-begin aborts the call, and it aborts every call there, so this runs alone on that stage.",
            ),
      local: na("Local has its own scenario: localAppsHostCallAbortedAfterBegin."),
      "self-host": na(
        "The fence is the same app host code that local and Cloud run; self-host has no arm of its own.",
      ),
    },
  },
  localAppsHostBuildsItsOwnVendorSet: {
    file: "local-apps-host-own-vendor-set.spec.ts",
    newFormat: true,
    title:
      "the one scenario handed no prepared vendor set: its first new-format deploy finds none stored, builds the vendor set itself and stores it, and its second deploy finds it stored, each deploy given as long as a slow machine's first build",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_SHIPPED_VENDOR: "/nonexistent/executor-e2e-no-prepared-vendor-set",
    },
    targets: {
      local: fromSourceOnly(
        "A packaged local ships its own vendor set, which this scenario does not hand over.",
      ),
      "self-host": na(
        "Self-host builds with the same app host code; one building scenario is enough.",
      ),
      cloud: na("Cloud builds its vendor set at deploy time, not in a local app host."),
    },
  },
  localAppsFormatHeldAcrossTheSetting: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "a new-format app into which today's format is deployed while EXECUTOR_APPS_PLATFORM is off is today's format everywhere once it is on again: list and get name the same version, MCP calls today's tool and no longer the new-format one, and the app's address no longer serves the new-format version",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsFormatHeldAcrossTheSetting is the self-host twin."),
      cloud: na("Cloud's setting is chosen when the stage is built, not at a start."),
    },
  },
  localAppsHostSourceLimits: {
    file: "local-apps-host-source-limits.spec.ts",
    newFormat: true,
    title:
      "a new-format deploy of more code files than the shared source limit allows is refused as over the limit before any app is created",
    targets: {
      local: scheduled,
      "self-host": na("The limit is checked in the shared deploy path; local proves it."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  localAppsHostLockfilesRead: {
    file: "local-apps-host-lockfiles.spec.ts",
    newFormat: true,
    title:
      "a new-format deploy reads every lockfile it carries: a stale lock does not hide another lock's Effect pin, pnpm's root importer decides Effect's version, a lock that cannot be read is refused, and an apps version other than the host's is refused",
    targets: {
      local: scheduled,
      "self-host": na("The build is the app host's shared code; local proves it."),
      cloud: na("Cloud builds with the same code; Cloud's stage runs cover it."),
    },
  },
  localAppsHostInstallBounds: {
    file: "local-apps-host-install-bounds.spec.ts",
    newFormat: true,
    title:
      "a new-format build's install is bounded: a dependency whose tarball holds too many entries or unpacks too large is refused, a registry that redirects a metadata read to another origin reaches nothing there, and a dependency name with path segments is refused",
    targets: {
      local: scheduled,
      "self-host": na("The installer is the app host's shared code; local proves it."),
      cloud: na("Cloud builds with the same installer; Cloud's stage runs cover it."),
    },
  },
  localAppsDeleteWhileOffRefused: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "with EXECUTOR_APPS_PLATFORM off, deleting an app the app host still holds is refused with 409 NewFormatAppsOff and the app stays, a today's app is deleted as before, and with the setting on again the held app is deleted",
    targets: {
      local: scheduled,
      "self-host": na("The refusal is the shared off wrapper's; local proves it."),
      cloud: na("Cloud's setting is chosen when the stage is built, not at a start."),
    },
  },
  localAppsHostDeployLimit: {
    file: "local-apps-host-deploy-limit.spec.ts",
    newFormat: true,
    title:
      "an organisation's new-format deploys are admitted against its hourly limit before anything is built: a failed build counts, the next deploy over the limit is refused with 429 DeployLimitReached and when to try again, and a today's-format deploy is not counted",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_DEPLOYS_PER_HOUR: "2" },
    targets: {
      local: scheduled,
      "self-host": na("The admission is the app host's shared code; local proves it."),
      cloud: na("Cloud proves its limit of 60 in cloudAppsHostDeployLimit."),
    },
  },
  localAppsHostDeployLimitRace: {
    file: "local-apps-host-deploy-limit.spec.ts",
    newFormat: true,
    title:
      "two new-format deploys sent at once at the edge of an hourly limit of one: exactly one is admitted and the other answers 429, the stored count taken under its lock on local's database",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_DEPLOYS_PER_HOUR: "1" },
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsDeployLimitRace is the self-host twin."),
      cloud: na(
        "Not yet run on Cloud: cloudAppsHostDeployLimit does not yet race two deploys there.",
      ),
    },
  },
  localAppsHostDeployLimitAfterRestart: {
    file: "local-apps-host-deploy-limit.spec.ts",
    newFormat: true,
    title:
      "a new-format deploy counted against an hourly limit of one is still counted after the server restarts, so the next deploy answers 429",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_DEPLOYS_PER_HOUR: "1" },
    targets: {
      local: fromSourceOnly(
        "It stops and starts the server, which a packaged local's runner does not offer.",
      ),
      "self-host": na(
        "The stored count is the app host's shared code; local's restart proves it outlives the process.",
      ),
      cloud: na("Cloud's Workers keep no process to restart; every request already starts fresh."),
    },
  },
  selfHostAppsDeployLimitRace: {
    fixtures: "actors",
    file: "self-host-apps-deploy-limit.spec.ts",
    newFormat: true,
    title:
      "on self-host, two new-format deploys sent at once at the edge of an hourly limit of one: exactly one is admitted and the other answers 429",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_DEPLOYS_PER_HOUR: "1" },
    targets: {
      "self-host": fromSourceOnly(
        "The released image does not read the e2e setting that lowers the limit.",
      ),
      local: na("localAppsHostDeployLimitRace is the local twin."),
      cloud: na(
        "Not yet run on Cloud: cloudAppsHostDeployLimit does not yet race two deploys there.",
      ),
    },
  },
  localAppsHostCopy: {
    file: "local-apps-host-lifecycle.spec.ts",
    newFormat: true,
    title:
      "copying a new-format app deploys the copy through the app host with fresh history and its parent named, an empty database, no setting values and its retained public files, and leaves the parent's rows as they were",
    targets: {
      local: scheduled,
      "self-host": na("The copy is the app host's shared wrapper; local proves it."),
      cloud: na("Cloud's copy runs the same wrapper; Cloud's stage runs cover it."),
    },
  },
  localAppsHostSettingCheckDuringDeploy: {
    file: "local-apps-host-deploy-hold.spec.ts",
    newFormat: true,
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_DEPLOY_PAUSE_MS: "8000" },
    title:
      "on local, checking an app's setting while a deploy of a new version has migrated it but not yet made it active leaves the deploy to finish, and the new version starts",
    targets: {
      local: scheduled,
      "self-host": na("Local and self-host share the app host; local proves it."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  localAppsHostSettingSavedDuringDeploy: {
    file: "local-apps-host-deploy-hold.spec.ts",
    newFormat: true,
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_DEPLOY_PAUSE_MS: "8000" },
    title:
      "on local, saving an app's setting while a deploy of a new version has migrated it but not yet made it active leaves the deploy to finish, and the new version starts and reads the saved value",
    targets: {
      local: scheduled,
      "self-host": na("Local and self-host share the app host; local proves it."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  localAppsHostHealthDuringDeploy: {
    file: "local-apps-host-deploy-hold.spec.ts",
    newFormat: true,
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_DEPLOY_PAUSE_MS: "8000",
      EXECUTOR_TEST_APPS_HOST_DATABASE_BYTES: "1",
    },
    title:
      "on local, reading a full app's records while a deploy of a new version has migrated it but not yet made it active leaves the deploy to finish, and the new version starts",
    targets: {
      local: scheduled,
      "self-host": na("Local and self-host share the app host; local proves it."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  localAppsHostCheckAcrossTwoDeploys: {
    file: "local-apps-host-deploy-hold.spec.ts",
    newFormat: true,
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_DEPLOY_PAUSE_MS: "8000" },
    title:
      "on local, a settings check that waited behind one deploy while a second deploy queued behind it lets both deploys finish, and each new version starts",
    targets: {
      local: scheduled,
      "self-host": na("Local and self-host share the app host; local proves it."),
      cloud: na("Cloud's app host has its own deploy scenarios."),
    },
  },
  localAppsHostAlarmAcrossDeploy: {
    file: "local-apps-host-deploy-hold.spec.ts",
    newFormat: true,
    title:
      "an app host alarm that was waiting on the app when a deploy made a new version active writes none of the earlier version's status or next wake over the new version's",
    targets: {
      local: na(
        "By reading, not by a run: an alarm that awaited the status check or the event sink while a deploy took the hold and set its new version applies nothing of the earlier version and asks again, which no run can place without a test-only hook in the app host.",
      ),
      "self-host": na(
        "By reading, not by a run: an alarm that awaited the status check or the event sink while a deploy took the hold and set its new version applies nothing of the earlier version and asks again, which no run can place without a test-only hook in the app host.",
      ),
      cloud: na(
        "By reading, not by a run: an alarm that awaited the status check or the event sink while a deploy took the hold and set its new version applies nothing of the earlier version and asks again, which no run can place without a test-only hook in the app host.",
      ),
    },
  },
  localAppsHostActivateEarlier: {
    file: "local-apps-host-lifecycle.spec.ts",
    newFormat: true,
    title:
      "activating an earlier new-format version deploys its kept source again: its tools answer with the rows the app had, the later version's tool is gone, the answer warns that the later migration stays, and activating the later version again answers with every migration and no warning",
    targets: {
      local: scheduled,
      "self-host": na("Activation is the app host's shared wrapper; local proves it."),
      cloud: na("Cloud's activation runs the same wrapper; Cloud's stage runs cover it."),
    },
  },
  localAppsHostApprovalModes: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "a new-format tool that needs approval is asked for it exactly as a today's-format tool is, on an API key at the plain MCP address, in model mode and in native elicitation",
    targets: {
      local: scheduled,
      "self-host": na("Not yet run on self-host."),
      cloud: na("The Cloud column comes from a stage run."),
    },
  },
  localAppsHostNamedLoaderCalls: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "with app Workers loaded by name, as Cloud loads them, every call into a freshly deployed new-format app is answered, the second as well as the first",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_NAMED_LOADER: "true" },
    targets: {
      local: scheduled,
      "self-host": na("Self-host loads app Workers without a name."),
      cloud: na(
        "Not yet run on Cloud as this scenario: the Cloud call-time scenario makes the first and later calls after a redeploy, but no scenario names the loader's calls.",
      ),
    },
  },
  localAppsHostDatabaseFullOwnData: {
    file: "local-apps-host-database-own-data.spec.ts",
    newFormat: true,
    title:
      "a new-format app over its database limit with its own data stays stopped after the platform's cleanup, refuses running its code from run control while its owner can still read the database, is rechecked only on a deploy or when a manager opens its records, keeps one refusal row an hour, and its callers and owner are told the true reason until a deploy's migration deletes the rows",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_DATABASE_BYTES: "200000",
    },
    targets: {
      local: scheduled,
      "self-host": na("The app host's full-database handling is the same code on self-host."),
      cloud: na("The app host's full-database handling is the same code on Cloud."),
    },
  },
  localAppsBuiltInPageOverMcp: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "an app with a page and no build configuration of its own, deployed purely through Executor's MCP tools with nothing built beforehand, is built by Executor itself: React from the set Executor ships, a Tailwind stylesheet, apps/theme.css and a file from ui/public/ are served at the app's address, a browser draws the page, and a redeploy with another class serves its stylesheet under a new name",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsBuiltInPageOverMcp covers self-host."),
      cloud: na("cloudAppsBuiltInPageOverMcp covers Cloud."),
    },
  },
  localAppsHostDatabaseFull: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "a new-format app whose database grows past the host's limit is stopped, says why on its address, and leaves a database-full row",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_DATABASE_BYTES: "200000" },
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostQuestionsRestart: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "a new-format tool's question asked through call survives an Executor restart, only its caller can answer it once, and a paused execute says its program was lost",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsAccountHookRetry: {
    file: "local-apps-account-hooks.spec.ts",
    newFormat: true,
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_HOOK_RETRY_MS: "2000" },
    title:
      "when Executor has given up on a new-format app's link hook, the Accounts panel says it stopped trying and offers to run it again, and running it again once the app allows it leaves the panel clean",
    targets: {
      local: scheduled,
      "self-host": na(
        "The panel and its retry route are shared with the self-host dashboard; local covers them.",
      ),
      cloud: na("Accounts are not on Cloud yet."),
    },
  },
  localAppsAccountUnlinkHookAfterLostRings: {
    file: "local-apps-account-hooks.spec.ts",
    serverEnvironment: {
      EXECUTOR_APPS_PLATFORM: "true",
      EXECUTOR_TEST_APPS_HOST_DROP_UNLINK_RINGS: "4",
      EXECUTOR_TEST_APPS_HOST_OVERDUE_MS: "20000",
    },
    title:
      "a new-format app's unlink hook, for links ended as a departure ends them, whose ring and the next three sweeps' rings never reached the app host still runs once, past a minute, with the credential working, and the link ends after it",
    targets: {
      local: scheduled,
      "self-host": na("The self-host scenario is selfHostAppsAccountUnlinkHookAfterLostRings."),
      cloud: na("Cloud has no test switch that loses a ring."),
    },
  },
  localAppsCredentialMethod: {
    file: "local-apps-credential-method.spec.ts",
    newFormat: true,
    title:
      "on local, a new-format app's provider with two sign-in methods hands each account the method it was linked by and the name it was given: oauth for one linked by signing in, key for one linked by a pasted key, and reading both from the caller's credential asks the host once",
    targets: {
      local: scheduled,
      "self-host": na("The self-host scenario is selfHostAppsCredentialMethod."),
      cloud: na("The Cloud scenario is cloudAppsCredentialMethod."),
    },
  },
  localAppsAccountHookRingLost: {
    file: "local-apps-account-hooks.spec.ts",
    newFormat: true,
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_DROP_RINGS: "3",
      EXECUTOR_TEST_APPS_HOST_OVERDUE_MS: "6000",
    },
    title:
      "a new-format app's link hook whose ring and the overdue sweep's next rings never reached the app host is listed as not run yet, then delivered by a later sweep, and the panel is left clean",
    targets: {
      local: scheduled,
      "self-host": na(
        "The sweep and the panel are shared with self-host's per-process host; local covers them.",
      ),
      cloud: na(
        "Cloud's sweep runs on the minute cron once the landing candidate's main-apps edit wires it, and a stage has no way yet to drop a ring.",
      ),
    },
  },
  localAppsAccountHookFailures: {
    file: "local-apps-account-hooks.spec.ts",
    newFormat: true,
    title:
      "when a new-format app's link hook fails, the app's Accounts panel says which hook, for which account, the error's tag and the failed call's id (never the app's own error text) and when it will be tried again, while the link shows as linked; once the retried hook succeeds the panel is clean",
    targets: {
      local: scheduled,
      "self-host": na(
        "The panel and its answer are shared with the self-host dashboard; local covers them.",
      ),
      cloud: na("Accounts are not on Cloud yet."),
    },
  },
  localAppsDashboard: {
    file: "local-apps-dashboard.spec.ts",
    newFormat: true,
    title:
      "the dashboard shows a new-format app as deployed with its page, an app waiting for setup says so, and copying is refused with a reason",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostEgressOpen: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "on local, where apps may reach the person's own machine, a new-format app reaches loopback and private addresses but none of the host's own listening ports answers it without their secret",
    targets: {
      local: scheduled,
      "self-host": na("Self-host never opens app egress to private addresses."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsHostEgressClosed: {
    file: "local-apps-host-4.spec.ts",
    newFormat: true,
    title:
      "with private app egress off, a new-format app is refused loopback, link-local, private and internal addresses, redirects to them, and the host's own ports",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_PRIVATE_FETCH: "false" },
    targets: {
      local: scheduled,
      "self-host": na(
        "selfHostAppsHostEgress runs the same expectEgressClosed checks on self-host.",
      ),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsManyMailboxes: {
    file: "local-apps-many-mailboxes.spec.ts",
    newFormat: true,
    title:
      "the many-mailboxes test app, beside the Gmail ladder and not counted under it: a member links two Gmail accounts at the emulator into one Provider.many slot, the second adding beside the first; a tool lists both with their ids, a tool reads each one's own mailbox by its id and refuses an id not theirs, Gmail's push for each mailbox reaches that mailbox's account, and unlinking one by id leaves the other, on local",
    targets: {
      local: scheduled,
      "self-host": na("Self-host has its own scenario: selfHostAppsManyMailboxes."),
      cloud: na("Cloud has its own scenario: cloudAppsManyMailboxes."),
    },
  },
  selfHostAppsManyMailboxes: {
    fixtures: "actors",
    file: "self-host-apps-many-mailboxes.spec.ts",
    newFormat: true,
    title:
      "the many-mailboxes test app, beside the Gmail ladder and not counted under it: a member links two Gmail accounts at the emulator into one Provider.many slot, the second adding beside the first; a tool lists both with their ids, a tool reads each one's own mailbox by its id and refuses an id not theirs, Gmail's push for each mailbox reaches that mailbox's account, and unlinking one by id leaves the other, on self-host with a member of an organization",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has its own scenario: localAppsManyMailboxes."),
      cloud: na("Cloud has its own scenario: cloudAppsManyMailboxes."),
    },
  },
  cloudAppsManyMailboxes: {
    fixtures: "actors",
    appOrigin: true,
    file: "cloud-apps-many-mailboxes.spec.ts",
    newFormat: true,
    title:
      "the many-mailboxes test app, beside the Gmail ladder and not counted under it: a member links two Gmail accounts at the emulator into one Provider.many slot, the second adding beside the first; a tool lists both with their ids, a tool reads each one's own mailbox by its id and refuses an id not theirs, Gmail's push for each mailbox reaches that mailbox's account, and unlinking one by id leaves the other, on Executor Cloud with a member of an organization",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local Executor has its own scenario: localAppsManyMailboxes."),
      "self-host": na("Self-host has its own scenario: selfHostAppsManyMailboxes."),
    },
  },
  selfHostAppsGmailConnect: {
    fixtures: "actors",
    file: "self-host-apps-gmail.spec.ts",
    newFormat: true,
    title:
      "an agent deploys the Gmail test app through MCP alone, the member links their own Gmail, and the agent searches, reads, labels and sends their mail, on self-host with a member of an organization",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has its own scenario: localAppsGmailConnect."),
      cloud: na("Cloud waits for accounts and settings on a Cloud stage."),
    },
  },
  selfHostAppsGmailHoldNotes: {
    fixtures: "actors",
    file: "self-host-apps-gmail.spec.ts",
    newFormat: true,
    title:
      "steps 1 to 3 of the Gmail app: two sends held by step 2 survive the deploy of step 3, one is cancelled after it and the other is sent, and step 3 keeps a note in the app's own database, on self-host with a member of an organization",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has its own scenario: localAppsGmailHoldNotes."),
      cloud: na("Cloud waits for accounts and settings on a Cloud stage."),
    },
  },
  selfHostAppsGmailLadder: {
    fixtures: "actors",
    file: "self-host-apps-gmail.spec.ts",
    newFormat: true,
    title:
      "the Gmail app grows over five deploys keeping its data and running work: a send held in step 2 is cancelled or sent after step 3's deploy, step 3's notes are in step 5, step 4 archives a pushed newsletter with no agent and stops watching when unlinked, and step 5's page lists mail and obeys its shortcuts in a browser, on self-host with a member of an organization",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has its own scenario: localAppsGmailLadder."),
      cloud: na("Cloud waits for accounts and settings on a Cloud stage."),
    },
  },
  selfHostAppsGmailPoll: {
    fixtures: "actors",
    file: "self-host-apps-gmail.spec.ts",
    newFormat: true,
    title:
      "with no Pub/Sub topic the Gmail app archives a newsletter by checking every minute, with no agent present, and the wakes that costs are recorded, on self-host with a member of an organization",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "0",
    },
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has its own scenario: localAppsGmailPoll."),
      cloud: na("Cloud waits for accounts and settings on a Cloud stage."),
    },
  },
  selfHostAppsGmailPush: {
    fixtures: "actors",
    file: "self-host-apps-gmail.spec.ts",
    newFormat: true,
    title:
      "with a Pub/Sub topic the Gmail app registers Gmail's watch for a member linked before it, stops waking on a schedule, and archives a pushed newsletter, with the wakes recorded, on self-host with a member of an organization",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has its own scenario: localAppsGmailPush."),
      cloud: na("Cloud waits for accounts and settings on a Cloud stage."),
    },
  },
  selfHostAppsGmailPage: {
    fixtures: "actors",
    file: "self-host-apps-gmail.spec.ts",
    newFormat: true,
    title:
      "build me an inbox on self-host: an agent with only Executor's tools deploys step 5 of the Gmail app, self-host run from source builds its page, and in a browser a signed-in member sees the inbox and its note and stars and archives by keyboard",
    targets: {
      "self-host": fromSourceOnly(
        "The released self-host image builds no pages, by ruling; this scenario is about self-host run from source building step 5's page.",
      ),
      local: na("Local Executor has its own scenario: localAppsGmailPage."),
      cloud: na("Cloud waits for accounts and settings on a Cloud stage."),
    },
  },
  selfHostAppsCoffeeChats: {
    fixtures: "actors",
    file: "self-host-apps-coffee-chats.spec.ts",
    newFormat: true,
    title:
      "an outsider with no account books a coffee chat on the owner's public page from free times only, and the app writes the owner's calendar, confirms and sends a reminder before the chat with nobody present, on self-host with a member of an organization",
    targets: {
      "self-host": scheduled,
      local: na("Local Executor has its own scenario: localAppsCoffeeChats."),
      cloud: na("Cloud waits for accounts and settings on a Cloud stage."),
    },
  },
  localAppsApprovalModes: {
    file: "local-apps-approval-modes.spec.ts",
    newFormat: true,
    title:
      "what local Executor does, for an API key at each MCP address and a signed-in person's grant in each mode, when an agent calls a today's-format and a new-format app's read-only tool, a tool that is not read-only, and a tool that asks the person a question, kept as one table",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsApprovalModes measures self-host."),
      cloud: na("cloudAppsApprovalModes measures Cloud."),
    },
  },
  selfHostAppsApprovalModes: {
    fixtures: "actors",
    file: "self-host-apps-approval-modes.spec.ts",
    newFormat: true,
    title:
      "what self-host does, for an API key at each MCP address and a signed-in member's grant in each mode, when an agent calls a today's-format and a new-format app's read-only tool, a tool that is not read-only, and a tool that asks the person a question, kept as one table",
    targets: {
      "self-host": scheduled,
      local: na("localAppsApprovalModes measures local."),
      cloud: na("cloudAppsApprovalModes measures Cloud."),
    },
  },
  cloudAppsGmailConnect: {
    fixtures: "actors",
    file: "cloud-apps-gmail.spec.ts",
    newFormat: true,
    title:
      "an agent deploys the Gmail test app through MCP alone, the member links their own Gmail, and the agent searches, reads, labels and sends their mail, on Executor Cloud with a member of an organization",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local Executor has its own scenario: localAppsGmailConnect."),
      "self-host": na("Self-host has its own scenario: selfHostAppsGmailConnect."),
    },
  },
  cloudAppsGmailHoldNotes: {
    fixtures: "actors",
    file: "cloud-apps-gmail.spec.ts",
    newFormat: true,
    title:
      "steps 1 to 3 of the Gmail app: two sends held by step 2 survive the deploy of step 3, one is cancelled after it and the other is sent, and step 3 keeps a note in the app's own database, on Executor Cloud with a member of an organization",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local Executor has its own scenario: localAppsGmailHoldNotes."),
      "self-host": na("Self-host has its own scenario: selfHostAppsGmailHoldNotes."),
    },
  },
  cloudAppsGmailLadder: {
    fixtures: "actors",
    file: "cloud-apps-gmail.spec.ts",
    newFormat: true,
    title:
      "the Gmail app grows over five deploys keeping its data and running work: a send held in step 2 is cancelled or sent after step 3's deploy, step 3's notes are in step 5, step 4 archives a pushed newsletter with no agent and stops watching when unlinked, and step 5's page lists mail and obeys its shortcuts in a browser, on Executor Cloud with a member of an organization",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local Executor has its own scenario: localAppsGmailLadder."),
      "self-host": na("Self-host has its own scenario: selfHostAppsGmailLadder."),
    },
  },
  cloudAppsGmailPoll: {
    fixtures: "actors",
    file: "cloud-apps-gmail.spec.ts",
    newFormat: true,
    title:
      "with no Pub/Sub topic the Gmail app archives a newsletter by checking every minute, with no agent present, and the wakes that costs are recorded, on Executor Cloud with a member of an organization",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local Executor has its own scenario: localAppsGmailPoll."),
      "self-host": na("Self-host has its own scenario: selfHostAppsGmailPoll."),
    },
  },
  cloudAppsGmailPush: {
    fixtures: "actors",
    file: "cloud-apps-gmail.spec.ts",
    newFormat: true,
    title:
      "with a Pub/Sub topic the Gmail app registers Gmail's watch for a member linked before it, stops waking on a schedule, and archives a pushed newsletter, with the wakes recorded, on Executor Cloud with a member of an organization",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local Executor has its own scenario: localAppsGmailPush."),
      "self-host": na("Self-host has its own scenario: selfHostAppsGmailPush."),
    },
  },
  cloudAppsGmailPage: {
    fixtures: "actors",
    file: "cloud-apps-gmail.spec.ts",
    newFormat: true,
    title:
      "step 5 of the Gmail app: deployed through MCP with no page builder, Executor's own build builds the page; the source is deployed again from the author's checkout and built the same way; and in a browser it lists the inbox, shows a note and stars and archives by keyboard, on Executor Cloud with a member of an organization",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local Executor has its own scenario: localAppsGmailPage."),
      "self-host": na("Self-host has its own scenario: selfHostAppsGmailPage."),
    },
  },
  cloudAppsCoffeeChats: {
    fixtures: "actors",
    file: "cloud-apps-coffee-chats.spec.ts",
    newFormat: true,
    title:
      "an outsider with no account books a coffee chat on the owner's public page from free times only, and the app writes the owner's calendar, confirms and sends a reminder before the chat with nobody present, on Executor Cloud with a member of an organization",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local Executor has its own scenario: localAppsCoffeeChats."),
      "self-host": na("Self-host has its own scenario: selfHostAppsCoffeeChats."),
    },
  },
  cloudAppsApprovalModes: {
    fixtures: "actors",
    file: "cloud-apps-approval-modes.spec.ts",
    newFormat: true,
    title:
      "what Executor Cloud does, for an API key at each MCP address and a signed-in member's grant in each mode, when an agent calls a today's-format and a new-format app's read-only tool, a tool that is not read-only, and a tool that asks the person a question, kept as one table",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsApprovalModes measures local."),
      "self-host": na("selfHostAppsApprovalModes measures self-host."),
    },
  },
  localAppsDigestDashboard: {
    file: "local-apps-digest-dashboard.spec.ts",
    newFormat: true,
    title:
      "a person opens the Friday digest app's runs in the dashboard, finds a member's failed digest, reads on the page why it failed, and after a fix runs it again from the page, and the digest is posted",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsDigestDashboard runs it on self-host with a manager."),
      cloud: na("cloudAppsDigestDashboard runs it on Cloud."),
    },
  },
  selfHostAppsHostPanelsServerRendered: {
    fixtures: "actors",
    file: "self-host-apps-host-panels.spec.ts",
    newFormat: true,
    title:
      "on self-host, a new-format app's accounts, settings, runs, calls and overview each open on a fresh page load with the panel in the server's HTML, the panel's element never thrown away and rebuilt while the page hydrates, and no hydration error",
    targets: {
      "self-host": scheduled,
      local: na("Local's app page is a separate file with no server rendering of these panels."),
      cloud: na("cloudAppsHostPanelsServerRendered runs it on Cloud."),
    },
  },
  selfHostAppsDigestDashboard: {
    fixtures: "actors",
    file: "self-host-apps-digest-dashboard.spec.ts",
    newFormat: true,
    title:
      "on self-host, a manager opens the Friday digest app's runs in the dashboard, finds a member's failed digest, reads on the page why it failed, and after a fix runs it again from the page, and only that digest runs again",
    targets: {
      "self-host": scheduled,
      local: na("localAppsDigestDashboard runs it on local."),
      cloud: na("cloudAppsDigestDashboard runs it on Cloud."),
    },
  },
  cloudAppsDigestDashboard: {
    fixtures: "actors",
    file: "cloud-apps-digest-dashboard.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, a manager opens the Friday digest app's runs in the dashboard, finds a member's failed digest, reads on the page why it failed, and after a fix runs it again from the page, and only that digest runs again",
    targets: {
      cloud: appsPlatformCloud,
      local: na("localAppsDigestDashboard runs it on local."),
      "self-host": na("selfHostAppsDigestDashboard runs it on self-host."),
    },
  },
  localAppsGmailConnect: {
    file: "local-apps-gmail.spec.ts",
    newFormat: true,
    title:
      "an agent deploys the Gmail test app through MCP alone, the member links their own Gmail, and the agent searches, reads, labels and sends their mail",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsGmailConnect runs it on self-host with a member."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsGmailLadder: {
    file: "local-apps-gmail.spec.ts",
    newFormat: true,
    title:
      "the Gmail app grows over five deploys keeping its data and running work: a send held in step 2 is cancelled or sent after step 3's deploy, step 3's notes are in step 5, step 4 archives a pushed newsletter with no agent and stops watching when unlinked, and step 5's page lists mail and obeys its shortcuts in a browser",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsGmailLadder runs it on self-host with a member."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsGmailPoll: {
    file: "local-apps-gmail.spec.ts",
    newFormat: true,
    title:
      "with no Pub/Sub topic the Gmail app archives a newsletter by checking every minute, with no agent present, and the wakes that costs are recorded",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "0",
    },
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsGmailPoll runs it on self-host with a member."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsGmailPush: {
    file: "local-apps-gmail.spec.ts",
    newFormat: true,
    title:
      "with a Pub/Sub topic the Gmail app registers Gmail's watch for a member linked before it, stops waking on a schedule, and archives a pushed newsletter, with the wakes recorded",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsGmailPush runs it on self-host with a member."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsGmailSendAcrossHostDeath: {
    file: "local-apps-gmail.spec.ts",
    newFormat: true,
    title:
      "a held Gmail send that Gmail took just before local Executor died, before its answer came back, is sent once: after the restart the app finds its own message in Sent and records it as sent",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsGmailSendAcrossHostDeath runs it on self-host from source."),
      cloud: na(
        "A Cloud stage's app host cannot reach the proxy in the test process that holds back Gmail's answer; the package test proves the app's lookup before sending.",
      ),
    },
  },
  selfHostAppsGmailSendAcrossHostDeath: {
    fixtures: "actors",
    file: "self-host-apps-gmail.spec.ts",
    newFormat: true,
    title:
      "on self-host, a held Gmail send that Gmail took just before the server died, before its answer came back, is sent once: after the restart the app finds its own message in Sent and records it as sent",
    targets: {
      "self-host": fromSourceOnly(
        "The released image runs in a container that cannot reach the proxy in the test process that holds back Gmail's answer.",
      ),
      local: na("localAppsGmailSendAcrossHostDeath runs it on local Executor."),
      cloud: na(
        "A Cloud stage's app host cannot reach the proxy in the test process that holds back Gmail's answer; the package test proves the app's lookup before sending.",
      ),
    },
  },
  localAppsGmailHoldNotes: {
    file: "local-apps-gmail.spec.ts",
    newFormat: true,
    title:
      "steps 1 to 3 of the Gmail app: two sends held by step 2 survive the deploy of step 3, one is cancelled after it and the other is sent, and step 3 keeps a note in the app's own database",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsGmailHoldNotes runs it on self-host with a member."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsGmailPage: {
    file: "local-apps-gmail.spec.ts",
    newFormat: true,
    title:
      "step 5 of the Gmail app: deployed through MCP with no page builder, Executor's own build builds the page; the author's CLI deploy sends the source and Executor builds it again; and in a browser it lists the inbox, shows a note and stars and archives by keyboard",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "none" },
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsGmailPage runs it on self-host with a member."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsGmailPageMcp: {
    file: "local-apps-gmail.spec.ts",
    newFormat: true,
    title:
      "build me an inbox: an agent with only Executor's tools deploys step 5 of the Gmail app, local Executor builds its page with its own build, and in a browser it lists the inbox and obeys its shortcuts",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "sandboxed",
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILD_MEMORY_MB: "768",
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILD_SECONDS: "45",
    },
    targets: {
      local: notOnWindows(
        "Executor does not build an app's page on Windows, so this step's page answers PageNotBuilt there; localAppsPageBuildOnWindows shows what it does instead.",
      ),
      "self-host": na(
        "Self-host has no page builder yet (a builder container, not built); selfHostAppsGmailPage covers step 5 with the page the author built.",
      ),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsCoffeeChats: {
    file: "local-apps-coffee-chats.spec.ts",
    newFormat: true,
    title:
      "an outsider with no account books a coffee chat on the owner's public page from free times only, and the app writes the owner's calendar, confirms and sends a reminder before the chat with nobody present",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsCoffeeChats runs it on self-host with a member."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsMcpAppsLostThroughGateway: {
    file: "local-apps-mcp-apps-through-gateway.spec.ts",
    newFormat: true,
    title:
      "today an app's MCP Apps tool reaches an agent through Executor's six tools without its UI: the call answers, but no tool, search or description carries the tool's _meta.ui or its ui:// resource, and the app's own MCP server is not reachable from outside",
    targets: {
      local: scheduled,
      "self-host": na("The same gateway; local shows it."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  localAppsModelProxy: {
    file: "local-apps-model-proxy.spec.ts",
    newFormat: true,
    title:
      "an OpenAI-compatible proxy app streams an upstream's answer through as it comes, moves a request to the next linked key at a 429, passes a 1 MiB request body whole, and how a redeploy during a stream ends the response at the level of HTTP is recorded",
    targets: {
      local: scheduled,
      "self-host": na("Self-host waits for its accounts wiring."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  selfHostAppsXDm: {
    fixtures: "actors",
    file: "self-host-apps-x-direct-messages.spec.ts",
    newFormat: true,
    title:
      "X cannot reach this host, so the scenario plays X's challenge and delivery with the emulator's own bytes: on self-host, a member links their own X account to the direct-messages test app by OAuth after a manager registers the X client and links the app's token; reads come from the app's copy, X's signed delivery updates it, the backfill stays within X's limit, and while X is still sending a 90 MiB attachment over 30 seconds the app's own count of bytes handed on is above none and below the whole, ending at the whole",
    targets: {
      "self-host": scheduled,
      local: na("The local scenarios are localAppsXDm*."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  selfHostAppsModelProxy: {
    fixtures: "actors",
    file: "self-host-apps-model-proxy.spec.ts",
    newFormat: true,
    title:
      "on self-host, a manager links three API keys to the model proxy app and sets its key; a member in its audience asks the model through the next key when one is rate limited, a member outside the audience is refused, an outside client streams through with the proxy's key, 1, 8 and 24 MiB request bodies are spooled and replayed whole after a 429, a ten-minute answer streams through, and a WebSocket is held at the hosted echo for five minutes with a minute of silence",
    targets: {
      "self-host": scheduled,
      local: na("Local has one operator; the local scenario is localAppsModelProxy."),
      cloud: na("The Cloud scenario is cloudAppsModelProxy."),
    },
  },
  localAppsXDmPolling: {
    file: "local-apps-x-direct-messages.spec.ts",
    newFormat: true,
    title:
      "on a host X cannot reach, X refuses the direct-messages app's http webhook as X does (400, the url must use https), the member's link still completes, the app says it reads X every minute instead, and a new message arrives by that reading",
    targets: {
      local: scheduled,
      "self-host": na("The same app and rule; local shows it."),
      cloud: na("Cloud has a public https address, so the webhook is real there."),
    },
  },
  localAppsXDmCache: {
    file: "local-apps-x-direct-messages.spec.ts",
    newFormat: true,
    title:
      "a member links X to the direct-messages test app; reads come from the app's own copy so repeated reads ask X nothing, and a send waits for the person's approval",
    targets: {
      local: scheduled,
      "self-host": na("Self-host waits for its accounts wiring and the X emulator release."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  localAppsXDmWebhook: {
    file: "local-apps-x-direct-messages.spec.ts",
    newFormat: true,
    title:
      "X cannot reach this host, so the scenario plays X's part with the emulator's own bytes: the direct-messages test app answers X's challenge and takes X's signed delivery with no agent present, refusing missing, wrong and altered signatures",
    targets: {
      local: scheduled,
      "self-host": na("Self-host waits for its accounts wiring and the X emulator release."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  localAppsXDmMedia: {
    file: "local-apps-x-direct-messages.spec.ts",
    newFormat: true,
    title:
      "X cannot reach this host, so the scenario delivers X's own bytes: the direct-messages test app downloads a 90 MiB attachment that X sends over 30 seconds, once, into its files; while X is still sending, the app's own count of bytes handed on is above none and below the whole, and it ends at the whole",
    targets: {
      local: scheduled,
      "self-host": na("Self-host waits for its accounts wiring and the X emulator release."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  localAppsXDmBackfill: {
    file: "local-apps-x-direct-messages.spec.ts",
    newFormat: true,
    title:
      "the direct-messages test app backfills the whole history within X's rate limit, sleeping on the durable clock, across a redeploy and a cancel, asking X for no page twice",
    targets: {
      local: scheduled,
      "self-host": na("Self-host waits for its accounts wiring and the X emulator release."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  localAppsXDmPageOverMcp: {
    file: "local-apps-x-direct-messages.spec.ts",
    newFormat: true,
    title:
      "the direct-messages test app deployed through Executor's MCP tools alone, with nothing built beforehand and no build configuration of its own, warns of nothing, records the page built for that version, and the member's browser opens that build and lists the conversation",
    targets: {
      local: scheduled,
      "self-host": na("Self-host waits for its accounts wiring and the X emulator release."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  localAppsXDmPage: {
    file: "local-apps-x-direct-messages.spec.ts",
    newFormat: true,
    title:
      "X cannot reach this host, so the scenario delivers X's own bytes: the direct-messages test app's own page lists conversations, shows a thread with its attachments, sends, and shows a delivered message without a reload",
    targets: {
      local: scheduled,
      "self-host": na("Self-host waits for its accounts wiring and the X emulator release."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  localAppsRequestNotStartedSentAgain: {
    file: "local-apps-not-started.spec.ts",
    newFormat: true,
    title:
      "a public write whose app host is reset before the call begins is sent once more by the host, which held its small body, and runs exactly once",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_ABORT_CALL: "request-before-begin" },
    targets: {
      local: scheduled,
      "self-host": na(
        "The resend is the app host's own code, which self-host runs unchanged; local covers it.",
      ),
      cloud: na(
        "Cloud's storage resets are the cause; cloudAppsPublicWriteLimit sees the resend there.",
      ),
    },
  },
  localAppsRequestNotStartedTwice: {
    file: "local-apps-not-started.spec.ts",
    newFormat: true,
    title:
      "a public write whose app host is reset before the call begins on both sends is answered 503 with Retry-After, saying the call did not run, and the app's code never runs",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_ABORT_CALL: "request-before-begin",
      EXECUTOR_TEST_APPS_HOST_ABORT_CALL_TIMES: "2",
    },
    targets: {
      local: scheduled,
      "self-host": na(
        "The resend is the app host's own code, which self-host runs unchanged; local covers it.",
      ),
      cloud: na(
        "Cloud's storage resets are the cause; cloudAppsPublicWriteLimit sees the resend there.",
      ),
    },
  },
  localAppsRequestNotStartedTooLarge: {
    file: "local-apps-not-started.spec.ts",
    newFormat: true,
    title:
      "a public write over 64 KiB whose app host is reset before the call begins is not held to send again: it is answered 503 with Retry-After, saying the call did not run",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_ABORT_CALL: "request-before-begin" },
    targets: {
      local: scheduled,
      "self-host": na(
        "The resend is the app host's own code, which self-host runs unchanged; local covers it.",
      ),
      cloud: na(
        "Cloud's storage resets are the cause; cloudAppsPublicWriteLimit sees the resend there.",
      ),
    },
  },
  localAppsRequestPrunedNotSentAgain: {
    file: "local-apps-not-started.spec.ts",
    newFormat: true,
    title:
      "a public write whose call record is cleaned up while the call is still open, and whose app host is reset after the app ran it, is not sent again: it ran once",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_RECORD_PRUNED: "1",
      EXECUTOR_TEST_APPS_HOST_ABORT_CALL: "request-after-answer",
    },
    targets: {
      local: scheduled,
      "self-host": na(
        "The admission is the app host's own code, which self-host runs unchanged; local covers it.",
      ),
      cloud: na("A forced cleanup of an open call's record is a local seam."),
    },
  },
  localAppsRequestUnrecordedNotRun: {
    file: "local-apps-not-started.spec.ts",
    newFormat: true,
    title:
      "a public write whose call record cannot be written is not handed to the app: it is answered 503 with Retry-After, saying the call did not run, so a reset of the app host after the app would have run it cannot send it again",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_BEGIN_FAILING: "1",
      EXECUTOR_TEST_APPS_HOST_ABORT_CALL: "request-after-answer",
    },
    targets: {
      local: scheduled,
      "self-host": na(
        "The admission is the app host's own code, which self-host runs unchanged; local covers it.",
      ),
      cloud: na("A forced failure of the host's own storage is a local seam."),
    },
  },
  localAppsContentLength: {
    file: "local-apps-content-length.spec.ts",
    newFormat: true,
    title:
      "on local, a request to a new-format app's public path that carries content-length reaches the app with that length, as on self-host and Cloud, and a request whose body stops short of its content-length is never answered to its caller and is not taken by the app as whole",
    targets: {
      local: scheduled,
      "self-host": na(
        "Self-host keeps the caller's length already; the defect was local's forwarding on Node.",
      ),
      cloud: na(
        "Cloud keeps the caller's length already; the defect was local's forwarding on Node.",
      ),
    },
  },
  localAppsPages: {
    file: "local-apps-pages.spec.ts",
    newFormat: true,
    title:
      "a new-format app's page is built at deploy, served from its address without waking the app, and refreshes when the app's data changes while the app is let go",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_IDLE_GAP_MS: "2000",
      EXECUTOR_TEST_APPS_HOST_IDLE_HOLD_MS: "0",
    },
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsPageAccess: {
    file: "local-apps-pages.spec.ts",
    newFormat: true,
    title:
      "an app with a public webhook keeps its page, built files, menu-bar page, icon and change stream behind sign-in, and an app with a public page shares only its page, files, icon and change stream",
    targets: {
      local: scheduled,
      "self-host": na(
        "Runs with real members, a group audience and a public webhook in selfHostAppsHostAudience.",
      ),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsPageForms: {
    file: "local-apps-pages.spec.ts",
    newFormat: true,
    title:
      "a plain HTML form on an app's page posts with the app's own origin and reaches the app, on a public page and on a member's page, while a form posted from another app's origin is refused before the app is called",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsPageForms covers self-host."),
      cloud: na("cloudAppsPageForms covers Cloud."),
    },
  },
  localAppsPageBuildOnWindows: {
    file: "local-apps-built-pages.spec.ts",
    newFormat: true,
    title:
      "on Windows, local Executor builds no app's page: a deploy with an unbuilt page answers PageNotBuilt saying Executor does not build pages on Windows and how to deploy one, and a page already built in ui/dist is deployed and served as it is",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "sandboxed" },
    targets: {
      local: onlyOnWindows(
        "Linux and macOS build pages in a sandbox; localAppsSandboxedPageBuild covers them.",
      ),
      "self-host": na("Self-host's image builds pages with its own helper."),
      cloud: na(
        "Cloud does not run on Windows; cloudAppsBuiltInPageOverMcp covers Cloud's page builds.",
      ),
    },
  },
  localAppsBuiltPage: {
    file: "local-apps-built-pages.spec.ts",
    newFormat: true,
    title:
      "on an Executor that builds no pages, a deploy carrying a built page in ui/dist is served as it is with its binary files and nothing of the app's build runs, a page without one deploys without a page and says how to get one, and ui/dist without an index.html is refused",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "none" },
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsBuiltPage covers a built page on self-host with real members."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsCliPageBuild: {
    file: "local-apps-built-pages.spec.ts",
    newFormat: true,
    title:
      "executor apps deploy builds an app's page with the author's own Vite and the bun or node on their path, uploads it, and the page is served by an Executor that builds no pages; with neither on the path it says so and uploads nothing",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "none" },
    targets: {
      local: scheduled,
      "self-host": na(
        "The CLI's page build runs on the author's machine, the same for every host.",
      ),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsCliPageBuildRefusesLinks: {
    file: "local-apps-built-pages.spec.ts",
    newFormat: true,
    title:
      "executor apps deploy refuses a page whose Vite build left a symbolic link or a hard link in its output, naming the entry, and uploads nothing, so a file outside the page is never shipped",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "none" },
    targets: {
      local: scheduled,
      "self-host": na(
        "The CLI's page build runs on the author's machine, the same for every host.",
      ),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  selfHostAppsMemberInstructions: {
    fixtures: "actors",
    file: "self-host-apps-member-instructions.spec.ts",
    newFormat: true,
    title:
      "on self-host, each member's tools skill for an app fronting a remote MCP server carries their own remote's instructions under the part's prefix and title, none of another member's, and a member who linked nothing gets no remote's section; each stored list has its own digest",
    targets: {
      "self-host": scheduled,
      local: na(
        "Local has one member; two members' instructions are a self-host and Cloud scenario.",
      ),
      cloud: na("Cloud's member instructions are cloudAppsMemberInstructions, on a test stage."),
    },
  },
  cloudAppsMemberInstructions: {
    fixtures: "actors",
    file: "cloud-apps-member-instructions.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, each member's tools skill for an app fronting a remote MCP server carries their own remote's instructions under the part's prefix, none of another member's, and a member who linked nothing gets no remote's section",
    targets: {
      cloud: appsPlatformCloud,
      local: na(
        "Local has one member; two members' instructions are a self-host and Cloud scenario.",
      ),
      "self-host": na("Self-host's member instructions are selfHostAppsMemberInstructions."),
    },
  },
  cloudAppsMemberToolsFullSize: {
    fixtures: "actors",
    file: "cloud-apps-member-tools-full-size.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, a new-format app fronting a remote MCP server lists 3,000 tools to the member who linked that key and 12 to the member who linked another, and none to one who linked nothing, who is listed the app's connect tool in their place; a tool near the end of the first list is called as its member, the second member's call of it is refused by the server for that member, and the unlinked member's is answered NotLinked",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local has one member; its full-size proof is localAppsMemberToolsFullSize."),
      "self-host": na("Self-host's full-size proof is selfHostAppsMemberToolsFullSize."),
    },
  },
  selfHostAppsMemberToolsFullSize: {
    fixtures: "actors",
    file: "self-host-apps-member-tools-full-size.spec.ts",
    newFormat: true,
    title:
      "on self-host, a new-format app fronting a remote MCP server lists 3,000 tools to the member who linked that key and 12 to the member who linked another, and none to one who linked nothing, who is listed the app's connect tool in their place; a tool near the end of the first list is called as its member, the second member's call of it is refused by the server for that member, and the unlinked member's is answered NotLinked without reaching the server",
    targets: {
      "self-host": scheduled,
      local: na("Local has one member; its full-size proof is localAppsMemberToolsFullSize."),
      cloud: na("Cloud's full-size proof is its own scenario, on a test stage."),
    },
  },
  localAppsMemberToolsFullSize: {
    file: "local-apps-member-tools-full-size.spec.ts",
    newFormat: true,
    title:
      "a new-format app fronting a remote MCP server with 3,000 tools for the calling member shows none of them before the member links, listing the app's connect tool in their place, and answers a call by name NotLinked without reaching the server; once linked it lists them all, a tool near the end that search finds is called as that member with that member's own key, once, and a tool the server adds later is called by name at once",
    targets: {
      local: scheduled,
      "self-host": na("Self-host's full-size proof is its own scenario, with two members."),
      cloud: na("Cloud's full-size proof is its own scenario, on a test stage."),
    },
  },
  localAppsDeployRefusesUnportablePaths: {
    file: "local-apps-portable-paths.spec.ts",
    newFormat: true,
    title:
      "a deploy whose page paths are one file on a case-insensitive disk, have a name over 255 bytes, or use a character Windows refuses is refused before anything is written, naming the paths, and creates nothing; distinct names deploy and are served",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "none" },
    targets: {
      local: scheduled,
      "self-host": na("The check is the SDK's own, before any write, the same on every host."),
      cloud: na("The check is the SDK's own, before any write, the same on every host."),
    },
  },
  localAppsFilesTogether: {
    file: "local-apps-files-together.spec.ts",
    newFormat: true,
    title:
      "ten appends to one file of a new-format app at once all arrive, and of five exclusive creates of one file at once exactly one succeeds",
    targets: {
      local: scheduled,
      "self-host": na("Self-host's file changes go through the same app host lock; local pins it."),
      cloud: na("Cloud's file changes go through the same app host lock; local pins it."),
    },
  },
  selfHostAppsRecordsRedactCredentials: {
    fixtures: "actors",
    file: "self-host-apps-records-redaction.spec.ts",
    newFormat: true,
    title:
      "on self-host, a new-format tool that logs a member's own key, annotates its span with it, starts a workflow carrying it and dies with it leaves records where the key reads <redacted>: the call's error, the trace's log line and span attribute, and the run's payload and error never hold it",
    targets: {
      "self-host": scheduled,
      local: na("Local's redaction scenario is localAppsRecordsRedactCredentials."),
      cloud: na(
        "Cloud's redaction scenario is cloudAppsRecordsRedactCredentials, on a test stage.",
      ),
    },
  },
  cloudAppsRecordsRedactCredentials: {
    fixtures: "actors",
    file: "cloud-apps-records-redaction.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, a new-format tool that logs a member's own key and a secret setting, annotates its span with the key, starts a workflow carrying it, dies with both and answers a declared failure naming both leaves records where they read <redacted>, a rerun still gets the stored key, and from another organisation none of those records can be read",
    targets: {
      cloud: appsPlatformCloud,
      local: na(
        "Local has one organisation; its redaction scenario is localAppsRecordsRedactCredentials.",
      ),
      "self-host": na("Self-host's redaction scenario is selfHostAppsRecordsRedactCredentials."),
    },
  },
  localAppsRecordsRedactCredentials: {
    file: "local-apps-records-redaction.spec.ts",
    newFormat: true,
    title:
      "a new-format tool that logs its member's own key, annotates its span with it, starts a workflow carrying it and dies with it leaves records where the key reads <redacted>: the call's error, the trace's log line and span attribute, and the run's payload and error never hold it",
    targets: {
      local: scheduled,
      "self-host": na("Self-host's redaction scenario is its own, in an organization."),
      cloud: na(
        "Cloud's redaction scenario is cloudAppsRecordsRedactCredentials, on a test stage.",
      ),
    },
  },
  localAppsRecordsRetryWake: {
    file: "local-apps-records-retry-wake.spec.ts",
    newFormat: true,
    title:
      "while a new-format app's workflow pauses on the durable clock between attempts of a failing step, its run's wakeAt is the time it next wakes",
    targets: {
      local: scheduled,
      "self-host": na("The runtime's recorder is the same code on self-host."),
      cloud: na("The runtime's recorder is the same code on Cloud."),
    },
  },
  localAppsRecordsApprovalRows: {
    file: "local-apps-records-approval.spec.ts",
    newFormat: true,
    title:
      "a new-format app's tool that asks before it runs, called in automatic mode, leaves one ok row under its approval and no waiting row, while in ask mode the wait is recorded and, once answered, ends as approved beside the call that ran or as one denied row",
    targets: {
      local: scheduled,
      "self-host": na("The gateway and the MCP layer are the same code on self-host."),
      cloud: na("The gateway and the MCP layer are the same code on Cloud."),
    },
  },
  localAppsRecordsAuthorizationWithheld: {
    file: "local-apps-records-withheld.spec.ts",
    newFormat: true,
    title:
      "when a client sends an Executor credential to a new-format app's public path, the app answers as if none came, the caller's answer is unchanged, and the call's record says the host withheld it without keeping any of the credential",
    targets: {
      local: scheduled,
      "self-host": na("The app address router and the call record are the same code on self-host."),
      cloud: na("The app address router and the call record are the same code on Cloud."),
    },
  },
  localAppsRecordsDefect: {
    file: "local-apps-records-defect.spec.ts",
    newFormat: true,
    title:
      "when a new-format app's call ends in a defect, the caller reads only the generic words and a manager reads the defect's name, message and place on the call's record",
    targets: {
      local: scheduled,
      "self-host": na(
        "selfHostAppsRecordsReaders shows the same row and that a member does not see the defect.",
      ),
      cloud: na("Cloud's records scenarios read the same handlers."),
    },
  },
  localAppsRecordsReference: {
    file: "local-apps-records-reference.spec.ts",
    newFormat: true,
    title:
      "the reference a new-format call's failure prints finds the rows of that request alone and, with kind=tool, that call's record, a call that answers has its own reference that finds its record, and a reference no call has finds nothing",
    targets: {
      local: scheduled,
      "self-host": na(
        "The reference is written by the same gateway and read by the same handlers.",
      ),
      cloud: na("The reference is written by the same gateway and read by the same handlers."),
    },
  },
  selfHostAppsRecordsPageBuild: {
    fixtures: "actors",
    file: "self-host-apps-records-page-build.spec.ts",
    newFormat: true,
    title:
      "when self-host builds a new-format app's page in its confined sandbox, the deploy leaves a page built row with how long the install and vite build took, which a manager reads",
    targets: {
      "self-host": fromSourceOnly(
        "The released image does not build pages until its builder lands; the from-source Bun entry builds them confined.",
      ),
      local: na("localAppsRecordsPageBuild is the local twin."),
      cloud: na(
        "Cloud never runs an app's own Vite build or page install, so it records neither step's time; cloudAppsBuiltInPageOverMcp covers Cloud's page builds.",
      ),
    },
  },
  localAppsRecordsPageBuild: {
    file: "local-apps-records-page-build.spec.ts",
    newFormat: true,
    title:
      "when local Executor builds a new-format app's page in its sandbox, the deploy leaves a page built row with how long the install and vite build took, which a manager reads",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "sandboxed" },
    targets: {
      local: notOnWindows(
        "Executor does not build an app's page on Windows, so there is no page build to record; localAppsPageBuildOnWindows shows what it does instead.",
      ),
      "self-host": na("selfHostAppsRecordsPageBuild is the self-host twin."),
      cloud: na(
        "Cloud never runs an app's own Vite build or page install, so it records neither step's time; cloudAppsBuiltInPageOverMcp covers Cloud's page builds.",
      ),
    },
  },
  localAppsPageBuildRegistryOnly: {
    file: "local-apps-built-pages.spec.ts",
    newFormat: true,
    title:
      "a page's install reaches only the package registry, through a proxy Executor runs for that build: an ordinary page builds, a dependency named by an address elsewhere is not fetched and the deploy says why, the proxy refuses anything but the registry, and is gone once the build ends",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "sandboxed",
    },
    targets: {
      local: notOnWindows(
        "Executor does not build an app's page on Windows, so there is no install to hold to the registry; localAppsPageBuildOnWindows shows what it does instead.",
      ),
      "self-host": na(
        "The released image builds no Vite page (one with its own ui/vite.config.ts) yet.",
      ),
      cloud: na("Cloud's builder is a container, not built yet."),
    },
  },
  localAppsPageBuildMeasuredWhileChanging: {
    file: "local-apps-page-measured-while-changing.spec.ts",
    newFormat: true,
    title:
      "on local, a sandboxed page build whose directory keeps changing while Executor measures it, deep directories made and moved away over and over as a package manager does while it unpacks, is measured each time and builds, not refused as impossible to measure; below Landlock ABI 4 the deploy answers that the page was not built",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "sandboxed",
    },
    targets: {
      local: notOnWindows(
        "Executor does not build an app's page on Windows; localAppsPageBuildOnWindows shows what it does instead.",
      ),
      "self-host": na("Self-host's builder is a builder container, not built yet."),
      cloud: na(
        "Cloud never runs an app's own Vite build or page install: it makes the page from the shipped page surface in its builder, which cloudAppsBuiltInPageOverMcp and cloudAppsPageSurfaceImports cover.",
      ),
    },
  },
  localAppsPageBuildHangHoldsOutput: {
    file: "local-apps-page-build-hang.spec.ts",
    newFormat: true,
    title:
      "on local, a sandboxed page build that never ends while a detached child holds its output open answers the deploy with the step's own time-limit refusal within the limit, leaves no process or user unit of the build running, lets the app be removed at once, and a good page then builds; below Landlock ABI 4 the deploy answers that the page was not built",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "sandboxed",
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILD_MEMORY_MB: "768",
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILD_SECONDS: "45",
    },
    targets: {
      local: notOnWindows(
        "Executor does not build an app's page on Windows; localAppsPageBuildOnWindows shows what it does instead.",
      ),
      "self-host": na("The self-host twin has its own key."),
      cloud: na(
        "Cloud never runs an app's own Vite build: it makes the page from the shipped page surface in its builder (cloudAppsBuiltInPageOverMcp); a build that never ends is refused at the shared builder's own deadline, which apps-host-builder-fairness.spec.ts proves on the builder's route.",
      ),
    },
  },
  localAppsPageBuildHangIgnoresStop: {
    file: "local-apps-page-build-hang.spec.ts",
    newFormat: true,
    title:
      "on local, a sandboxed page build that never ends and ignores the stop signal answers the deploy with the step's own time-limit refusal within the limit, leaves no process or user unit of the build running, lets the app be removed at once, and a good page then builds; below Landlock ABI 4 the deploy answers that the page was not built",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "sandboxed",
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILD_MEMORY_MB: "768",
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILD_SECONDS: "45",
    },
    targets: {
      local: notOnWindows(
        "Executor does not build an app's page on Windows; localAppsPageBuildOnWindows shows what it does instead.",
      ),
      "self-host": na("The self-host twin has its own key."),
      cloud: na(
        "Cloud never runs an app's own Vite build: it makes the page from the shipped page surface in its builder (cloudAppsBuiltInPageOverMcp); a build that never ends is refused at the shared builder's own deadline, which apps-host-builder-fairness.spec.ts proves on the builder's route.",
      ),
    },
  },
  localAppsPageInstallHang: {
    file: "local-apps-page-build-hang.spec.ts",
    newFormat: true,
    title:
      "on local, a sandboxed page install whose dependency's download never finishes answers the deploy with the step's own time-limit refusal within the limit, leaves no process or user unit of the build running, lets the app be removed at once, and a good page then builds; below Landlock ABI 4 the deploy answers that the page was not built",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "sandboxed",
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILD_MEMORY_MB: "768",
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILD_SECONDS: "45",
    },
    targets: {
      local: notOnWindows(
        "Executor does not build an app's page on Windows; localAppsPageBuildOnWindows shows what it does instead.",
      ),
      "self-host": na("The self-host twin has its own key."),
      cloud: na(
        "Cloud never runs an app's page install; the dependency install Cloud's builder does run is refused at the shared builder's own deadline when it never ends, which apps-host-builder-fairness.spec.ts proves on the builder's route.",
      ),
    },
  },
  selfHostAppsPageBuildHangHoldsOutput: {
    fixtures: "actors",
    file: "self-host-apps-page-build-hang.spec.ts",
    newFormat: true,
    title:
      "on the self-host Bun entry, a confined page build that never ends while a detached child holds its output open answers the deploy with the step's own time-limit refusal within the limit, leaves no process or user unit of the build running, lets the app be removed at once, and a good page then builds; below Landlock ABI 4 the deploy answers that the page was not built",
    targets: {
      "self-host": fromSourceOnly(
        "The released self-host image builds no pages, by ruling; this is the Bun entry's page builder.",
      ),
      local: na("The local twin has its own key."),
      cloud: na(
        "Cloud never runs an app's own Vite build: it makes the page from the shipped page surface in its builder (cloudAppsBuiltInPageOverMcp); a build that never ends is refused at the shared builder's own deadline, which apps-host-builder-fairness.spec.ts proves on the builder's route.",
      ),
    },
  },
  selfHostAppsPageBuildHangIgnoresStop: {
    fixtures: "actors",
    file: "self-host-apps-page-build-hang.spec.ts",
    newFormat: true,
    title:
      "on the self-host Bun entry, a confined page build that never ends and ignores the stop signal answers the deploy with the step's own time-limit refusal within the limit, leaves no process or user unit of the build running, lets the app be removed at once, and a good page then builds; below Landlock ABI 4 the deploy answers that the page was not built",
    targets: {
      "self-host": fromSourceOnly(
        "The released self-host image builds no pages, by ruling; this is the Bun entry's page builder.",
      ),
      local: na("The local twin has its own key."),
      cloud: na(
        "Cloud never runs an app's own Vite build: it makes the page from the shipped page surface in its builder (cloudAppsBuiltInPageOverMcp); a build that never ends is refused at the shared builder's own deadline, which apps-host-builder-fairness.spec.ts proves on the builder's route.",
      ),
    },
  },
  selfHostAppsPageInstallHang: {
    fixtures: "actors",
    file: "self-host-apps-page-build-hang.spec.ts",
    newFormat: true,
    title:
      "on the self-host Bun entry, a confined page install whose dependency's download never finishes answers the deploy with the step's own time-limit refusal within the limit, leaves no process or user unit of the build running, lets the app be removed at once, and a good page then builds; below Landlock ABI 4 the deploy answers that the page was not built",
    targets: {
      "self-host": fromSourceOnly(
        "The released self-host image builds no pages, by ruling; this is the Bun entry's page builder.",
      ),
      local: na("The local twin has its own key."),
      cloud: na(
        "Cloud never runs an app's page install; the dependency install Cloud's builder does run is refused at the shared builder's own deadline when it never ends, which apps-host-builder-fairness.spec.ts proves on the builder's route.",
      ),
    },
  },
  localAppsSandboxedPageBuild: {
    file: "local-apps-built-pages.spec.ts",
    newFormat: true,
    title:
      "local Executor builds an app's page in a sandbox: a normal page is served, a vite.config.ts that reads or writes outside its directory, opens sockets or reads Executor's environment is refused each time, it finds only standard input, output and error open from the host beside Bun's own descriptors and the launcher's Landlock ruleset, and a build over its memory or time limit is stopped; on Linux 6.12 or later a build cannot signal a process outside its sandbox, and below 6.12 it can and the deploy's warnings say so",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "sandboxed",
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILD_MEMORY_MB: "768",
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILD_SECONDS: "45",
    },
    targets: {
      local: notOnWindows(
        "Executor does not build an app's page on Windows; localAppsPageBuildOnWindows shows what it does instead.",
      ),
      "self-host": na("Self-host's builder is a builder container, not built yet."),
      cloud: na("Cloud's builder is a container, not built yet."),
    },
  },
  localAppsPageBuildOutputBounded: {
    file: "local-apps-built-pages.spec.ts",
    newFormat: true,
    title:
      "a page build that prints 60 MB, under the limit on what a build may print, fails with its own reason, and once it is done Executor holds no more memory for what it printed",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "sandboxed" },
    targets: {
      local: notOnWindows(
        "Executor does not build an app's page on Windows; localAppsPageBuildOnWindows shows what it does instead.",
      ),
      "self-host": na("Self-host's image builds with its own helper."),
      cloud: na(
        "Cloud never runs an app's own Vite build or page install: it makes the page from the shipped page surface in its builder, which cloudAppsBuiltInPageOverMcp and cloudAppsPageSurfaceImports cover.",
      ),
    },
  },
  localAppsPageBuildOutputCapped: {
    file: "local-apps-built-pages.spec.ts",
    newFormat: true,
    title:
      "a page build that prints past 64 MB is stopped while it runs, and the deploy says the build printed more than a page's build may print",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "sandboxed" },
    targets: {
      local: notOnWindows(
        "Executor does not build an app's page on Windows; localAppsPageBuildOnWindows shows what it does instead.",
      ),
      "self-host": na("Self-host's image builds with its own helper."),
      cloud: na(
        "Cloud never runs an app's own Vite build or page install: it makes the page from the shipped page surface in its builder, which cloudAppsBuiltInPageOverMcp and cloudAppsPageSurfaceImports cover.",
      ),
    },
  },
  localAppsPageInstallDiskLimit: {
    file: "local-apps-built-pages.spec.ts",
    newFormat: true,
    title:
      "a page's install that unpacks past its disk budget is stopped while it runs, the deploy says why in the install's own words, and nothing of it is kept",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "sandboxed",
      EXECUTOR_TEST_APPS_HOST_PAGE_INSTALL_MB: "20",
    },
    targets: {
      local: notOnWindows(
        "Executor does not build an app's page on Windows; localAppsPageBuildOnWindows shows what it does instead.",
      ),
      "self-host": na("Self-host's image builds with its own helper."),
      cloud: na(
        "Cloud never runs an app's own Vite build or page install: it makes the page from the shipped page surface in its builder, which cloudAppsBuiltInPageOverMcp and cloudAppsPageSurfaceImports cover.",
      ),
    },
  },
  localAppsSandboxedPageBuildDiskLimit: {
    file: "local-apps-built-pages.spec.ts",
    newFormat: true,
    title:
      "local Executor stops a sandboxed page build while it runs once it writes past the page limits: a vite.config.ts that fills the disk, with a writer that escaped its process group, is stopped with nothing left running, one that writes a single file over the limit is stopped, one that hides what it writes in a directory the host cannot read is stopped, one that makes endless empty files is stopped, the deploy says why, the build's directory is gone each time, and a build that ignores SIGTERM is gone at its time limit",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "sandboxed",
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILD_SECONDS: "45",
    },
    targets: {
      local: notOnWindows(
        "Executor does not build an app's page on Windows; localAppsPageBuildOnWindows shows what it does instead.",
      ),
      "self-host": na("Self-host's builder is a builder container, not built yet."),
      cloud: na("Cloud's builder is a container, not built yet."),
    },
  },
  localAppsPageBuildSweepUnavailable: {
    file: "local-apps-built-pages.spec.ts",
    newFormat: true,
    title:
      "on a Mac whose sandbox sweep fails its self-test, a page still builds, and the deploy's answer and the page built record both warn that processes leaving the build's process group are not stopped on this Mac",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "sandboxed",
      EXECUTOR_TEST_APPS_HOST_PAGE_SWEEP: "refuse",
    },
    targets: {
      local: onlyOnMacOS(
        "The sweep and its self-test are macOS's; Linux holds a build's processes in one systemd scope, and Windows builds no pages.",
      ),
      "self-host": na("Self-host's image builds with its own helper."),
      cloud: na(
        "Cloud never runs an app's own Vite build or page install: it makes the page from the shipped page surface in its builder, which cloudAppsBuiltInPageOverMcp and cloudAppsPageSurfaceImports cover.",
      ),
    },
  },
  localAppsSandboxedPageBuildDetachedMemory: {
    file: "local-apps-built-pages.spec.ts",
    newFormat: true,
    title:
      "on a Mac, a page build whose detached child, in a process group of its own, grows past the build's memory limit is stopped while it runs with the memory limit's words, and the child is gone",
    serverEnvironment: {
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "sandboxed",
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILD_MEMORY_MB: "768",
      EXECUTOR_TEST_APPS_HOST_PAGE_BUILD_SECONDS: "90",
    },
    targets: {
      local: onlyOnMacOS(
        "On Linux the build's systemd scope holds the memory of every process it starts; Windows builds no pages.",
      ),
      "self-host": na("Self-host's image builds with its own helper."),
      cloud: na(
        "Cloud never runs an app's own Vite build or page install: it makes the page from the shipped page surface in its builder, which cloudAppsBuiltInPageOverMcp and cloudAppsPageSurfaceImports cover.",
      ),
    },
  },
  localAppsSessionStaysWithApp: {
    file: "local-apps-pages.spec.ts",
    newFormat: true,
    title:
      "a member's session reaches a new-format app's code only as the host's identity: the app sees no cookie, Authorization or forged identity, and the app's session cookie is refused at another app's address and by the product's API",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsSessionStaysWithApp covers self-host with real members."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  localAppsPageBuildIsolation: {
    file: "local-apps-built-pages.spec.ts",
    newFormat: true,
    title:
      "one app's sandboxed page build cannot change what another app's build installs: the app's own registry settings are ignored, dependencies, overrides and lockfile entries from anywhere but the registry are refused, aliases stay in the app that wrote them, no install script of the app or a dependency runs, and every build installs into its own cache",
    serverEnvironment: { EXECUTOR_TEST_APPS_HOST_PAGE_BUILDS: "sandboxed" },
    targets: {
      local: notOnWindows(
        "Executor does not build an app's page on Windows; localAppsPageBuildOnWindows shows what it does instead.",
      ),
      "self-host": na("Self-host's builder is a builder container, not built yet."),
      cloud: na("Cloud's builder is a container, not built yet."),
    },
  },
  localAppsAddressAccountStates: {
    file: "local-apps-address-account-states.spec.ts",
    newFormat: true,
    title:
      "a signed-in page's requests to a new-format app's own routes get what the app answers when its user account is not linked, linked, and needs reconnecting after the app reports its key rejected, from a plain route and from an HttpApi route with declared errors, and an HttpApi route whose errors are one Schema.Union reaches the page with the app's own 500, as Effect answers it",
    targets: {
      local: scheduled,
      "self-host": na(
        "The account states are the app host's, shared by every host; local covers them.",
      ),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsAddressMethods: {
    file: "local-apps-pages.spec.ts",
    newFormat: true,
    title:
      "every method reaches a new-format app's public path with no session and its own status comes back, a path that is not public refuses every method with no session before the app sees it, a signed-in member's request of any method arrives, a 4 MB body streams through, and the app's records hold exactly those requests",
    targets: {
      local: scheduled,
      "self-host": na("selfHostAppsAddressMethods covers self-host with real members."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localAppsMcpAppsThroughPassThrough: {
    file: "local-apps-mcp-apps-pass-through.spec.ts",
    newFormat: true,
    title:
      "through the MCP pass-through, an official MCP client gets an app's MCP Apps tool whole: the tool's _meta.ui, its ui:// page as text/html;profile=mcp-app with the page's _meta, and the messages the page renders, a client with no token signing in from the 401 by discovery, registration and PKCE in the browser and calling list_inbox with its token, while no credential, an unknown app and a today's-format app are refused",
    targets: {
      local: scheduled,
      "self-host": na("The self-host scenario is selfHostAppsMcpAppsThroughPassThrough."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  selfHostAppsMcpPassThroughCredentials: {
    fixtures: "actors",
    file: "self-host-apps-mcp-pass-through-credentials.spec.ts",
    newFormat: true,
    title:
      "on self-host, an OAuth token for one app's own MCP server opens that app and neither another app nor Executor's /mcp, a grant narrowed to some of the app's tools is refused with GrantNarrowed, and a key naming an organization it does not belong to opens nothing (self-host has one organization; two organizations are Cloud's)",
    targets: {
      "self-host": scheduled,
      local: na(
        "Local has one operator and no organizations; the local scenario is localAppsMcpAppsThroughPassThrough.",
      ),
      cloud: na("Not yet run on Cloud."),
    },
  },
  selfHostAppsPassThroughUnseen: {
    fixtures: "actors",
    file: "self-host-apps-pass-through-unseen.spec.ts",
    newFormat: true,
    title:
      "on self-host, a caller who cannot see an app gets at /mcp/apps/<slug> exactly what an unknown slug gets, for a new-format and a today's-format app, while a caller who can see a today's app is told it is not new-format",
    targets: {
      "self-host": scheduled,
      local: na("Local has one owner, so no caller is outside an app."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  selfHostAppsPassThroughMetadataUnseen: {
    fixtures: "actors",
    file: "self-host-apps-pass-through-unseen.spec.ts",
    newFormat: true,
    title:
      "on self-host, the protected-resource metadata of /mcp/apps/<slug>, read before anyone signs in, is the same for an app that exists and a slug that does not, apart from the slug",
    targets: {
      "self-host": scheduled,
      local: na("The same handler; self-host proves it."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  cloudAppsDashboardFormat: {
    fixtures: "actors",
    file: "cloud-apps-dashboard-format.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, the dashboard shows a new-format app's page in its own format from the app host's facts, while a today's-format app's page shows today's and asks the app host nothing",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local's app page is localAppsDashboard."),
      "self-host": na("Self-host's app page is selfHostAppsDashboard."),
    },
  },
  cloudAppsTodayPageWithoutAppsPlatform: {
    fixtures: "actors",
    file: "cloud-apps-today-page-without-apps-platform.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud with the apps platform off, a member's today's-format app that is saved but never deployed opens its page asking the app host nothing, and nothing the page asks answers 404",
    targets: {
      cloud: appsPlatformOffCloud(
        "This run sets EXECUTOR_APPS_PLATFORM, and this scenario needs a Cloud built with the apps platform off.",
      ),
      local: na("Local's dashboard reads the app host only for format next."),
      "self-host": na("Self-host's today's page is selfHostAppsTodayPageRequests."),
    },
  },
  cloudAppsAddressTooLong: {
    fixtures: "actors",
    file: "cloud-apps-address-ready.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, an organisation whose app addresses would need a certificate name over 64 characters deploys a new-format app and is told its address failed, too long, with what to do, while a today's-format deploy's answer there carries no address",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local's addresses have no certificate of their own."),
      "self-host": na("Self-host's addresses have no certificate of their own."),
    },
  },
  selfHostAppsAddressReady: {
    fixtures: "actors",
    file: "self-host-apps-address-ready.spec.ts",
    newFormat: true,
    appOrigin: true,
    title:
      "on self-host, a new-format app with no page is told its own address and that it is ready, in its deploy answer and in the app host's answer about it, the address answers, and a today's-format deploy's answer is unchanged",
    targets: {
      "self-host": scheduled,
      local: na("The local scenario is localAppsAddressReady."),
      cloud: na("Cloud's readiness waits for its domain status: cloudAppsAddressReady."),
    },
  },
  localAppsAddressReady: {
    file: "local-apps-address-ready.spec.ts",
    newFormat: true,
    title:
      "on local, a new-format app with no page is told its own address and that it is ready, in its deploy answer and in the dashboard's answer about it, the address answers, and a today's-format deploy's answer is unchanged",
    targets: {
      local: scheduled,
      "self-host": na("The self-host scenario is selfHostAppsAddressReady."),
      cloud: na("Cloud's readiness waits for its domain status: cloudAppsAddressReady."),
    },
  },
  cloudAppsAddressReady: {
    fixtures: "actors",
    file: "cloud-apps-address-ready.spec.ts",
    newFormat: true,
    title:
      "on Executor Cloud, five brand-new organisations each deploy a first app with no page: the deploy answer says pending or ready and is right, the app host's answer turns ready, and the address then answers from outside, timed from the deploy through DNS, TLS and the app's own answer",
    targets: {
      cloud: appsPlatformCloud,
      local: na("Local's address is always ready: localAppsAddressReady."),
      "self-host": na("Self-host's address is always ready: selfHostAppsAddressReady."),
    },
  },
  selfHostAppsMcpAppsThroughPassThrough: {
    fixtures: "actors",
    file: "self-host-apps-mcp-apps-pass-through.spec.ts",
    newFormat: true,
    title:
      "on self-host, a member in an app's audience who linked their Gmail reaches its MCP Apps tool, page and call through the pass-through, and the call returns the member's messages, by header or by organization path, while a member outside the audience, no credential and a today's-format app are refused",
    targets: {
      "self-host": scheduled,
      local: na("The local scenario is localAppsMcpAppsThroughPassThrough."),
      cloud: na("Not yet run on Cloud."),
    },
  },
  localAppsPageBuilds: {
    file: "local-apps-pages.spec.ts",
    newFormat: true,
    title:
      "a new-format app's page build fails a deploy with Vite's own message, refuses a second package.json, and a page the deployer built is served as it is",
    targets: {
      local: scheduled,
      "self-host": na("The app host is wired into local Executor only so far."),
      cloud: na("The app host is wired into local Executor only so far."),
    },
  },
  localSkillsInputSchema: {
    file: "local-skills.spec.ts",
    title:
      "MCP skills accept exactly the inputs their advertised schema accepts, and every skills call the tool descriptions and Executor skills show succeeds",
    targets: {
      local: scheduled,
      "self-host": na(
        "Every product serves the same skills tool, descriptions and Executor skills from packages/mcp and app-templates; local reaches all three modes with one bearer.",
      ),
      cloud: na(
        "Every product serves the same skills tool, descriptions and Executor skills from packages/mcp and app-templates; local reaches all three modes with one bearer.",
      ),
    },
  },
  skillReadTelemetry: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "skill-read-telemetry.spec.ts",
    title: "hosted skill reads trace only the Executor app's own skill names",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Self-host runs the same hosted MCP options and skill routes; Cloud adds only its transport.",
      ),
      local: na("localSkillReadTelemetry covers Local's MCP and management API."),
    },
  },
  localSkillReadTelemetry: {
    file: "skill-read-telemetry.spec.ts",
    title: "Local skill reads trace only the Executor app's own skill names",
    targets: {
      local: scheduled,
      "self-host": na("skillReadTelemetry covers hosted skill reads."),
      cloud: na("Not run on Cloud: the hosted scenario skillReadTelemetry runs on self-host only."),
    },
  },
  wildcardRouteTelemetry: {
    fixtures: "actors",
    managementApps: ["owner"],
    file: "wildcard-route-telemetry.spec.ts",
    title: "hosted wildcard routes trace their template, not the path under it",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("localWildcardRouteTelemetry covers Local's wildcard routes."),
    },
  },
  localWildcardRouteTelemetry: {
    file: "wildcard-route-telemetry.spec.ts",
    title: "Local wildcard routes trace their template, not the path under it",
    targets: {
      local: scheduled,
      "self-host": na("wildcardRouteTelemetry covers hosted wildcard routes."),
      cloud: na("wildcardRouteTelemetry covers hosted wildcard routes."),
    },
  },
  localAppsCli: {
    file: "local-apps-cli.spec.ts",
    title: "apps CLI explains sign-in, creates from a directory and commits the current directory",
    targets: {
      local: scheduled,
      "self-host": na("The CLI's hosted path needs a browser OAuth login; local uses an API key."),
      cloud: na("The CLI's hosted path needs a browser OAuth login; local uses an API key."),
    },
  },
  localAppsCliFailures: {
    file: "local-apps-cli.spec.ts",
    title:
      "apps CLI reports the host's error code, status and fields as text and JSON, says when the CLI is out of date, refuses source over the limits or not UTF-8 before uploading, and reads EXECUTOR_HOST",
    targets: {
      local: scheduled,
      "self-host": na("The CLI's hosted path needs a browser OAuth login; local uses an API key."),
      cloud: na("The CLI's hosted path needs a browser OAuth login; local uses an API key."),
    },
  },
  localAppsCliPipedOutput: {
    file: "local-apps-cli.spec.ts",
    title:
      "apps CLI prints source larger than a pipe holds in full to a slow reader, and stops quietly for one that closes early",
    targets: {
      local: scheduled,
      "self-host": na("The CLI's hosted path needs a browser OAuth login; local uses an API key."),
      cloud: na("The CLI's hosted path needs a browser OAuth login; local uses an API key."),
    },
  },
  localAppsCliRelease: {
    file: "local-apps-cli.spec.ts",
    title:
      "apps CLI prints the host's apps release, requires --files, and deploys the documented two-file app; the local Executor app pins the same release",
    targets: {
      local: scheduled,
      "self-host": na("The CLI's hosted path needs a browser OAuth login; local uses an API key."),
      cloud: na("The CLI's hosted path needs a browser OAuth login; local uses an API key."),
    },
  },
  skillFolder: {
    fixtures: "actors",
    file: "skill-folder.spec.ts",
    title:
      "skill folders share one loader, ignore loose files and ui/, and respect explicit catalogs",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na(
        "Shared runtime behavior is covered on hosted targets; local MCP has its own skill scenario.",
      ),
    },
  },

  skillFolderValidation: {
    fixtures: "actors",
    file: "skill-folder-validation.spec.ts",
    title: "skill folders validate every selected document and honor empty overrides",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na(
        "Shared runtime behavior is covered on hosted targets; local MCP has its own skill scenario.",
      ),
    },
  },

  skillFolderPaths: {
    fixtures: "actors",
    file: "skill-folder-paths.spec.ts",
    title: "skill folders reject path traversal and duplicate catalogs",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na(
        "Shared runtime behavior is covered on hosted targets; local MCP has its own skill scenario.",
      ),
    },
  },
  dynamicSkills: {
    fixtures: "actors",
    file: "dynamic-skills.spec.ts",
    title: "dynamic skills refresh remote publications without redeployment",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na(
        "Shared runtime and HTTP behavior are covered on hosted targets; local MCP has its own skill scenario.",
      ),
    },
  },
  privateGithubSkills: {
    fixtures: "actors",
    file: "dynamic-skills.spec.ts",
    title:
      "GitHub skills read a private repository with the selected account's token, scoped to that account",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a loopback service; Cloud app Workers reach only public addresses."),
      local: na("Local runs apps through the same workerd runner and outbound as self-host."),
    },
  },
  cachedSkillsRefresh: {
    fixtures: "actors",
    file: "cached-skills.spec.ts",
    title: "a stale remote skill catalog is checked with one request before it is served",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na(
        "Shared runtime and HTTP behavior are covered on hosted targets; local MCP has its own skill scenario.",
      ),
    },
  },
  revalidatedSkills: {
    fixtures: "actors",
    file: "cached-skills.spec.ts",
    title:
      "a skill read without a revision gets a new publication at once and pinned reads keep theirs",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na(
        "Shared runtime and HTTP behavior are covered on hosted targets; local MCP has its own skill scenario.",
      ),
    },
  },
  cachedSkillsCustomCacheCancel: {
    fixtures: "actors",
    file: "cached-skills.spec.ts",
    title: "an app's own cache that abandons a GitHub skills load aborts its download",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na(
        "Shared runtime and HTTP behavior are covered on hosted targets; local MCP has its own skill scenario.",
      ),
    },
  },
  cachedSkills: {
    fixtures: "actors",
    file: "cached-skills.spec.ts",
    title: "remote skill catalogs are served from the app cache",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na(
        "Shared runtime and HTTP behavior are covered on hosted targets; local MCP has its own skill scenario.",
      ),
    },
  },
  appSkills: {
    fixtures: "actors",
    file: "app-skills.spec.ts",
    title: "bundled app skills remain authorized and pinned across versions",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario tests hosted membership; local skills are covered through MCP."),
    },
  },
  appSkillVersions: {
    fixtures: "actors",
    file: "app-skills.spec.ts",
    title: "app skill versions retain pinned history through updates and activation",
    targets: {
      "self-host": scheduled,
      cloud: sourceStorageCloud,
      local: na("This journey checks hosted skill authorization and versions."),
    },
  },
  scheduledBrowser: {
    file: "schedule-browser.spec.ts",
    title: "browser schedule controls enable, run, approve and pause a mutation",
    targets: {
      local: scheduled,
      "self-host": {
        status: "not-applicable",
        reason: "Shared UI exercised locally; hosted authority covered separately.",
      },
      cloud: {
        status: "not-applicable",
        reason: "Shared UI exercised locally; hosted authority covered separately.",
      },
    },
  },
  scheduleSourceRemoval: {
    fixtures: "actors",
    file: "hosted-schedule-browser.spec.ts",
    title: "schedules removed from app source are deleted when a version activates",
    targets: {
      cloud: scheduled,
      "self-host": scheduled,
      local: na("Local covers removal with run history and approvals in scheduledRuns."),
    },
  },
  hostedScheduleBrowser: {
    fixtures: "actors",
    file: "hosted-schedule-browser.spec.ts",
    title: "hosted schedule controls enable, run, approve and pause through the browser",
    targets: {
      cloud: scheduled,
      "self-host": scheduled,
      local: na("Local pairing drives the same shared controls in its own scenario."),
    },
  },
  scheduleDiscoveryStates: {
    fixtures: "actors",
    file: "hosted-schedule-browser.spec.ts",
    title: "schedule discovery distinguishes loading, failure and confirmed empty results",
    targets: {
      cloud: scheduled,
      "self-host": scheduled,
      local: na("The shared schedule view is exercised through the hosted API."),
    },
  },

  scheduleLoading: {
    fixtures: "actors",
    file: "hosted-schedule-browser.spec.ts",
    title: "schedule tab keeps its layout through metadata, settings and discovery loading",
    targets: {
      cloud: scheduled,
      "self-host": scheduled,
      local: na("The shared schedule view is exercised through the hosted API."),
    },
  },
  scheduleAccountSetup: {
    fixtures: "actors",
    file: "hosted-schedule-browser.spec.ts",
    title: "schedule discovery offers account setup without a false empty result",
    targets: {
      cloud: scheduled,
      "self-host": scheduled,
      local: na("The shared schedule view is exercised through the hosted account routes."),
    },
  },
  scheduleRestart: {
    file: "schedule-restart.spec.ts",
    title: "local restart coalesces overdue schedules and preserves pending approvals",
    targets: {
      local: scheduled,
      "self-host": na(
        "Restart scenario owns a local target; hosted authorization is tested separately.",
      ),
      cloud: na("A deployed cloud endpoint cannot be restarted by this local process controller."),
    },
  },
  legacyOrphanSchedules: {
    legacyStorage: true,
    file: "legacy-orphan-schedules.spec.ts",
    title: "legacy orphan schedules are paused without starving a live schedule",
    targets: {
      local: scheduled,
      "self-host": na(
        "Reaching the live schedule's due time needs the stopped-process clock, which only Local provides; both hosts run the same SDK scheduler.",
      ),
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
    },
  },
  legacyTargetlessConnections: {
    legacyStorage: true,
    file: "legacy-targetless-connections.spec.ts",
    title:
      "upgrading deletes connections stored without an app target and their sign-ins, and keeps targeted ones, which complete as user links when stored before scopes",
    targets: {
      local: scheduled,
      "self-host": na(
        "Self-host runs the same SDK step, with its product's access rows, in the hosted scenario.",
      ),
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
    },
  },
  savedOAuthClientsAmbiguous: {
    fixtures: "actors",
    legacyStorage: true,
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report" },
    file: "saved-oauth-clients-ambiguous.spec.ts",
    title:
      "The saved OAuth client data step reports why a client several providers hold is ambiguous, and whether its key names one holder",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
      local: na("Local has one owner; the step's ambiguity reading is shared with self-host."),
    },
  },
  oauthClientSharedIssuer: {
    fixtures: "actors",
    file: "oauth-clients-by-issuer.spec.ts",
    title:
      "One OAuth client registered for an authorization server is offered to and signs in every app that signs in there, whatever its provider definition, and an app that signs in at another server is neither offered it nor can name it",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Hosted client registration; local shares the SDK's client lookup."),
    },
  },
  oauthClientIssuerNewFormatRefusal: {
    fixtures: "actors",
    serverEnvironment: { EXECUTOR_APPS_PLATFORM: "true" },
    file: "oauth-clients-by-issuer.spec.ts",
    title:
      "On self-host, a new-format app whose provider signs in at another authorization server than a registered OAuth client is refused that client, and the refusal names both servers and says they differ",
    targets: {
      "self-host": scheduled,
      cloud: na("Uses a scoped loopback OAuth issuer."),
      local: na("Hosted client registration; local shares the SDK's client lookup."),
    },
  },
  unremovableWebhookRegistrations: {
    fixtures: "actors",
    legacyStorage: true,
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report" },
    file: "unremovable-webhook-registrations.spec.ts",
    title:
      "A webhook registration saved without its source account, which no removal can finish, is reported, then disabled for a person to remove at the provider, leaving healthy and merely stopping subscriptions as they were; running the step again changes nothing, and once confirmed the app can be removed",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
      local: na("Hosted app link routes; localUnremovableWebhookRegistrations covers local."),
    },
  },
  localUnremovableWebhookRegistrations: {
    legacyStorage: true,
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report" },
    file: "unremovable-webhook-registrations.spec.ts",
    title:
      "upgrading local reports a webhook registration saved without its source account, which no removal can finish, then disables it for a person to remove at the provider, leaving healthy and merely stopping subscriptions as they were, and once confirmed the app can be removed",
    targets: {
      local: scheduled,
      "self-host": na("Local app link routes; unremovableWebhookRegistrations covers self-host."),
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
    },
  },
  localUnremovableWebhookRegistrationsKept: {
    legacyStorage: true,
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report" },
    file: "unremovable-webhook-registrations.spec.ts",
    title:
      "upgrading local keeps a disabled unremovable webhook registration's saved accounts and the other subscriptions' rows as they were, and starting again with the step applied runs it no more and changes nothing",
    targets: {
      local: scheduled,
      "self-host": na("Local app link routes; unremovableWebhookRegistrations covers self-host."),
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
    },
  },
  localUnremovableWebhookRegistrationsReportAfter: {
    legacyStorage: true,
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report" },
    file: "unremovable-webhook-registrations.spec.ts",
    title:
      "a report after upgrading local has disabled an unremovable webhook registration finds nothing left to disable and changes nothing",
    targets: {
      local: scheduled,
      "self-host": na("Local app link routes; unremovableWebhookRegistrations covers self-host."),
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
    },
  },
  oauthClientIssuerMigration: {
    fixtures: "actors",
    legacyStorage: true,
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report" },
    file: "oauth-client-issuer-migration.spec.ts",
    title:
      "Upgrading OAuth clients stored per provider records each one's authorization server, merges an organization's clients holding the same details for one server into one with the union of their audiences, and leaves a client whose server is unknown offered to no sign-in",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
      local: na("Hosted audiences; the SDK step is shared with self-host."),
    },
  },
  savedOAuthClientsByIssuer: {
    fixtures: "actors",
    legacyStorage: true,
    serverEnvironment: { EXECUTOR_DATA_STEPS: "report" },
    file: "saved-oauth-clients-by-issuer.spec.ts",
    title:
      "Saved OAuth clients move by owner and authorization server: one owner's records for several providers collapse into one client, a record several owners hold goes to the owner its key names, and a record no key names stays",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
      local: na("Local has one owner; the step's owner resolution is shared with self-host."),
    },
  },
  legacyProfileUndeployedCopy: {
    legacyStorage: true,
    file: "legacy-profile-undeployed-copy.spec.ts",
    title:
      "a local profile of an app that was never deployed becomes an undeployed copy that keeps its account linked and runs with it once deployed",
    targets: {
      local: scheduled,
      "self-host": na(
        "Hosted saves a copy's links without reading its requirements; the hosted copy scenarios cover them.",
      ),
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
    },
  },
  legacyMcpProfileTargets: {
    legacyStorage: true,
    file: "legacy-mcp-profile-targets.spec.ts",
    title:
      "local MCP connections and grants that ran as a profile run as its accounts after upgrade",
    targets: {
      local: scheduled,
      "self-host": na(
        "Only Local keeps MCP connections in a separate MCP auth database with its own conversion.",
      ),
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
    },
  },
  legacyTargetlessHostedConnections: {
    fixtures: "actors",
    legacyStorage: true,
    file: "legacy-targetless-connections.spec.ts",
    title:
      "upgrading a hosted database deletes targetless connections with their access rows and then requires a target",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
      local: na("Local has no organization access rows; the local scenario covers its storage."),
    },
  },
  legacyProfileSchedules: {
    fixtures: "actors",
    legacyStorage: true,
    file: "legacy-profile-schedules.spec.ts",
    title:
      "a hosted member's profiles with other accounts upgrade to copies of the app that keep their schedules, link those accounts for that member and start with empty data",
    targets: {
      "self-host": scheduled,
      local: na("Hosted members and their profiles; local has one subject."),
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
    },
  },
  legacyProfileScheduleMerge: {
    fixtures: "actors",
    legacyStorage: true,
    file: "legacy-profile-schedules.spec.ts",
    title:
      "a hosted member's profile schedules with the same accounts merge with their history and run with each requirement's own accounts, and ones that would widen a many() requirement (whatever a disabled profile selected), lost their account or their member upgrade paused",
    targets: {
      "self-host": scheduled,
      local: na("Hosted members and their profiles; local has one subject."),
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
    },
  },
  legacyProfileCopyResumeRetry: {
    fixtures: "actors",
    legacyStorage: true,
    file: "legacy-profile-schedules.spec.ts",
    title:
      "a profile copy's schedule whose resume fails for storage stays paused with its copy still planned, and the next start resumes it but not again the ones the failed pass resumed",
    targets: {
      "self-host": scheduled,
      local: na("Hosted members and their profiles; local has one subject."),
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
    },
  },
  legacyProfileLinks: {
    fixtures: "actors",
    legacyStorage: true,
    managementApps: ["owner", "admin"],
    file: "legacy-profile-links.spec.ts",
    title:
      "hosted profiles upgrade to members' user links, each account linked to the requirement its profile selected it for",
    targets: {
      "self-host": scheduled,
      local: na(
        "Hosted members and their profiles; local has one subject, and its MCP profile targets scenario upgrades its profiles.",
      ),
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
    },
  },
  personalAccountsMigration: {
    fixtures: "actors",
    legacyStorage: true,
    file: "personal-accounts-migration.spec.ts",
    title:
      "upgrading hosted storage makes each shared account one member's own, keeping its app links serving everyone, removing other members' links to it, giving a departed creator's to the organization's owner, and refusing pending shared sign-ins",
    targets: {
      "self-host": scheduled,
      local: na("Local has no organization members or shared accounts."),
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
    },
  },
  personalAccountsAppLinkConversion: {
    fixtures: "actors",
    legacyStorage: true,
    file: "personal-accounts-migration.spec.ts",
    title:
      "upgrading hosted storage turns a member's user link to a shared account into an app link where the app takes that provider for everyone, deletes it where the app takes only user accounts, adds no duplicate app link, and records every change in its backup table",
    targets: {
      "self-host": scheduled,
      local: na("Local has no organization members or shared accounts."),
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
    },
  },
  legacyConnectionFailure: {
    legacyStorage: true,
    file: "legacy-connection-failure.spec.ts",
    title:
      "a connection whose recorded sign-in failure uses a retired reason stays readable and can sign in again",
    targets: {
      local: scheduled,
      "self-host": na(
        "Both hosts read connections through the same SDK; Local reaches the stored row without organization fixtures.",
      ),
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
    },
  },
  oauthRefreshRedirectUri: {
    legacyStorage: true,
    file: "oauth-refresh-redirect-uri.spec.ts",
    title:
      "OAuth refreshes repeat the callback the sign-in used, and a grant an earlier release saved without one still refreshes without it",
    targets: {
      local: scheduled,
      "self-host": na(
        "Both hosts refresh grants through the same SDK; Local reaches the stored grant without organization fixtures.",
      ),
      cloud: na(
        "Legacy rows need a runner-owned database; Cloud cases share one Worker and database.",
      ),
    },
  },
  hostedSchedules: {
    fixtures: "actors",
    file: "hosted-schedules.spec.ts",
    title: "hosted scheduled runs require current membership and browser approval",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local does not have organization memberships."),
    },
  },
  scheduledRunRedeploy: {
    fixtures: "actors",
    file: "scheduled-run-redeploy.spec.ts",
    title: "a scheduled run after a redeploy executes the new build",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local does not have organization memberships."),
    },
  },
  scheduledRuns: {
    file: "local-schedule-runs.spec.ts",
    title:
      "scheduled runs honor approval policy, browser review, overlap exclusion and removal from source",
    targets: {
      local: scheduled,
      "self-host": na(
        "Local cookie review and runner fixture; hosted roles are covered separately.",
      ),
      cloud: na("Local cookie review and runner fixture; hosted roles are covered separately."),
    },
  },
  schedules: {
    file: "local-schedules.spec.ts",
    title: "local app schedules are typed, paused by default and configurable",
    targets: {
      local: scheduled,
      "self-host": na("SDK route fixture; hosted scheduling has separate authority checks."),
      cloud: na("SDK route fixture; hosted scheduling has separate authority checks."),
    },
  },
  localScheduleReconcileChoices: {
    file: "local-schedule-accounts.spec.ts",
    title:
      "a local redeploy checks the local schedule against the app evaluated with the account linked to it, and keeps it while no account is linked",
    targets: {
      local: scheduled,
      "self-host": na("Local's single member; hosted members are covered separately."),
      cloud: na("Local's single member; hosted members are covered separately."),
    },
  },
  localScheduleTwoChoices: {
    file: "local-schedule-accounts.spec.ts",
    title:
      "the local Schedules tab enables, pauses, runs and removes the local copy, which runs with the linked account and needs one linked to run",
    targets: {
      local: scheduled,
      "self-host": na("Local dashboard pairing; hosted covers the shared view separately."),
      cloud: na("Local dashboard pairing; hosted covers the shared view separately."),
    },
  },
  localAppAccountAppLinks: {
    file: "local-app-account-app-links.spec.ts",
    title:
      "the local owner links, replaces and unlinks an app account that every call uses, a link outside its requirement's scope or provider is refused, and an app-linked account cannot be deleted",
    targets: {
      local: scheduled,
      "self-host": na("Local app link routes; hosted app links have their own scenarios."),
      cloud: na("Local app link routes; hosted app links have their own scenarios."),
    },
  },
  localAppAccountScopesUnique: {
    file: "local-app-account-app-links.spec.ts",
    title:
      "a local deploy declaring one requirement name as both an app and a user account is refused",
    targets: {
      local: scheduled,
      "self-host": na("Local app link routes; hosted app links have their own scenarios."),
      cloud: na("Local app link routes; hosted app links have their own scenarios."),
    },
  },
  localAppScheduleAppLinks: {
    file: "local-app-account-app-links.spec.ts",
    title:
      "a local app schedule runs with only the app's linked account and waits for one while none is linked",
    targets: {
      local: scheduled,
      "self-host": na("Local app link routes; hosted app links have their own scenarios."),
      cloud: na("Local app link routes; hosted app links have their own scenarios."),
    },
  },
  localAppAccountWebhook: {
    file: "local-app-account-app-links.spec.ts",
    title:
      "linking an account for everyone registers its local app-account webhook source without an actor, an account linked in both scopes stays that one source, and unlinking hands it back to the user, then removes it",
    targets: {
      local: scheduled,
      "self-host": na("Local app link routes; hosted app links have their own scenarios."),
      cloud: na("Local app link routes; hosted app links have their own scenarios."),
    },
  },
  localMcpAppAccountTools: {
    file: "local-app-account-app-links.spec.ts",
    title:
      "a local agent lists, reads, links, unlinks and connects app and user accounts with the Executor app's appAccounts tools, and a connection outside the requirement's scope is refused",
    targets: {
      local: scheduled,
      "self-host": na(
        "Not yet run on self-host for a today's-format app: no hosted scenario drives the appAccounts tools for one; selfHostAppsAgentAccountsList, selfHostAppsAgentAccountsConnect and selfHostAppsAgentAccountsLinkChecked drive them on self-host for a new-format app only.",
      ),
      cloud: na(
        "Not yet run on Cloud for a today's-format app: no hosted scenario drives the appAccounts tools for one; cloudAppsAgentAccountsList, cloudAppsAgentAccountsConnect and cloudAppsAgentAccountsLinkChecked drive them on Cloud for a new-format app only.",
      ),
    },
  },
  localManagedAppLinksFixed: {
    file: "local-app-account-app-links.spec.ts",
    title:
      "the local server's own Executor app keeps its managed account linked: unlinking, replacing or connecting its account through the dashboard or its tools is refused",
    targets: {
      local: scheduled,
      "self-host": na("Only local manages its own Executor app and account."),
      cloud: na("Only local manages its own Executor app and account."),
    },
  },
  localUserWebhookRequirements: {
    file: "local-app-account-app-links.spec.ts",
    title:
      "a local user-account webhook source serves only the requirements its account is linked to, among requirements of one provider, and registers and stops their webhooks as those links change",
    targets: {
      local: scheduled,
      "self-host": na(
        "Local app link routes; hosted user-account webhooks have their own scenario.",
      ),
      cloud: na("Local app link routes; hosted user-account webhooks have their own scenario."),
    },
  },
  localMcpLinkSwappedMidExecution: {
    file: "local-app-account-app-links.spec.ts",
    title:
      "a local scoped connection refuses a call that runs with an account linked in place of the granted one during an execution",
    targets: {
      local: scheduled,
      "self-host": na("Local app link routes; hosted app links have their own scenarios."),
      cloud: na("Local app link routes; hosted app links have their own scenarios."),
    },
  },
  localMcpLinkedAppAccount: {
    file: "local-app-account-app-links.spec.ts",
    title:
      "a local scoped connection calls a tool that uses an app-linked account, and MCP describes only the user accounts",
    targets: {
      local: scheduled,
      "self-host": na("Local app link routes; hosted app links have their own scenarios."),
      cloud: na("Local app link routes; hosted app links have their own scenarios."),
    },
  },
  mcp: {
    fixtures: "actors",
    file: "claude-mcp.spec.ts",
    title: "Claude Code connects through /mcp, browser authentication and a real tool call",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario tests hosted organization consent, which Local does not have."),
    },
  },
  localMcp: {
    file: "local-claude-mcp.spec.ts",
    title:
      "Claude Code connects to Local through /mcp, paired browser consent and a real tool call",
    targets: {
      local: scheduled,
      "self-host": na("Hosted consent is covered by the organization Claude Code scenario."),
      cloud: na("Hosted consent is covered by the organization Claude Code scenario."),
    },
  },
  connectedAgents: {
    fixtures: "actors",
    file: "connected-agents.spec.ts",
    title: "Members see the agents they connected over OAuth and revoking one ends its MCP access",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organization members or hosted OAuth consent."),
    },
  },
  connectedAgentsActivity: {
    fixtures: "actors",
    file: "connected-agents.spec.ts",
    title: "Connected agents list only usable agents, by last use, and each can be revoked",
    targets: {
      "self-host": scheduled,
      cloud: na("Advances the wall clock of a runner-owned product process."),
      local: na("Local has no organization members or hosted OAuth consent."),
    },
  },
  connectedAgentsReauthorize: {
    fixtures: "actors",
    file: "connected-agents.spec.ts",
    title:
      "Authorizing a client again revokes its idle grants, but not its live ones or another client's",
    targets: {
      "self-host": scheduled,
      cloud: na("Advances the wall clock of a runner-owned product process."),
      local: na("Local has no organization members or hosted OAuth consent."),
    },
  },
  connectedAgentsIdleExpiry: {
    fixtures: "actors",
    file: "connected-agents.spec.ts",
    title:
      "Grants idle for 30 days without a usable token are revoked; one with a valid refresh token is kept",
    targets: {
      "self-host": scheduled,
      cloud: na("Advances the wall clock of a runner-owned product process."),
      local: na("Local has no organization members or hosted OAuth consent."),
    },
  },
  toolCallLogReference: {
    fixtures: "actors",
    file: "tool-call-log.spec.ts",
    title:
      "A failed API tool call returns its log reference beside the error, and an admin finds that call without its arguments or result, or the name of a tool the app does not have",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organization tool call log."),
    },
  },
  toolCallLogMcp: {
    fixtures: "actors",
    file: "tool-call-log.spec.ts",
    title:
      "MCP call and execute return each failed call's log reference beside the unchanged error, and a program's calls share a run and a session",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organization tool call log."),
    },
  },
  toolCallLogScopedAgent: {
    fixtures: "actors",
    file: "tool-call-log.spec.ts",
    title:
      "An OAuth agent's calls through a scoped connection are logged with its grant and connection, both filters find them, and the connection without the Executor app cannot read the log",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organization tool call log."),
    },
  },
  toolCallLogApprovals: {
    fixtures: "actors",
    file: "tool-call-log.spec.ts",
    title:
      "A call that waits for approval is one log row, read as waiting and then as approved or denied with who answered",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organization tool call log."),
    },
  },
  toolCallLogAuthorization: {
    fixtures: "actors",
    file: "tool-call-log.spec.ts",
    title:
      "Members read only their own logged calls and find nothing of another member's; owners and admins read all, and an API key reads as the person who holds it",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organization tool call log."),
    },
  },
  toolCallLogAgentReads: {
    fixtures: "actors",
    file: "tool-call-log.spec.ts",
    managementApps: ["admin"],
    title:
      "An agent signed in over MCP reads the tool call log through the Executor app with each call's running time: a member's agent sees only that member's calls, an admin's agent sees everyone's",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organization tool call log."),
    },
  },
  toolCallLogExpiry: {
    fixtures: "actors",
    legacyStorage: true,
    file: "tool-call-log.spec.ts",
    title:
      "A lapsed approval reads as expired from its deadline and the prune marks it, and logged calls older than 30 days are not found and the prune deletes them",
    targets: {
      "self-host": scheduled,
      cloud: na("Advances the wall clock of a runner-owned product process."),
      local: na("Local has no organization tool call log."),
    },
  },
  toolCallLogApprovedAtDeadline: {
    fixtures: "actors",
    legacyStorage: true,
    file: "tool-call-log.spec.ts",
    title:
      "An approval answered in time replaces the expiry the prune marked on its call while the call was still running",
    targets: {
      "self-host": scheduled,
      cloud: na("Writes to a runner-owned product database."),
      local: na("Local has no organization tool call log."),
    },
  },
  toolCallLogWriteFailure: {
    fixtures: "actors",
    legacyStorage: true,
    file: "tool-call-log.spec.ts",
    title: "Tool calls end normally, without a reference, when the tool call log cannot be written",
    targets: {
      "self-host": scheduled,
      cloud: na("Installs a storage fault in a runner-owned product database."),
      local: na("Local has no organization tool call log."),
    },
  },
  toolCallLogPersonalAccounts: {
    fixtures: "actors",
    file: "tool-call-log.spec.ts",
    title:
      "Owners and admins see a member's personal account on their calls only as a personal account and cannot search by its name; the member sees and finds it",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organization tool call log."),
    },
  },
  toolCallLogWithheldApp: {
    fixtures: "actors",
    file: "tool-call-log.spec.ts",
    title:
      "A member who can no longer use an app reads their calls to it without its name, while admins still see it",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organization tool call log."),
    },
  },
  toolCallLogErrorContract: {
    fixtures: "actors",
    file: "tool-call-log.spec.ts",
    title:
      "Every error tools/call and tools/run declare keeps its status and body, adding only the optional reference",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organization tool call log."),
    },
  },
  toolCallLogSlowWrite: {
    fixtures: "actors",
    legacyStorage: true,
    file: "tool-call-log.spec.ts",
    title:
      "A slow tool call log write does not hold up a successful call, whose row appears after it, and a failed call's reference leads to its row",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Installs a storage fault in a runner-owned product database; toolCallLogSlowWriteCloud covers Cloud.",
      ),
      local: na("Local has no organization tool call log."),
    },
  },
  toolCallLogSlowWriteCloud: {
    fixtures: "actors",
    file: "tool-call-log.spec.ts",
    title:
      "On Cloud a slow tool call log write does not hold up a successful call, and a failed call waits at most its bound and returns no reference",
    targets: {
      "self-host": na(
        "Self-host's database cannot be slowed without stopping it; toolCallLogSlowWrite covers self-host.",
      ),
      cloud: managedCloud,
      local: na("Local has no organization tool call log."),
    },
  },
  toolCallLogPage: {
    fixtures: "actors",
    file: "tool-call-log-page.spec.ts",
    title:
      "Admins filter the Activity page by status and member from the address, open a call by its pasted reference and narrow to its run",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organization tool call log."),
    },
  },
  toolCallLogPageRefreshFailure: {
    fixtures: "actors",
    file: "tool-call-log-page.spec.ts",
    title:
      "When reading the Activity page's calls again fails, the calls already read stay under the failure, and trying again reads them",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organization tool call log."),
    },
  },
  toolCallLogPageMember: {
    fixtures: "actors",
    file: "tool-call-log-page.spec.ts",
    title:
      "Members see only their own calls on the Activity page, with no member filter and no other member's reference",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organization tool call log."),
    },
  },
  toolCallLogRunner: {
    fixtures: "actors",
    file: "tool-call-log-page.spec.ts",
    title: "The tool runner shows a failed run's call reference, which opens the call in Activity",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local's tool runner has no call log."),
    },
  },
  mcpStaleRefresh: {
    fixtures: "actors",
    file: "mcp-oauth-refresh.spec.ts",
    title: "A sibling MCP client refreshing a rotated grant keeps every instance signed in",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario tests hosted organization consent, which Local does not have."),
    },
  },
  mcpLateRefreshReuse: {
    fixtures: "actors",
    file: "mcp-oauth-refresh.spec.ts",
    title:
      "A rotated MCP refresh token replayed after the access-token hour is refused alone, and more than a day after its rotation ends every copy",
    targets: {
      "self-host": scheduled,
      cloud: na("Advances the wall clock of a runner-owned product process."),
      local: na("This scenario tests hosted organization consent, which Local does not have."),
    },
  },
  mcpOfflineGrantOutlivesSession: {
    fixtures: "actors",
    file: "mcp-oauth-refresh.spec.ts",
    title:
      "An MCP client with offline access keeps working after the browser session that approved it expires",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Advances the wall clock of a runner-owned product process; bearerAuthRefusals covers Cloud's stored states.",
      ),
      local: na("Local's own scenario is localMcpOfflineGrantOutlivesSession."),
    },
  },
  mcpProtocol: {
    fixtures: "actors",
    file: "mcp-server.spec.ts",
    title: "MCP OAuth grants support discovery, execution, refresh and revocation",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario tests hosted organization consent, which Local does not have."),
    },
  },
  mcpOAuthWithoutResource: {
    fixtures: "actors",
    file: "mcp-server.spec.ts",
    title: "MCP OAuth without a resource parameter grants the plain /mcp URL",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local's consent is covered by localMcpOAuthWithoutResource."),
    },
  },
  mcpSkills: {
    managementApps: ["owner"],
    fixtures: "actors",
    file: "mcp-server.spec.ts",
    title: "MCP skills expose pinned instructions and obey live OAuth grant restrictions",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("This scenario tests hosted organization consent, which Local does not have."),
    },
  },
  mcpSkillsExtension: {
    managementApps: ["owner"],
    fixtures: "actors",
    file: "mcp-skills-extension.spec.ts",
    title:
      "MCP clients list and read every skill of the apps a member can see through the Skills extension, and never another member's private app's or one their grant excludes",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("Local has one operator; localMcpSkillsExtension covers its connections."),
    },
  },
  mcpSkillsExtensionExecutorEdits: {
    managementApps: ["owner"],
    fixtures: "actors",
    file: "mcp-skills-extension.spec.ts",
    title: "The Skills extension serves the skills of an organization's own edited Executor app",
    targets: {
      "self-host": scheduled,
      cloud: managedCloud,
      local: na("Local's Executor app is the host's; it has no organization of its own."),
    },
  },
  mcpSkillsExtensionStalledLoad: {
    managementApps: ["owner"],
    fixtures: "actors",
    file: "mcp-skills-extension.spec.ts",
    title:
      "Repeated Skills extension listings by two members ask an app whose skill source never answers once, and share nothing between them",
    targets: {
      "self-host": scheduled,
      cloud: na("Its app fetches a loopback service, which only self-host lets app code reach."),
      local: na("Its app fetches a loopback service, which only self-host lets app code reach."),
    },
  },
  mcpSkillsExtensionLoadsTogether: {
    managementApps: ["owner"],
    fixtures: "actors",
    file: "mcp-skills-extension.spec.ts",
    title:
      "A Skills extension listing waits once for all its apps, and the loads still waiting for their turn finish after it and are served by a later listing",
    targets: {
      "self-host": scheduled,
      cloud: na("Its apps fetch a loopback service, which only self-host lets app code reach."),
      local: na("Its apps fetch a loopback service, which only self-host lets app code reach."),
    },
  },
  localMcpSkillsExtension: {
    file: "mcp-skills-extension.spec.ts",
    title:
      "Local MCP serves every app's skills through the Skills extension, and a scoped connection only its app's",
    targets: {
      local: scheduled,
      "self-host": na("Hosted members are covered by mcpSkillsExtension."),
      cloud: na("Hosted members are covered by mcpSkillsExtension."),
    },
  },
  organizationRemoval: {
    fixtures: "actors",
    file: "organization-removal.spec.ts",
    title: "Owners delete an organization with every app, account and membership it holds",
    targets: {
      cloud: scheduled,
      "self-host": na(
        "Self-host has a single instance organization and does not expose organization deletion.",
      ),
      local: na("Local has no hosted organizations."),
    },
  },
  userRemoval: {
    fixtures: "actors",
    file: "user-removal.spec.ts",
    title:
      "A person deletes their own user with the organizations only they belong to, leaves the others, and the only owner of a shared organization is refused; the Executor app and API keys can delete neither",
    targets: {
      cloud: scheduled,
      "self-host": na("Self-host users are managed by the instance operator."),
      local: na("Local has no hosted users."),
    },
  },
  organizationRemovalWorkflowRefusal: {
    fixtures: "actors",
    file: "organization-removal.spec.ts",
    title:
      "Cloud refuses to remove an organization while one of its app workflows runs, and removes it once the run is terminated",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host has a single instance organization and no organization removal."),
      local: na("Local has no hosted organizations and serves no owner removal."),
    },
  },
  organizationRemovalRevocation: {
    fixtures: "actors",
    file: "organization-removal-revocation.spec.ts",
    title:
      "Removing an organization revokes the refresh token of each of its OAuth accounts at the service once",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host has a single instance organization and no organization removal."),
      local: na("Local has no hosted organizations."),
    },
  },
  organizationRemovalRevocationBudget: {
    fixtures: "actors",
    file: "organization-removal-revocation.spec.ts",
    title:
      "Removing an organization whose service never answers revocations finishes within its revocation budget and records how many OAuth grants it did not revoke",
    targets: {
      cloud: revocationBudgetCloud,
      "self-host": na("Self-host has a single instance organization and no organization removal."),
      local: na("Local has no hosted organizations."),
    },
  },
  organizationRemovalRecovery: {
    fixtures: "actors",
    file: "organization-removal-recovery.spec.ts",
    title:
      "Cloud starts organization removals whose Workflow start stalled from the recovery alarm without cron, past a full page of older tombstones, keeps the alarm for a removal that arms during a run, and stops it once none is pending",
    targets: {
      cloud: managedCloud,
      "self-host": na("Self-host has a single instance organization and no organization removal."),
      local: na("Local has no hosted organizations."),
    },
  },
  hosted: {
    fixtures: "actors",
    file: "hosted-shared.spec.ts",
    title: "hosted roles, account connection, discovery and invocation agree",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no hosted organizations or membership roles."),
    },
  },
  personalAccountLinks: {
    fixtures: "actors",
    file: "hosted-shared.spec.ts",
    title:
      "a saved account stays its owner's: no connection creates a shared one, and other members, the organization's owner included, cannot read it, link it or run calls with it",
    targets: {
      "self-host": scheduled,
      cloud: scheduled,
      local: na("Local has no organization members."),
    },
  },
  remoteMcp: {
    fixtures: "actors",
    file: "hosted-shared.spec.ts",
    title: "a public remote MCP server imports, discovers tools and calls one end to end",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud egress refuses loopback MCP hosts; remoteMcpCloudflare imports a real public server on Cloud.",
      ),
      local: na("This scenario tests the hosted custom-import endpoint and organization roles."),
    },
  },
  remoteMcpCloudflare: {
    fixtures: "actors",
    file: "hosted-shared.spec.ts",
    title: "Cloud imports Cloudflare's public docs MCP server, discovers tools and calls one",
    targets: {
      cloud: scheduled,
      "self-host": na(
        "remoteMcp covers the journey on self-host against a loopback server, so pull requests never depend on a third-party service.",
      ),
      local: na("This scenario tests the hosted custom-import endpoint and organization roles."),
    },
  },
  password: {
    fixtures: "actors",
    file: "hosted.spec.ts",
    title: "self-host password login opens the owner and member dashboards",
    targets: {
      "self-host": scheduled,
      cloud: na(
        "Cloud uses email codes, passkeys and social sign-in instead of self-host passwords.",
      ),
      local: na("Local uses device pairing instead of password login."),
    },
  },
  selfHostAccountRemovalStatements: {
    fixtures: "actors",
    file: "self-host-account-removal-statements.spec.ts",
    newFormat: true,
    title:
      "on self-host removing an account no new-format app has linked makes the statements it made before the app platform, and one more: an indexed read of new-format links inside the removal's own transaction",
    targets: {
      "self-host": scheduled,
      local: na(
        "Local Executor has no organization accounts API; self-host runs the shared removal.",
      ),
      cloud: na(
        "Cloud with the app platform off makes no read at all; this pins the count where it is wired.",
      ),
    },
  },
  scale: {
    fixtures: "actors",
    file: "hosted.spec.ts",
    title: "concurrent owners and admins save every account of a 300-account inventory",
    targets: {
      "self-host": scheduled,
      cloud: {
        status: "not-run",
        reason: "Requires dedicated cloud load capacity; shared test-stage databases are excluded.",
      },
      local: na("This workload tests hosted organization accounts and administrator roles."),
    },
  },
  telemetry: {
    fixtures: "actors",
    file: "hosted.spec.ts",
    title: "real requests reach the collector with correlated server spans",
    targets: {
      "self-host": scheduled,
      cloud: na("Cloud exports to Axiom; this test checks the self-host collector."),
      local: na("This test checks hosted organization routes and self-host service spans."),
    },
  },
  local: {
    file: "local.spec.ts",
    title: "local pairing opens the dashboard and the one-use link cannot be replayed",
    targets: {
      local: scheduled,
      "self-host": na("Self-host uses hosted sign-in rather than local device pairing."),
      cloud: na("Cloud uses hosted sign-in rather than local device pairing."),
    },
  },
  productPortReserved: {
    file: "product-port.spec.ts",
    title: "A stopped product's port stays reserved, so it starts again on its own origin",
    targets: {
      "self-host": scheduled,
      local: na("Local and self-host products take their ports from the same reservations."),
      cloud: na("A local Cloud's ports are fixed for its whole run; it does not restart."),
    },
  },
  localStartupRecovery: {
    file: "local-startup-recovery.spec.ts",
    title: "local startup can recover after a real port conflict",
    targets: {
      local: scheduled,
      "self-host": na(
        "This case exercises the runner's Local process control and readiness protocol.",
      ),
      cloud: na("This case exercises the runner's Local process control and readiness protocol."),
    },
  },
  localShutdown: {
    file: "local-shutdown.spec.ts",
    title:
      "local server stops promptly when its whole process group is signalled and keeps its last write",
    targets: {
      local: scheduled,
      "self-host": na(
        "The self-host image runs its collector as a workerd actor, not a child process.",
      ),
      cloud: na("Cloud runs no local server process."),
    },
  },
  localShutdownRemoteMetrics: {
    file: "local-shutdown.spec.ts",
    title: "local server waits for a slow remote metrics collector to acknowledge its final batch",
    targets: {
      local: scheduled,
      "self-host": na("Only the local server bounds its bundled collector's final flush."),
      cloud: na("Cloud runs no local server process."),
    },
  },
  cloud: {
    file: "cloud.spec.ts",
    title: "cloud endpoint is healthy and protects the signed-out viewer",
    targets: {
      cloud: scheduled,
      "self-host": na("This test checks Cloud's email-code sign-in UI."),
      local: na("This test checks Cloud's hosted sign-in and viewer routes."),
    },
  },
  enrollmentRefresh: {
    file: "enrollment-refresh.spec.ts",
    title: "Cloud passkey enrollment retains errors and focus during session refresh",
    targets: cloudOnboarding,
  },
  cloudChangeEmail: {
    file: "cloud-change-email.spec.ts",
    title: "Cloud changes a user's email only after the current and new addresses return codes",
    targets: cloudOnboarding,
  },
});

export type CloudMode =
  | "managed"
  | "attached"
  | "rate-limited"
  | "rolled-back"
  | "oauth-proxy-preview"
  | "revocation-budget"
  | "empty-release-notes"
  | "fix-release-notes"
  | "feature-release-notes";

const cloudRuntimeReasons = {
  managed: "Requires the managed local Cloud target and its local collectors.",
  attached: "Requires a deployed Cloud target with Cloudflare's placement and runtime limits.",
  "rate-limited":
    "Requires a managed local Cloud with the per-address auth limit on: e2e:cloud --auth-rate-limit.",
  "rolled-back":
    "Requires a managed local Cloud with its rollback switch on: e2e:cloud --rollback.",
  "oauth-proxy-preview":
    "Requires a managed test stage signing in through a second local Cloud's OAuth proxy: e2e:cloud --oauth-proxy-preview.",
  "revocation-budget":
    "Requires a managed local Cloud with organization removal's revocation budget shortened: e2e:cloud --removal-revocation-budget.",
  "empty-release-notes":
    "Requires a managed local Cloud whose dashboard is built with an empty notes file: e2e:cloud --release-notes empty.",
  "fix-release-notes":
    "Requires a managed local Cloud whose dashboard is built with notes that are all fixes: e2e:cloud --release-notes fixes.",
  "feature-release-notes":
    "Requires a managed local Cloud whose dashboard is built with notes whose newest is a feature: e2e:cloud --release-notes feature.",
} as const;

export const deployedSuitePattern =
  "^(?!.*(?:Claude Code connects|Cloud compiler memory failures))";

const plans: ReadonlyArray<typeof TestPlan.Type> = Object.values(scenarios);

export const scenariosForSuite = (
  suite: "all" | "hosted",
  cloudMode: CloudMode = "managed",
): ReadonlyArray<typeof TestPlan.Type> =>
  plans
    .filter(
      (scenario) =>
        suite === "all" ||
        (scenario.targets["self-host"].status === "scheduled" &&
          scenario.targets.cloud.status === "scheduled"),
    )
    .map((scenario): typeof TestPlan.Type => {
      const cloud = scenario.targets.cloud;
      if (cloud.status !== "scheduled") return scenario;
      const runs =
        cloud.runtime === undefined
          ? cloudMode !== "rate-limited" &&
            cloudMode !== "rolled-back" &&
            cloudMode !== "oauth-proxy-preview" &&
            cloudMode !== "revocation-budget" &&
            cloudMode !== "empty-release-notes" &&
            cloudMode !== "fix-release-notes" &&
            cloudMode !== "feature-release-notes"
          : cloud.runtime === cloudMode;
      return runs
        ? scenario
        : {
            ...scenario,
            targets: {
              ...scenario.targets,
              cloud: na(
                cloud.runtime === undefined
                  ? cloudMode === "rolled-back"
                    ? "Runs on Cloud with sign-in on app., without the rollback switch."
                    : cloudMode === "oauth-proxy-preview"
                      ? "Runs on Cloud as the OAuth proxy's production, not on a stage signing in through it."
                      : cloudMode === "revocation-budget"
                        ? "Runs on Cloud with organization removal's deployed revocation budget."
                        : cloudMode === "empty-release-notes" ||
                            cloudMode === "fix-release-notes" ||
                            cloudMode === "feature-release-notes"
                          ? "Runs on Cloud built with the fixed test notes."
                          : "Runs on Cloud without the per-address auth limit."
                  : cloudRuntimeReasons[cloud.runtime],
              ),
            },
          };
    });

export const filesForTarget = (
  target: typeof Target.Type,
  suite: "all" | "hosted",
  cloudMode: CloudMode = "managed",
  filter = "",
) => [
  ...new Set(
    scenariosForSuite(suite, cloudMode)
      .filter(
        (scenario) =>
          scenario.targets[target].status === "scheduled" &&
          new RegExp(filter).test(scenario.title),
      )
      .map((scenario) => `e2e/tests/${scenario.file}`),
  ),
];

export const patternForTarget = (
  target: typeof Target.Type,
  suite: "all" | "hosted",
  filter: string,
  cloudMode: CloudMode = "managed",
): string => {
  const selected = new RegExp(filter);
  const titles = scenariosForSuite(suite, cloudMode)
    .filter(
      (scenario) =>
        scenario.targets[target].status === "scheduled" && selected.test(scenario.title),
    )
    .map((scenario) => scenario.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (titles.length === 0) return "(?!)";
  return `^(?:[\\s\\S]* )?(?:${titles.join("|")})$`;
};
