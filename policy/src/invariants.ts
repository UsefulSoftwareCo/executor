import type { Invariant } from "./contracts/test.ts";

export const invariants = {
  "local-helper-lifetime-idle": {
    file: "apps/local/server/test/helper-lifetime.test.ts",
    rule: "An idle server releases its app runtime after a hard kill.",
    whyNoSurface: "Only the operating system shows which helper processes survive a crash.",
    imports: ["../testing/helper-lifetime.ts"],
  },
  "local-helper-lifetime-busy": {
    file: "apps/local/server/test/helper-lifetime.test.ts",
    rule: "A hard kill ends the app runtime even while a tool waits for a response.",
    whyNoSurface: "Only the operating system shows which helper processes survive a crash.",
    imports: ["../testing/helper-lifetime.ts"],
  },
  "local-helper-lifetime-starting": {
    file: "apps/local/server/test/helper-lifetime.test.ts",
    rule: "A hard kill during startup releases the app runtime before readiness.",
    whyNoSurface: "Only the operating system shows which helper processes survive a crash.",
    imports: ["../testing/helper-lifetime.ts"],
  },
  "local-helper-lifetime-collector": {
    file: "apps/local/server/test/helper-lifetime.test.ts",
    rule: "The collector launcher stops its child when the server dies.",
    whyNoSurface: "Only the operating system shows which helper processes survive a crash.",
    imports: ["../testing/helper-lifetime.ts"],
  },
  "local-helper-lifetime-strangers": {
    file: "apps/local/server/test/helper-lifetime.test.ts",
    rule: "A restart spares unrelated orphans with the same name, open storage or a reused server PID.",
    whyNoSurface:
      "Only the operating system shows whether a restart preserves each original process and start time.",
    imports: ["../testing/helper-lifetime.ts"],
  },
  "local-helper-lifetime-reused-pid": {
    file: "apps/local/server/test/helper-lifetime.test.ts",
    rule: "An unrelated process with the old server's PID and a different start time cannot block takeover.",
    whyNoSurface:
      "Only the operating system shows whether a restart preserves each original process and start time.",
    imports: ["../testing/helper-lifetime.ts"],
  },
  "local-helper-lifetime-isolation": {
    file: "apps/local/server/test/helper-lifetime.test.ts",
    rule: "When two servers die, restarting one ends only the helpers holding its own data open.",
    whyNoSurface: "Only the operating system shows which helper processes survive a crash.",
    imports: ["../testing/helper-lifetime.ts"],
  },
  "local-helper-lifetime-takeover": {
    file: "apps/local/server/test/helper-lifetime.test.ts",
    rule: "Taking over a dead server's lock ends its previous app runtime and keeps the other server's runtime.",
    whyNoSurface: "Only the operating system shows which helper processes survive a crash.",
    imports: ["../testing/helper-lifetime.ts"],
  },

  "hosted-provisioning-waiting-is-no-failure": {
    file: "apps/hosted/server/test/provisioning-trace.test.ts",
    rule: "A manager's setup that starts before the team's is finished waits: it is tried again, and the trace does not count it as a failure.",
    whyNoSurface: "It shows only in Executor's own traces.",
    imports: [
      "../src/implementation/provisioning.ts",
      "../testing/executor-app-links.ts",
      "../testing/provisioning-trace.ts",
    ],
  },
  "hosted-provisioning-warns-only-of-failures": {
    file: "apps/hosted/server/test/provisioning-trace.test.ts",
    rule: "A self-hosted server's log warns of a setup step that failed, with the kind of its error. It does not warn of a step that waits for the team's setup. Both are tried again.",
    whyNoSurface: "It shows only in the server's log.",
    imports: [
      "../src/implementation/provisioning.ts",
      "../testing/executor-app-links.ts",
      "../testing/provisioning-trace.ts",
    ],
  },
  "hosted-provisioning-failures-say-their-kind": {
    file: "apps/hosted/server/test/provisioning-trace.test.ts",
    rule: "A setup step that fails is tried again, and the trace counts it as a failure with the kind of its error and nothing else from it.",
    whyNoSurface: "It shows only in Executor's own traces.",
    imports: [
      "../src/implementation/provisioning.ts",
      "../testing/executor-app-links.ts",
      "../testing/provisioning-trace.ts",
    ],
  },
  "hosted-provisioning-shared-accounts-need-no-key": {
    file: "apps/hosted/server/test/provisioning-trace.test.ts",
    rule: "When an organization's Executor app uses one shared account, a new manager's setup finishes at the first try, and that manager can use the app with the shared account like everyone else. It makes no key.",
    whyNoSurface: "No surface shows how often a setup was tried.",
    imports: [
      "../src/implementation/provisioning.ts",
      "../testing/executor-app-links.ts",
      "../testing/provisioning-trace.ts",
    ],
  },
  "redirect-target-is-where-the-browser-goes": {
    file: "packages/utils/test/redirect-target.test.ts",
    rule: "The redirect check reports the origin a browser would open for a value, relative or absolute, and refuses a value it cannot settle. Ordinary paths, trusted hosts and loopback addresses pass unchanged.",
    whyNoSurface:
      "Each flow that redirects checks only the values its own page produces; the rule over every spelling can only be stated over the check.",
    imports: ["../src/redirect-target.ts"],
  },
  "hosted-auth-redirects-stay-on-trusted-origins": {
    file: "apps/hosted/server/test/auth-redirects.test.ts",
    rule: "The sign-in endpoints Cloud and self-host share send a browser only to a page on the host or a trusted origin, and refuse a request that names anywhere else.",
    whyNoSurface:
      "The dashboard only ever asks for its own pages, so no journey can name another target.",
    imports: ["../testing/auth-host.ts"],
  },
  "cloud-proxied-sign-in-returns-to-trusted-origins": {
    file: "apps/hosted/cloud/test/oauth-proxy-guard.test.ts",
    rule: "Production reads the state Better Auth's OAuth proxy writes, returns the sign-in to a trusted deployment, and refuses a state it cannot read or whose redirects leave the trusted origins.",
    whyNoSurface:
      "Only a second deployment holding the proxy secret can write the state, and local Cloud signs in without the proxy.",
    imports: [
      "../src/implementation/oauth-proxy-guard.ts",
      "better-auth",
      "better-auth/api",
      "better-auth/plugins/oauth-proxy",
    ],
  },
  "cloud-callback-location-is-trusted": {
    file: "apps/hosted/cloud/test/oauth-proxy-guard.test.ts",
    rule: "A social sign-in callback redirects only to its own host or a trusted origin, whichever way the address is written.",
    whyNoSurface:
      "Sign-in refuses such a target before it reaches a callback, so only a stand-in plugin can produce one.",
    imports: [
      "../src/implementation/oauth-proxy-guard.ts",
      "better-auth",
      "better-auth/api",
      "better-auth/plugins/oauth-proxy",
    ],
  },
  "public-export-merges-a-ported-head": {
    file: "ci/test/public-ports.test.ts",
    rule: "The public export merges an open public pull request at its head when a port records that head. A pull request no port records, or one that is not open, is left alone.",
    whyNoSurface:
      "The result shows only on the public repository after a merge to main, where a wrong choice cannot be taken back.",
    imports: ["../src/contracts/public-ports.ts"],
  },
  "public-export-leaves-unported-commits-out": {
    file: "ci/test/public-ports.test.ts",
    rule: "When a public pull request has moved past every head its ports record, the public export is offered only those heads, newest first, and never the unported head.",
    whyNoSurface:
      "The result shows only on the public repository after a merge to main, where a wrong choice cannot be taken back.",
    imports: ["../src/contracts/public-ports.ts"],
  },
  "release-lookup-reads-every-page": {
    file: "ci/test/published-releases.test.ts",
    rule: "The publisher finds a release by its tag wherever GitHub lists it, however many newer releases come first, and finds none only when no page holds the tag.",
    whyNoSurface:
      "The rehearsal repository holds too few releases to fill a page, so a rehearsed publication cannot tell a lookup that stops after the first one.",
    imports: ["../src/implementation/published-releases.ts"],
  },
  "cloud-flat-addresses-keep-working-ones": {
    file: "apps/hosted/cloud/test/flat-app-addresses.test.ts",
    rule: "With flat app addresses on, an organization created or renamed since gets them and no DNS record. Every other organization keeps its record and its addresses, even if the row that notes the record is missing. With them off, every organization has a record.",
    whyNoSurface:
      "Only a deployed Cloud has the DNS records. A visitor sees one address either way, and no surface can lose a row or a journal.",
    imports: [
      "../src/implementation/app-domain-records.ts",
      "../src/implementation/app-domain-stack.ts",
      "@executor-js/hosted-server/organization",
      "effect/sql",
      "fumadb-effect/pglite",
    ],
  },
  "apps-publish-from-actions": {
    file: "ci/test/apps-published.test.ts",
    rule: "Only the Apps publish job on main may publish apps to npm. A local rehearsal or a comparison without publication can still inspect the staged package.",
    whyNoSurface: "The release script runs before packaging and outside every product surface.",
    imports: ["@executor-js/lab/patched-copy", "@executor-js/test-policy", "@effect/platform-node"],
  },
  "npm-publish-recovers-with-stored-token": {
    file: "ci/test/npm-publish.test.ts",
    rule: "When npm accepts the job's identity and then refuses the publish as not allowed, the publisher tries once more with only the stored token. Without a token, or when the token is refused too, it fails with npm's own errors.",
    whyNoSurface:
      "npm accepts the identity only of the jobs its packages name and does not fail on demand, so only a stand-in registry can refuse, hang or drop a publish. The test drives the real npm client.",
    imports: ["../src/implementation/npm-publish.ts", "@effect/platform-node", "node:http"],
  },
  "npm-publish-sends-an-unclear-publish-once": {
    file: "ci/test/npm-publish.test.ts",
    rule: "After a timeout, a dropped connection, a server error or any other answer that is not a refusal, the publisher never sends the version again. When the registry then holds the archive it sent under the right tag, the version is published.",
    whyNoSurface:
      "npm accepts the identity only of the jobs its packages name and does not fail on demand, so only a stand-in registry can refuse, hang or drop a publish. The test drives the real npm client.",
    imports: ["../src/implementation/npm-publish.ts", "@effect/platform-node", "node:http"],
  },
  "npm-publish-trusts-only-its-own-archive-and-tag": {
    file: "ci/test/npm-publish.test.ts",
    rule: "After an unclear answer, a version the registry does not serve, holds with another archive or names under another tag is not taken as published, and the publisher fails with npm's own error.",
    whyNoSurface:
      "npm accepts the identity only of the jobs its packages name and does not fail on demand, so only a stand-in registry can refuse, hang or drop a publish. The test drives the real npm client.",
    imports: ["../src/implementation/npm-publish.ts", "@effect/platform-node", "node:http"],
  },
  "cloud-retired-test-addresses-skip-the-database": {
    file: "apps/hosted/cloud/test/retired-test-addresses.test.ts",
    rule: "Cloud answers 404 for an app address under a generated test stage's name before any handler or database lookup runs. Every other address, including those of a live test stage, reaches the handler.",
    whyNoSurface:
      "A visitor sees a refusal either way. Only a counted handler shows that the request stopped before the lookup.",
    imports: [
      "../src/infrastructure/retired-test-addresses.ts",
      "@executor-js/hosted-server/app-ui",
      "effect/http",
    ],
  },
  "cloud-plain-http-app-requests-skip-the-database": {
    file: "apps/hosted/cloud/test/secure-app-addresses.test.ts",
    rule: "Cloud answers a plain HTTP request to an app address with 308 to the same host and path on HTTPS before any handler or database lookup runs, whatever its method or forwarding headers. HTTPS requests, and every request where the app base itself is HTTP, reach the handler.",
    whyNoSurface:
      "Local Cloud serves apps over HTTP, where the rule is off. Only a counted handler shows that the request stopped before the lookup.",
    imports: [
      "../src/infrastructure/secure-app-addresses.ts",
      "@executor-js/hosted-server/app-ui",
      "effect/http",
    ],
  },
  "mobile-identity-isolation": {
    file: "apps/mobile/test/identities.test.ts",
    rule: "Mobile retains existing grants, isolates refresh and sign-out by grant, and binds approvals, app opens and notification taps to the selected user and organization.",
    whyNoSurface:
      "No journey drives Expo's native keychain, OAuth browser, or notification responses.",
    imports: ["../src/implementation/identities.ts", "../src/contracts/cloud.ts"],
  },
  "dashboard-batch-lost-connection": {
    file: "packages/dashboard-start/test/batch-reads.test.ts",
    rule: "When a dashboard batch loses its connection, before the reply or in the middle of it, the reads it answered keep their answers and every other read fails as a lost connection. When the reply ends early, is not readable or is refused, the unanswered reads fail as Executor's own failure.",
    whyNoSurface:
      "Which answers arrive before a connection is lost depends on network timing no journey controls. The test cuts a real connection after a chosen number of answers.",
    imports: [
      "../src/implementation/batch-browser.ts",
      "@executor-js/utils/connection-failure",
      "node:http",
    ],
  },
  "cloud-session-answers-wait-only-for-records": {
    file: "apps/hosted/cloud/test/session-answers.test.ts",
    rule: "A chat session's answer that is not a stream goes out once the request's records, such as its call records, are written. It does not wait for other work the request left behind, such as refreshing tool lists. The platform keeps the session alive until that work has ended, the request's connections are released, its analytics are sent and its telemetry is exported, in that order. When that work breaks, the answer stands, the rest still ends, and the failure is logged. A stream ends with its request, as before.",
    whyNoSurface:
      "Lab's services and database answer at once, so a held answer looks the same there. The test runs Alchemy's own Durable Object bridge with work that ends only after the answer was read.",
    imports: ["../src/infrastructure/served-request.ts", "../testing/session-answers.ts"],
  },
  "cloud-session-answers-streams-open-in-time": {
    file: "apps/hosted/cloud/test/session-answers.test.ts",
    rule: "A call in a chat session that has said nothing for five seconds gets its event stream then, also while a record of the request is still being written. A faster call waits for that record, for five seconds at most.",
    whyNoSurface:
      "Lab's database answers at once, so a record that is late looks the same there. The test holds the record and controls the clock.",
    imports: ["../testing/session-answers.ts"],
  },
  "cloud-session-answers-wait-for-earlier-programs-records": {
    file: "apps/hosted/cloud/test/session-answers.test.ts",
    rule: "A program can outlive the request that started it, for example while it waits for an approval. What it records later holds back the answer of the request the session is serving then.",
    whyNoSurface:
      "Lab's database answers at once, so a record that is late looks the same there. The test holds the record.",
    imports: ["../src/infrastructure/served-request.ts", "../testing/session-answers.ts"],
  },
  "cloud-session-answers-only-programs-leave-refreshes": {
    file: "apps/hosted/cloud/test/session-answers.test.ts",
    rule: "On Cloud, only a program or call that runs in a chat session leaves tool list refreshes for after its answer. The answer to a direct search or list goes out after the scope of that call has closed, so what it starts runs at once.",
    whyNoSurface:
      "No surface shows when a refresh starts. The test asks as each kind of caller whether its refreshes wait.",
    imports: ["../testing/session-answers.ts"],
  },
  "cloud-session-answers-left-work-starts-in-time": {
    file: "apps/hosted/cloud/test/session-answers.test.ts",
    rule: "Work that a chat session's request leaves for after its answer starts five seconds after it was left at the latest, however long the answer takes. So a long program does not keep tool lists old.",
    whyNoSurface: "No surface shows when a refresh starts. The test controls the clock.",
    imports: ["../testing/session-answers.ts"],
  },
  "mcp-left-over-work-holds-back-no-answer": {
    file: "packages/mcp/test/left-over-work.test.ts",
    rule: "A call that a program or an agent makes ends for the program when its result is there. Work the call still has to finish, such as a refresh it started, holds back neither a request for approval nor the program's result.",
    whyNoSurface:
      "Lab's services finish their work at once, so a held answer looks the same there. The test holds that work.",
    imports: ["../testing/left-over-work.ts"],
  },
  "cloud-session-answers-wait-when-unfinished-requests-pile-up": {
    file: "apps/hosted/cloud/test/session-answers.test.ts",
    rule: "While 16 answered requests of a server's chat sessions still have work to finish, a further answer waits for its own. So a client that calls in a loop while a service behind Cloud hangs cannot fill the server's memory with unfinished requests.",
    whyNoSurface:
      "It happens only while a service behind Cloud hangs, which no surface can cause. The test holds that work.",
    imports: ["../src/infrastructure/served-request.ts", "../testing/session-answers.ts"],
  },
  "apps-host-refreshes-take-turns": {
    file: "packages/apps-host/test/refresh-line.test.ts",
    rule: "On Cloud, the tool lists that a program's search finds old are refreshed four at a time, in the order the search found them. One that takes over a quarter of a second goes on, but gives up its place, so apps that never answer cannot keep the others' lists old.",
    whyNoSurface:
      "A search answers from the lists it has, whenever the new ones arrive. The test controls the clock and how long each app takes.",
    imports: ["../src/node/refresh-line.ts", "../testing/refresh-line.ts"],
  },
  "cloud-dashboard-batch-resources": {
    file: "apps/hosted/cloud/test/batch-execution.test.ts",
    rule: "Cloud shares SQL pool and executor initialization across reads in a dashboard batch. Concurrent requests have distinct resources. Each read keeps its own scope, which closes before the request releases its executor and then its pool.",
    whyNoSurface:
      "Dashboard responses do not expose resource identities or cleanup order. The test streams concurrent requests through the Cloud batch route and real dashboard batch handler with counted acquisitions in place of database and executor construction.",
    imports: [
      "../src/infrastructure/batch-execution.ts",
      "@executor-js/dashboard-start/batch-host",
      "alchemy/Runtime/ExecutionMemo",
    ],
  },
  "executor-icon-independent-of-catalog": {
    file: "packages/dashboard-start/test/apps-ui.test.ts",
    rule: "The built-in Executor card shows /favicon.png before the catalog arrives and keeps that image when a catalog app of the same name supplies another icon.",
    whyNoSurface:
      "Web journeys check the settled Apps page. They cannot hold the catalog response across the initial render or observe a skeleton that vanishes before the checkpoint.",
    imports: ["./apps-dom.ts", "@executor-js/sdk", "react", "react-dom/client"],
  },
  "app-page-tabs-follow-the-app-record": {
    file: "packages/dashboard-start/test/app-page-ui.test.ts",
    rule: "An app's page takes the app's format from its record, or from a tab only one format has. Until either says, it shows today's tabs, complete and without placeholders.",
    whyNoSurface:
      "Web journeys check a settled page. They cannot hold one read back or see what the page showed before it answered.",
    imports: ["./apps-dom.ts", "@executor-js/sdk", "react", "react-dom/client"],
  },
  "app-page-actions-keep-room": {
    file: "packages/dashboard-start/test/app-page-ui.test.ts",
    rule: "While the address of an app's page is looked up, the header keeps the room Open app and Install as app take, if the app probably has a page. Other apps get no such room.",
    whyNoSurface:
      "Web journeys check a settled page. They cannot hold one read back or see what the page showed before it answered.",
    imports: ["./apps-dom.ts", "@executor-js/sdk", "react", "react-dom/client"],
  },
  "app-being-deleted-says-so": {
    file: "packages/dashboard-start/test/app-page-ui.test.ts",
    rule: "While an app's files are still being deleted, the Apps list marks it as Deleting… and its own page says it is being deleted and may be left. The page offers no tabs. Only once everything is gone does it say the app was deleted.",
    whyNoSurface:
      "Deleting an app with few files is over before a page can show it, and a journey cannot hold the app host's clean-up back.",
    imports: ["./apps-dom.ts", "@executor-js/sdk", "react", "react-dom/client"],
  },
  "app-page-placeholders-match-what-follows": {
    file: "packages/dashboard-start/test/app-page-ui.test.ts",
    rule: "The placeholders of a new-format app's page carry the headings, cards and declared accounts that the loaded page shows in the same places.",
    whyNoSurface:
      "Web journeys check a settled page. They cannot hold one read back or see what the page showed before it answered.",
    imports: ["./apps-dom.ts", "@executor-js/sdk", "react", "react-dom/client"],
  },
  "app-page-draws-nothing-below-an-unread-part": {
    file: "packages/dashboard-start/test/app-page-ui.test.ts",
    rule: "Make a copy and Delete app wait for the reads of the settings above them, so they never move after they appear.",
    whyNoSurface:
      "Web journeys check a settled page. They cannot hold one read back or see what the page showed before it answered.",
    imports: ["./apps-dom.ts", "@executor-js/sdk", "react", "react-dom/client"],
  },
  "app-page-names-wait-for-members": {
    file: "packages/dashboard-start/test/app-page-ui.test.ts",
    rule: "Until the member list has been read, a run keeps room for the member's name. It says that someone left the organization only once the list is there and lacks them.",
    whyNoSurface:
      "Web journeys check a settled page. They cannot hold one read back or see what the page showed before it answered.",
    imports: ["./apps-dom.ts", "@executor-js/sdk", "react", "react-dom/client"],
  },
  "app-page-reads-start-together": {
    file: "packages/dashboard-start/test/app-page-ui.test.ts",
    rule: "The reads that a part of an app's page waits for all start at once, so waiting never lines them up one after the other.",
    whyNoSurface:
      "A settled page looks the same either way. The difference is only how long it takes over a slow network.",
    imports: ["./apps-dom.ts", "@executor-js/sdk", "react", "react-dom/client"],
  },
  "app-page-unanswered-read-hides-nothing-for-good": {
    file: "packages/dashboard-start/test/app-page-ui.test.ts",
    rule: "What waits for the reads above it appears after a few seconds although one of them never answers, and at once when one fails.",
    whyNoSurface:
      "Web journeys check a settled page. They cannot hold one read back or see what the page showed before it answered.",
    imports: ["./apps-dom.ts", "@executor-js/sdk", "react", "react-dom/client", "react-dom/server"],
  },
  "apps-filtered-empty-keeps-controls": {
    file: "packages/dashboard-start/test/apps-ui.test.ts",
    rule: "When a hosted filter narrows a populated list to zero apps, the search field and Add app stay mounted in the Apps header and toolbar. The unfiltered empty state still supplies its own action.",
    whyNoSurface:
      "The hosted Apps journeys are blocked on default app provisioning and a settled checkpoint cannot distinguish a mounted search field from a replacement that lost focus.",
    imports: ["./apps-dom.ts", "@executor-js/sdk", "react", "react-dom/client"],
  },
  "apps-page-claims-no-unread-state": {
    file: "packages/dashboard-start/test/apps-ui.test.ts",
    rule: "When the app list says that deployment states could not be read, an app without a known version shows neither Not deployed yet nor No account required. Apps with a known version look the same as always, and without that word an app without a version says Not deployed yet.",
    whyNoSurface:
      "No surface can make the app host's read fail while the rest of the page is answered.",
    imports: ["./apps-dom.ts", "@executor-js/sdk", "react", "react-dom/client"],
  },
  "desktop-download-offers-stable": {
    file: "packages/ui/test/desktop-download.test.ts",
    rule: "The desktop download offers the newest published stable release of Executor 2, however many previews follow it, and the newest beta only while there is no stable release. It never offers a release of Executor 1.",
    whyNoSurface:
      "The dialog reads the public releases on GitHub, and a test has no network. Which release it picks has to be checked with release lists that do not exist yet.",
    imports: ["../src/contracts/desktop-download.ts"],
  },
  "desktop-download-menu-outside-dialog": {
    file: "packages/dashboard-start/test/apps-ui.test.ts",
    rule: "The Install as app dialog opens the two alternate desktop downloads in a menu outside its scroll container with the corresponding release links. The standalone download control keeps its inline disclosure.",
    whyNoSurface:
      "Web journeys run Linux Chromium and cannot choose a Mac or Windows browser. Linux shows the downloads inline and never has the Other platforms button in the dialog.",
    imports: ["./apps-dom.ts", "react", "react-dom/client"],
  },
  "one-password-account-says-where-to-reconnect": {
    file: "packages/dashboard-start/test/accounts-ui.test.ts",
    rule: "The Accounts page says of an account that used 1Password that Executor no longer supports it, and names the place where it is reconnected: the app's Accounts tab. It says none of this of another account.",
    whyNoSurface:
      "Only an earlier beta saved such accounts, so a web journey cannot make one. The Local surface test writes one as that beta did, but it reads the API and opens no page.",
    imports: ["./accounts-server.ts", "@executor-js/sdk", "jsdom", "react", "react-dom/server"],
  },
  "schedule-approvals-named-in-server-html": {
    file: "packages/dashboard-start/test/schedules-ui.test.ts",
    rule: "The server's HTML of an app's schedules names the chosen approval mode in each schedule's approvals box: before the schedule is first enabled, for each saved mode, and when the reader cannot change it.",
    whyNoSurface:
      "Web journeys read the page after React has filled the box in the browser. They reach the server's HTML only when a checkpoint lands before that, which depends on the machine's load.",
    imports: ["./schedules-server.ts", "@executor-js/sdk", "jsdom", "react", "react-dom/server"],
  },
  "connect-form-notes-follow-the-format": {
    file: "packages/dashboard-start/test/connect-form-ui.test.ts",
    rule: "The connect form shows the earlier format's notice on where credentials are sent, and its marks Hidden from app and Readable by app beside each secret field, only for apps of that format, as their hosts declare. For an app built with apps 2 or later it shows neither that notice nor those marks, for pasted values and for a sign-in, whatever hosts its provider lists. Its own line there promises no limit.",
    whyNoSurface:
      "The journeys' app is built in the earlier format, so no journey opens the connect form of an app built with apps 2. The test renders the form for both formats, with and without hosts.",
    imports: ["./connect-form-server.ts", "@executor-js/sdk", "jsdom", "react", "react-dom/server"],
  },
  "connect-form-new-format-lists-hosts": {
    file: "packages/dashboard-start/test/connect-form-ui.test.ts",
    rule: "The connect form of an app built with apps 2 or later says that the app can read the pasted values or the person's sign-in and send them anywhere, and then names the hosts its provider lists, joined as in the earlier format. Without hosts, or with an empty list, it is the first sentence alone. A form that asks for nothing secret has no such line.",
    whyNoSurface:
      "The journeys' app is built in the earlier format, so no journey opens the connect form of an app built with apps 2. The test renders the form with one host, several, a wildcard, a port and none.",
    imports: ["./connect-form-server.ts", "@executor-js/sdk", "jsdom", "react", "react-dom/server"],
  },
  "connect-form-new-format-machine-credential": {
    file: "packages/dashboard-start/test/connect-form-ui.test.ts",
    rule: "Where an app built with apps 2 or later uses the client credentials grant, nobody signs in: Executor keeps the client secret and the app gets an access token. The connect form therefore has no line about the person's sign-in, on connect and on reconnect, whatever hosts the provider lists. Apps of the earlier format keep their notice.",
    whyNoSurface:
      "The journeys' app is built in the earlier format, so no journey opens the connect form of an app built with apps 2. The test renders the form for connect and for reconnect, with and without hosts.",
    imports: ["./connect-form-server.ts", "@executor-js/sdk", "jsdom", "react", "react-dom/server"],
  },
  "dashboard-workflow-start-scoped-first-pages": {
    file: "packages/ui/test/resource-atoms.test.ts",
    rule: "Starting a workflow acknowledges the returned run on the first page of all runs and the matching workflow in the same app and organization, without changing other filters, cursors or organizations.",
    whyNoSurface:
      "A journey sees the list after the next request settles. Only the atom registry can inspect both mounted pages between the confirmed write and the next read.",
    imports: ["@executor-js/sdk", "@executor-js/ui/contracts/resources"],
  },
  "dashboard-webhooks-scope-and-denial": {
    file: "packages/ui/test/resource-atoms.test.ts",
    rule: "Webhook reads and actions are scoped to the target and only a failure rejected by the host's retention policy clears the previous result.",
    whyNoSurface:
      "A journey switches organizations by navigating away. It cannot compare simultaneous atom identities or control the failure between two reads of one mounted query.",
    imports: ["@executor-js/sdk", "@executor-js/ui/contracts/resources"],
  },
  "release-cli-reads-only-what-a-command-needs": {
    file: "ci/test/cli-start.test.ts",
    rule: "The code the released CLI reads before it knows its command holds neither the Local server nor the SDK's storage and tool engine; those load when a command that uses them runs, and the release refuses a bundle that puts them back.",
    whyNoSurface:
      "Every command behaves the same either way; the difference is how much JavaScript each one parses first, which only the bundle's module graph shows without timing a run.",
    imports: ["../src/implementation/cli-start.ts", "esbuild", "node:url"],
  },
  "release-cli-holds-every-chunk": {
    file: "ci/test/cli-chunks.test.ts",
    rule: "Every chunk of the CLI's code that a command loads is inside the finished executable. The release refuses an executable that lacks one, on every platform, and on Linux x64 and Apple silicon it also loads each from a copy of the one it ships.",
    whyNoSurface:
      "A missing chunk shows only when someone runs the command that loads it, and only in a compiled release, which journeys do not run.",
    imports: [
      "../src/implementation/cli-chunks.ts",
      "../src/implementation/cli-start.ts",
      "../src/implementation/on-demand-names.ts",
      "../src/implementation/recipes/runtime.ts",
      "@effect/platform-node/NodeServices",
      "esbuild",
      "node:child_process",
      "node:fs",
      "node:os",
      "node:path",
    ],
  },
  "release-cli-holds-chunks-whole": {
    file: "ci/test/cli-chunks.test.ts",
    rule: "Each chunk in the finished executable has the length Bun wrote. The release refuses an executable in which one ends early, on every platform.",
    whyNoSurface:
      "A cut chunk shows only when someone runs the command that loads it, and only in a compiled release, which journeys do not run.",
    imports: [
      "../src/implementation/cli-chunks.ts",
      "../src/implementation/cli-start.ts",
      "../src/implementation/on-demand-names.ts",
      "../src/implementation/recipes/runtime.ts",
      "@effect/platform-node/NodeServices",
      "esbuild",
      "node:child_process",
      "node:fs",
      "node:os",
      "node:path",
    ],
  },
  "release-cli-holds-precompiled-code": {
    file: "ci/test/cli-chunks.test.ts",
    rule: "Every chunk in the finished executable comes with its precompiled code. The release refuses an executable in which one does not, on every platform.",
    whyNoSurface:
      "Bun compiles a chunk without it again on every start, so everything works the same and only starts later.",
    imports: [
      "../src/implementation/cli-chunks.ts",
      "../src/implementation/cli-start.ts",
      "../src/implementation/on-demand-names.ts",
      "../src/implementation/recipes/runtime.ts",
      "@effect/platform-node/NodeServices",
      "esbuild",
      "node:child_process",
      "node:fs",
      "node:os",
      "node:path",
    ],
  },
  "release-cli-names-chunks-as-importers-do": {
    file: "ci/test/cli-chunks.test.ts",
    rule: "Every chunk in the finished executable has the name under which its importers ask for it. The release refuses an executable in which one differs, on every platform.",
    whyNoSurface:
      "A missing chunk shows only when someone runs the command that loads it, and only in a compiled release, which journeys do not run.",
    imports: [
      "../src/implementation/cli-chunks.ts",
      "../src/implementation/cli-start.ts",
      "../src/implementation/on-demand-names.ts",
      "../src/implementation/recipes/runtime.ts",
      "@effect/platform-node/NodeServices",
      "esbuild",
      "node:child_process",
      "node:fs",
      "node:os",
      "node:path",
    ],
  },
  "release-cli-checks-pass-over-no-chunk": {
    file: "ci/test/cli-chunks.test.ts",
    rule: "The checks of the released executable cover every chunk in it. A chunk that they do not see anything load stops the release.",
    whyNoSurface:
      "A chunk that no check covers behaves like any other until it is broken; only the check can tell that it passed one over.",
    imports: [
      "../src/implementation/cli-chunks.ts",
      "../src/implementation/cli-start.ts",
      "../src/implementation/on-demand-names.ts",
      "../src/implementation/recipes/runtime.ts",
      "@effect/platform-node/NodeServices",
      "esbuild",
      "node:child_process",
      "node:fs",
      "node:os",
      "node:path",
    ],
  },
  "release-cli-code-can-load-itself": {
    file: "ci/test/cli-chunks.test.ts",
    rule: "A command of the released CLI can load its own module on demand, as it can from source. The release refuses an executable in which a chunk imports itself, or calls a module wrapper that it does not define.",
    whyNoSurface:
      "No command loads its own module today, and Bun's defect shows only in a compiled release, which journeys do not run.",
    imports: [
      "../src/implementation/cli-chunks.ts",
      "../src/implementation/cli-start.ts",
      "../src/implementation/on-demand-names.ts",
      "../src/implementation/recipes/runtime.ts",
      "@effect/platform-node/NodeServices",
      "esbuild",
      "node:child_process",
      "node:fs",
      "node:os",
      "node:path",
    ],
  },
  "release-cli-compares-values-of-on-demand-code": {
    file: "ci/test/cli-chunks.test.ts",
    rule: "The release compares what is under each name of the on-demand code with the same name from source. A name that is there with another kind of value, such as undefined, stops the release.",
    whyNoSurface:
      "In a compiled release such a name shows only on the path that reads it, and some callers take it for a machine without a key store.",
    imports: [
      "../src/implementation/cli-chunks.ts",
      "../src/implementation/cli-start.ts",
      "../src/implementation/on-demand-names.ts",
      "../src/implementation/recipes/runtime.ts",
      "@effect/platform-node/NodeServices",
      "esbuild",
      "node:child_process",
      "node:fs",
      "node:os",
      "node:path",
    ],
  },
  "release-cli-bundles-only-imports-it-can-cover": {
    file: "ci/test/cli-chunks.test.ts",
    rule: "The CLI's bundle refuses an import() that it cannot give the names the same import has from source: one of a computed path into the bundle, or one with import attributes.",
    whyNoSurface:
      "Nothing imports in these ways today, and a lost name shows only in a compiled release, which journeys do not run.",
    imports: [
      "../src/implementation/cli-chunks.ts",
      "../src/implementation/cli-start.ts",
      "../src/implementation/on-demand-names.ts",
      "../src/implementation/recipes/runtime.ts",
      "@effect/platform-node/NodeServices",
      "esbuild",
      "node:child_process",
      "node:fs",
      "node:os",
      "node:path",
    ],
  },
  "release-cli-keeps-the-names-of-on-demand-code": {
    file: "ci/test/cli-built.test.ts",
    rule: "Each import() in the released CLI answers with every name the same import has from source, and with a value of the same kind under each, whatever format the code behind it uses. The release loads all of an executable's on-demand code and refuses it if one differs, for all five platforms.",
    whyNoSurface:
      "Journeys run the CLI from source, where no name is lost. In a compiled release a lost name shows only on the path that reads it, and some callers take it for a machine without a key store.",
    imports: [
      "../src/implementation/cli-chunks.ts",
      "../src/implementation/cli-start.ts",
      "../src/implementation/installed-cli.ts",
      "../src/implementation/on-demand-names.ts",
      "../src/implementation/recipes/cli.ts",
      "../src/implementation/recipes/runtime.ts",
      "@effect/platform-node/NodeServices",
      "node:child_process",
      "node:fs",
      "node:http",
      "node:os",
      "node:path",
      "node:url",
    ],
  },
  "release-cli-keeps-its-keys-in-the-os-store": {
    file: "ci/test/cli-built.test.ts",
    rule: "The released CLI saves a new data folder's keys in the operating system's key store and in no file, and after a stop it starts again with the same keys.",
    whyNoSurface:
      "A person sees it only in a compiled release on a machine with a key store; journeys run the CLI from source and most give the server its keys.",
    imports: [
      "../src/implementation/cli-chunks.ts",
      "../src/implementation/cli-start.ts",
      "../src/implementation/installed-cli.ts",
      "../src/implementation/on-demand-names.ts",
      "../src/implementation/recipes/cli.ts",
      "../src/implementation/recipes/runtime.ts",
      "@effect/platform-node/NodeServices",
      "node:child_process",
      "node:fs",
      "node:http",
      "node:os",
      "node:path",
      "node:url",
    ],
  },
  "release-cli-keeps-sign-ins-in-the-os-store": {
    file: "ci/test/cli-built.test.ts",
    rule: "The released CLI saves a sign-in to a host in the operating system's key store and in no file, sends it with later commands, and removes it on sign-out.",
    whyNoSurface:
      "A person sees it only in a compiled release on a machine with a key store: without one, the CLI keeps the sign-in in a file, says so in one line and succeeds.",
    imports: [
      "../src/implementation/cli-chunks.ts",
      "../src/implementation/cli-start.ts",
      "../src/implementation/installed-cli.ts",
      "../src/implementation/on-demand-names.ts",
      "../src/implementation/recipes/cli.ts",
      "../src/implementation/recipes/runtime.ts",
      "@effect/platform-node/NodeServices",
      "node:child_process",
      "node:fs",
      "node:http",
      "node:os",
      "node:path",
      "node:url",
    ],
  },
  "release-cli-serves-pages-without-its-install-folder": {
    file: "ci/test/cli-built.test.ts",
    rule: "A server of the released CLI reads where it is installed once, when it starts. Code that it loads later, such as a dashboard page, does not need the install folder to be there still.",
    whyNoSurface:
      "A person sees it only in a compiled release, when an upgrade or a clean-up moves the folder of a server that runs.",
    imports: [
      "../src/implementation/cli-chunks.ts",
      "../src/implementation/cli-start.ts",
      "../src/implementation/installed-cli.ts",
      "../src/implementation/on-demand-names.ts",
      "../src/implementation/recipes/cli.ts",
      "../src/implementation/recipes/runtime.ts",
      "@effect/platform-node/NodeServices",
      "node:child_process",
      "node:fs",
      "node:http",
      "node:os",
      "node:path",
      "node:url",
    ],
  },
  "release-cli-reaches-its-own-addresses-directly": {
    file: "ci/test/cli-built.test.ts",
    rule: "Requests of the released CLI and its server to this computer's own addresses go direct. For every other request the person's proxy environment variables stay as they are.",
    whyNoSurface:
      "The compiled release runs on Bun, which applies proxy environment variables to fetch. Journeys and the lab run the command line from source on Node.",
    imports: [
      "../src/implementation/cli-chunks.ts",
      "../src/implementation/cli-start.ts",
      "../src/implementation/installed-cli.ts",
      "../src/implementation/on-demand-names.ts",
      "../src/implementation/recipes/cli.ts",
      "../src/implementation/recipes/runtime.ts",
      "@effect/platform-node/NodeServices",
      "node:child_process",
      "node:fs",
      "node:http",
      "node:os",
      "node:path",
      "node:url",
    ],
  },
  "npm-launcher-follows-setup-and-choice": {
    file: "ci/test/npm-launcher.test.ts",
    rule: "A stable launcher starts the major version named by --v1 or --v2, else by EXECUTOR_MAJOR, else by the choice saved in the data folder, else Executor 1 only when that folder holds an Executor 1 setup and no use of Executor 2. The flag and a detected Executor 1 are saved, EXECUTOR_MAJOR is not, all other arguments reach the program, and the launcher itself never writes to stdout.",
    whyNoSurface:
      "Journeys and the lab start the command line from source. Only the packed npm launcher chooses between two published major versions.",
    imports: ["../testing/npm-launcher.ts"],
  },
  "npm-launcher-asks-until-chosen": {
    file: "ci/test/npm-launcher.test.ts",
    rule: "While a data folder holds an Executor 1 setup, a use of Executor 2 and no saved choice, every start of a stable launcher without EXECUTOR_MAJOR runs Executor 2, says on stderr how to use either version there and saves nothing. --v1 or --v2 ends it, and EXECUTOR_MAJOR chooses for its run without that line.",
    whyNoSurface:
      "Journeys and the lab start the command line from source. Only the packed npm launcher chooses between two published major versions.",
    imports: ["../testing/npm-launcher.ts"],
  },
  "npm-launcher-beta-ignores-executor-1": {
    file: "ci/test/npm-launcher.test.ts",
    rule: "A beta launcher starts Executor 2 with every argument it was given, whatever Executor 1 setup or saved choice the data folder holds, and writes nothing there but its own runtime.",
    whyNoSurface:
      "Journeys and the lab start the command line from source. Only the packed npm launcher chooses between two published major versions.",
    imports: ["../testing/npm-launcher.ts"],
  },
  "npm-launcher-starts-together": {
    file: "ci/test/npm-launcher.test.ts",
    rule: "Several first starts at once all run Executor 1 and leave one complete copy of it and nothing half-installed.",
    whyNoSurface:
      "Journeys and the lab start the command line from source. Only the packed npm launcher chooses between two published major versions.",
    imports: ["../testing/npm-launcher.ts"],
  },
  "npm-launcher-unavailable-changes-nothing": {
    file: "ci/test/npm-launcher.test.ts",
    rule: "When Executor 1's archive cannot be downloaded or is not the one the package records, the launcher exits with an error on stderr, leaves the Executor 1 setup as it was and installs nothing, and a later start succeeds.",
    whyNoSurface:
      "Journeys and the lab start the command line from source. Only the packed npm launcher chooses between two published major versions.",
    imports: ["../testing/npm-launcher.ts"],
  },
  "executor-1-service-moves-only-from-removed-npm-programs": {
    file: "ci/test/executor-1-service.test.ts",
    rule: "When the npm launcher runs Executor 1, a launchd, systemd or Task Scheduler definition that starts an Executor 1 program npm removed, or an older copy of the launcher's own, starts the current copy instead. Every other byte of the definition stays, and a definition for any other program is not touched.",
    whyNoSurface:
      "The definition is read by the operating system's service manager at login, which no journey driver restarts.",
    imports: ["../../apps/cli/launcher/executor-1-service.mjs"],
  },
  "homebrew-update-names-the-installed-formula": {
    file: "apps/local/server/test/homebrew-update.test.ts",
    rule: "The CLI's update notice, the version line and executor upgrade tell a Homebrew install to upgrade the formula it was installed from, whichever release is newer. Homebrew refuses a formula of the tap that the person did not install.",
    whyNoSurface:
      "The formula is read from the place in Homebrew's Cellar the program runs from, and no journey host installs Executor with Homebrew.",
    imports: [
      "../src/implementation/update-notice.ts",
      "../src/implementation/upgrade.ts",
      "@effect/platform-node",
      "node:http",
    ],
  },
  "homebrew-update-names-the-formula-not-the-app": {
    file: "apps/local/server/test/homebrew-update.test.ts",
    rule: "The CLI's update notice, the version line and executor upgrade give a stable Homebrew install the command brew upgrade --formula executor. Homebrew takes the plain word executor for its app of that name, which is Executor 1, and then leaves Executor 2 as it is.",
    whyNoSurface:
      "The formula is read from the place in Homebrew's Cellar the program runs from, and no journey host installs Executor with Homebrew.",
    imports: [
      "../src/implementation/update-notice.ts",
      "../src/implementation/upgrade.ts",
      "@effect/platform-node",
      "node:http",
    ],
  },
  "release-homebrew-preserves-signed-libraries": {
    file: "ci/test/homebrew-signing.test.ts",
    rule: "Every macOS formula protects the signed native modules and their libraries through Homebrew relocation, then verifies that the installed Keychain module has the CLI signing team.",
    whyNoSurface:
      "Only the generated release formula controls what Homebrew sees during relocation. The macOS release job also runs brew test against the installed keg.",
    imports: ["../src/implementation/publication.ts", "node:path"],
  },
  "production-deploy-source": {
    file: "ci/test/production-deploy.test.ts",
    rule: "Before accessing Cloudflare, a v2 deploy requires the GitHub Actions deploy job or a successful incident rebuild on the operator's Mac with stale outputs removed.",
    whyNoSurface:
      "The deploy tools run outside the product. A real production deployment cannot be a test fixture.",
    imports: [
      "../src/implementation/production-deploy.ts",
      "@executor-js/hosted-cloud/production-deploy",
      "alchemy/Stage",
      "@effect/platform-node",
    ],
  },
  "release-ships-apps-framework": {
    file: "ci/test/shipped-framework.test.ts",
    rule: "A staged release holds the apps framework it was built with: apps/runtime.json resolves from the release, and the package.json beside it names the framework's version and lists only files that are there, runtime.json among them. The local server reads it there, so its first start needs no npm registry.",
    whyNoSurface:
      "Development and the journeys run from the source tree, where the whole framework is present; only a packaged release can miss it.",
    imports: ["../src/implementation/recipes/runtime.ts", "@effect/platform-node", "node:module"],
  },
  "cloud-dashboard-render-ends-cleanly": {
    file: "apps/hosted/cloud/test/document-transfer.test.ts",
    rule: "Upgraded Dashboard and Api Workers exchange plain response metadata and stream the body through the Api's writable stream. Even with slow readers, workerd records the render as complete (cloudflare/workerd#8674). During rollout or rollback, either Worker can still exchange a complete document with its previous counterpart using the Response protocol.",
    whyNoSurface:
      "Cloud journeys render every page through the Dashboard Worker, but the page a person sees is complete either way: the hang is reported only in the Dashboard Worker's own invocation outcome, which workerd gives to tail Workers and Cloudflare's observability, and lab attaches no tail Worker and reads no outcome.",
    imports: [
      "../src/implementation/document-transfer.ts",
      "../testing/document-transfer/workerd.ts",
    ],
  },
  "cloud-outbound-queue-answers-every-request": {
    file: "apps/hosted/cloud/test/outbound-queue.test.ts",
    rule: "On Cloud, one running copy of AppData has at most 55 requests of a program waiting for a service's answer, and the rest wait for a place. Each is sent once a place is free, however many wait. Answers that have begun are not counted. The test runs in workerd with the settings AppData has in production.",
    whyNoSurface:
      "Only Cloud has this queue. A journey cannot hold more than 55 of a program's requests open at a service or count what the service has at once.",
    imports: ["../testing/outbound-queue/workerd.ts", "../testing/production-workers.ts"],
  },
  "cloud-outbound-queue-takes-places-back-once": {
    file: "apps/hosted/cloud/test/outbound-queue.test.ts",
    rule: "On Cloud, an app request keeps its place in its program's queue until the service begins to answer it, it fails or it is cancelled, and then gives the place back exactly once. A cancelled request that never stops gives it back while Cloudflare still runs its code. An answer that stays open unread holds no place. A request cancelled while it waits is never sent. The test runs in workerd with the settings AppData has in production.",
    whyNoSurface:
      "Only Cloud has this queue. A journey cannot cancel dozens of a program's requests at a service or count what the service has at once.",
    imports: ["../testing/outbound-queue/workerd.ts", "../testing/production-workers.ts"],
  },
  "cloud-youtube-share-counts-exactly": {
    file: "apps/hosted/cloud/test/youtube-share.test.ts",
    rule: "On Cloud, each organization can use 2,500 YouTube units a Pacific day on Executor's shared Google sign-in. Calls made at once are counted one after another, so none goes out beyond the share and none that fits is stopped. A stopped call gets the text with the numbers of that moment.",
    whyNoSurface:
      "A share is used up only by thousands of calls to Google's real YouTube address on Executor's own Google client, which no test may use. The test runs the real counter in workerd.",
    imports: [
      "../src/implementation/youtube-share.ts",
      "../testing/youtube-share/setting.ts",
      "../testing/youtube-share/workerd.ts",
    ],
  },
  "cloud-youtube-share-follows-the-pacific-day": {
    file: "apps/hosted/cloud/test/youtube-share.test.ts",
    rule: "An organization's YouTube share starts again when Google's limit does, at midnight Pacific time, also on the two days a year when that is an hour earlier or later in UTC than the day before.",
    whyNoSurface:
      "A share is used up only by thousands of calls to Google's real YouTube address on Executor's own Google client, which no test may use. The test runs the real counter in workerd.",
    imports: [
      "../src/implementation/youtube-share.ts",
      "../testing/youtube-share/setting.ts",
      "../testing/youtube-share/workerd.ts",
    ],
  },
  "cloud-youtube-share-fails-open": {
    file: "apps/hosted/cloud/test/youtube-share.test.ts",
    rule: "A fault of the counter, or an answer that takes longer than half a second, never stops a call to YouTube. The call goes out uncounted and is recorded. Calls to other Google services never ask the counter.",
    whyNoSurface:
      "No surface can break the counter. The test replaces it with one that is missing, fails or never answers.",
    imports: [
      "../src/implementation/youtube-share.ts",
      "../testing/youtube-share/setting.ts",
      "../testing/youtube-share/workerd.ts",
    ],
  },
  "cloud-youtube-share-counts-once-before-sending": {
    file: "apps/hosted/cloud/test/youtube-share.test.ts",
    rule: "A YouTube call is counted once, directly before it is sent. One whose caller leaves while it waits for its turn takes nothing from the share. One whose caller leaves while it is counted stays counted and is not sent. Once a call has gone out it counts in full, as it does at Google.",
    whyNoSurface:
      "A share is used up only by thousands of calls to Google's real YouTube address on Executor's own Google client, which no test may use. The test runs the real counter in workerd.",
    imports: [
      "../src/implementation/youtube-share.ts",
      "../testing/youtube-share/setting.ts",
      "../testing/youtube-share/workerd.ts",
    ],
  },
  "cloud-youtube-share-is-per-organization": {
    file: "apps/hosted/cloud/test/youtube-share.test.ts",
    rule: "Each organization has a YouTube share of its own. However many calls one makes, they never use up or block another's.",
    whyNoSurface:
      "A share is used up only by thousands of calls to Google's real YouTube address on Executor's own Google client, which no test may use. The test runs the real counter in workerd.",
    imports: [
      "../src/implementation/youtube-share.ts",
      "../testing/youtube-share/setting.ts",
      "../testing/youtube-share/workerd.ts",
    ],
  },
  "cloud-youtube-share-reports-faults-rarely": {
    file: "apps/hosted/cloud/test/youtube-share.test.ts",
    rule: "One running copy of Cloud reports a fault of the YouTube counter to Sentry at most once a minute, aside from the call. The traces hold each one.",
    whyNoSurface: "Only Sentry receives these reports.",
    imports: [
      "../src/implementation/youtube-share.ts",
      "../testing/youtube-share/setting.ts",
      "../testing/youtube-share/workerd.ts",
    ],
  },
  "cloud-youtube-share-counts-only-youtube": {
    file: "apps/hosted/cloud/test/youtube-share.test.ts",
    rule: "Only requests to the YouTube Data API count, each with the units in Google's table, 1 for an unlisted read and 50 for an unlisted change. Searches and video uploads have limits of their own at Google and take nothing from the share.",
    whyNoSurface:
      "A share is used up only by thousands of calls to Google's real YouTube address on Executor's own Google client, which no test may use. The test runs the real counter in workerd.",
    imports: [
      "../src/implementation/youtube-share.ts",
      "../testing/youtube-share/setting.ts",
      "../testing/youtube-share/workerd.ts",
    ],
  },
  "cloud-youtube-share-setting-is-exact": {
    file: "apps/hosted/cloud/test/youtube-share.test.ts",
    rule: "The share is on without the setting. The setting can turn it off or make it only count, and any other text stops the deploy.",
    whyNoSurface: "The setting is read when Cloud is deployed, and no surface shows it.",
    imports: [
      "../src/implementation/youtube-share.ts",
      "../testing/youtube-share/setting.ts",
      "../testing/youtube-share/workerd.ts",
    ],
  },
  "cloud-reports-every-failure-of-its-own": {
    file: "apps/hosted/cloud/test/expected-errors.test.ts",
    rule: "Cloud reports to Sentry every failure that can be Executor's: its app runtime, builds, storage, workflow engine and network, a service it got no answer from, and any failure it does not recognize. Of failures that a connected service, a customer's sign-in or an app's own code answered with, and of callers that left, it reports one in a hundred, tagged as a sample. A service that rejects an OAuth client counts as a refusal, and so does a 4xx answer to a sign-in renewal that gives no usable reason. When Executor's network could not reach a service, the network's own report is always sent and the app error that follows is sampled. So a flood of them cannot use up the month's reports, and a sudden rise still shows.",
    whyNoSurface:
      "Only Sentry receives these reports. The test reads the requests that the reporter sends.",
    imports: ["../testing/failures.ts", "../testing/sent-reports.ts"],
  },
  "cloud-catalog-apps-keep-large-files": {
    file: "apps/hosted/cloud/test/catalog-snapshot.test.ts",
    rule: "Cloud reads an app's files from its catalog package, and the host that adds the app reads Cloud's answer, with the same bytes on Node and on Bun when a binary file is large.",
    whyNoSurface:
      "Publishing an app to the catalog needs an account on a public package host. The test packs the files itself and reads them as Cloud does.",
    imports: ["../testing/catalog-snapshot.ts"],
  },
  "cloud-large-sources-share-room": {
    file: "apps/hosted/cloud/test/saved-copy.test.ts",
    rule: "A large saved source takes the same room as a large tool list before its body is read, holds it until the answer is delivered and gives it back on completion, cancellation, failure or the download deadline. A small source never waits. A wait ends with a busy response.",
    whyNoSurface:
      "Seeing whether the object body was loaded before admission and whether two readers share an isolate requires controlling the store and the request clock.",
    imports: ["../testing/saved-copy.ts"],
  },
  "cloud-unread-large-sources-give-their-room-back": {
    file: "apps/hosted/cloud/test/saved-copy.test.ts",
    rule: "When the browser leaves a batch, a large source whose answer it has not been sent yet gives its room back at once.",
    whyNoSurface:
      "The answers look the same. The room only shows as a wait for another large read in the same isolate, which a journey cannot place there.",
    imports: ["../testing/saved-copy.ts"],
  },
  "cloud-new-apps-take-turns-for-large-sources": {
    file: "apps/hosted/cloud/test/saved-copy.test.ts",
    rule: "The first source of a new app takes a turn with the other large sources before it is loaded, whether its repository is cloned or recovered. So do the stored files that a small source names, when they are large together.",
    whyNoSurface:
      "The clone is the same either way. When the bodies are loaded, and how many at once, only shows in the store.",
    imports: ["../testing/saved-copy.ts"],
  },
  "cloud-saved-copy-read-stays-within-its-limit": {
    file: "apps/hosted/cloud/test/saved-copy.test.ts",
    rule: "Reading an app's saved source within a limit asks for its saved copy once and learns the copy's size before any of its content is loaded. A larger copy is let go, and the repository is read with the same limit.",
    whyNoSurface:
      "The answer is the same either way. What differs is the memory a shared server takes, and the copy has to be replaced between two steps of one request.",
    imports: ["../testing/saved-copy.ts"],
  },
  "cloud-saved-copy-read-checks-the-repository": {
    file: "apps/hosted/cloud/test/saved-copy.test.ts",
    rule: "Whenever the saved copy answers a read, the repository's current commit is checked in the background, and a copy that is behind it is forgotten.",
    whyNoSurface:
      "A saved copy is behind only after forgetting it failed, which no request can cause.",
    imports: ["../testing/saved-copy.ts"],
  },
  "cloud-dropped-cache-reads-run-once-more": {
    file: "apps/hosted/cloud/test/cache-calls.test.ts",
    rule: "When Cloudflare drops a call to an app's cache, a read or an acquire runs once more, after a random wait of a tenth to half a second, unless Cloudflare says the object is overloaded. A write, publish, claim, renew, release or invalidate never runs again. The next call always uses a new connection, and the trace records why the call was dropped. A cache that answers with an error is not asked again.",
    whyNoSurface:
      "Only Cloudflare drops a call between a Worker and a Durable Object, and no request can ask for it. The test drops the calls itself.",
    imports: [
      "../testing/dropped-calls.ts",
      "../../../../packages/app-cache/testing/node-sqlite.ts",
    ],
  },
  "cloud-build-reads-storage-past-a-silent-cache": {
    file: "apps/hosted/cloud/test/build-cache-lookups.test.ts",
    rule: "An app's build is looked up in the data center's cache for a bounded time that covers opening the cache, finding the entry and reading its body. After that the build is read from storage within the same load, the trace says so, and nothing is written back to that cache. A cache that answers is used as before, and one that fails counts as a miss.",
    whyNoSurface:
      "Only Cloudflare's cache can stop answering, and no request can ask it to. The test stands in for that cache and moves the clock itself.",
    imports: ["../testing/build-caches.ts"],
  },
  "cloud-deploy-goes-on-past-a-silent-cache": {
    file: "apps/hosted/cloud/test/build-cache-lookups.test.ts",
    rule: "A deploy copies the new build into the data center's cache only when that cache answers within the same bounded time. Otherwise the deploy goes on at once and writes nothing there.",
    whyNoSurface:
      "Only Cloudflare's cache can stop answering, and no request can ask it to. The test stands in for that cache and moves the clock itself.",
    imports: ["../testing/build-caches.ts"],
  },
  "cloud-webhook-delivery-prepared-in-worker": {
    file: "apps/hosted/cloud/test/webhook-path.test.ts",
    rule: "Cloud decodes and seals a webhook delivery in the stateless Worker, so the Durable Object that holds an app's database gets only the finished call. Every other call goes to that object first, and to the Worker only when the object says it cannot run it. A call that failed in the object is not made again.",
    whyNoSurface:
      "The app gives the same answer either way. Only the work done on the object's one thread differs, and no surface shows where a call was prepared.",
    imports: ["../src/implementation/supervised-calls.ts"],
  },
  "cloud-webhook-delivery-size-recorded": {
    file: "apps/hosted/cloud/test/webhook-path.test.ts",
    rule: "The trace of a webhook delivery records how many bytes its body had, and nothing the body said. A delivery refused for its size records the app it was for and, if its sender announced a valid length, that length.",
    whyNoSurface: "Only the operator's traces hold the size. The sender's answer never shows it.",
    imports: ["../testing/turned-away-deliveries.ts"],
  },
  "cloud-turned-away-deliveries-wait-once": {
    file: "apps/hosted/cloud/test/webhook-retry.test.ts",
    rule: "When Cloudflare turns a GitHub delivery away because the queue of the app's object is too old, the delivery waits 5 to 8 seconds at random and is sent once more. If it is turned away again it fails, within the 10 seconds GitHub waits. The trace records what became of the second attempt.",
    whyNoSurface:
      "Only Cloudflare turns a call to a Durable Object away, and no request can ask for it. The test turns the deliveries away itself.",
    imports: ["../testing/turned-away-deliveries.ts"],
  },
  "cloud-deliveries-follow-a-restart": {
    file: "apps/hosted/cloud/test/webhook-retry.test.ts",
    rule: "A deploy ends an app's object. A webhook delivery that the ending object didn't start goes to the fresh one within a third of a second, whoever sent it, and only once. The object itself says that it is ending and didn't start the call; after any other failure this never sends a delivery again.",
    whyNoSurface:
      "Only Cloudflare resets a running object, and no request can ask for it at a chosen moment.",
    imports: ["../testing/turned-away-deliveries.ts"],
  },
  "cloud-refusals-pass-the-preparing-worker": {
    file: "apps/hosted/cloud/test/webhook-retry.test.ts",
    rule: "When the stateless Worker that prepares a call to an app's object is turned away by Cloudflare, or by the object before the app got it, the API server learns through it that the app received nothing. An answer of the app that claims the same counts as an ordinary failure, and a delivery is not sent again.",
    whyNoSurface:
      "Only Cloudflare turns a call to a Durable Object away, and no request can ask for it. The test turns the deliveries away itself, behind the real runner on both sides.",
    imports: ["../testing/turned-away-deliveries.ts"],
  },
  "cloud-unclear-delivery-failures-run-once": {
    file: "apps/hosted/cloud/test/webhook-retry.test.ts",
    rule: "A delivery that failed in any way that leaves it open whether the app ran is never sent again. That includes the storage timeout that Cloudflare also marks as overloaded, a reset, a lost connection and an error thrown inside the object.",
    whyNoSurface:
      "Only Cloudflare turns a call to a Durable Object away, and no request can ask for it. The test turns the deliveries away itself.",
    imports: ["../testing/turned-away-deliveries.ts"],
  },
  "cloud-waiting-deliveries-stay-bounded": {
    file: "apps/hosted/cloud/test/webhook-retry.test.ts",
    rule: "No more than a set number of refused deliveries, and a set amount of their bodies, wait at once in one isolate. The others fail at once. A delivery whose sender left frees its place when its wait would have ended.",
    whyNoSurface:
      "Only Cloudflare turns a call to a Durable Object away, and no request can ask for it. The test turns the deliveries away itself.",
    imports: ["../testing/turned-away-deliveries.ts"],
  },
  "cloud-only-github-deliveries-wait": {
    file: "apps/hosted/cloud/test/webhook-retry.test.ts",
    rule: "Only a delivery from GitHub, which never sends one again, waits after a refusal. Other Git hosts send the same delivery header, so GitHub's own sender name is needed too. A sender that gives up sooner and sends again could otherwise have one delivery handled twice.",
    whyNoSurface:
      "Only Cloudflare turns a call to a Durable Object away, and no request can ask for it. The test turns the deliveries away itself.",
    imports: ["../testing/turned-away-deliveries.ts"],
  },
  "cloud-unreceived-deliveries-say-so": {
    file: "apps/hosted/cloud/test/webhook-retry.test.ts",
    rule: "A webhook delivery the app never received is answered 503 with a sentence that says so.",
    whyNoSurface:
      "Only Cloudflare turns a call to a Durable Object away, and no request can ask for it. The test turns the deliveries away itself.",
    imports: ["../testing/turned-away-deliveries.ts"],
  },
  "cloud-late-deliveries-run-once": {
    file: "apps/hosted/cloud/test/webhook-retry.test.ts",
    rule: "A GitHub delivery that Cloudflare turned away twice is answered before GitHub gives up, then sent to the app one last time. The last try never waits or repeats, whatever becomes of it, and the app sees the request GitHub sent.",
    whyNoSurface:
      "Only Cloudflare turns a call to a Durable Object away, and no request can ask for it. The test turns the deliveries away itself.",
    imports: ["../testing/turned-away-deliveries.ts"],
  },
  "cloud-late-deliveries-need-a-clear-refusal": {
    file: "apps/hosted/cloud/test/webhook-retry.test.ts",
    rule: "Only a refusal that shows the app never got the call leads to a late try. A call that may have run is never made again.",
    whyNoSurface:
      "Only Cloudflare turns a call to a Durable Object away, and no request can ask for it. The test turns the deliveries away itself.",
    imports: ["../testing/turned-away-deliveries.ts"],
  },
  "cloud-deliveries-outlive-their-sender": {
    file: "apps/hosted/cloud/test/webhook-retry.test.ts",
    rule: "Cloudflare ends a request when its sender hangs up, and with it everything the app still asks of Executor. So a delivery holds its request open until it is answered, and lets go however it ends. Cloudflare allows 30 seconds more at most.",
    whyNoSurface:
      "A sender that hung up sees nothing more, and only a deployed Worker ends its requests like that. The test watches the work the request is held for.",
    imports: ["../testing/turned-away-deliveries.ts"],
  },
  "cloud-held-deliveries-stay-bounded": {
    file: "apps/hosted/cloud/test/webhook-retry.test.ts",
    rule: "A held request keeps its body in memory, so a limit on their number and size applies per running copy of the API. A delivery past it isn't held: it runs as before and ends when its sender leaves. One that doesn't say its size clearly counts as the largest allowed.",
    whyNoSurface:
      "A sender can't see whether its request would outlive it, or which copy of the API took it.",
    imports: ["../testing/turned-away-deliveries.ts"],
  },
  "cloud-held-deliveries-give-their-place-back": {
    file: "apps/hosted/cloud/test/webhook-retry.test.ts",
    rule: "A request can be cut off at any step. Taking a place and promising to give it back are one step, so a delivery that ends early never keeps a place that the next one needs.",
    whyNoSurface:
      "A sender can't see whether its request would outlive it, or which copy of the API took it.",
    imports: ["../testing/turned-away-deliveries.ts"],
  },
  "cloud-held-deliveries-leave-with-their-place": {
    file: "apps/hosted/cloud/test/webhook-retry.test.ts",
    rule: "A place counts for a limited time, because a request that Cloudflare stops can't give it back. A delivery that runs longer is let go at that moment, so nothing is held that the limit no longer counts. Its sender, if still there, is answered all the same.",
    whyNoSurface:
      "A sender can't see whether its request would outlive it, or which copy of the API took it.",
    imports: ["../testing/turned-away-deliveries.ts"],
  },
  "cloud-late-deliveries-stay-bounded": {
    file: "apps/hosted/cloud/test/webhook-retry.test.ts",
    rule: "Late deliveries hold request bodies in memory, so a limit on their number and size applies per running copy of the API. It is half of the shared limit, so they never take the place of a delivery's first retry.",
    whyNoSurface:
      "Only Cloudflare turns a call to a Durable Object away, and no request can ask for it. The test turns the deliveries away itself.",
    imports: ["../testing/turned-away-deliveries.ts"],
  },
  "cloud-repeated-acquire-claims-once": {
    file: "apps/hosted/cloud/test/cache-calls.test.ts",
    rule: "When the answer to an acquire is lost after the cache claimed the load, the repeated acquire gets no second lease and stores no value. So the caller waits or loads without publishing, as it does when another caller holds the load.",
    whyNoSurface:
      "Only Cloudflare can lose an answer after the cache has done the work. The test loses it itself and reads the store.",
    imports: [
      "../testing/dropped-calls.ts",
      "../../../../packages/app-cache/testing/node-sqlite.ts",
    ],
  },
  "cache-writes-do-not-crowd-the-store": {
    file: "packages/sdk/test/cache-slots.test.ts",
    rule: "On a host that limits cache writes, as Cloud does, one run of an app has at most that many writes open at its store, and the others wait without taking a place from reads. So a run that saves several large catalogs never makes the store's queue so slow that Cloudflare refuses all calls to it.",
    whyNoSurface:
      "Cloudflare refuses calls to a Durable Object only when its requests queued for too long, which a journey cannot bring about. The test has a store that works on one write at a time and refuses in the same way.",
    imports: ["../testing/busy-store.ts"],
  },
  "cloud-cancelled-app-requests-are-not-errors": {
    file: "apps/hosted/cloud/test/cancelled-outbound.test.ts",
    rule: "When an app cancels its own request to a service, Cloud's trace records that request as 499 and not as an error, and nothing is reported. A service's own answer keeps its status, 503 included, and a request Executor could not send is still answered with 502 and reported.",
    whyNoSurface:
      "The app stopped waiting for the cancelled request, so no surface receives its status. It shows only in Cloud's own traces.",
    imports: ["../src/implementation/app-egress.ts"],
  },
  "apps-host-app-answers-are-measured": {
    file: "packages/apps-host/test/app-pages.test.ts",
    rule: "The trace holds the kind and the size in bytes of each answer the app host reads from an app, and nothing else from it. An answer that breaks off or takes too long counts as far as it was read.",
    whyNoSurface: "No surface shows the trace.",
    imports: ["../testing/undeclared-lists.ts"],
  },
  "apps-host-app-pages-name-their-failure": {
    file: "packages/apps-host/test/app-pages.test.ts",
    rule: "The app host reads an app's page from a plain or a streamed answer, and names each way the app can fail to give it. When Executor's own storage or app host fails, the read fails too, and the app is not blamed.",
    whyNoSurface: "No surface can make an app fail in each of these ways.",
    imports: ["../src/contracts/host-api.ts", "../testing/undeclared-lists.ts"],
  },
  "cloud-sign-in-library-shared-once-started": {
    file: "apps/hosted/cloud/test/auth-start.test.ts",
    rule: "Requests share the sign-in library only once it has started.",
    whyNoSurface:
      "When the library has started is internal to a server. The test runs the library in Cloudflare's own runtime with Cloud's settings.",
    imports: ["../testing/auth-start/workerd.ts", "../testing/production-workers.ts"],
  },
  "cloud-mcp-half-sent-requests-stop-at-the-gateway": {
    file: "apps/hosted/cloud/test/client-left.test.ts",
    rule: "When an MCP client leaves before it has sent its whole request, Cloud stops there: the session never receives it, and it is traced as 499 with when the client left.",
    whyNoSurface:
      "The client has gone, so no surface receives the answer. It shows only in Cloud's own traces and error reports.",
    imports: ["../testing/client-left/workerd.ts", "../testing/production-workers.ts"],
  },
  "cloud-auth-half-sent-requests-are-not-handled": {
    file: "apps/hosted/cloud/test/auth-client-left.test.ts",
    rule: "When a client leaves before it has sent its whole sign-in request, Cloud does not handle it, and traces it as 499.",
    whyNoSurface:
      "The client has gone, so no surface receives the answer. It shows only in Cloud's own traces.",
    imports: ["../testing/client-left/workerd.ts", "../testing/production-workers.ts"],
  },
  "cloud-auth-unread-requests-stay-errors": {
    file: "apps/hosted/cloud/test/auth-client-left.test.ts",
    rule: "A sign-in request that Cloud cannot read is a server error with its kind saved, unless its client left.",
    whyNoSurface:
      "A client cannot make Cloud fail to read a request that it sent whole. The test ends the read itself.",
    imports: ["../src/implementation/auth-request.ts"],
  },
  "cloud-auth-request-read-is-bounded": {
    file: "apps/hosted/cloud/test/auth-client-left.test.ts",
    rule: "Cloud stops reading a sign-in request soon after its limit, with or without a declared length.",
    whyNoSurface: "A client sees the refusal, but not how much of its request Cloud read.",
    imports: ["../src/implementation/auth-request.ts", "@executor-js/utils/request-body"],
  },
  "cloud-auth-failures-say-their-kind": {
    file: "apps/hosted/cloud/test/auth-client-left.test.ts",
    rule: "When the sign-in library fails unexpectedly, Cloud's trace holds the kind of the error, whether the library throws it or answers with it. A refusal is not recorded as an error.",
    whyNoSurface: "It shows only in Cloud's own traces.",
    imports: [
      "../src/implementation/recorded-auth-error.ts",
      "../testing/failing-auth.ts",
      "better-auth/api",
    ],
  },
  "cloud-auth-saved-errors-hold-no-values": {
    file: "apps/hosted/cloud/test/auth-client-left.test.ts",
    rule: "What Cloud saves about an unexpected sign-in error is its kind and its words, each only if it is on a fixed list.",
    whyNoSurface: "It shows only in Cloud's own traces.",
    imports: [
      "../src/contracts/recorded-auth-error.ts",
      "../src/implementation/recorded-auth-error.ts",
      "@executor-js/utils/recorded-message",
      "better-auth/api",
    ],
  },
  "cloud-mcp-session-failures-stay-errors": {
    file: "apps/hosted/cloud/test/client-left.test.ts",
    rule: "An MCP request whose client leaves while the session works is traced as 499 with when the client left. A session that fails is still an error, whether or not the client is still there.",
    whyNoSurface:
      "A client that has gone receives no answer, so the difference shows only in Cloud's own traces and error reports.",
    imports: ["../src/implementation/mcp-forward.ts"],
  },
  "mcp-skill-listings-overlap-per-caller": {
    file: "packages/mcp/test/skill-listings.test.ts",
    rule: "Concurrent MCP skills/list requests for an app version load each caller's own skills. Sessions of the same caller share the in-flight load and a later listing starts a fresh load.",
    whyNoSurface:
      "A journey cannot hold an app's skill load open while several callers list skills on one server or count how many times the backend loads the skills.",
    imports: ["../src/index.ts", "@executor-js/sdk/core"],
  },
  "mcp-skill-listings-independent-deadlines": {
    file: "packages/mcp/test/skill-listings.test.ts",
    rule: "Each skills/list request waits up to five seconds for a running load. When one request times out, another request from the same caller can still use that load until its own deadline.",
    whyNoSurface:
      "A journey cannot hold a skill load open across the first request's deadline and release it at a controlled time before the second session's deadline.",
    imports: ["../src/index.ts", "@executor-js/sdk/core"],
  },
  "mcp-truncated-text-valid-unicode": {
    file: "packages/mcp/test/truncated-text.test.ts",
    rule: "Text the MCP surface shortens to a limit, such as a direct tool's description, a search result's summary or an error message, ends in … after whole characters only: a cut that would fall between the two halves of a surrogate pair drops the whole character, so the text stays valid Unicode.",
    whyNoSurface:
      "Surface apps describe their tools in short ASCII text; only a description longer than the limit with an emoji or other astral character at the cut shows a split pair.",
    imports: ["../src/implementation/tool-surface.ts", "@executor-js/sdk/core"],
  },
  "apps-json-schema-field-presence": {
    file: "packages/apps/test/json-schema-fields.test.ts",
    rule: "The published schema and the Apps parser agree on optional and defaulted fields. Omitted fields are accepted, defaults are applied, and only nullable fields accept null.",
    whyNoSurface:
      "Only the app author can parse values directly and compare the result, including which keys were filled in, with validation of the exported document for arbitrary defaults.",
    imports: ["../src/implementation/schema.ts"],
  },
  "apps-json-schema-nested-documents": {
    file: "packages/apps/test/json-schema-fields.test.ts",
    rule: "An imported JSON Schema retains its constraints under object fields, arrays, records and field modifiers. Each local reference still resolves to its own definition when siblings use the same name.",
    whyNoSurface:
      "A tool signature omits document pointers and definition placement. Comparing the exported document with the author's decoder for arbitrary field names requires both representations.",
    imports: ["../src/implementation/schema.ts"],
  },
  "apps-json-schema-declared-draft": {
    file: "packages/apps/test/json-schema-draft.test.ts",
    rule: "Imported JSON Schema validation recognizes draft 4, 6, 7 and 2019-09 over HTTP and HTTPS with an optional empty fragment. Draft 4 honors boolean exclusiveMinimum, and drafts 6 and 7 ignore siblings of a reference.",
    whyNoSurface:
      "The test varies the upstream document's dialect URI while holding the tool schema and values fixed. The upstream servers in surface tests supply a fixed dialect.",
    imports: ["../src/implementation/schema.ts"],
  },
  "apps-json-schema-plain-id": {
    file: "packages/apps/test/json-schema-draft.test.ts",
    rule: "A plain `id` identifies a schema only in draft 4. In later drafts and undeclared documents it is ignored, so schemas can repeat one, while `$id` still identifies a schema and a property named `id` is unaffected.",
    whyNoSurface:
      "OpenAPI imports always use draft 2020-12, so no imported API shows the other drafts, and a tool signature omits identifiers. Only the decoder shows which schema a reference reached.",
    imports: ["../src/implementation/schema.ts"],
  },
  "apps-json-schema-plain-id-reference": {
    file: "packages/apps/test/json-schema-draft.test.ts",
    rule: "When a reference resolves only through a plain `id`, the `id` identifies its schema in every draft and in undeclared documents, directly, nested in a field, and as a remote MCP tool's input or output.",
    whyNoSurface:
      "A tool signature omits identifiers and shows a schema whether or not its references resolve. Only the decoder shows which schema a reference reached, across every draft.",
    imports: ["../src/implementation/schema.ts", "../src/implementation/mcp-tools.ts"],
  },
  "openapi-call-asks-for-one-answer-type": {
    file: "packages/apps/test/openapi-accept.test.ts",
    rule: "Without an explicit Accept value, an OpenAPI call requests the first JSON media type among successful responses, then the first declared success type if none is JSON. It omits Accept if no 2xx response declares a media type.",
    whyNoSurface:
      "Only the upstream sees the Accept header. A provider that offers a JSON commit and a diff can return either when a caller asks for both, so a successful tool result alone cannot establish the request.",
    imports: ["../src/contracts/openapi.ts", "../src/implementation/openapi-request.ts"],
  },
  "openapi-call-sends-declared-accept": {
    file: "packages/apps/test/openapi-accept.test.ts",
    rule: "An OpenAPI tool sends the supplied value of its declared Accept parameter as the entire Accept header, regardless of the parameter name's case.",
    whyNoSurface:
      "An API can ignore Accept and return the same data either way. The test observes the header sent to the API, including a request for a policy file with HuJSON comments.",
    imports: ["../src/contracts/openapi.ts", "../src/implementation/openapi-request.ts"],
  },
  "openapi-http-scheme-any-case": {
    file: "packages/apps/test/openapi-security.test.ts",
    rule: "OpenAPI compilation matches the bearer and basic HTTP authentication schemes without regard to case, and a call with a linked account sends that scheme's Authorization header.",
    whyNoSurface:
      "The spelling comes from the provider's document. The test compiles each spelling and reads the header the tool sends.",
    imports: ["../src/implementation/openapi-compile.ts", "../src/implementation/openapi.ts"],
  },
  "openapi-account-credential-over-empty-alternative": {
    file: "packages/apps/test/openapi-security.test.ts",
    rule: "When an OpenAPI operation allows anonymous access, a linked account supplies credentials for the first nonempty security alternative it fully satisfies. If none matches, the call is anonymous.",
    whyNoSurface:
      "An API can return public data to either caller. Only the received headers distinguish anonymous access from a linked account. The test compiles an OpenAPI document and inspects the resulting tool's requests.",
    imports: ["../src/implementation/openapi-compile.ts", "../src/implementation/openapi.ts"],
  },
  "openapi-empty-alternative-calls-without-account": {
    file: "packages/apps/test/openapi-security.test.ts",
    rule: "Without an account, an OpenAPI operation with an empty security alternative is listed and can be called anonymously regardless of that alternative's position.",
    whyNoSurface:
      "The tool list shows availability but cannot establish which credentials the app sends. The test compiles an OpenAPI document and records the headers on each anonymous call.",
    imports: ["../src/implementation/openapi-compile.ts", "../src/implementation/openapi.ts"],
  },
  "openapi-query-sent-as-serialized": {
    file: "packages/apps/test/openapi-query.test.ts",
    rule: "OpenAPI tool requests preserve the declared query style, including bare commas between items, repeated keys, %20 for spaces and reserved characters allowed in a URI query.",
    whyNoSurface:
      "Providers often decode different query strings to the same values. The test runs the compiler and request builder and inspects the exact URL passed to fetch.",
    imports: [
      "../src/contracts/openapi.ts",
      "../src/contracts/schema.ts",
      "../src/implementation/openapi-compile.ts",
      "../src/implementation/openapi.ts",
    ],
  },
  "openapi-query-reserved-hash-refused": {
    file: "packages/apps/test/openapi-query.test.ts",
    rule: "An OpenAPI call with a literal # in an allowReserved query value fails with invalid_input before sending a request.",
    whyNoSurface:
      "The caller sees a tool failure but cannot tell whether the provider received a truncated query. The test records every outgoing request.",
    imports: [
      "../src/contracts/openapi.ts",
      "../src/contracts/schema.ts",
      "../src/implementation/openapi-compile.ts",
      "../src/implementation/openapi.ts",
    ],
  },
  "openapi-form-strings-sent-as-given": {
    file: "packages/apps/test/openapi-form-values.test.ts",
    rule: "An OpenAPI tool sends each string of a URL-encoded or multipart form unchanged, alone or in a list, including one that reads as a number, null or other JSON. Fields that declare allowReserved are left out: their reserved characters, such as +, are not escaped.",
    whyNoSurface:
      "Only the service receives the form, and it can accept a changed value. The test compiles a description and reads the form that reaches fetch.",
    imports: [
      "../src/contracts/schema.ts",
      "../src/implementation/openapi-compile.ts",
      "../src/implementation/openapi.ts",
    ],
  },
  "openapi-form-other-values-unchanged": {
    file: "packages/apps/test/openapi-form-values.test.ts",
    rule: "A URL-encoded or multipart form sends plain text, numbers, booleans and null as their text, a list of plain values joined by commas, a list of objects or an object as JSON text, and a file byte for byte.",
    whyNoSurface:
      "Only the service receives the form. The test compiles a description and reads the form that reaches fetch.",
    imports: [
      "../src/contracts/schema.ts",
      "../src/implementation/openapi-compile.ts",
      "../src/implementation/openapi.ts",
    ],
  },
  "openapi-json-form-field-sent-as-json": {
    file: "packages/apps/test/openapi-form-values.test.ts",
    rule: "A list or object in a form field that declares application/json and no style is sent as its JSON text, so a list of one number stays a list, in URL-encoded and multipart forms.",
    whyNoSurface:
      "A caller sees the service's answer, not the encoding. The test reads the form that reaches fetch.",
    imports: [
      "../src/contracts/schema.ts",
      "../src/implementation/openapi-compile.ts",
      "../src/implementation/openapi.ts",
    ],
  },
  "invocation-fetch-query-sent-as-written": {
    file: "packages/telemetry/test/invocation-fetch-query.test.ts",
    rule: "A tool's fetch sends its URL's path and query exactly as serialized, dropping the fragment and preserving repeated keys, empty values, a bare ?, commas, slashes, colons and escapes on GET, text, keepalive and streamed requests.",
    whyNoSurface:
      "Tool results do not expose the request target. A loopback server records the actual request line and body sent by the invocation fetch adapter.",
    imports: ["../src/context.ts", "node:http"],
  },
  "openapi-yaml-media-is-text": {
    file: "packages/apps/test/openapi-media.test.ts",
    rule: "OpenAPI tools send and receive application/yaml, application/x-yaml, application/*+yaml and text/yaml bodies as plain text, including media types with mixed case or parameters.",
    whyNoSurface:
      "No feature-map surface installs a tool with a YAML body. The OpenAPI test app also verifies its schema and round-trips YAML through the same classifier.",
    imports: ["../src/contracts/openapi.ts"],
  },
  "openapi-binary-media-stays-binary": {
    file: "packages/apps/test/openapi-media.test.ts",
    rule: "OpenAPI tools keep binary media such as application/octet-stream, application/pdf and image/png as base64, including media types with mixed case or parameters.",
    whyNoSurface:
      "No feature-map surface installs a tool with binary bodies. The test checks the media classifier across many spellings and parameters.",
    imports: ["../src/contracts/openapi.ts"],
  },
  "account-app-status-prefers-sign-in": {
    file: "packages/ui/test/account-app-status.test.ts",
    rule: "On Accounts and each app's Accounts tab, a sign-in that needs reconnection or has reached its reconnect time shows Needs sign-in. An unavailable account shows a warning too. Both states take precedence over any earlier check. Otherwise each app shows only its own check.",
    whyNoSurface:
      "The OAuth stand-ins cannot issue a non-renewable grant that expires after an app records a successful check, and journeys cannot advance the running product's clock past expiry.",
    imports: ["@executor-js/sdk"],
  },
  "app-telemetry-http-client-spans-named-by-method": {
    file: "packages/telemetry/test/app-traces.test.ts",
    rule: "A request an app sends through its invocation's fetch, with any method and whatever the service answers, is traced as one client span named `http.client <METHOD>`, and every span of the invocation keeps its name through the app telemetry allowlist instead of becoming `app.unrecognized`.",
    whyNoSurface:
      "Span names reach only the operator's trace collector; no product surface returns an app's traces, and the in-process hosts export none.",
    imports: ["../src/app-records.ts", "../src/context.ts", "../src/relay.ts"],
  },
  "app-telemetry-batch-carries-every-parent": {
    file: "packages/telemetry/test/app-traces.test.ts",
    rule: "An invocation preserves its remote parent and exports completed spans only when it also exports all their local ancestors. An unfinished ancestor leaves its descendants out of the reply. An oversized span and its completed descendants count as capacity drops.",
    whyNoSurface:
      "Traces reach only the operator's trace collector, and when background work ends relative to the reply depends on timing no surface controls; only the collected batch shows which spans it carries.",
    imports: ["../src/relay.ts"],
  },
  "cloud-telemetry-idle-spans-left-out": {
    file: "packages/telemetry/test/idle-spans.test.ts",
    rule: "A Cloud isolate's trace export leaves out a listed high-volume internal span only when it succeeded in no measurable time with no event, link, interruption or runner refusal. Every other span is exported, and each one hangs from its nearest exported ancestor.",
    whyNoSurface:
      "Traces reach only the operator's trace collector; the test reads the batch the isolate sends it.",
    imports: ["../src/idle-spans.ts", "../src/isolate.ts", "../src/transport.ts"],
  },
  "cloud-idle-waits-cost-no-log-line": {
    file: "apps/hosted/cloud/test/invocation-phases.test.ts",
    rule: "A Cloud Worker or Durable Object invocation logs a wait for its isolate or object only when the wait took measurable time, and logs every initialization, even one of 0 ms, because that record marks a cold start. The invocation summary reports a wait of 0 when a response was recorded without a wait, and reports no wait when there was no response.",
    whyNoSurface:
      "The records go to Cloudflare's log pipeline and the tail Worker, whose summary reaches only the operator's trace collector; the test runs Alchemy's own bridges and reads what they log.",
    imports: ["../testing/invocation-phases.ts"],
  },
  "cloud-quick-cleanups-cost-no-log-line": {
    file: "apps/hosted/cloud/test/invocation-phases.test.ts",
    rule: "A Cloud Worker or Durable Object invocation logs its cleanup only when the cleanup took 100 ms or more. The invocation summary reports that time as `executor.slow_cleanup_ms` and reports no cleanup time otherwise.",
    whyNoSurface:
      "The records go to Cloudflare's log pipeline and the tail Worker, whose summary reaches only the operator's trace collector; the test runs Alchemy's own bridges and reads what they log.",
    imports: ["../testing/invocation-phases.ts"],
  },
  "cloud-tail-runs-log-no-timing": {
    file: "apps/hosted/cloud/test/invocation-phases.test.ts",
    rule: "A run of the tail Worker logs only the isolate's initialization and a wait that took measurable time: no response or cleanup record, however slow, and no line for the invocations it records. Its finalizers, which send the telemetry, still run, and a failure in its handler still fails the run. A fetch, a scheduled run and a call from another Worker still log their response and a slow cleanup.",
    whyNoSurface:
      "The records go only to Cloudflare's log storage, because the tail Worker has no tail consumer; the test runs Alchemy's own Worker bridge and reads what it logs.",
    imports: ["../testing/invocation-phases.ts"],
  },
  "cloud-telemetry-app-records-share-one-export": {
    file: "packages/telemetry/test/isolate-app-records.test.ts",
    rule: "Every span a Cloud isolate's app calls hand over reaches the collector once, in one export for all the calls of that second, and the export is tried again when the collector answers that it is busy.",
    whyNoSurface:
      "Traces reach only the operator's trace collector; the test reads the batches the isolate sends it.",
    imports: ["../src/app-forwarder.ts", "../src/isolate.ts", "../src/transport.ts"],
  },
  "cloud-telemetry-lost-export-recorded": {
    file: "packages/telemetry/test/isolate-app-records.test.ts",
    rule: "When the collector refuses every attempt at an export, the isolate's next export carries a record of the loss with the signal and the number of records lost.",
    whyNoSurface:
      "The record reaches only the operator's collector, where a monitor counts it; the test reads the batches the isolate sends.",
    imports: ["../src/app-forwarder.ts", "../src/isolate.ts", "../src/transport.ts"],
  },
  "cloud-telemetry-details-expire": {
    file: "apps/hosted/cloud/test/telemetry-retention.test.ts",
    rule: "A production deploy sets a limit of 180 days on the traces dataset and the logs dataset. It sets none on the metrics dataset, and no other stage sets one on its traces and logs. The security log keeps its own limit of 400 days.",
    whyNoSurface:
      "The limit is a setting of the operator's own log storage; the test reads the settings a deploy declares.",
    imports: ["../src/infrastructure/telemetry.ts", "alchemy", "alchemy/Axiom", "alchemy/Stage"],
  },
  "cloud-telemetry-security-log-keeps-named-fields": {
    file: "packages/telemetry/test/security-audit.test.ts",
    rule: "A Cloud isolate sends the security log a copy of every audit record Executor itself writes, with its own token and only the fields the security log names. An app's own log lines are not copied.",
    whyNoSurface:
      "The security log is the operator's own; the test reads what the isolate sends it.",
    imports: [
      "../src/app-forwarder.ts",
      "../src/isolate.ts",
      "../src/security-audit.ts",
      "../src/transport.ts",
    ],
  },
  "cloud-telemetry-security-log-outage-stays-its-own": {
    file: "packages/telemetry/test/security-audit.test.ts",
    rule: "When the security log refuses an export, takes only part of it or never answers it, the request still ends and the general logs still leave. A refusal is recorded once, under the security log's own name, with the number of audit records it lost.",
    whyNoSurface: "Lab has no security log to take away; the test stands in for one that is down.",
    imports: [
      "../src/app-forwarder.ts",
      "../src/isolate.ts",
      "../src/security-audit.ts",
      "../src/transport.ts",
    ],
  },
  "cloud-refused-admin-requests-are-audited": {
    file: "apps/hosted/cloud/test/admin-audit.test.ts",
    rule: "Every request that a global admin route refuses leaves one audit record with the caller's id, if they are signed in, and the route's name from a fixed list. Any other path is recorded as other.",
    whyNoSurface:
      "Audit records reach only the operator's log. The test sends real requests to the hosts' own auth options over an in-memory database.",
    imports: [
      "@executor-js/hosted-server",
      "../../server/testing/auth-host.ts",
      "../src/implementation/admin-audit.ts",
      "../src/implementation/auth-audit.ts",
    ],
  },
  "cloud-admin-changes-are-audited": {
    file: "apps/hosted/cloud/test/admin-audit.test.ts",
    rule: "An operator's successful admin request leaves one audit record with their id, the route and the person it changed. A permission check leaves none.",
    whyNoSurface:
      "Hosted tests have no operator account, and audit records reach only the operator's log. The test sends real requests to the hosts' own auth options over an in-memory database.",
    imports: [
      "@executor-js/hosted-server",
      "../../server/testing/auth-host.ts",
      "../src/implementation/admin-audit.ts",
      "../src/implementation/auth-audit.ts",
    ],
  },
  "cloud-telemetry-binding-has-no-metrics-target": {
    file: "apps/hosted/cloud/test/telemetry-binding.test.ts",
    rule: "The telemetry setting a deployed Cloud Worker is bound to names a traces and a logs target, each with its own dataset and the ingest token, a security log target with its own dataset and a token that reaches only it, and no metrics target.",
    whyNoSurface:
      "The setting is a deploy-time Worker binding, and what it exports reaches only the operator's collector; the test evaluates the binding as a deploy does.",
    imports: [
      "../src/infrastructure/telemetry.ts",
      "alchemy",
      "alchemy/AlchemyContext",
      "alchemy/Axiom",
      "alchemy/Output",
      "alchemy/Stage",
      "alchemy/State",
    ],
  },
  "cloud-deploy-start-reaches-every-bundled-worker": {
    file: "apps/hosted/cloud/test/deploy-start.test.ts",
    rule: "In the production stack a deploy that somebody started by hand tags every Worker of the deploy bundles with that start, also one that reports no release, so that Alchemy uploads each again even if its own notes say that nothing changed. These are the Workers a rollback puts back. The others get no tag: a rollback never moves them.",
    whyNoSurface:
      "A test may not deploy, and production would show it only as a Worker left on an older version after a green deploy; the production stack's own Worker definitions are evaluated here.",
    imports: ["../src/contracts/release.ts", "../testing/production-workers.ts"],
  },
  "cloud-invocation-logs-off-only-on-the-tail-worker": {
    file: "apps/hosted/cloud/test/invocation-logs.test.ts",
    rule: "In the production stack only the invocation telemetry tail Worker turns its invocation logs off. Its other log settings match every other Worker's, and every other Worker that stores logs keeps its invocation logs.",
    whyNoSurface:
      "Workers Logs are a setting Cloudflare applies to a deployed Worker, and lab runs Cloud without Cloudflare's logging. No request can see it.",
    imports: ["../testing/production-workers.ts"],
  },
  "cloud-session-callers-run-beside-the-database": {
    file: "apps/hosted/cloud/test/session-location.test.ts",
    rule: "In the production stack every Worker bound to another Worker's MCP session objects, Api and ApiApps among them, is placed in the database's region.",
    whyNoSurface:
      "Cloudflare creates a session object near the Worker that first asks for it. Placement is a setting of a deployed Worker, and lab runs Cloud on one machine.",
    imports: ["../testing/production-workers.ts"],
  },
  "cloud-session-objects-take-no-location-hint": {
    file: "apps/hosted/cloud/test/session-location.test.ts",
    rule: "The MCP gateway asks Cloudflare for a session object, in Api's own sessions and in the twin's, without a location hint, even when its Worker has one for app data.",
    whyNoSurface:
      "A hint changes only where Cloudflare creates the object, and lab's workerd ignores it. The test runs the gateway and reads what it asks its session namespaces for.",
    imports: ["../testing/session-gateway.ts"],
  },
  "telemetry-isolate-metrics-need-a-target": {
    file: "packages/telemetry/test/metrics-export.test.ts",
    rule: "A Cloud isolate sends the metrics it updates to its metrics target. With no metrics target it sends them nowhere, and its spans and logs still leave.",
    whyNoSurface:
      "Telemetry reaches only the operator's collector; the test reads the requests the isolate sends.",
    imports: ["../src/isolate.ts", "../src/transport.ts"],
  },
  "telemetry-otlp-endpoint-exports-metrics": {
    file: "packages/telemetry/test/metrics-export.test.ts",
    rule: "A Self-host, local or desktop process given only OTEL_EXPORTER_OTLP_ENDPOINT exports its metrics, spans and logs to that collector, in either metrics encoding.",
    whyNoSurface:
      "Telemetry reaches only the collector the operator names; the test reads the requests the process sends it.",
    imports: ["../src/config.ts", "../src/layer.ts", "../src/transport.ts"],
  },
  "cloud-telemetry-request-context-on-console-only": {
    file: "packages/telemetry/test/request-context.test.ts",
    rule: "A Cloud isolate writes the line that names each request's trace to its console and never to its logs target. Every other line goes to both, in order, and an export that would carry only that line is not sent.",
    whyNoSurface:
      "Logs reach only Cloudflare's console and the operator's log collector; the test reads both from the isolate's exporter.",
    imports: ["../src/http.ts", "../src/isolate.ts", "../src/transport.ts"],
  },
  "telemetry-otlp-endpoint-exports-request-context": {
    file: "packages/telemetry/test/request-context.test.ts",
    rule: "A Self-host, local or desktop process given OTEL_EXPORTER_OTLP_ENDPOINT exports every line it logs to that collector, including the line that names each request's trace.",
    whyNoSurface:
      "Telemetry reaches only the collector the operator names; the test reads the requests the process sends it.",
    imports: ["../src/config.ts", "../src/http.ts", "../src/layer.ts", "../src/transport.ts"],
  },
  "cloud-invocation-summary-names-its-trace": {
    file: "apps/hosted/cloud/test/invocation-trace.test.ts",
    rule: "The tail Worker's summary of a Cloud invocation names the trace and span of the request it served, read from the line the Worker writes to its console, and marks the trace as sampled whether or not the caller sampled it.",
    whyNoSurface:
      "The summary reaches only the operator's trace collector; the test hands the console lines a request writes to the tail Worker's own summary.",
    imports: [
      "../src/implementation/invocation-summary.ts",
      "@executor-js/telemetry/http",
      "@executor-js/telemetry/isolate",
      "@executor-js/telemetry/transport",
    ],
  },
  "mcp-optional-refusals-not-failures": {
    file: "packages/apps/test/mcp-optional-refusals.test.ts",
    rule: "When an MCP server refuses the optional event stream GET and the session-ending DELETE with 405, as the Streamable HTTP spec allows, a discovery that lists every tool records each refused request with its 405 response status and no error.",
    whyNoSurface:
      "A discovery that succeeds lists the same tools whether its spans failed or not; span status reaches only the operator's trace collector, which no surface returns.",
    imports: ["../src/implementation/mcp.ts", "@executor-js/telemetry"],
  },
  "oauth-setup-names-the-service-of-unused-clients": {
    file: "packages/sdk/test/oauth-client-addresses.test.ts",
    rule: "When an app names a service but signs in at an address that service does not publish, and a client has to be entered, its sign-in setup gives both the address and the service, so a form can say why a client saved for the service is not offered. In every other case it gives only the issuer that its clients belong to.",
    whyNoSurface:
      "It takes a service and an app whose sign-in names another address, which no test host has. The test reads the SDK's real setup over a real database, against stand-in services.",
    imports: ["../testing/oauth-callbacks.ts"],
  },
  "oauth-client-used-only-at-its-address": {
    file: "packages/sdk/test/oauth-client-addresses.test.ts",
    rule: "An OAuth client kept for a service signs in only at a token address that service publishes. An app that names the service with another address is offered none of them, and picking one is refused.",
    whyNoSurface:
      "It takes a service and an app whose sign-in names another address, which no test host has. The test signs in through the SDK's real sign-in over a real database, against stand-in services.",
    imports: ["../testing/oauth-callbacks.ts"],
  },
  "oauth-client-kept-for-its-address": {
    file: "packages/sdk/test/oauth-client-addresses.test.ts",
    rule: "A client entered for an app whose token address its service does not publish belongs to exactly that address: it signs in there, and the service's own apps do not see it.",
    whyNoSurface:
      "It takes a service and an app whose sign-in names another address, which no test host has. The test signs in through the SDK's real sign-in over a real database, against stand-in services.",
    imports: ["../testing/oauth-callbacks.ts"],
  },
  "oauth-published-address-is-the-service": {
    file: "packages/sdk/test/oauth-client-addresses.test.ts",
    rule: "An app that names the addresses a service publishes shares the owner's clients for that service, however the app names them.",
    whyNoSurface:
      "It takes a service and an app whose sign-in names another address, which no test host has. The test signs in through the SDK's real sign-in over a real database, against stand-in services.",
    imports: ["../testing/oauth-callbacks.ts"],
  },
  "oauth-unconfirmed-registration-is-not-shared": {
    file: "packages/sdk/test/oauth-client-addresses.test.ts",
    rule: "A client registered at an address the named service does not publish serves the connection it was registered for and no other.",
    whyNoSurface:
      "It takes a service and an app whose sign-in names another address, which no test host has. The test signs in through the SDK's real sign-in over a real database, against stand-in services.",
    imports: ["../testing/oauth-callbacks.ts"],
  },
  "oauth-reconnect-keeps-the-client-at-its-address": {
    file: "packages/sdk/test/oauth-client-addresses.test.ts",
    rule: "An account renews and reconnects with the client it has while its token address stays the same. When the app names another address, the person is asked for a client.",
    whyNoSurface:
      "It takes a service and an app whose sign-in names another address, which no test host has. The test signs in through the SDK's real sign-in over a real database, against stand-in services.",
    imports: ["../testing/oauth-callbacks.ts"],
  },
  "oauth-unavailable-metadata-is-not-a-missing-client": {
    file: "packages/sdk/test/oauth-client-addresses.test.ts",
    rule: "When a service's metadata is briefly unavailable, signing in says to try again. It never asks for an OAuth client because of that.",
    whyNoSurface:
      "It takes a service and an app whose sign-in names another address, which no test host has. The test signs in through the SDK's real sign-in over a real database, against stand-in services.",
    imports: ["../testing/oauth-callbacks.ts"],
  },
  "oauth-refused-renewals-pause": {
    file: "packages/sdk/test/oauth-refused-renewals.test.ts",
    rule: "Once a service has clearly refused every renewal of an account for a day, Executor says why and renews at most every six hours, keeps the saved sign-in, and one renewal that succeeds restores the account.",
    whyNoSurface:
      "Every state here follows a day of a service refusing renewals, which no journey waits for. The test signs in and renews through the SDK's real OAuth code over a real database and a controlled clock, against a stand-in service.",
    imports: ["../testing/oauth-callbacks.ts"],
  },
  "oauth-refused-token-asks-to-reconnect": {
    file: "packages/sdk/test/oauth-refused-renewals.test.ts",
    rule: "Once X has refused an account's saved token at every renewal for a day, Executor asks to reconnect the account and its runs renew at most every six hours. It keeps the saved sign-in and the registered client, and one renewal that succeeds restores the account.",
    whyNoSurface:
      "Every state here follows a service refusing renewals for minutes or a day, which no journey waits for. The test signs in and renews through the SDK's real OAuth code over a real database and a controlled clock, against a stand-in service that answers at X's address.",
    imports: ["../testing/oauth-callbacks.ts"],
  },
  "oauth-briefly-refused-token-recovers": {
    file: "packages/sdk/test/oauth-refused-renewals.test.ts",
    rule: "A saved token that X refuses for some minutes and then accepts again never marks the account, and a later refusal starts the day again.",
    whyNoSurface:
      "Every state here follows a service refusing renewals for minutes or a day, which no journey waits for. The test signs in and renews through the SDK's real OAuth code over a real database and a controlled clock, against a stand-in service that answers at X's address.",
    imports: ["../testing/oauth-callbacks.ts"],
  },
  "oauth-similar-refusals-never-pause-renewals": {
    file: "packages/sdk/test/oauth-refused-renewals.test.ts",
    rule: "Only X's exact answer for a refused token counts as one: other words with the same code, or the same answer from another service, never mark an account.",
    whyNoSurface:
      "Every state here follows a service refusing renewals for minutes or a day, which no journey waits for. The test signs in and renews through the SDK's real OAuth code over a real database and a controlled clock, against a stand-in service that answers at X's address.",
    imports: ["../testing/oauth-callbacks.ts"],
  },
  "oauth-refused-shared-account-says-why": {
    file: "packages/sdk/test/oauth-refused-renewals.test.ts",
    rule: "A call that uses an account the app links for everyone keeps why the service refused it, and names someone who can edit the app as the one to fix it.",
    whyNoSurface:
      "The account must first be refused for a day, which no journey waits for. The test resolves an app's linked accounts as a call does, with an account whose renewals are settled as refused.",
    imports: [
      "../src/contracts/oauth.ts",
      "../src/contracts/shared.ts",
      "../src/implementation/tools.ts",
    ],
  },
  "oauth-passing-failures-never-pause-renewals": {
    file: "packages/sdk/test/oauth-refused-renewals.test.ts",
    rule: "Outages, rate limits and answers Executor cannot read never mark an account as refused, and one between refusals starts the day again.",
    whyNoSurface:
      "Every state here follows a day of a service refusing renewals, which no journey waits for. The test signs in and renews through the SDK's real OAuth code over a real database and a controlled clock, against a stand-in service.",
    imports: ["../testing/oauth-callbacks.ts"],
  },
  "oauth-refused-renewals-keep-working-tokens": {
    file: "packages/sdk/test/oauth-refused-renewals.test.ts",
    rule: "An account whose access token has not expired keeps using it, and is not shown as needing sign-in, whatever its renewals do.",
    whyNoSurface:
      "Every state here follows a day of a service refusing renewals, which no journey waits for. The test signs in and renews through the SDK's real OAuth code over a real database and a controlled clock, against a stand-in service.",
    imports: ["../testing/oauth-callbacks.ts"],
  },
  "oauth-reconnect-replaces-refused-client": {
    file: "packages/sdk/test/oauth-refused-renewals.test.ts",
    rule: "Reconnecting an account whose client the service refused for a day registers a new client if Executor registered the old one, and keeps a client a person entered.",
    whyNoSurface:
      "Every state here follows a day of a service refusing renewals, which no journey waits for. The test signs in and renews through the SDK's real OAuth code over a real database and a controlled clock, against a stand-in service.",
    imports: ["../testing/oauth-callbacks.ts"],
  },
  "oauth-reconnect-replaces-registered-client": {
    file: "packages/sdk/test/oauth-old-client-reconnect.test.ts",
    rule: "A reconnect whose old client cannot use the current callback signs in with an automatic client when the grant proves Executor registered the old one.",
    whyNoSurface:
      "Only Executor Cloud has a previous callback, and only a client saved before October 2026 can be recorded as entered though Executor registered it; no journey can create one. The test signs in through the SDK's real sign-in over a real database, against a stand-in service that accepts only a client's registered redirect URLs.",
    imports: ["../testing/oauth-callbacks.ts"],
  },
  "oauth-reconnect-keeps-entered-client": {
    file: "packages/sdk/test/oauth-old-client-reconnect.test.ts",
    rule: "A reconnect never replaces a client a person entered, and sends the callback that client is known to allow, even after the service changed the scopes or metadata it advertises.",
    whyNoSurface:
      "Only Executor Cloud has a previous callback, and only a client saved before October 2026 can be recorded as entered though Executor registered it; no journey can create one. The test signs in through the SDK's real sign-in over a real database, against a stand-in service that accepts only a client's registered redirect URLs.",
    imports: ["../testing/oauth-callbacks.ts"],
  },
  "oauth-reconnect-keeps-current-client": {
    file: "packages/sdk/test/oauth-old-client-reconnect.test.ts",
    rule: "A reconnect of an account connected at the current callback keeps its client and callback, whether Executor registered the client or a person entered it.",
    whyNoSurface:
      "Only Executor Cloud has a previous callback, and only a client saved before October 2026 can be recorded as entered though Executor registered it; no journey can create one. The test signs in through the SDK's real sign-in over a real database, against a stand-in service that accepts only a client's registered redirect URLs.",
    imports: ["../testing/oauth-callbacks.ts"],
  },
  "oauth-reconnect-without-registration-keeps-client": {
    file: "packages/sdk/test/oauth-old-client-reconnect.test.ts",
    rule: "Where the service registers no clients, a reconnect keeps an old client Executor registered and sends the previous callback it was registered at.",
    whyNoSurface:
      "Only Executor Cloud has a previous callback, and only a client saved before October 2026 can be recorded as entered though Executor registered it; no journey can create one. The test signs in through the SDK's real sign-in over a real database, against a stand-in service that accepts only a client's registered redirect URLs.",
    imports: ["../testing/oauth-callbacks.ts"],
  },
  "oauth-reconnect-reports-unknown-callback": {
    file: "packages/sdk/test/oauth-old-client-reconnect.test.ts",
    rule: "When nothing stored says which callback an old client allows, or who made it, a reconnect keeps it and the setup check for that account says so, so the form can offer the choice.",
    whyNoSurface:
      "Only Executor Cloud has a previous callback, and only a client saved before October 2026 can be recorded as entered though Executor registered it; no journey can create one. The test signs in through the SDK's real sign-in over a real database, against a stand-in service that accepts only a client's registered redirect URLs.",
    imports: ["../testing/oauth-callbacks.ts"],
  },
  "connect-form-own-client-is-not-an-error": {
    file: "packages/dashboard-start/test/own-client-ui.test.ts",
    rule: "When Connect finds that no sign-in of Executor's own works with the app, the connect form asks for the person's OAuth client in a neutral notice and shows no error. The notice names the host of the app's sign-in address when the app declares one, takes the focus so that a screen reader reads it, and leaves the redirect URL, the app's own guide and the client fields in place.",
    whyNoSurface:
      "It takes a server with its operator's own OAuth client, which is fixed to a public service's sign-in address. The journeys' servers have none and sign in only at a stand-in.",
    imports: ["./own-client-dom.ts", "@executor-js/sdk", "react", "react-dom/client"],
  },
  "connect-form-shows-own-client-permissions": {
    file: "packages/dashboard-start/test/own-client-ui.test.ts",
    rule: "The connect form lists the permissions of the OAuth client it is about to use: Executor's own client's before Connect, and those a client of the person's own asks for once the form asks for one or a reconnect keeps one.",
    whyNoSurface:
      "It takes a server with its operator's own OAuth client, which is fixed to a public service's sign-in address. The journeys' servers have none and sign in only at a stand-in.",
    imports: ["./own-client-dom.ts", "@executor-js/sdk", "react", "react-dom/client"],
  },
  "connect-form-hides-unknown-permissions": {
    file: "packages/dashboard-start/test/own-client-ui.test.ts",
    rule: "When Executor can't tell which OAuth client a reconnect uses, the connect form lists and counts no permissions and says that Executor can't tell in advance which ones the service will ask for. Once the person chooses a client of their own, the form lists that client's permissions.",
    whyNoSurface:
      "It takes a server with its operator's own OAuth client, which is fixed to a public service's sign-in address. The journeys' servers have none and sign in only at a stand-in.",
    imports: ["./own-client-dom.ts", "@executor-js/sdk", "react", "react-dom/client"],
  },
  "connect-form-offers-a-saved-client": {
    file: "packages/dashboard-start/test/own-client-ui.test.ts",
    rule: "When no sign-in of Executor's own works with the app and the person can use a saved OAuth client, the notice tells them to choose one or create a new one, and the list to choose from stands above the notice, also on a reconnect.",
    whyNoSurface:
      "It takes a server with its operator's own OAuth client, which is fixed to a public service's sign-in address. The journeys' servers have none and sign in only at a stand-in.",
    imports: ["./own-client-dom.ts", "@executor-js/sdk", "react", "react-dom/client"],
  },
  "connect-form-failed-client-is-an-error": {
    file: "packages/dashboard-start/test/own-client-ui.test.ts",
    rule: "The connect form shows an error when a sign-in fails for any reason other than a missing OAuth client, and when it fails with a client the person entered.",
    whyNoSurface:
      "The second case follows a notice that takes a server with its operator's own OAuth client, which the journeys' servers do not have.",
    imports: ["./own-client-dom.ts", "@executor-js/sdk", "react", "react-dom/client"],
  },
  "oauth-operator-client-reaches-the-app": {
    file: "packages/sdk/test/oauth-operator-client-hosts.test.ts",
    rule: "An app whose declared hosts include none that the operator's OAuth client may send its token to is never signed in with that client, on a first sign-in or a reconnect. The person's own client signs in instead, and without one the sign-in asks for it.",
    whyNoSurface:
      "No test host has an operator's client: its credentials belong to the operator, and the service it signs in at must know it. The test signs in through the SDK's real sign-in over a real database, against a stand-in service.",
    imports: ["../testing/oauth-callbacks.ts", "../src/contracts/oauth.ts"],
  },
  "oauth-unreached-app-shares-no-client": {
    file: "packages/sdk/test/oauth-operator-client-hosts.test.ts",
    rule: "A sign-in that passes over the operator's OAuth client because it does not reach the app registers no client that the owner's other apps would sign in with.",
    whyNoSurface:
      "No test host has an operator's client: its credentials belong to the operator, and the service it signs in at must know it. The test signs in through the SDK's real sign-in over a real database, against a stand-in service.",
    imports: ["../testing/oauth-callbacks.ts", "../src/contracts/oauth.ts"],
  },
  "oauth-app-hosts-matter-only-to-an-offered-client": {
    file: "packages/sdk/test/oauth-operator-client-hosts.test.ts",
    rule: "The hosts an app declares change only a sign-in the operator's OAuth client would be offered for. A sign-in whose scopes rule that client out signs in as if there were none.",
    whyNoSurface:
      "No test host has an operator's client: its credentials belong to the operator, and the service it signs in at must know it. The test signs in through the SDK's real sign-in over a real database, against a stand-in service.",
    imports: ["../testing/oauth-callbacks.ts", "../src/contracts/oauth.ts"],
  },
  "oauth-refused-client-is-not-kept": {
    file: "packages/sdk/test/oauth-operator-client-hosts.test.ts",
    rule: "When an app is out of the operator's OAuth client's reach and its service has refused, for a day, a client Executor registered there, reconnecting that account does not sign in with it again: the person is asked for one.",
    whyNoSurface:
      "No test host has an operator's client, and the refusals take a day. The test signs in through the SDK's real sign-in over a real database, against a stand-in service.",
    imports: ["../testing/oauth-callbacks.ts", "../src/contracts/oauth.ts"],
  },
  "oauth-refused-client-is-tried-as-before": {
    file: "packages/sdk/test/oauth-operator-client-hosts.test.ts",
    rule: "An app's declared hosts change what happens to a refused OAuth client only where they rule out the operator's. Elsewhere a reconnect still tries the client the service has refused for a day when no other can be registered.",
    whyNoSurface:
      "No test host has an operator's client, and the refusals take a day. The test signs in through the SDK's real sign-in over a real database, against a stand-in service.",
    imports: ["../testing/oauth-callbacks.ts", "../src/contracts/oauth.ts"],
  },
  "oauth-setup-names-own-client-permissions": {
    file: "packages/sdk/test/oauth-operator-client-hosts.test.ts",
    rule: "When the operator's OAuth client may ask for only some of the permissions a service advertises, the sign-in setup also names those a client of the person's own asks for, and for a reconnect the ones the kept client's sign-in sends, however that client was added.",
    whyNoSurface:
      "No test host has an operator's client: its credentials belong to the operator, and the service it signs in at must know it. The test signs in through the SDK's real sign-in over a real database, against a stand-in service.",
    imports: ["../testing/oauth-callbacks.ts", "../src/contracts/oauth.ts"],
  },
  "oauth-setup-admits-an-unknown-client": {
    file: "packages/sdk/test/oauth-operator-client-hosts.test.ts",
    rule: "When an account records no hosts and the operator's OAuth client asks for other permissions, the sign-in setup says that it can't tell which client Executor chooses for a reconnect, if the account signed in with a client of the person's own or the service takes a client's web address. It still names a saved client that the reconnect keeps.",
    whyNoSurface:
      "No test host has an operator's client: its credentials belong to the operator, and the service it signs in at must know it. The test signs in through the SDK's real sign-in over a real database, against a stand-in service.",
    imports: ["../testing/oauth-callbacks.ts", "../src/contracts/oauth.ts"],
  },
  "oauth-setup-skips-a-refused-client": {
    file: "packages/sdk/test/oauth-operator-client-hosts.test.ts",
    rule: "When a service has refused, for a day, a client Executor registered, and the operator's OAuth client can take its place, the sign-in setup for reconnecting that account names the operator's client, as the sign-in then uses it, not the refused one.",
    whyNoSurface:
      "No test host has an operator's client, and the refusals take a day. The test signs in through the SDK's real sign-in over a real database, against a stand-in service.",
    imports: ["../testing/oauth-callbacks.ts", "../src/contracts/oauth.ts"],
  },
  "oauth-setup-counts-the-accounts-operator-client": {
    file: "packages/sdk/test/oauth-operator-client-hosts.test.ts",
    rule: "For a reconnect, the sign-in setup counts the operator's OAuth client that the account signed in with, as the sign-in itself does, also when that client is no longer offered to new accounts.",
    whyNoSurface:
      "No test host has an operator's client: its credentials belong to the operator, and the service it signs in at must know it. The test signs in through the SDK's real sign-in over a real database, against a stand-in service.",
    imports: ["../testing/oauth-callbacks.ts", "../src/contracts/oauth.ts"],
  },
  "oauth-operator-client-offered-where-it-reaches": {
    file: "packages/sdk/test/oauth-operator-client-hosts.test.ts",
    rule: "The operator's OAuth client stays offered to an app that declares at least one host its token may be sent to, and to one that declares none.",
    whyNoSurface:
      "No test host has an operator's client: its credentials belong to the operator, and the service it signs in at must know it. The test signs in through the SDK's real sign-in over a real database, against a stand-in service.",
    imports: ["../testing/oauth-callbacks.ts", "../src/contracts/oauth.ts"],
  },
  "oauth-renewal-survives-process-death": {
    file: "packages/sdk/test/oauth-renewal-crash.test.ts",
    rule: "When a process is killed after a service replaced a refresh token and before the new one is saved, the next process saves that answer instead of sending the spent token. The spent token is sent once.",
    whyNoSurface:
      "No surface can stop a process between a service's answer and the save. The test kills the renewing process there, with the relay in a real workerd and storage on disk.",
    imports: ["../testing/renewal-relay.ts"],
  },
  "oauth-renewal-expired-answer-renews-again": {
    file: "packages/sdk/test/oauth-renewal-crash.test.ts",
    rule: "An answer that the relay kept counts its access token's lifetime from when the service answered. When the next process finds it after that token expired, it renews again with the new refresh token.",
    whyNoSurface:
      "No surface can stop a process between a service's answer and the save, or make a token expire in between. The test kills the renewing process there and starts the next one a minute later on its clock.",
    imports: ["../testing/renewal-relay.ts"],
  },
  "oauth-renewal-large-answer-survives": {
    file: "packages/sdk/test/oauth-renewal-crash.test.ts",
    rule: "When the relay keeps a large answer in several parts, the next process recovers the renewed sign-in.",
    whyNoSurface:
      "No surface can stop a process between a service's answer and the save, and no test service sends an answer of 3 MB. The test does both.",
    imports: ["../testing/renewal-relay.ts"],
  },
  "oauth-renewal-answer-used-once": {
    file: "packages/sdk/test/oauth-renewal-crash.test.ts",
    rule: "A kept renewal answer serves only the grant state it was asked for. Once a renewal is saved, a later renewal asks the service again, even if the service repeats its tokens and the kept answer could not be dropped.",
    whyNoSurface:
      "Which requests reach the service, and an answer the relay failed to drop, show on no surface. The test counts the service's requests and drops the relay's deletions.",
    imports: ["../testing/renewal-relay.ts"],
  },
  "oauth-renewal-drop-names-its-answer": {
    file: "packages/sdk/test/oauth-renewal-crash.test.ts",
    rule: "Dropping a renewal's kept answer removes that answer only, so a drop that arrives late leaves the answer to a later renewal in place.",
    whyNoSurface: "No surface shows the relay's kept answers or delays its deletions.",
    imports: ["../testing/renewal-relay.ts"],
  },
  "oauth-renewal-answer-returned-at-once": {
    file: "packages/sdk/test/oauth-renewal-crash.test.ts",
    rule: "The renewal relay returns a service's answer without waiting to keep it, so the renewing process can save it even if the relay fails before its own copy is stored.",
    whyNoSurface: "No surface can stall or stop the relay's storage. The test stalls it.",
    imports: ["../testing/renewal-relay.ts"],
  },
  "oauth-renewal-works-without-relay": {
    file: "packages/sdk/test/oauth-renewal-crash.test.ts",
    rule: "A renewal waits a bounded time to reach the relay. If it cannot, the service was not contacted, and the renewing process sends the request itself, once.",
    whyNoSurface:
      "No surface can make the relay unreachable or slow. The test refuses or stalls it.",
    imports: ["../testing/renewal-relay.ts"],
  },
  "oauth-renewal-unknown-outcome-waits": {
    file: "packages/sdk/test/oauth-renewal-crash.test.ts",
    rule: "After a renewal is handed to the relay and no answer returns, the refresh token is not sent directly. The grant stays usable, and the next renewal to reach the relay saves the kept answer.",
    whyNoSurface:
      "No surface can cut the relay's reply or count the service's requests. The test does both.",
    imports: ["../testing/renewal-relay.ts"],
  },
  "oauth-renewal-relay-off-is-direct": {
    file: "packages/sdk/test/oauth-renewal-crash.test.ts",
    rule: "While a host does not send renewals through the relay, an ordinary renewal calls only the service. A renewal another server handed to the relay with its outcome unknown is still looked up there.",
    whyNoSurface:
      "No surface shows which process sent a renewal. The test counts calls to the relay.",
    imports: ["../testing/renewal-relay.ts"],
  },
  "oauth-renewal-direct-claim-is-ordinary": {
    file: "packages/sdk/test/oauth-renewal-crash.test.ts",
    rule: "Only a renewal handed to the relay is claimed as relayed. One sent directly because the relay is away takes an ordinary claim, so if its process dies the next one renews without the relay.",
    whyNoSurface:
      "No surface shows how a renewal was claimed or can take the relay away. The test does.",
    imports: ["../testing/renewal-relay.ts"],
  },
  "oauth-renewal-stalled-answer-ends": {
    file: "packages/sdk/test/oauth-renewal-crash.test.ts",
    rule: "The relay's time limit covers the service's whole answer. A renewal whose service sends headers and then stalls ends at the limit, and the next renewal of that sign-in asks the service again.",
    whyNoSurface:
      "No surface can stall a service partway through an answer or make the relay's minute pass. The test does both.",
    imports: ["../testing/renewal-relay.ts"],
  },
  "oauth-renewal-answered-relay-rests": {
    file: "packages/sdk/test/oauth-renewal-crash.test.ts",
    rule: "Once a service has answered, the relay holds no timer for that renewal, so its object can leave memory instead of being billed until the limit. An answer not yet saved is still replayed afterwards.",
    whyNoSurface:
      "No surface shows a relay's timers or when its object leaves memory. The test counts the timers and restarts the object.",
    imports: ["../testing/renewal-relay.ts"],
  },
  "oauth-renewal-failed-relay-rests": {
    file: "packages/sdk/test/oauth-renewal-crash.test.ts",
    rule: "Once a call to a service has failed, before or partway through the answer, the relay holds no timer for that renewal, so its object can leave memory instead of being billed until the limit. The next renewal asks the service again.",
    whyNoSurface:
      "No surface shows a relay's timers or can hang up partway through a service's answer. The test does both.",
    imports: ["../testing/renewal-relay.ts"],
  },
  "oauth-renewal-slowly-stored-answer-survives": {
    file: "packages/sdk/test/oauth-renewal-crash.test.ts",
    rule: "The relay's object stays in memory until a service's answer is stored, even when the caller has left and storing takes longer than the 10 seconds after which an idle object is dropped. The next renewal replays that answer, and the service is asked once.",
    whyNoSurface:
      "No surface can stall the relay's storage or shows when its object leaves memory. The test stalls it, then ends every relay object that is not held until its answer is stored, as Cloudflare does after 10 idle seconds: an idle object beside it is dropped.",
    imports: ["../testing/renewal-relay.ts"],
  },
  "skill-loads-shared-per-version-and-checked-per-reader": {
    file: "packages/sdk/test/shared-skill-loads.test.ts",
    rule: "Reads of an app's skills that overlap in one process load them from the app once, when they are for the same organization, app, exact version and account selection. Each reader still passes its own access check after the load and before it gets anything, so one refused reader learns nothing and holds up nobody.",
    whyNoSurface:
      "Each reader gets the same answer whether or not it shared a load. Only counts of loads and checks show the difference, and duplicate loads of a large skill set end a Cloud session's process.",
    imports: ["../testing/shared-skill-loads.ts"],
  },
  "lost-shared-skill-load-strands-nobody": {
    file: "packages/sdk/test/shared-skill-loads.test.ts",
    rule: "When the first of several overlapping skill reads fails, the others each load for themselves. When it is cancelled, or has not finished 30 seconds after it began, one of the others takes over and the rest wait for that one. A result from before the app's data changed is not handed on. No finished or abandoned load stays behind.",
    whyNoSurface:
      "A client that disconnects or a Worker request that Cloudflare stops at the right moment cannot be arranged from a surface.",
    imports: ["../testing/shared-skill-loads.ts"],
  },
  "skill-read-finds-its-app-once": {
    file: "packages/sdk/test/skill-reads.test.ts",
    rule: "Listing, bundling or reading an app's skills finds the app and its active version in one statement. Named accounts take one more, sent without waiting for the first, and a version that is not active takes one more after it.",
    whyNoSurface:
      "The answers are the same either way. Each repeated statement is a round trip between a Cloud session and Postgres that the person listing skills waits for.",
    imports: ["../testing/skill-reads.ts"],
  },
  "skill-read-serves-the-version-asked-for": {
    file: "packages/sdk/test/skill-reads.test.ts",
    rule: "Listing, bundling or reading an app's skills serves the active version when none is named, and the named one when it is an earlier version of that app. A version of another app is VersionNotFound.",
    whyNoSurface:
      "Journeys read the active version's skills. Naming another app's version takes an id that no page or tool offers for this app.",
    imports: ["../testing/skill-reads.ts"],
  },
  "skill-read-names-the-unreadable-file": {
    file: "packages/sdk/test/skill-reads.test.ts",
    rule: "When a version's app host refuses its skills and the version was packed with a skill file that cannot be read and whose header is short enough to check, listing, bundling or reading its skills fails with that file and the reason. Otherwise, also when the deploy left such a file out, the failure names no file and says that the app's skills, not its tools, could not be loaded.",
    whyNoSurface:
      "Only versions built before unreadable skills were left out are packed with one; a deploy today leaves it out and says so.",
    imports: ["../testing/skill-reads.ts"],
  },
  "skill-read-keeps-to-its-owner": {
    file: "packages/sdk/test/skill-reads.test.ts",
    rule: "A skill read that names an owner answers AppNotFound for an app another owner holds, whichever version or accounts it names, and neither checks access to that app nor runs it.",
    whyNoSurface:
      "A host checks the reader's access to the app first, so on a surface a missing owner filter stays hidden until that check is wrong too.",
    imports: ["../testing/skill-reads.ts"],
  },
  "skill-read-keeps-to-its-owner-when-accounts-fail": {
    file: "packages/sdk/test/skill-reads.test.ts",
    rule: "A skill read answers AppNotFound for an app another owner holds even when the accounts it names cannot be read. For the app's own owner the same failure is a StorageError.",
    whyNoSurface:
      "No request can make the read of the accounts fail while the read of the app beside it succeeds.",
    imports: ["../testing/skill-reads.ts"],
  },
  "skill-read-checks-access-after-a-load": {
    file: "packages/sdk/test/skill-reads.test.ts",
    rule: "A reader that waits for a stored copy of an app's skills, or for a load another reader started, has its access to the app checked for the app's owner once that load has finished and before it gets anything. Access withdrawn meanwhile is refused.",
    whyNoSurface:
      "Access has to be withdrawn while one load is running, which a surface can only do by chance.",
    imports: ["../testing/skill-reads.ts"],
  },
  "large-skill-catalog-shared-while-read": {
    file: "packages/sdk/test/large-skill-catalog.test.ts",
    rule: "While a skill catalog too large for a Cloud isolate to retain is being read, every overlapping read of the same app, version and account selection uses one stored copy, decoded and hashed once. A reader that leaves early strands nobody, no other app's read shares it, and a caller that edits its answer changes nobody else's.",
    whyNoSurface:
      "Each caller receives the same answer whether or not its read shared a copy. Only counts of stored reads and hashes show the duplicates, which end a Cloud isolate when several overlap.",
    imports: ["../testing/large-skills.ts"],
  },
  "mcp-tool-results-fit-the-session": {
    file: "packages/mcp/test/result-room.test.ts",
    rule: "A host can bound the memory tool results take in an MCP session. A result over the bound for one, or one that cannot fit beside the results still in memory, is refused whole with its size, what happened and what to do, never cut short. Every other result is returned unchanged, whatever ran before it. The size of every accepted result is counted when it arrives, and that of one of 1 MB or more is recorded, with nothing it contains.",
    whyNoSurface:
      "Reaching the bound takes a result of more than 32 MB, or several large ones at once, and what it prevents is the end of a Cloud session's isolate at Cloudflare's own memory limit.",
    imports: ["../src/implementation/result-room.ts"],
  },
  "mcp-download-burst-fits-the-session": {
    file: "packages/mcp/test/download-burst.test.ts",
    rule: "When 15 calls fetch the same 5.6 MB file at once and 600 clients then ask for their tools, an MCP session with the Cloud's bounds stays under 95 MB, counts the results of unfinished calls and none after, runs each call once, returns every file whole, sends it in pieces of at most 64 KB and answers every client. A Cloud session's isolate ends at 128 MB, with everything else it holds.",
    whyNoSurface:
      "Memory is not visible to a client until Cloudflare ends the isolate, and no local host has that limit.",
    imports: ["../testing/download-burst.ts"],
  },
  "mcp-large-results-take-turns": {
    file: "packages/mcp/test/result-turns.test.ts",
    rule: "A host can make calls whose results are large take turns. Such a call waits before it runs while the large results of others are being fetched or answered. If its turn does not come within a bounded time it fails saying it did not run, and it did not. Every call that ran gets its result. A call with an input not seen before is expected to be as large as most of its tool's recent results; on such a guess it waits only a short time for room, and then for one of two places set aside for calls of uncertain size. Copies of a call whose size is still unknown when the first of them has taken too long share those two places. A result taken in one keeps it until it is sent. A call known or expected to be small, and any call of a tool that has asked for approval in this session, starts at once, whatever waits. A call that leaves, waiting or running, asks for approval or fails gives its place to the next. A sent answer gives it up shortly after, an answer nobody finishes reading gives it up after a bounded time, and a closing session gives up all of them at once.",
    whyNoSurface:
      "The order in which calls start is not visible to a client, and filling a real session takes tens of megabytes at once. The test uses small bounds and a test clock.",
    imports: ["../testing/turn-calls.ts"],
  },
  "mcp-large-answers-wait-to-be-unpacked": {
    file: "packages/mcp/test/result-turns.test.ts",
    rule: "When a call's answer is at least 1 MB and larger than the session made room for, it waits for room before it is unpacked. It keeps the place its call already has, and has no place in the line of calls that have not run. A small answer never waits. Large answers to one request never wait for each other once one of them is ready, because their room is free only when the whole request is answered. An answer waits for a bounded time in all, for room to be unpacked and for its turn to be sent, and always arrives whole. Its room is free as soon as it is sent, so that answers behind it do not pile up. A call that fails or leaves while its answer waits gives its place to the next, and an answer that asks for room after its call has ended takes none.",
    whyNoSurface:
      "When an answer is unpacked is not visible to a client, and filling a real session takes tens of megabytes at once. The test uses small bounds and a test clock.",
    imports: ["../testing/turn-calls.ts"],
  },
  "mcp-mixed-answers-fit-the-session": {
    file: "packages/mcp/test/mixed-answers.test.ts",
    rule: "When answers of one tool differ much in size and several large ones arrive at once, an MCP session with the Cloud's bounds returns every answer whole, and its memory grows by less than 100 MB, read after a collection each time an answer has been unpacked. The test holds two cases to this: answers of 16, 22, 29 and 2 MB, and six files of 16 MB that hardly get smaller when packed. Most of the tool's answers are small, so nothing tells how large the next ones are before they arrive. More or larger files at once can still go over: a Cloud session's isolate ends at 128 MB, with everything else it holds.",
    whyNoSurface:
      "Memory is not visible to a client until Cloudflare ends the isolate, and no local host has that limit.",
    imports: ["../testing/mixed-answers.ts"],
  },
  "mcp-only-the-executor-app-names-a-format": {
    file: "packages/mcp/test/deployed-format.test.ts",
    rule: "In the list of calls, a deploy through the Executor app that the product supplied names the format it built, under whatever name the app has, next to other deploys and after an approval. A call to any other app names none.",
    whyNoSurface:
      "No product host builds both formats in one test run. The test runs the real MCP host; only the deploys are stand-ins.",
    imports: ["../testing/deployed-format.ts"],
  },
  "mcp-only-a-finished-deploy-names-a-format": {
    file: "packages/mcp/test/deployed-format.test.ts",
    rule: "The list of calls names a format only beside a deploy that succeeded. One that failed, was interrupted or still runs names none.",
    whyNoSurface:
      "The moment between a deploy's answer and the end of its call is too short for a surface to stop a program in it.",
    imports: ["../testing/deployed-format.ts"],
  },
  "mcp-large-replies-are-the-same-message": {
    file: "packages/mcp/test/large-replies.test.ts",
    rule: "On a host that writes large replies in pieces, a reply to a tool call whose result has, by estimate, more characters than the host's limit is written piece by piece while the client takes it. Together the pieces are, character for character, the reply of the same host without that limit, its images, sounds, resources and `_meta` included: on every MCP version Executor speaks, with and without a session, answered at once or after a quiet wait, for Executor's own tools and for an app's tools listed by name.",
    whyNoSurface:
      "A client sees only the finished message, not how it was written. The test asks two hosts for the same result, one with the limit and one without, for many shapes of results.",
    imports: ["../testing/reply-versions.ts"],
  },
  "mcp-large-replies-keep-alives-apart": {
    file: "packages/mcp/test/large-replies.test.ts",
    rule: "While a large reply is written in pieces after a quiet wait, a keep-alive falls due after every piece the client takes, and each one that is sent stands between two messages, never inside one. Without the keep-alives the messages are, character for character, those of the same host writing the reply as a whole.",
    whyNoSurface:
      "When a keep-alive falls due while a reply is written depends on how fast a client reads. The test moves a test clock five seconds after every piece.",
    imports: ["../testing/reply-versions.ts"],
  },
  "mcp-large-replies-are-held-once": {
    file: "packages/mcp/test/large-replies.test.ts",
    rule: "While a session sends a result of 29 MB, which a reply holds twice, its memory stays less than 50 MB above where it began, read after a collection at several points of the reply. This goes for one long text, one long field name and a list of many small items. Nothing of the result is left once the client has the reply.",
    whyNoSurface:
      "Memory is not visible to a client until Cloudflare ends the isolate, and no local host has that limit.",
    imports: ["../testing/large-replies.ts"],
  },
  "mcp-large-replies-are-let-go": {
    file: "packages/mcp/test/large-replies.test.ts",
    rule: "A session lets go of a large result, its images, sounds and resources included, when the client leaves in the middle of the reply, and when a client that stays connected has taken nothing of the reply for 10 to 20 minutes, counted from the moment the result was ready. If such a client reads on later, the reply breaks off with an error and never looks finished. A client that keeps reading gets the whole reply, however slowly it reads. Until a part is sent, only a short mark stands for it in the message that the MCP library keeps, so that nothing else holds it. Long names inside a result's `_meta` are the exception.",
    whyNoSurface:
      "Memory is not visible to a client, and a real client would have to wait for 20 minutes. The test uses a test clock.",
    imports: ["../testing/large-replies.ts"],
  },
  "mcp-approved-results-fit-the-session": {
    file: "packages/mcp/test/approved-result.test.ts",
    rule: "When a host approves a tool call on the caller's behalf, the result that arrives after the approval is held to the same bound as the result of a call that needed none. A result that arrives after any approval counts among those its unfinished program holds, and the call counts as running meanwhile.",
    whyNoSurface:
      "Reaching the bound on a real host takes an approved call that returns more than 32 MB. The test lowers the bound.",
    imports: ["../testing/approved-result.ts"],
  },
  "cloud-mcp-restarts-say-what-happened": {
    file: "apps/hosted/cloud/test/mcp-restarts.test.ts",
    rule: "When a deploy or the memory limit restarts a Cloud MCP session while it answers, or the session goes away, every request it was answering gets a JSON-RPC error that says which of these happened and to check current state before running the same work again, whether the session, the gateway or a half-sent stream saw it first. When Cloudflare refuses a request because the session has too many waiting, each request gets a JSON-RPC error that says it was refused before it started and to try again; an overload of something the session itself called never says so, and neither does a stream that breaks after the answer began, because work may have been done. A connection the session itself lost, any other failure, and a message that expects no answer, are passed on unchanged.",
    whyNoSurface:
      "Only Cloudflare resets a session's isolate, on a deploy or at its memory limit, and no request can ask for either. The test fails the session with Cloudflare's own messages.",
    imports: ["../src/implementation/mcp-forward.ts"],
  },
  "cloud-mcp-restarts-answer-once": {
    file: "apps/hosted/cloud/test/mcp-restarts.test.ts",
    rule: "Wherever a stream of answers from a Cloud MCP session breaks, each request gets exactly one answer: the session's own if its whole line passed, and otherwise a JSON-RPC error that says what happened. An answer that was cut off can't be read as a valid one, not even when only its line end is missing. A batch written as one line answers all its requests, which leaves out only those the client cancelled. A request from the server to the client is no answer, even with the same id. A request whose id takes more than about 980 bytes of JSON can still get both.",
    whyNoSurface:
      "The stream has to break between an answer and the end of the stream, and nothing a client can send makes that happen. The test breaks it there.",
    imports: ["../src/implementation/mcp-forward.ts"],
  },
  "cloud-mcp-restarts-know-the-servers-answers": {
    file: "apps/hosted/cloud/test/mcp-restarts.test.ts",
    rule: "The JSON that the MCP server writes for an answer is recognised as the answer to its request when the stream of a Cloud MCP session breaks right after it.",
    whyNoSurface:
      "The stream has to break between an answer and the end of the stream, and nothing a client can send makes that happen. The test breaks it after an answer the MCP server wrote.",
    imports: ["../src/implementation/mcp-forward.ts"],
  },
  "cloud-mcp-session-server-dies": {
    file: "apps/hosted/cloud/test/mcp-restarts.test.ts",
    rule: "When the server that holds a Cloud MCP session dies before or halfway through an answer, each request it was answering gets a JSON-RPC error that the connection was interrupted and to check current state before running the same work again.",
    whyNoSurface:
      "Nothing a client can send makes Cloudflare stop the server of a session. The test runs the gateway in Cloudflare's runtime and closes the connection of the server behind it.",
    imports: [
      "../src/implementation/mcp-forward.ts",
      "../testing/client-left/session-server.ts",
      "../testing/client-left/workerd.ts",
      "../testing/production-workers.ts",
    ],
  },
  "cloud-mcp-listening-lets-the-session-rest": {
    file: "apps/hosted/cloud/test/mcp-quiet-streams.test.ts",
    rule: "A client that listens for changes on Cloud keeps its stream open for as long as it wants, and the stream keeps speaking, but once the session has acknowledged it, the stream no longer holds the session, and the acknowledgement the client gets promises no announcements. The session can sleep, restart or go away and the client notices nothing. A call still holds its session until it is answered.",
    whyNoSurface:
      "No surface shows whether a session is held or sleeps, and nothing a client can send stops the server of a session. The test runs the gateway in Cloudflare's runtime and watches the connection to the server behind it.",
    imports: ["../testing/quiet-streams.ts"],
  },
  "cloud-mcp-only-an-acknowledged-stream-stays": {
    file: "apps/hosted/cloud/test/mcp-quiet-streams.test.ts",
    rule: "The Cloud gateway keeps a listening stream open by itself only after the MCP server's own acknowledgement has arrived whole, whatever pieces it arrives in, and nothing after it is passed on. A stream that starts with an error or another message, or ends or breaks off before the acknowledgement, reaches the client as the session sent it and ends with it, and so does the stream of any other request.",
    whyNoSurface:
      "Cloudflare decides in which pieces a stream arrives, and no client can choose what the session answers first. The test splits the server's own bytes everywhere.",
    imports: ["../testing/quiet-streams.ts"],
  },
  "cloud-mcp-quiet-streams-by-share": {
    file: "apps/hosted/cloud/test/mcp-quiet-streams.test.ts",
    rule: "One setting says for which share of organizations, per client program, a listening stream stays without its session. An organization that is covered stays covered while the share stays the same or grows. Without the setting every stream stays with its session, and a setting that cannot be read, or names a program twice, stops the deploy.",
    whyNoSurface:
      "The setting belongs to the deployment, and clients see the same open stream either way.",
    imports: ["../testing/quiet-streams.ts"],
  },
  "cloud-mcp-openings-are-bounded": {
    file: "apps/hosted/cloud/test/mcp-quiet-streams.test.ts",
    rule: "The Cloud gateway holds back at most 64 KiB, and the piece that goes over it, of a listening stream while it waits for the acknowledgement. A longer first message is passed on as it came, and the stream then stays with its session, whatever pieces it arrives in.",
    whyNoSurface: "No surface shows how much the gateway holds in memory.",
    imports: ["../testing/quiet-streams.ts"],
  },
  "cloud-mcp-opened-call-ends-as-what-happened": {
    file: "apps/hosted/cloud/test/mcp-restarts.test.ts",
    rule: "When a Cloud MCP call already has an open reply and its session goes away, the client is told that the connection was interrupted and to check current state before running the same work again. Traces record, with the call's method, whether the reply was cut off, its answer was lost, or the client left.",
    whyNoSurface:
      "Nothing a client can send makes Cloudflare stop the server of a session, and no surface shows the traces. The test runs the gateway in Cloudflare's runtime and reads the spans it records.",
    imports: [
      "../src/implementation/mcp-forward.ts",
      "../testing/client-left/session-server.ts",
      "../testing/client-left/workerd.ts",
      "../testing/production-workers.ts",
    ],
  },
  "mcp-excerpts-do-not-hold-their-text": {
    file: "packages/mcp/test/kept-excerpts.test.ts",
    rule: "A program that reads many large texts and keeps only a short piece of each, cut with a string or regular expression method, in one step or many, holds the pieces and not the texts. The exception is a split or global match of a text of 16 million characters or more, whose pieces stay pointers into it. Memory grows with what the program keeps.",
    whyNoSurface:
      "How much memory a running program holds is not visible to a client until the session's isolate runs out and is reset, which takes a hundred megabytes of texts and Cloudflare's own limit.",
    imports: ["../testing/kept-excerpts.ts"],
  },
  "mcp-program-values-stay-near-their-text": {
    file: "packages/mcp/test/program-values.test.ts",
    rule: "A program that holds many results made of rows with the same fields, as it was given them or as new objects built from them, takes less than 2.6 times the memory of their JSON text, everything the session keeps for it included.",
    whyNoSurface:
      "How much memory a running program holds is not visible to a client until the session's isolate runs out and is reset, which takes Cloudflare's own limit.",
    imports: ["../testing/program-values.ts"],
  },
  "mcp-programs-pay-for-the-apps-they-use": {
    file: "packages/mcp/test/waiting-programs.test.ts",
    rule: "What a running program costs a session does not grow with the apps its caller can reach: with 138 apps, each of 50 programs waiting on a call holds less than 0.45 MB. A program still sees every app, and reads the tools of an app once, when it first uses it, however often and from however many places it does.",
    whyNoSurface:
      "How much memory a running program holds is not visible to a client until the session's isolate runs out and is reset, which takes Cloudflare's own limit.",
    imports: ["../testing/waiting-programs.ts"],
  },
  "mcp-held-results-are-estimated": {
    file: "packages/mcp/test/held-results.test.ts",
    rule: "A host can ask how much of the results its running programs received they still hold. Below 8 MB received in all, the answer is all of it. Above, a result counts whole while a sampled part of it is still in memory, and one that is mostly long text is counted apart once its object is gone, because a program can keep the text alone. Following a result does not keep it in memory, and a program that ends holds nothing.",
    whyNoSurface:
      "The estimate is only recorded, as sizes, for Executor's operators. No client sees it.",
    imports: [
      "../testing/held-results.ts",
      "../testing/held-input.ts",
      "../src/implementation/held-results.ts",
      "../src/implementation/result-room.ts",
    ],
  },
  "cloud-quiet-coordinator-sleeps": {
    file: "apps/hosted/cloud/test/schedule-alarm.test.ts",
    rule: "While nothing is due, Cloud's schedule coordinator makes one full pass an hour, no more and no fewer, also when it takes over an alarm set for a later day. The cron's look each minute reads when something is due next and starts no pass.",
    whyNoSurface:
      "A pass that finds nothing shows nowhere. The test drives the coordinator's alarm through hours and counts.",
    imports: ["../testing/sleeping-coordinator.ts"],
  },
  "cloud-due-work-starts-while-the-coordinator-sleeps": {
    file: "apps/hosted/cloud/test/schedule-alarm.test.ts",
    rule: "On Cloud a schedule or a saved delivery starts within two seconds of its time and a webhook source's retry or a subscription's end within a minute, also when the coordinator was replaced. When the wake after a change is lost, the alarm is gone or held by the runtime, or storage can't be read, work starts within about a minute of that being over.",
    whyNoSurface:
      "A request can't lose a wake, hold the runtime's alarm or stop storage at a chosen moment. The test does each and measures when the work starts.",
    imports: ["../testing/sleeping-coordinator.ts"],
  },
  "cloud-mcp-keep-alives-survive-a-deploy": {
    file: "apps/hosted/cloud/test/mcp-keep-alive.test.ts",
    rule: "The gateway in front of Cloud MCP sessions tells each session that it sends the keep-alives, and a session leaves them to it only then. So while a deploy has old and new versions of the two running together, an idle connection still gets one every five seconds, and two at most.",
    whyNoSurface:
      "Two versions of a Worker meet only for moments during a deploy, and no request can choose the pair.",
    imports: ["../testing/keep-alive-handover.ts"],
  },
  "mcp-stopped-list-registers-all-or-nothing": {
    file: "packages/mcp/test/native-registration.test.ts",
    rule: "A tools/list stopped at any step after it read which page tools an app has leaves the server with all of that app's tools and pages, or with none of them.",
    whyNoSurface:
      "Registering takes less than a millisecond, and no surface can stop a request at a chosen step of it. The test stops a list after each step in turn and asks the server what it has.",
    imports: ["../testing/native-registration.ts"],
  },
  "mcp-app-pages-say-why-they-are-missing": {
    file: "packages/mcp/test/app-pages.test.ts",
    rule: "Reading an app's page answers with the page, says that it is not there, or says that the app could not provide it, and the trace holds which. A failure of Executor's own stays an internal error and is reported as itself.",
    whyNoSurface:
      "No surface can make each kind of failure happen, and none shows the trace or the report.",
    imports: ["../testing/app-pages.ts"],
  },
  "mcp-idle-sessions-rest": {
    file: "packages/mcp/test/idle-subscription.test.ts",
    rule: "A host can leave the keep-alives to a gateway in front of it. Then an idle subscription makes its session write once in ten minutes, and not less, because Cloudflare ends a request that waits for nothing. Without a gateway, the session keeps the subscription alive itself, about every five seconds.",
    whyNoSurface:
      "A client gets the same keep-alives either way. What differs is the CPU an idle session uses, which only Cloudflare measures.",
    imports: ["../testing/idle-subscription.ts"],
  },
  "mcp-timers-follow-unfinished-programs": {
    file: "packages/mcp/test/unfinished-programs.test.ts",
    rule: "An MCP server has a timer while a program is unfinished, which lasts until the calls it started have closed, and none a second later or before its first program.",
    whyNoSurface:
      "A timer changes no answer. It decides whether a Cloud session may leave memory, which only Cloudflare's bill shows.",
    imports: ["../testing/unfinished-programs.ts"],
  },
  "mcp-interrupted-starts-leave-nothing": {
    file: "packages/mcp/test/unfinished-programs.test.ts",
    rule: "When a client leaves while its program is starting, at whichever step, the program does not count as running afterwards, so it takes no place from later ones.",
    whyNoSurface:
      "No client can choose the step at which it leaves. The test interrupts the start at each of 200 neighbouring steps.",
    imports: ["../testing/interrupted-starts.ts"],
  },
  "mcp-failed-starts-leave-nothing": {
    file: "packages/mcp/test/unfinished-programs.test.ts",
    rule: "When a program fails to start because of a fault in the host, it does not count as running afterwards, so it takes no place from later ones.",
    whyNoSurface: "No client can make the host fail between admitting a program and running it.",
    imports: ["../testing/interrupted-starts.ts"],
  },
  "mcp-approvals-expire-within-a-second": {
    file: "packages/mcp/test/unfinished-programs.test.ts",
    rule: "A program whose approval nobody answers ends within a second of the approval's expiry, whenever that is, unless another expired program is still closing a call, and answering it afterwards says that it expired.",
    whyNoSurface:
      "A client cannot see when the program ended, only that the approval expired, and approvals last too long for a surface run to wait for one.",
    imports: ["../testing/unfinished-programs.ts"],
  },
  "mcp-ended-approvals-are-forgotten": {
    file: "packages/mcp/test/unfinished-programs.test.ts",
    rule: "A server remembers for 30 minutes how an approval ended, and not longer, whether or not a program has run since. After that only a host that stores the records of its approvals can still say.",
    whyNoSurface:
      "A surface run would have to wait 30 minutes, and no clock a test controls reaches a running host.",
    imports: ["../testing/unfinished-programs.ts"],
  },
  "mcp-ended-approvals-are-bounded": {
    file: "packages/mcp/test/unfinished-programs.test.ts",
    rule: "A server remembers how at most 4,096 approvals ended, and forgets the oldest first.",
    whyNoSurface: "It takes more than 4,096 approvals on one server within 30 minutes.",
    imports: ["../testing/unfinished-programs.ts"],
  },
  "mcp-keep-alives-never-split-a-message": {
    file: "packages/mcp/test/keep-alive.test.ts",
    rule: "An open event stream carries a comment about every five seconds while nothing else is being sent, so that a client that left is noticed. The comment comes only between whole messages, wherever the message is cut into pieces, and everything else in the stream arrives unchanged. Other responses get none, and the comments stop when the reader leaves.",
    whyNoSurface:
      "Which pieces a large answer is cut into is up to the network between a session and the gateway. The test chooses them, with a test clock.",
    imports: ["../testing/keep-alive.ts"],
  },
  "mcp-quiet-calls-open-in-time": {
    file: "packages/mcp/test/quiet-call.test.ts",
    rule: "A tool call that has said nothing for five seconds gets its status, its headers and an event stream, then a comment about every five seconds, and its result when it is there. A faster call is answered as before, and so is any other request: initialize names its session only once it is done. A client that leaves cancels the program, whether or not the response has started.",
    whyNoSurface:
      "Clients wait a minute or more before they give up on a silent response, too long for a test on a surface. The test calls the MCP handler with a test clock and notes when each part of the response arrives.",
    imports: ["../testing/quiet-call.ts"],
  },
  "mcp-quiet-calls-end-with-an-answer": {
    file: "packages/mcp/test/quiet-call.test.ts",
    rule: "When answering a tool call breaks after its stream opened, every request in it gets a JSON-RPC error saying that its work may have finished, and the failure is reported. A client never settles a request whose stream just ends.",
    whyNoSurface:
      "A surface cannot make the server fail outside a tool while it answers one. The test breaks the answer itself, with a test clock.",
    imports: ["../testing/quiet-call.ts"],
  },
  "mcp-call-keeps-one-input-copy": {
    file: "packages/mcp/test/call-input-memory.test.ts",
    rule: "While a tool call runs, an MCP session keeps one copy of the call's input: the decoded one the tool was given. The request's bytes, its text and every other parse of it are released first, so a few calls with inputs of several megabytes fit in a Cloud session's 128 MB.",
    whyNoSurface:
      "How much memory a running call holds is not visible to a client until the session's isolate runs out and is reset, which takes several large calls at once and Cloudflare's own limit.",
    imports: ["../testing/held-input.ts"],
  },
  "sdk-package-imports-follow-node": {
    file: "packages/sdk/test/package-imports.test.ts",
    rule: "An app build resolves a # import through the imports of the package.json nearest its importer by Node's rules: an exact name first, then the pattern with the longest text before its wildcard, conditions in the order the package lists them, null blocking a name, and the first usable target of a list. Unlike Node, it also takes node: and cloudflare: targets.",
    whyNoSurface:
      "A surface shows only whether one app deployed; each rule needs its own package, and a deploy per rule takes seconds. A surface test deploys one package that uses the common ones.",
    imports: ["../src/package-imports.ts", "../testing/package-imports.ts"],
  },
  "sdk-package-imports-stay-in-the-package": {
    file: "packages/sdk/test/package-imports.test.ts",
    rule: "A package's imports can name only its own files or another package by name. A target or wildcard that leaves the package, encoded or not, reaches into node_modules, or is a URL or another # name is refused, and the message names the target.",
    whyNoSurface:
      "Each form of target needs its own published package, and a deploy per form takes seconds.",
    imports: ["../src/package-imports.ts", "../testing/package-imports.ts"],
  },
  "sdk-package-imports-leave-optional-imports": {
    file: "packages/sdk/test/package-imports.test.ts",
    rule: "A build refuses a static # import that maps to nothing or to a missing file. A dynamic import or require of one stays as written, since the app may never reach it, and so does a CSS url(#id), which names an element of the page. One that maps to another package fails as importing that package directly would.",
    whyNoSurface:
      "A surface cannot tell an optional import the build left alone from one it resolved until the app runs it.",
    imports: ["../src/package-imports.ts", "../testing/package-imports.ts"],
  },
  "sdk-lean-build-uses-less-memory": {
    file: "packages/sdk/test/lean-build.test.ts",
    rule: "A lean build compiles an app to exactly the code a normal build gives, without a source map, and its compiler's memory peaks lower because the map is never made. The heap has no limit of its own: near what a build needs, a limit makes it collect until the Worker's CPU time runs out.",
    whyNoSurface:
      "Cloud asks for a lean build only after a build ran out of its 128 MB Worker, a limit local workerd does not enforce, and the result is the same app either way.",
    imports: ["../testing/lean-build.ts"],
  },
  "sdk-tool-input-copy-is-json": {
    file: "packages/sdk/test/json-copy.test.ts",
    rule: "A tool receives its own copy of its input, equal to writing the input as JSON and reading it back. Values JSON cannot carry are dropped, converted or refused exactly as JSON.stringify does.",
    whyNoSurface:
      "A client's input arrives as JSON, so only a caller in the same process can pass values such as dates, negative zero, cycles or objects with toJSON.",
    imports: ["../src/implementation/json-copy.ts"],
  },
  "large-listing-shared-while-in-use": {
    file: "packages/sdk/test/large-listing-sharing.test.ts",
    rule: "A tool listing too large for a Cloud isolate to retain is loaded once while its copy is still in memory, however many pages and readers there are, and remembering it does not keep it there. Another account selection never shares it, and a change to the app's data forgets it. Past the change check window the stored copy is read again: the same one is not decoded twice, a newer one is served, and an older one never replaces it.",
    whyNoSurface:
      "Every surface returns the same tools whether a listing was loaded once or for each page. The test counts loads and collects garbage between reads.",
    imports: ["../testing/large-listing.ts"],
  },
  "large-listings-remembered-are-bounded": {
    file: "packages/sdk/test/large-listing-sharing.test.ts",
    rule: "A process remembers at most 32 tool listings that are too large to retain, however many it reads.",
    whyNoSurface: "What a process remembers changes only its memory, which no surface shows.",
    imports: ["../testing/large-listing.ts"],
  },
  "large-listing-never-replaces-newer": {
    file: "packages/sdk/test/large-listing-sharing.test.ts",
    rule: "When a listing shrinks below the size a process retains, a slower read of the older, larger one does not replace it.",
    whyNoSurface:
      "No surface can delay one read of a stored listing past another. The test stores both.",
    imports: ["../testing/large-listing.ts"],
  },
  "listings-share-bounded-room": {
    file: "packages/sdk/test/listing-room.test.ts",
    rule: "A process counts the memory of the tool listings it reads, evaluates and writes at the same time, and starts no more of them than fit its limits. Ordinary and large listings have limits of their own. A listing larger than the limit is prepared with no other large one beside it. Every reader gets its own whole listing or an error that says the server is busy, and a small listing never waits.",
    whyNoSurface:
      "A surface shows only the listing itself. The test counts what is prepared together on a test clock.",
    imports: ["../testing/listing-room.ts"],
  },
  "a-wait-for-listing-room-ends": {
    file: "packages/sdk/test/listing-room.test.ts",
    rule: "A reader waits 30 seconds for room for a listing, then fails with ToolListingBusy. The app is not remembered as failing, and the same read works once there is room.",
    whyNoSurface:
      "No surface can keep a server's room taken for 30 seconds. The test does on a test clock.",
    imports: ["../testing/listing-room.ts"],
  },
  "listing-room-is-given-back": {
    file: "packages/sdk/test/listing-room.test.ts",
    rule: "The room of a listing is free at once when its answer is written or when its read fails, is refused or is cancelled, at any moment. An evaluation that others may still use keeps its room until it is saved.",
    whyNoSurface:
      "A surface shows only how long the next answer takes. The test asks for all of the room afterwards.",
    imports: ["../testing/listing-room.ts"],
  },
  "a-reader-that-evaluates-gives-its-room-back": {
    file: "packages/sdk/test/listing-room.test.ts",
    rule: "A read that evaluates its listing itself, because the host takes no more background work, gives back all of the listing's room when it finishes or is cancelled.",
    whyNoSurface:
      "A surface shows only how long the next answer takes. The test asks for all of the room afterwards.",
    imports: ["../testing/listing-room.ts"],
  },
  "a-page-nobody-takes-gives-its-room-back": {
    file: "packages/sdk/test/listing-room.test.ts",
    rule: "A page being sent counts until its client has it all. When the client takes nothing for five seconds, as after it left, the page counts no longer.",
    whyNoSurface:
      "No surface can stop between two parts of one answer. The test sends a page on a test clock.",
    imports: ["../testing/listing-room.ts"],
  },
  "large-listing-readers-share-an-evaluation": {
    file: "packages/sdk/test/listing-room.test.ts",
    rule: "While a large listing is evaluated for one reader, another reader of the same listing waits for that evaluation and gets its result, also when it takes longer than a wait for room may.",
    whyNoSurface:
      "A surface cannot make an app's listing take a chosen time on a server's clock. The test counts evaluations on a test clock.",
    imports: ["../testing/listing-room.ts"],
  },
  "listing-refreshes-give-way-to-readers": {
    file: "packages/sdk/test/listing-room.test.ts",
    rule: "A background refresh takes room only once its app has answered, and while it waits for room every reader goes first. At most four refreshes of listings that need room run at once. One that did not start is started by a later read.",
    whyNoSurface:
      "A surface cannot tell a refresh that waits from one that is slow. The test counts evaluations on a test clock.",
    imports: ["../testing/listing-room.ts"],
  },
  "search-index-is-written-once": {
    file: "packages/sdk/test/index-once.test.ts",
    rule: "When several sessions of one process search a tool list that is new to all of them, its search rows are prepared and written once. The other sessions wait for that write for as long as it runs. When it fails, one of them writes again. No search answers before the rows are saved.",
    whyNoSurface:
      "A surface shows neither how often rows are written nor which session wrote them. The test counts writes on a test clock.",
    imports: ["../testing/index-once.ts"],
  },
  "a-stopped-index-write-is-taken-over": {
    file: "packages/sdk/test/index-once.test.ts",
    rule: "Some hosts stop a session without running its finalizers. When that session was writing the search rows of a tool list, the sessions waiting for them notice within seconds that nobody writes any more. One of them writes the rows, and the others wait for it.",
    whyNoSurface:
      "Stopping a session at this point cannot be asked for from a surface. The test stops the clock of the writing session.",
    imports: ["../testing/index-once.ts"],
  },
  "a-listing-refresh-keeps-no-earlier-listing": {
    file: "packages/sdk/test/listing-room.test.ts",
    rule: "While a background refresh runs, nothing in it refers to the listing that its reader was given, so that listing's memory is free once the reader is done.",
    whyNoSurface:
      "Memory is not visible on a surface. The test collects garbage and looks for the listing.",
    imports: ["../testing/listing-memory.ts"],
  },
  "a-session-server-counts-prepared-listings": {
    file: "packages/sdk/test/listing-room.test.ts",
    rule: "A server that runs agents' sessions counts only the listings it prepares. One that must be evaluated waits until it fits beside the others, and one that is already kept is served without waiting, however full the room is.",
    whyNoSurface:
      "No surface can keep a server's room taken while another listing is read. The test does on a test clock.",
    imports: ["../testing/listing-room.ts"],
  },
  "calls-hardly-wait-for-large-listings": {
    file: "packages/sdk/test/listing-room.test.ts",
    rule: "A read that only looks one tool up for a call waits at most one second for room.",
    whyNoSurface: "The call then asks the app about that tool, with the same result.",
    imports: ["../testing/listing-room.ts"],
  },
  "whole-listing-lookups-are-counted": {
    file: "packages/sdk/test/listing-room.test.ts",
    rule: "An app that cannot answer for one tool, or for its schedules alone, answers with its whole listing, which takes room like a read does. After 30 seconds without room, looking a tool up ends with ToolListingBusy, and a tool call goes on as if the tool may write. Reading schedules waits as long as it takes, and never starts without room.",
    whyNoSurface: "The result is the same. The test fills the room on a test clock.",
    imports: ["../testing/listing-room.ts"],
  },
  "a-saved-listing-is-sized-before-it-is-unpacked": {
    file: "packages/sdk/test/listing-room.test.ts",
    rule: "The size of a saved listing is known, exactly, from its packed copy. A reader that has to wait for room drops that copy and reads it again afterwards, and one whose copy is no longer wanted never unpacks it.",
    whyNoSurface: "The result is the same. The test counts the reads and compares the size.",
    imports: ["../testing/packed-lists.ts"],
  },
  "packed-app-answers-are-the-same": {
    file: "packages/sdk/test/listing-room.test.ts",
    rule: "A large answer of an app that travels packed unpacks to exactly the text the app gave, and says its size in advance.",
    whyNoSurface: "A client reads the same answer either way. The test compares texts.",
    imports: ["../testing/packed-lists.ts"],
  },
  "json-in-parts-is-the-same-value": {
    file: "packages/sdk/test/large-answers.test.ts",
    rule: "JSON that arrives in parts gives the value JSON.parse gives for the whole text, wherever the parts were cut. Text that JSON.parse refuses is refused.",
    whyNoSurface: "A client reads the same answer either way. The test compares values.",
    imports: ["../testing/large-answers.ts"],
  },
  "tool-answers-are-packed-by-their-size": {
    file: "packages/sdk/test/large-answers.test.ts",
    rule: "When a caller can be asked for room, a tool's answer that takes 1 MB or more in memory is sent packed with its size, and a smaller one as text. Every character arrives, also a byte order mark at the start of a part. An answer too large to be sent as text is not packed, so that it is refused as before. Nor is one that packing makes larger, because it could then go over the limit for one message. An app server of an earlier version, which asks nothing, sends every answer as text, and its caller makes room once, when a large one arrives.",
    whyNoSurface:
      "A client sees the same answer in either form. The form and the limit of one message between Workers exist only between the app runner and its caller.",
    imports: ["../testing/large-answers.ts"],
  },
  "large-tool-answers-wait-where-they-are-made": {
    file: "packages/sdk/test/large-answers.test.ts",
    rule: "An app server sends a large tool answer only after its caller has said that there is room. Until then it keeps the packed form, at most 48 MB for all its callers together, because it is shared. One more is sent at once and waits at its caller. Every answer arrives whole.",
    whyNoSurface:
      "Where an answer waits is not visible to a client. The test holds back the room and reads what left the app server.",
    imports: ["../testing/large-answers.ts"],
  },
  "app-answers-arrive-the-same-in-every-form": {
    file: "packages/sdk/test/large-answers.test.ts",
    rule: "A caller gets the same answer of an app whether its runner sent text, one packed body or packed parts. A runner sends a packed form only to a caller that asked for it, so callers and runners of different versions work together. Of a very large answer in parts, the caller keeps no part once it has read them.",
    whyNoSurface:
      "The result is the same on every surface. The test sends one answer in each form.",
    imports: ["../testing/large-answers.ts"],
  },
  "listings-saved-in-pieces-read-back-the-same": {
    file: "packages/sdk/test/large-answers.test.ts",
    rule: "A listing is written for its saved copy in pieces, and that copy reads back with the same tools, definitions, routers and sizes.",
    whyNoSurface:
      "A client reads the same listing either way. The test compares it with the original.",
    imports: ["../testing/large-answers.ts"],
  },
  "sharing-definitions-lets-the-original-tools-go": {
    file: "packages/sdk/test/large-answers.test.ts",
    rule: "When a freshly evaluated listing has its definitions shared, its original tools are released, so that a large listing is not in memory twice.",
    whyNoSurface:
      "Memory is not visible on a surface. The test collects garbage and looks for the tools.",
    imports: ["../testing/large-answers.ts"],
  },
  "listing-room-passes-between-requests": {
    file: "packages/sdk/test/listing-room.test.ts",
    rule: "On Workers, room for tool listings passes between requests of one isolate: a request that waits goes on as soon as another gives its room back. When a request ended without doing so, the next one goes on seconds later.",
    whyNoSurface:
      "Requests that share an isolate cannot be arranged from outside. The test runs them in one local workerd.",
    imports: ["../testing/listing-room-workerd.ts"],
  },
  "hosted-tool-pages-answer-the-same-json": {
    file: "apps/hosted/server/test/tool-page-response.test.ts",
    rule: "The hosted tools list answers a page with the JSON its schema gives, as application/json and with its exact length, whatever its size.",
    whyNoSurface:
      "A client reads the same JSON either way. The test compares the bytes and headers of pages of many sizes.",
    imports: ["../testing/tool-page-response.ts"],
  },
  "hosted-tool-pages-wait-packed": {
    file: "apps/hosted/server/test/tool-page-response.test.ts",
    rule: "A large page of the hosted tools list is counted in full while it is sent. When its client takes nothing for a second or two, what is left is packed and counted as such, and it arrives whole when the client goes on. When the client leaves, nothing of it is counted.",
    whyNoSurface:
      "A client reads the same JSON either way. The test reads a page in parts and records what is counted.",
    imports: ["../testing/tool-page-response.ts"],
  },
  "tool-pages-in-pieces-are-the-same": {
    file: "packages/sdk/test/listing-room.test.ts",
    rule: "A page of tools written tool by tool is byte for byte the text its schema gives when encoded whole, and the pages of a listing hold every tool exactly once, in order.",
    whyNoSurface:
      "A client reads the same JSON either way, so no surface shows how it was written.",
    imports: ["../testing/listing-room.ts"],
  },
  "cloud-mcp-listing-waits-its-turn": {
    file: "apps/hosted/cloud/test/mcp-listing-queue.test.ts",
    rule: "A Cloud MCP session runs at most 64 list requests at once. Later ones wait and start in the order they came, and a request that fails or leaves, waiting or running, gives its place to the next. One that waits 30 seconds is answered 503 with Retry-After, having done nothing. Tool calls, direct reads such as skills/get, open streams, answers to questions, notifications, initialize and JSON-RPC batches, which can carry tool calls, never wait.",
    whyNoSurface:
      "A client sees only a slower answer. Reaching the limit takes hundreds of clients of one user at once, and what it prevents is the end of the session's isolate at Cloudflare's own memory limit.",
    imports: [
      "../src/implementation/mcp-listing-queue.ts",
      "../src/implementation/mcp-request-method.ts",
      "../testing/listing-requests.ts",
      "effect/http",
    ],
  },
  "cloud-mcp-shared-lists-are-own-and-current": {
    file: "apps/hosted/cloud/test/mcp-shared-lists.test.ts",
    rule: "List requests that wait together in a Cloud MCP session share one read of what the caller may see. They share it only when every verified fact about the caller is the same: user, client, organization, role, connection, its policy and target, and the address and input asked for. A request never joins a read that began before it was made, so an access change or an app deploy before it always shows. What the reading request had already looked up is not used either. When the request that was reading leaves, those waiting read again; when it fails, each reads for itself. Nothing is kept afterwards.",
    whyNoSurface:
      "Whether two requests shared a read is not visible in their answers. The test records who each read was for, and what had changed when it began.",
    imports: ["../testing/shared-lists.ts"],
  },
  "openapi-overlapping-alternatives-sent": {
    file: "packages/apps/test/openapi-overlaps.test.ts",
    rule: "An imported OpenAPI tool sends a value that at least one oneOf alternative accepts, unchanged. It refuses a value that none accepts and says what is wrong with it.",
    whyNoSurface:
      "Whether alternatives overlap depends on the description. The test varies them and where the union sits, and compares what reaches the service.",
    imports: [
      "../src/contracts/schema.ts",
      "../src/implementation/openapi-compile.ts",
      "../src/implementation/openapi.ts",
      "../src/implementation/schema.ts",
    ],
  },
  "openapi-exact-alternatives-still-sent": {
    file: "packages/apps/test/openapi-overlaps.test.ts",
    rule: "Every value that a description accepts with exact oneOf is sent, including where a not or an if condition holds the alternatives.",
    whyNoSurface:
      "Few descriptions hold a union beneath a not or an if condition. The test varies them and compares each answer with an app's own jsonSchema().",
    imports: [
      "../src/contracts/schema.ts",
      "../src/implementation/openapi-compile.ts",
      "../src/implementation/openapi.ts",
      "../src/implementation/schema.ts",
    ],
  },
  "openapi-request-omits-read-only": {
    file: "packages/apps/test/openapi-read-only.test.ts",
    rule: "An imported OpenAPI tool sends a body that leaves out required properties marked readOnly on the property, on a schema it references or in its allOf. The tool's input schema does not list them as required.",
    whyNoSurface:
      "Descriptions mark a property in several places. The test varies the mark and where the object sits, and compares what reaches the service.",
    imports: [
      "../src/contracts/schema.ts",
      "../src/implementation/openapi-compile.ts",
      "../src/implementation/openapi.ts",
      "../src/implementation/schema.ts",
    ],
  },
  "openapi-other-requirements-kept": {
    file: "packages/apps/test/openapi-read-only.test.ts",
    rule: "A readOnly mark removes only its own property's requirement, and only from a request's body. Other required properties, a property that an object declares again without the mark, the body itself and path parameters stay required, and output schemas and compiled definitions keep every requirement.",
    whyNoSurface:
      "The test compares what a request may leave out with the compiled definitions, which only the cache holds.",
    imports: [
      "../src/contracts/schema.ts",
      "../src/implementation/openapi-compile.ts",
      "../src/implementation/openapi.ts",
      "../src/implementation/schema.ts",
    ],
  },
  "openapi-import-callable-operations": {
    file: "packages/apps/test/openapi-import.test.ts",
    rule: "OpenAPI import reports unfillable route templates as skipped. A GET or HEAD that declares a body, optional or required, stays callable and is sent without it. A usable sibling still sends its path prefix, route and fixed query without a body or fragment.",
    whyNoSurface:
      "The test compares per-operation import diagnostics with the exact request received by the upstream for varying path templates and GET or HEAD bodies. A tool result cannot establish the URL or absence of a body.",
    imports: ["../src/implementation/openapi-compile.ts", "../src/implementation/openapi.ts"],
  },
  "cloud-mcp-list-storm-is-answered": {
    file: "apps/hosted/cloud/test/mcp-list-storm.test.ts",
    rule: "A Cloud MCP session that gets up to 900 list requests of one caller at once answers all of them within the 30 seconds a request may wait, on four database connections and 100 ms a query, by sharing their reads.",
    whyNoSurface:
      "It takes hundreds of clients of one user reconnecting within a second, and a database slower than a test's.",
    imports: ["../testing/shared-lists.ts"],
  },
  "cloud-mcp-records-only-large-sizes": {
    file: "apps/hosted/cloud/test/mcp-message-sizes.test.ts",
    rule: "The Cloud MCP gateway records the length of a request of 64 KB or more as one number, and nothing for a smaller one. A session records how many response streams its isolate holds only from 50. The numbers explain memory failures without recording content or adding to every span.",
    whyNoSurface: "Traces reach only the operator's trace collector.",
    imports: ["../src/implementation/mcp-request-method.ts"],
  },
  "app-runtime-optimizes-a-module-on-one-thread": {
    file: "packages/sdk/test/workerd-flags.test.ts",
    rule: "The workerd that runs apps on Local starts with V8 flags that save memory: one thread at a time optimizes a WebAssembly module, baseline WebAssembly code is kept, and the app bridge can ask for a collection. The optimizing compiler stays on, and a flag the environment gives wins.",
    whyNoSurface:
      "An app builds and runs the same with any of these flags. Only the memory of the process differs, and it depends on the machine's processors. The test starts the pinned workerd and reads the flags its V8 then holds.",
    imports: ["../testing/workerd-flags.ts"],
  },
  "app-runtime-starts-without-a-refused-flag": {
    file: "packages/sdk/test/workerd-flags.test.ts",
    rule: "workerd refuses to start with a flag its V8 does not know. The app runtime then starts again without the flags that save memory and logs a warning, so a workerd release that drops one never stops the server.",
    whyNoSurface:
      "The pinned workerd knows every flag, so no surface can meet a refused one. The test adds a flag it does not know and starts it for real.",
    imports: ["../testing/workerd-flags.ts"],
  },
  "app-data-failures-record-their-kind": {
    file: "packages/sdk/test/data-failures.test.ts",
    rule: "When a call to an app with a database fails outside the app's own error handling, the trace names the kind of failure from a closed set and describes it in that kind's fixed words. The caller's answer doesn't depend on the kind.",
    whyNoSurface:
      "A caller gets the same answer whatever the kind; only the trace differs. The test runs the app runner and the data supervisor in the real Workers runtime, with a database copy in its own isolate, and reads what they record.",
    imports: ["../testing/data-failure-cases.ts", "../testing/data-failures-workerd.ts"],
  },
  "app-data-failures-keep-app-text-inside": {
    file: "packages/sdk/test/data-failures.test.ts",
    rule: "The text of an error an app throws while its database copy loads, or in a call, is only matched against known platform failures. It never reaches a trace, a log Executor writes or the caller.",
    whyNoSurface:
      "A caller gets the same answer whatever the kind; only the trace differs. The test runs the app runner and the data supervisor in the real Workers runtime, with a database copy in its own isolate, and reads what they record.",
    imports: ["../testing/data-failure-cases.ts", "../testing/data-failures-workerd.ts"],
  },
  "app-data-failures-cross-releases": {
    file: "packages/sdk/test/data-failures.test.ts",
    rule: "A runner and a data supervisor of different releases read each other's failures. A failure without a kind is recorded as before, a kind the runner doesn't know is recorded as unrecognized, and a runner that knows no kinds reads a storage failure as before. The caller's answer is the same each time.",
    whyNoSurface:
      "A caller gets the same answer whatever the kind; only the trace differs. The test runs the app runner and the data supervisor in the real Workers runtime, with a database copy in its own isolate, and reads what they record.",
    imports: ["../testing/data-failure-cases.ts", "../testing/data-failures-workerd.ts"],
  },
  "app-worker-idle-unload-ends-cleanly": {
    file: "packages/sdk/test/app-worker-retirement.test.ts",
    rule: "The app Worker stays loaded during a call. After five idle minutes its retirement RPC completes without a workerd error, and a call of the same name immediately loads a new Worker.",
    whyNoSurface:
      "A tool returns the same result whether the idle Worker retired cleanly or killed its own RPC. Only workerd reports that internal error. The test runs the residency sweep against a real Worker Loader with a controlled clock and counts cold starts.",
    imports: ["../testing/retirement-workerd.ts"],
  },
  "openapi-refusal-quotes-only-stated-message": {
    file: "packages/apps/test/openapi-refusals.test.ts",
    rule: "A 4xx answer no declared error matches carries at most the message and code the API stated in a JSON body of 64 KiB or less.",
    whyNoSurface:
      "A caller sees one refused call at a time. Only the app's fetch can answer with every body shape, media type and size.",
    imports: [
      "../src/openapi.ts",
      "../src/index.ts",
      "../src/host.ts",
      "../src/contracts/host.ts",
      "./skill-cache.ts",
    ],
  },
  "openapi-refusal-hides-account-secrets": {
    file: "packages/apps/test/openapi-refusals.test.ts",
    rule: "Every account secret an API echoes in the message of a refused call is replaced, as is, JSON-escaped, URL-encoded or as Basic credentials, including one the 1,024-character bound cuts.",
    whyNoSurface:
      "A caller sees only the replaced text. Only the app host can be given known account secrets and pair them with answers that echo each spelling at each cut.",
    imports: [
      "../src/openapi.ts",
      "../src/index.ts",
      "../src/host.ts",
      "../src/contracts/host.ts",
      "./skill-cache.ts",
    ],
  },
  "refused-call-quotes-stated-message-on-every-path": {
    file: "packages/apps/test/openapi-refusals.test.ts",
    rule: "A 403 from an imported OpenAPI operation, or any 4xx an app passes to decodeJson, carries the message the service stated with account secrets replaced. decodeJson leaves the body readable, and a 5xx or a body in another format adds nothing.",
    whyNoSurface:
      "A caller sees the quoted message, not whether the app could still read the body after decodeJson refused it.",
    imports: [
      "../src/openapi.ts",
      "../src/index.ts",
      "../src/host.ts",
      "../src/contracts/host.ts",
      "./skill-cache.ts",
    ],
  },
  "refused-call-reads-bearer-challenge-parameters": {
    file: "packages/apps/test/openapi-refusals.test.ts",
    rule: "A refused call carries the first `error` and `error_description` of the Bearer challenge the service answered with, in any order and letter case, with blanks around `=` and backslash escapes in quoted text. A value that is not closed counts as absent.",
    whyNoSurface:
      "Agents see one sentence made from the challenge. Only the app host can pair each spelling of a challenge with what was read from it.",
    imports: [
      "../src/openapi.ts",
      "../src/index.ts",
      "../src/host.ts",
      "../src/contracts/host.ts",
      "./skill-cache.ts",
    ],
  },
  "openapi-document-redirects": {
    file: "packages/apps/test/openapi-source.test.ts",
    rule: "The OpenAPI document loader follows at most three redirects on the original origin and releases intermediate response bodies.",
    whyNoSurface:
      "Only the app author's fetch implementation observes the redirect hops, cancellation and request signal while discovering tools.",
    imports: ["../src/openapi.ts"],
  },
  "openapi-document-destination": {
    file: "packages/apps/test/openapi-source.test.ts",
    rule: "A redirected document's final address determines its relative servers and revision even when the document text and configured URL stay the same.",
    whyNoSurface:
      "The host sees the same tool and result from either revision. Only the upstream fetch observes which server path the app used after a document moved.",
    imports: ["../src/openapi.ts", "../src/index.ts", "../src/host.ts", "./skill-cache.ts"],
  },
  "openapi-document-diagnostics": {
    file: "packages/apps/test/openapi-source.test.ts",
    rule: "Discovery and direct resolution report failed OpenAPI downloads with the source origin and available HTTP status, keep invalid documents distinct, and omit private URL parts, response text and transport errors.",
    whyNoSurface:
      "A caller sees the presented failure. Only the app host can check the failure fields before presentation, observe each rejected response being released and supply a stream that fails after the headers arrive.",
    imports: ["../src/openapi.ts", "../src/index.ts", "../src/host.ts", "./skill-cache.ts"],
  },
  "desktop-release-has-no-test-switches": {
    file: "apps/local/desktop/test/release-bundle.test.ts",
    rule: "A release build of the desktop app contains neither test switch, EXECUTOR_DESKTOP_SYSTEM_DIALOGS nor EXECUTOR_DESKTOP_SPELLCHECK, in any file it bundles, and the switches' own code compiled as the release compiles it ignores them when they are set: message and error boxes go to Electron and none reaches the named socket, and spellcheck stays on. A development build still follows both.",
    whyNoSurface:
      "A person sees a shipped app's dialogs and spelling either way; only the bundled files show whether the app would read a test switch, and no journey runs a release build.",
    imports: ["../scripts/build.ts", "@effect/platform-node", "esbuild", "node:url"],
  },
  "desktop-mac-launcher-signature": {
    file: "apps/local/desktop/test/mac-launcher.test.ts",
    rule: "The desktop app stages the complete macOS launcher with its own identifier, link, executable and icon, then signs and strictly verifies the bundle before it can replace an installed launcher. A launcher from an earlier release without a resource seal needs a refresh.",
    whyNoSurface:
      "No journey driver runs packaged Electron on macOS or observes the staged files and codesign results before the launcher appears in Finder.",
    imports: ["../src/implementation/mac-launcher.ts", "@effect/platform-node"],
  },
  "apps-catalog-revisions-bounded": {
    file: "packages/apps/test/catalog-revisions.test.ts",
    rule: "Repeated successful catalog changes retain only the current and preceding revisions, including chunks, named tools, pages and summaries.",
    whyNoSurface:
      "Only the cache store can count the entries and bytes retained after each publication. The returned catalog contains no storage metadata.",
    imports: [
      "../src/implementation/catalog-cache.ts",
      "../src/skills.ts",
      "./skill-cache.ts",
      "@executor-js/app-cache/contracts",
    ],
  },
  "apps-catalog-revisions-failure": {
    file: "packages/apps/test/catalog-revisions.test.ts",
    rule: "A failed refresh leaves the published catalog readable and removes parts staged by failed batch writes.",
    whyNoSurface:
      "Only the cache host can fail a specific write or publication and observe the retained parts and subsequent upstream requests.",
    imports: [
      "../src/implementation/catalog-cache.ts",
      "../src/skills.ts",
      "./skill-cache.ts",
      "@executor-js/app-cache/contracts",
    ],
  },
  "apps-catalog-revisions-reader": {
    file: "packages/apps/test/catalog-revisions.test.ts",
    rule: "When two publications overtake a catalog read, missing parts cause a complete read of the replacement revision.",
    whyNoSurface:
      "Only the cache transport can suspend the result of a manifest acquisition and publish two replacements before returning it to a reader.",
    imports: [
      "../src/implementation/catalog-cache.ts",
      "../src/skills.ts",
      "./skill-cache.ts",
      "@executor-js/app-cache/contracts",
    ],
  },
  "apps-catalog-revisions-rollback": {
    file: "packages/apps/test/catalog-revisions.test.ts",
    rule: "Republishing earlier content remains readable after delayed removal of the original publication.",
    whyNoSurface:
      "Only the cache transport can deliver an invalidation after its caller has timed out and the source has reverted.",
    imports: [
      "../src/implementation/catalog-cache.ts",
      "../src/skills.ts",
      "./skill-cache.ts",
      "@executor-js/app-cache/contracts",
    ],
  },
  "scheduled-occurrence-retried-only-before-start": {
    file: "packages/sdk/test/scheduled-run-retries.test.ts",
    rule: "When a runner stops, by crash or shutdown, before it called a scheduled run's tool, the run ends as RunnerStoppedBeforeStart and the same occurrence is due again, once, unless the schedule changed meanwhile. Once the tool was called the occurrence is never due again. A runner whose run was recovered calls nothing.",
    whyNoSurface:
      "A request cannot stop a host between claiming a run and calling its tool, or start a second runner while the first is still held there. The test holds a runner at each point.",
    imports: [
      "../src/contracts/app-slug.ts",
      "../src/contracts/schedules.ts",
      "../src/contracts/shared.ts",
      "../src/implementation/database.ts",
      "../src/implementation/host-crypto.ts",
      "../src/implementation/schedules.ts",
      "../src/implementation/storage.ts",
      "fumadb-effect/pglite",
    ],
  },
  "removed-organization-changes-no-seats": {
    file: "apps/hosted/cloud/test/removed-organization-seats.test.ts",
    rule: "A removed organization is not among those whose seats are checked, and nothing is sent to billing or recorded for it, also when it is removed while its billing is being read. Every other organization's seats are sent and recorded as before.",
    whyNoSurface:
      "Billing is an outside service, and a request cannot remove an organization while its billing is being read.",
    imports: ["../testing/removed-organization-seats.ts"],
  },
  "suspended-owner-sets-up-no-webhook": {
    file: "packages/sdk/test/webhook-source-suspension.test.ts",
    rule: "While its owner is suspended, a webhook source waiting to be set up is left as it is, and does not keep another owner's source from being set up or tried again, even when it waited longer and fills the sweep. It is set up once the suspension ends.",
    whyNoSurface:
      "Which waiting sources a sweep takes, and in which order, shows only inside the sweep; a request cannot fill one with a suspended owner's sources.",
    imports: [
      "../src/contracts/app-slug.ts",
      "../src/contracts/shared.ts",
      "../src/implementation/database.ts",
      "../src/implementation/host-crypto.ts",
      "../src/implementation/storage.ts",
      "../src/implementation/webhook-sources.ts",
      "fumadb-effect/pglite",
    ],
  },
  "suspended-owner-starts-no-run": {
    file: "packages/sdk/test/scheduled-run-suspension.test.ts",
    rule: "While its owner is suspended, a due schedule runs nothing and records no run, also when the suspension begins as the run is claimed. The schedule stays enabled with its next occurrence ahead, and runs again once the suspension ends. A run whose approval was just answered is cancelled without calling its tool. When the host cannot tell, nothing runs and the work stays due.",
    whyNoSurface:
      "A request cannot begin a suspension at the moment a run is claimed, or make the host's answer unreadable.",
    imports: [
      "../src/contracts/app-slug.ts",
      "../src/contracts/schedules.ts",
      "../src/contracts/shared.ts",
      "../src/implementation/database.ts",
      "../src/implementation/host-crypto.ts",
      "../src/implementation/schedules.ts",
      "../src/implementation/storage.ts",
      "fumadb-effect/pglite",
    ],
  },
  "scheduled-run-outlives-its-coordinator": {
    file: "packages/sdk/test/scheduled-run-leases.test.ts",
    rule: "A run executing under a lease stays running, and is never executed twice, however often a new coordinator recovers its runner. The executor renews the lease, and the next wake is no later than its end. A run whose executor stops renewing ends once the lease has passed: as RunnerStoppedBeforeStart and due again once if its tool was not called, otherwise as RunnerStopped and never repeated.",
    whyNoSurface:
      "A request cannot replace the coordinator or kill the Worker request executing a run at a chosen point. The test holds an executor at each point.",
    imports: [
      "../src/contracts/app-slug.ts",
      "../src/contracts/schedules.ts",
      "../src/contracts/shared.ts",
      "../src/implementation/database.ts",
      "../src/implementation/host-crypto.ts",
      "../src/implementation/schedules.ts",
      "../src/implementation/storage.ts",
      "fumadb-effect/pglite",
    ],
  },
  "a-look-sees-what-a-pass-would-take": {
    file: "packages/sdk/test/quiet-checks.test.ts",
    rule: "For a host that sleeps between passes, one read says whether a pass would take a webhook source now, and another whether it would end a subscription that ran out. A source that isn't due yet, a source that is set up and a source put off while its owner is suspended don't count. Once the owner is back, its source counts again at once.",
    whyNoSurface:
      "Only the host asks, between two passes; what people see is the work itself, done on time. The test saves each state and compares the answer with what a pass takes.",
    imports: [
      "../src/contracts/app-slug.ts",
      "../src/contracts/shared.ts",
      "../src/implementation/database.ts",
      "../src/implementation/events.ts",
      "../src/implementation/host-crypto.ts",
      "../src/implementation/storage.ts",
      "../src/implementation/webhook-sources.ts",
      "fumadb-effect/pglite",
    ],
  },
  "ready-run-wakes-the-scheduler-now": {
    file: "packages/sdk/test/scheduled-run-wake.test.ts",
    rule: "While a run is ready to resume, the scheduler's next wake is now, whether the run's expiry is unset, past or still to come.",
    whyNoSurface:
      "A request cannot leave a ready run waiting: the scheduler takes it at once. The test stores the run.",
    imports: [
      "../src/contracts/schedules.ts",
      "../src/contracts/shared.ts",
      "../src/implementation/database.ts",
      "../src/implementation/host-crypto.ts",
      "../src/implementation/schedules.ts",
      "../src/implementation/storage.ts",
      "fumadb-effect/pglite",
    ],
  },
  "scheduler-probes-read-the-run-index": {
    file: "packages/sdk/test/scheduled-run-wake.test.ts",
    rule: "The statements that find the scheduler's next wake and count its running runs read scheduled runs through an index under a plan Postgres reuses for any value, however many finished runs there are and however few may run at once.",
    whyNoSurface:
      "Answers are the same either way. A scan of every finished run shows only in the database's CPU, and only once a connection has reused the plan.",
    imports: [
      "../src/contracts/schedules.ts",
      "../src/contracts/shared.ts",
      "../src/implementation/database.ts",
      "../src/implementation/host-crypto.ts",
      "../src/implementation/schedules.ts",
      "../src/implementation/storage.ts",
      "@effect/sql-pglite",
      "fumadb-effect/pglite",
    ],
  },
  "scheduled-run-pages-make-the-whole-history": {
    file: "packages/sdk/test/scheduled-run-pages.test.ts",
    rule: "Scheduled runs are listed newest first, one page at a time. Following `older` from page to page lists every run of the owner and apps asked for exactly once, and nothing of another owner or app. Only the last run of a page with more after it has `older`. Runs waiting for approval are listed in full. A cursor Executor did not issue, or a page size or cursor on that full list, is refused.",
    whyNoSurface:
      "Runs that started at the same moment, and histories longer than a page across several apps and owners, take many real schedule runs to make. The test stores the runs.",
    imports: [
      "../src/contracts/schedules.ts",
      "../src/contracts/shared.ts",
      "../src/implementation/create.ts",
      "../src/implementation/database.ts",
      "../src/implementation/markdown.ts",
      "../src/implementation/memory-blobs.ts",
      "../src/implementation/promise.ts",
      "../src/implementation/runtime.ts",
      "../src/implementation/storage.ts",
      "../src/testing.ts",
      "fumadb-effect/pglite",
    ],
  },
  "shared-client-requests-can-be-withheld": {
    file: "packages/sdk/test/shared-client.test.ts",
    rule: "When a request carries a token of the host's own OAuth client, whatever sends it is told the owner of the account and can answer in place of the service. It is told nothing about an account on another client. The app gets neither the owner nor the token.",
    whyNoSurface:
      "The token of an operator's own client goes only to the service's real address, which no test may call.",
    imports: [
      "apps/contracts",
      "../src/contracts/oauth.ts",
      "../src/contracts/provider.ts",
      "../src/contracts/shared.ts",
      "../src/contracts/tools.ts",
      "../src/contracts/workerd-host.ts",
      "../src/contracts/youtube-share.ts",
      "../src/implementation/credential-handles.ts",
      "../src/implementation/provider.ts",
    ],
  },
  "shared-client-owner-is-sealed": {
    file: "packages/sdk/test/shared-client.test.ts",
    rule: "The owner a shared-client request counts for is part of the encrypted credential, set by the product from the stored account. An app can neither set nor change it, and a credential altered by it or sealed for another app is refused.",
    whyNoSurface:
      "The token of an operator's own client goes only to the service's real address, which no test may call.",
    imports: [
      "apps/contracts",
      "../src/contracts/oauth.ts",
      "../src/contracts/provider.ts",
      "../src/contracts/shared.ts",
      "../src/contracts/tools.ts",
      "../src/contracts/workerd-host.ts",
      "../src/contracts/youtube-share.ts",
      "../src/implementation/credential-handles.ts",
      "../src/implementation/provider.ts",
    ],
  },
  "youtube-share-is-told-exactly": {
    file: "packages/sdk/test/shared-client.test.ts",
    rule: "An agent is told about a used-up YouTube share in Executor's own text, which starts by naming the share, and beside it only what any rate limit says. Only the exact text counts, so no service or app can have other words shown as Executor's.",
    whyNoSurface:
      "Reaching the share takes thousands of calls to Google's real YouTube address on Executor's own Google client.",
    imports: [
      "apps/contracts",
      "../src/contracts/oauth.ts",
      "../src/contracts/provider.ts",
      "../src/contracts/shared.ts",
      "../src/contracts/tools.ts",
      "../src/contracts/workerd-host.ts",
      "../src/contracts/youtube-share.ts",
      "../src/implementation/credential-handles.ts",
      "../src/implementation/provider.ts",
    ],
  },
  "stated-rate-limits-are-reported-as-rate-limits": {
    file: "packages/sdk/test/stated-rate-limits.test.ts",
    rule: "When a service answers 403 with a message that Google or GitHub documents for a rate limit, the caller is told the service is limiting requests, that credentials are not the problem, and to wait and run fewer calls at once. Any other refusal, status or message keeps the reason it had.",
    whyNoSurface:
      "No service in a test host answers with these messages, and what decides the wording is the message the app passes on.",
    imports: ["../src/contracts/shared.ts", "../src/contracts/tools.ts", "apps/contracts"],
  },
  "background-runs-leave-out-outdated-accounts": {
    file: "packages/sdk/test/background-accounts.test.ts",
    rule: "A schedule or webhook of a requirement that takes a list runs on the linked accounts of its current provider, app-wide and personal alike. When none fits, or the webhook's own source account does not, every linked account stays selected so the run fails with the reason.",
    whyNoSurface:
      "A webhook's source account is fixed when the service calls back, and a scheduled run finishes after the request that started it. The test resolves the accounts of both directly.",
    imports: [
      "../src/contracts/app-slug.ts",
      "../src/contracts/executor.ts",
      "../src/contracts/shared.ts",
      "../src/implementation/background-accounts.ts",
      "../src/implementation/database.ts",
      "../src/implementation/storage.ts",
      "fumadb-effect/pglite",
    ],
  },
  "background-requirements-keep-their-own-accounts": {
    file: "packages/sdk/test/background-accounts.test.ts",
    rule: "When an app has several requirements of the same service, app-wide or personal, a schedule or webhook runs each on the accounts linked to that requirement, in whatever order the links are read.",
    whyNoSurface:
      "A run on the wrong account of the right service succeeds, so no answer shows it. The test resolves the accounts directly.",
    imports: ["../testing/background-apps.ts"],
  },
  "background-accounts-read-the-app-once": {
    file: "packages/sdk/test/background-accounts.test.ts",
    rule: "Choosing the accounts of a schedule or webhook reads the app and its active version with one database statement, a version the webhook names that is not active with one more, and the linked accounts' providers with none beyond the product's own read of the links.",
    whyNoSurface:
      "The run is the same however many statements chose its accounts. Every scheduled run and webhook delivery waits for each of them, which only their number shows.",
    imports: ["../testing/background-apps.ts"],
  },
  "background-accounts-say-what-is-missing": {
    file: "packages/sdk/test/background-accounts.test.ts",
    rule: "Choosing the accounts of a schedule or webhook uses the version it names, or the active one when it names none. It answers AppNotFound for an app that does not exist, AppNotDeployed for an app without an active version when none is named, VersionNotFound for a version of another app or none, and AccountRequired with the version and slot when that version needs an account that is not linked. The links are not read before the app and the version are found.",
    whyNoSurface:
      "A webhook keeps the version it was registered with, and an app or version that disappears between the callback and this read cannot be arranged on a surface.",
    imports: ["../testing/background-apps.ts"],
  },
  "storage-failure-never-turns-a-schedule-off": {
    file: "packages/sdk/test/scheduled-run-storage-failure.test.ts",
    rule: "A scheduled run that fails because Executor's storage failed for a moment leaves its schedule on, due at its next time, and that time runs. Only a schedule its app no longer defines, or whose timing is invalid, is turned off.",
    whyNoSurface:
      "Storage has to fail on the one write between claiming a run and reading its app, which no request can cause.",
    imports: [
      "../src/contracts/schedules.ts",
      "../src/contracts/shared.ts",
      "../src/implementation/host-crypto.ts",
      "../src/implementation/schedules.ts",
      "../src/implementation/storage.ts",
      "../testing/background-apps.ts",
    ],
  },
  "scheduled-run-uses-accounts-chosen-after-its-claim": {
    file: "packages/sdk/test/scheduled-run-accounts.test.ts",
    rule: "A scheduled run chooses its accounts exactly twice: once before it is claimed, to learn whether it has to wait for an account, and once after it is claimed and authorized. It reads the app's schedule and calls the tool with the second choice, so an account linked in between is used and one unlinked in between is not.",
    whyNoSurface:
      "The link has to change between two steps of one run, which a surface can only do by chance.",
    imports: [
      "../src/contracts/apps.ts",
      "../src/contracts/executor.ts",
      "../src/contracts/schedules.ts",
      "../src/contracts/shared.ts",
      "../src/implementation/host-crypto.ts",
      "../src/implementation/schedules.ts",
      "../testing/background-apps.ts",
    ],
  },
  "cached-app-copies-expire": {
    file: "apps/hosted/cloud/test/cached-copies.test.ts",
    rule: "A copy of an app's build or page that Cloud keeps in a data center's cache, and a page file or icon the app host lets a browser keep, is kept for thirty days at most, then read from storage again. The framework every app shares is kept for a year.",
    whyNoSurface: "Answers are the same whether a copy came from the cache or from storage.",
    imports: ["../testing/cached-copies.ts"],
  },
  "organization-erase-covers-every-app": {
    file: "apps/hosted/cloud/test/organization-app-data.test.ts",
    rule: "When app data is erased with an organization, the run goes on in turns until every app of it is erased: the data its host keeps, its database, its files and its repository. A failed call is tried again. An app's source and files stay when another app was copied from it or uses them, and so does a build that another app uses. No other organization's data is touched.",
    whyNoSurface:
      "The data stands in stores that no surface shows once the organization is gone. The test runs the real run over made-up stores and a real database.",
    imports: [
      "../testing/app-erasure.ts",
      "../testing/held-host-data.ts",
      "../testing/kept-app-removals.ts",
      "../testing/organization-app-data.ts",
    ],
  },
  "one-stuck-app-stops-no-other": {
    file: "apps/hosted/cloud/test/organization-app-data.test.ts",
    rule: "An app that can't be erased yet keeps none of the others waiting. The run ends as failed as long as one is left, and the next run goes on with what is left.",
    whyNoSurface:
      "The data stands in stores that no surface shows once the organization is gone. The test runs the real run over made-up stores and a real database.",
    imports: [
      "../testing/app-erasure.ts",
      "../testing/held-host-data.ts",
      "../testing/kept-app-removals.ts",
      "../testing/organization-app-data.ts",
    ],
  },
  "app-stays-whole-until-its-host-lets-go": {
    file: "apps/hosted/cloud/test/organization-app-data.test.ts",
    rule: "An app's public files, source and database stay in place until its host has removed it. What is set aside before that is a copy.",
    whyNoSurface:
      "The data stands in stores that no surface shows once the organization is gone. The test runs the real run over made-up stores and a real database.",
    imports: [
      "../testing/app-erasure.ts",
      "../testing/held-host-data.ts",
      "../testing/kept-app-removals.ts",
      "../testing/organization-app-data.ts",
    ],
  },
  "kept-app-files-are-never-deleted-by-a-host": {
    file: "apps/hosted/cloud/test/organization-app-data.test.ts",
    rule: "Once the restore point of a removed app is saved, a request to delete its files sets them aside, whichever version of the host asks. While erasing is paused, or when it can't be read whether a point is saved, nothing is moved or deleted.",
    whyNoSurface:
      "The data stands in stores that no surface shows once the organization is gone. The test runs the real run over made-up stores and a real database.",
    imports: [
      "../testing/app-erasure.ts",
      "../testing/held-host-data.ts",
      "../testing/kept-app-removals.ts",
      "../testing/organization-app-data.ts",
    ],
  },
  "finished-removal-outlives-an-update": {
    file: "apps/hosted/cloud/test/woken-organization-removal.test.ts",
    rule: "The run of an organization's removal sleeps for 25 hours after its last step and then cancels the billing once more. If Cloud was updated meanwhile, a removal that is already done goes straight on to that, whatever the setting says. A removal that isn't done, is gone or can't be read still has to list its apps first.",
    whyNoSurface:
      "The run wakes 25 hours after the removal, on a newer version, for an organization nobody can open any more. The test wakes the real run with the steps an earlier version had stored.",
    imports: ["../testing/woken-organization-removal.ts"],
  },
  "app-data-is-erased-only-where-chosen": {
    file: "apps/hosted/cloud/test/organization-app-data.test.ts",
    rule: "The setting decides whose app data is erased: nobody's, that of organizations that were kept for their owners first, or everybody's. While it says paused, a run stops before it ends or erases anything but the plan. App data is never erased for an organization whose removal hasn't started.",
    whyNoSurface:
      "The data stands in stores that no surface shows once the organization is gone. The test runs the real run over made-up stores and a real database.",
    imports: [
      "../testing/app-erasure.ts",
      "../testing/held-host-data.ts",
      "../testing/kept-app-removals.ts",
      "../testing/organization-app-data.ts",
    ],
  },
  "a-pause-stops-a-run-under-way": {
    file: "apps/hosted/cloud/test/organization-app-data.test.ts",
    rule: "When erasing is paused while an organization is being erased, the run stops before its next step erases anything. Once the pause ends, a new run goes on with what is left.",
    whyNoSurface:
      "The data stands in stores that no surface shows once the organization is gone. The test runs the real run over made-up stores and a real database.",
    imports: [
      "../testing/app-erasure.ts",
      "../testing/held-host-data.ts",
      "../testing/kept-app-removals.ts",
      "../testing/organization-app-data.ts",
    ],
  },
  "app-data-is-erased-only-from-a-whole-list": {
    file: "apps/hosted/cloud/test/organization-app-data.test.ts",
    rule: "App data is erased with an organization only after every app of it was listed. A list that broke off counts for nothing, so no app is removed while others would keep data that nobody can find any more.",
    whyNoSurface:
      "The data stands in stores that no surface shows once the organization is gone. The test runs the real run over made-up stores and a real database.",
    imports: [
      "../testing/app-erasure.ts",
      "../testing/held-host-data.ts",
      "../testing/kept-app-removals.ts",
      "../testing/organization-app-data.ts",
    ],
  },
  "a-wrong-app-stops-every-erase": {
    file: "apps/hosted/cloud/test/organization-app-data.test.ts",
    rule: "When an erase meets an app that belongs to an organization that isn't being erased, or the deletion it runs for is gone, all erasing stops by itself and stays stopped until an operator releases it. While the stop can't be saved, the run doesn't go on either.",
    whyNoSurface:
      "The data stands in stores that no surface shows once the organization is gone. The test runs the real run over made-up stores and a real database.",
    imports: [
      "../testing/app-erasure.ts",
      "../testing/held-host-data.ts",
      "../testing/kept-app-removals.ts",
      "../testing/organization-app-data.ts",
    ],
  },
  "each-erase-says-who-asked-for-it": {
    file: "apps/hosted/cloud/test/organization-app-data.test.ts",
    rule: "Every run of an organization's erase leaves one line in the log: what asked for it, how many apps it began with, and whether it finished. It says so only after the last step of the removal.",
    whyNoSurface:
      "The data stands in stores that no surface shows once the organization is gone. The test runs the real run over made-up stores and a real database.",
    imports: [
      "../testing/app-erasure.ts",
      "../testing/held-host-data.ts",
      "../testing/kept-app-removals.ts",
      "../testing/organization-app-data.ts",
    ],
  },
  "what-was-given-back-can-be-erased-again": {
    file: "apps/hosted/cloud/test/organization-app-data.test.ts",
    rule: "What an operator gave back of an erased app can be erased again. Nothing else can: neither an app of an organization whose erase is still under way nor one that nothing is kept of. Its host is asked only once that is known.",
    whyNoSurface:
      "The data stands in stores that no surface shows once the organization is gone. The test runs the real run over made-up stores and a real database.",
    imports: [
      "../testing/app-erasure.ts",
      "../testing/held-host-data.ts",
      "../testing/kept-app-removals.ts",
      "../testing/organization-app-data.ts",
    ],
  },
  "app-host-is-told-what-to-keep": {
    file: "apps/hosted/cloud/test/organization-app-data.test.ts",
    rule: "When an app of a deleted organization is removed, its host is told to keep what the app had and goes on only once its restore point is saved. A host of an earlier version, which can't keep anything, and a pause make the removal wait, also when an operator gave the app's host back and has it removed again. An app of any other organization is removed as before.",
    whyNoSurface:
      "The data stands in stores that no surface shows once the organization is gone. The test runs the real run over made-up stores and a real database.",
    imports: [
      "../testing/app-erasure.ts",
      "../testing/held-host-data.ts",
      "../testing/kept-app-removals.ts",
      "../testing/organization-app-data.ts",
    ],
  },
  "erased-app-data-can-be-given-back": {
    file: "apps/hosted/cloud/test/organization-app-data.test.ts",
    rule: "For 30 days an operator can give an app its database and files back as they were when they were erased. The copies stay until those 30 days are over. The repository isn't kept. An app that nothing is kept of is left as it is.",
    whyNoSurface:
      "The data stands in stores that no surface shows once the organization is gone. The test runs the real run over made-up stores and a real database.",
    imports: [
      "../testing/app-erasure.ts",
      "../testing/held-host-data.ts",
      "../testing/kept-app-removals.ts",
      "../testing/organization-app-data.ts",
    ],
  },
  "erased-host-data-can-be-given-back": {
    file: "apps/hosted/cloud/test/organization-app-data.test.ts",
    rule: "The files, pages and versions that an app's host keeps are set aside in turns and come back under their own names, with what was stored about them, however long the names are. Another app's stay where they are.",
    whyNoSurface:
      "The data stands in stores that no surface shows once the organization is gone. The test runs the real run over made-up stores and a real database.",
    imports: [
      "../testing/app-erasure.ts",
      "../testing/held-host-data.ts",
      "../testing/kept-app-removals.ts",
      "../testing/organization-app-data.ts",
    ],
  },
  "organization-erase-setting-is-exact": {
    file: "apps/hosted/cloud/test/organization-erase-setting.test.ts",
    rule: "What is erased with an organization is one of four choices. Without the setting only its records are erased, as before. Any other text stops the deploy instead of choosing something.",
    whyNoSurface: "The setting is read when the Worker starts, and no surface shows it.",
    imports: ["../testing/erase-brake.ts", "../testing/organization-erase-setting.ts"],
  },
  "a-pause-starts-no-erase": {
    file: "apps/hosted/cloud/test/organization-erase-setting.test.ts",
    rule: "While erasing is paused, the job that starts removals starts no erase of an organization on hold, neither when its time is over nor when nobody owns it any more. With any other choice it starts both.",
    whyNoSurface: "No surface shows the job. The test runs it over a real database.",
    imports: ["../testing/erase-brake.ts", "../testing/organization-erase-setting.ts"],
  },
  "too-many-erases-stop-by-themselves": {
    file: "apps/hosted/cloud/test/organization-erase-setting.test.ts",
    rule: "When more erases begin within one hour than deletions normally do, or more held organizations are due at once than a pause or an outage explains, the job starts none of them and erasing stops by itself. It goes on once an operator releases it for a number that fits. Fewer that are due together don't stop it: they begin only as far as that number of erases an hour leaves room.",
    whyNoSurface: "No surface shows the job. The test runs it over a real database.",
    imports: ["../testing/erase-brake.ts", "../testing/organization-erase-setting.ts"],
  },
  "a-release-ends-only-the-stop-it-names": {
    file: "apps/hosted/cloud/test/organization-erase-setting.test.ts",
    rule: "When erasing has stopped by itself, a release ends exactly the stop it names. One that comes late, after erasing stopped once more, changes nothing, and neither does keeping the record of an earlier stop.",
    whyNoSurface: "Only an operator releases it, through Cloudflare, and no surface shows it.",
    imports: ["../testing/erase-brake.ts", "../testing/organization-erase-setting.ts"],
  },
  "held-app-data-can-be-restored": {
    file: "apps/hosted/cloud/test/app-erasure.test.ts",
    rule: "Data an operator holds instead of erasing is all there again after a restore: every file under its own name, and the database as it was before the first hold. A hold never touches the repository, and only held data is restored. Nothing is erased for good before all of it was held.",
    whyNoSurface:
      "Only an operator can start it, through Cloudflare, for apps that no longer exist on any surface.",
    imports: ["../testing/app-erasure.ts"],
  },
  "failed-erasing-run-keeps-its-place": {
    file: "apps/hosted/cloud/test/app-erasure.test.ts",
    rule: "An erasing run that failed or died keeps its place until it has been quiet for 15 minutes, longer than one try of a step may take. After that the next run can start, so it never blocks one for good.",
    whyNoSurface:
      "Only an operator can start it, through Cloudflare, for apps that no longer exist on any surface.",
    imports: ["../testing/app-erasure.ts"],
  },
  "erasing-run-without-its-place-stops": {
    file: "apps/hosted/cloud/test/app-erasure.test.ts",
    rule: "An erasing run looks before each file it moves whether the place is still its own. Once another run has taken it, it moves and removes no further file.",
    whyNoSurface:
      "Only an operator can start it, through Cloudflare, for apps that no longer exist on any surface.",
    imports: ["../testing/app-erasure.ts"],
  },
  "erasure-takes-only-listed-unused-apps": {
    file: "apps/hosted/cloud/test/app-erasure.test.ts",
    rule: "Erasing the stored data of deleted apps takes only the apps on a list that an earlier inspection saved, one run at a time, and checks each again before every store it erases. An app that exists, is referred to, shares a build, belongs to an unfinished removal, was called since, was deleted less than 14 days ago or differs from what was inspected keeps its data.",
    whyNoSurface:
      "Only an operator can start it, through Cloudflare, for apps that no longer exist on any surface.",
    imports: ["../testing/app-erasure.ts"],
  },
  "organization-removal-finishes-with-webhooks-removed-by-hand": {
    file: "apps/hosted/server/test/organization-removal.test.ts",
    rule: "Removing an organization counts a webhook that a person has to remove at the outside service as finished, and the count shown before the removal includes every webhook that is not stopped.",
    whyNoSurface:
      "The removal finishes in the background after the organization can no longer be read. The test runs its steps on the real storage.",
    imports: ["../testing/organization-removal.ts"],
  },
  "organization-removal-can-send-nothing": {
    file: "apps/hosted/server/test/organization-removal.test.ts",
    rule: "A removal whose run an operator starts with send-nothing erases the organization's apps, accounts, sign-ins and webhooks as every removal does, and sends no request to the services they were connected to. A run started again from the same input keeps that. Every other removal ends its sign-ins at their services. A run started with an unknown field erases nothing.",
    whyNoSurface:
      "No surface starts such a run: only an operator can, at the workflow engine. The test runs its steps on the real storage.",
    imports: ["../testing/organization-removal-services.ts"],
  },
  "organization-removal-clears-history-in-groups": {
    file: "apps/hosted/server/test/organization-removal.test.ts",
    rule: "Before an organization's other records go, its removal deletes its finished scheduled runs, finished workflow runs, logged tool calls and the versions no app or workflow uses, in small groups with a pause between them. Unfinished runs and their versions stay for the later steps. A turn that has taken long enough ends, and the next one goes on from there. Another organization's history stays.",
    whyNoSurface:
      "The removal finishes in the background after the organization can no longer be read. The test runs its steps on the real storage.",
    imports: ["../testing/organization-history.ts"],
  },
  "organization-removal-clears-search-in-groups": {
    file: "apps/hosted/server/test/organization-removal.test.ts",
    rule: "Before an organization's other records go, its removal deletes the search index of its apps in small groups with a pause between them, found through the listings of its own apps. Another organization's search index stays.",
    whyNoSurface:
      "The removal finishes in the background after the organization can no longer be read. The test runs its steps on the real storage.",
    imports: ["../testing/organization-history.ts"],
  },
  "removed-app-rows-go-in-groups": {
    file: "apps/hosted/server/test/removed-apps.test.ts",
    rule: "Removing an app on a hosted product deletes the app and its unfinished scheduled runs at once and records the removal in the same transaction. A job then deletes its other scheduled runs, its workflow runs and its search index in small groups with a pause between them, and reads them through the indexes that start with the app. It forgets the removal only when nothing of the app is left and an hour has passed, so rows written late go too. Another app's rows stay.",
    whyNoSurface:
      "An app that was removed can no longer be read, so no surface shows the rows it left. The test runs the removal and the job that erases them on the real storage.",
    imports: ["../testing/removed-apps.ts"],
  },
  "app-removal-is-recorded-or-refused": {
    file: "apps/hosted/server/test/removed-apps.test.ts",
    rule: "When a hosted product can't record that an app was removed, the removal fails and the app keeps every row.",
    whyNoSurface:
      "An app that was removed can no longer be read, so no surface shows the rows it left. The test runs the removal and the job that erases them on the real storage.",
    imports: ["../testing/removed-apps.ts"],
  },
  "only-recorded-app-removals-are-erased": {
    file: "apps/hosted/server/test/removed-apps.test.ts",
    rule: "The job that erases removed apps touches only apps whose removal was recorded. Rows of an app that is missing without a record stay, and so do the rows of an organization's apps while it waits to be removed.",
    whyNoSurface:
      "An app that was removed can no longer be read, so no surface shows the rows it left. The test runs the removal and the job that erases them on the real storage.",
    imports: ["../testing/removed-apps.ts"],
  },
  "existing-app-loses-no-rows": {
    file: "apps/hosted/server/test/removed-apps.test.ts",
    rule: "Before each group it deletes, in the same transaction, the job that erases removed apps checks that the removal is still recorded and that the app doesn't exist. An app that exists loses no rows, also when it comes back while the job runs. Its record stays.",
    whyNoSurface:
      "An app that was removed can no longer be read, so no surface shows the rows it left. The test runs the removal and the job that erases them on the real storage.",
    imports: ["../testing/removed-apps.ts"],
  },
  "erase-waits-for-app-being-created": {
    file: "apps/hosted/server/test/removed-apps.test.ts",
    rule: "Creating an app on a hosted product and erasing the rows of a removed app with the same ID never happen at the same time: both lock the record of the removal, and the job checks for the app only once it holds that lock. Whichever comes first, the new app keeps every row of its own.",
    whyNoSurface:
      "A new app gets a new random ID, so no surface can make this happen. The test runs the product's own hook and the job on two connections to a real Postgres.",
    imports: ["../testing/removed-apps.ts"],
  },
  "removed-app-erase-goes-on-until-done": {
    file: "apps/hosted/server/test/removed-apps.test.ts",
    rule: "The job that erases removed apps waits while the database vacuums a large table and deletes a limited number of rows in each pass. The next pass goes on after a full or a failed one, until nothing is left.",
    whyNoSurface:
      "An app that was removed can no longer be read, so no surface shows the rows it left. The test runs the removal and the job that erases them on the real storage.",
    imports: ["../testing/removed-apps.ts"],
  },
  "hosted-migration-numbers-have-no-gap": {
    file: "apps/hosted/server/test/product-migrations.test.ts",
    rule: "The hosted product's migrations are numbered from 1 without a gap or a repeat. The migrator never runs a number below the highest one a database has run, so a gap that is filled later would be skipped without an error.",
    whyNoSurface:
      "Migrations run while a release is deployed. The test reads the list the product runs.",
    imports: ["../src/implementation/migrations.ts"],
  },
  "removed-apps-table-survives-a-revert": {
    file: "apps/hosted/server/test/product-migrations.test.ts",
    rule: "A release without the table of removed apps starts on a database that has it and keeps its rows, and a later release with the table starts on it again.",
    whyNoSurface:
      "Migrations run while a release is deployed. The test runs the real migrator on a database.",
    imports: ["../src/implementation/migrations.ts", "../testing/product-migrations.ts"],
  },
  "organization-removal-never-starts-over": {
    file: "apps/hosted/server/test/organization-removal.test.ts",
    rule: "A turn of clearing an organization's history starts at the time where the last one stopped, so its work doesn't grow with what is already gone. A run from before that time that finishes only now is left to the later steps.",
    whyNoSurface:
      "The removal finishes in the background after the organization can no longer be read. The test finishes an early run between two turns and looks at the real storage.",
    imports: ["../testing/organization-history.ts"],
  },
  "organization-removal-reads-only-its-own-history": {
    file: "apps/hosted/server/test/organization-removal.test.ts",
    rule: "Clearing an organization's scheduled runs and logged tool calls reads them in order of time through the index that starts with their owner, whatever share of the table is theirs, so its work doesn't grow with other organizations' history.",
    whyNoSurface:
      "The removal finishes in the background after the organization can no longer be read. The test asks the database how it answers each read.",
    imports: ["../testing/organization-history.ts"],
  },
  "organization-removal-deletes-its-record-by-index": {
    file: "apps/hosted/server/test/organization-removal.test.ts",
    rule: "Deleting an organization's own record looks for its remaining tool calls through an index and never reads the whole log, also while the database's statistics still count the calls that were cleared.",
    whyNoSurface:
      "The removal finishes in the background after the organization can no longer be read. The test counts the database's full reads of the log.",
    imports: ["../testing/organization-history.ts"],
  },
  "organization-removal-cancels-billing-first": {
    file: "apps/hosted/server/test/organization-removal.test.ts",
    rule: "Removing an organization cancels its billing before any other step, so it isn't charged while the rest of the removal takes its time.",
    whyNoSurface:
      "The removal runs in the background after the organization can no longer be read. The test cancels through a stand-in and looks at the real storage at that moment.",
    imports: ["../testing/organization-history.ts"],
  },
  "organization-removal-waits-for-large-vacuums": {
    file: "apps/hosted/server/test/organization-removal.test.ts",
    rule: "While the database vacuums a table of half a gibibyte or more, removing an organization deletes none of its history, and it goes on once the vacuum has ended. A vacuum of a smaller table doesn't hold it up.",
    whyNoSurface:
      "Neither the vacuum nor the wait shows in the product. The test puts the vacuum's process and lock where the database lists them.",
    imports: ["../testing/organization-history.ts"],
  },
  "organization-removal-restarts-only-what-began-restartable": {
    file: "apps/hosted/cloud/test/organization-removal-restarts.test.ts",
    rule: "The daily job restarts an organization's removal only when its run failed, it began or was due over an hour ago and it began as a restartable one or is held. A removal that began before that existed keeps its instance and is never restarted, and one that was stopped on purpose, is still running or has no run is left alone. A daily report that can't be made doesn't stop this.",
    whyNoSurface:
      "The job runs once a day in the background and changes nothing that can be read. The test runs it on real storage with stand-in runs.",
    imports: ["../testing/organization-removal-restarts.ts"],
  },
  "an-erase-over-a-day-late-is-reported": {
    file: "apps/hosted/cloud/test/organization-removal-restarts.test.ts",
    rule: "The daily job reports one error when deleted organizations are more than a day past the date they were to be erased, whether the erase did not start, started late, finished late or did not finish. The error gives their number and at most ten of their ids. One that is on time, or that finished before the last daily run, is not reported.",
    whyNoSurface:
      "Only the people who run Executor see the error. The test runs the job on real storage and reads the report it sends.",
    imports: ["../testing/daily-reports.ts"],
  },
  "an-organization-without-an-owner-is-reported": {
    file: "apps/hosted/cloud/test/organization-removal-restarts.test.ts",
    rule: "The daily job reports one error when organizations have members but no owner. The error gives their number and at most ten of their ids. One that is being erased is not reported.",
    whyNoSurface:
      "Only the people who run Executor see the error. The test runs the job on real storage and reads the report it sends.",
    imports: ["../testing/daily-reports.ts"],
  },
  "owners-of-a-held-organization-are-told-and-reminded": {
    file: "apps/hosted/cloud/test/organization-emails.test.ts",
    rule: "When an organization is held, each of its owners with a verified address gets one email at once and one three days before it is erased. Admins and members get none, and neither does someone who stopped being an owner before their email goes out.",
    whyNoSurface:
      "The emails go out over two weeks, to people outside the product. The test runs the real run on real storage and reads what it sends.",
    imports: ["../testing/organization-emails.ts"],
  },
  "a-restored-organization-gets-no-reminder": {
    file: "apps/hosted/cloud/test/organization-emails.test.ts",
    rule: "The run that emails a held organization's owners reads the record again before each email, and sends nothing more once the organization returned or its erase has begun.",
    whyNoSurface:
      "The emails go out over two weeks, to people outside the product. The test runs the real run on real storage and reads what it sends.",
    imports: ["../testing/organization-emails.ts"],
  },
  "former-owners-are-told-only-once-it-is-erased": {
    file: "apps/hosted/cloud/test/organization-emails.test.ts",
    rule: "The people who owned an organization when its erase began are told after the record says it is done, and never before. An organization that is deleted without a hold sends no email.",
    whyNoSurface:
      "The emails go out over two weeks, to people outside the product. The test runs the real run on real storage and reads what it sends.",
    imports: ["../testing/organization-emails.ts"],
  },
  "a-refused-organization-email-stops-no-other": {
    file: "apps/hosted/cloud/test/organization-emails.test.ts",
    rule: "An email that can't be sent after its tries is reported with the organization's id and the step, never with an address, and every other email still goes out. When the record can't be read, it is read again an hour later instead of ending the emails.",
    whyNoSurface:
      "The emails go out over two weeks, to people outside the product. The test runs the real run on real storage and reads what it sends.",
    imports: ["../testing/organization-emails.ts"],
  },
  "organization-emails-save-no-names": {
    file: "apps/hosted/cloud/test/organization-emails.test.ts",
    rule: "The run that emails an organization's owners saves IDs and dates only. Names and addresses are read where an email is sent, and the name that the last email needs is sealed. An email that fails saves the step it failed at, not what the mail service said, and it is reported in a step of its own, so a replay does not report it again.",
    whyNoSurface:
      "The emails go out over two weeks, to people outside the product. The test runs the real run on real storage and reads what it sends.",
    imports: ["../testing/organization-emails.ts"],
  },
  "hosted-background-links-carry-the-stored-provider": {
    file: "apps/hosted/server/test/background-account-links.test.ts",
    rule: "The app links and user links a hosted product gives background work name the provider each account was connected to, including one the app no longer requires, so a schedule or webhook runs on the accounts of the provider it requires now.",
    whyNoSurface:
      "The links are given to the SDK inside the server. A run that skips an outdated account does not show where its provider came from.",
    imports: ["../testing/background-account-links.ts"],
  },
  "hosted-background-links-leave-out-unusable-accounts": {
    file: "apps/hosted/server/test/background-account-links.test.ts",
    rule: "The app links a hosted product gives background work leave out an account that was removed, one another organization owns and one whose holder is no longer a member. The user links also leave out an account another member holds.",
    whyNoSurface:
      "Linking refuses these accounts, and removing a member or an account removes its links. The test writes the links a race could leave behind.",
    imports: ["../testing/background-account-links.ts"],
  },
  "hosted-changed-executor-app-uses-chosen-accounts": {
    file: "apps/hosted/server/test/executor-app-links.test.ts",
    rule: "The Executor app an organization starts with is linked automatically to an account of each owner and admin while it runs the version Executor supplied. When someone activates another version, that person's link and the links people chose stay, the other automatic links end with the keys Executor made for them, and no link is made automatically until the supplied version runs again. A person whose link ended decides whether to link an account.",
    whyNoSurface:
      "The Executor app and its links are set up in the background from published packages, which the hosted test hosts do not have. The test runs the hosted rules on the real storage.",
    imports: ["../testing/executor-app-links.ts"],
  },
  "hosted-executor-app-updates-keep-links": {
    file: "apps/hosted/server/test/executor-app-links.test.ts",
    rule: "A version of the Executor app that Executor itself supplies keeps every link and key, and counts as the supplied version from then on, so a new owner or admin gets an account linked automatically.",
    whyNoSurface:
      "The Executor app and its links are set up in the background from published packages, which the hosted test hosts do not have. The test runs the hosted rules on the real storage.",
    imports: ["../testing/executor-app-links.ts"],
  },
  "hosted-executor-app-supplied-version": {
    file: "apps/hosted/server/test/executor-app-links.test.ts",
    rule: "A version of the Executor app counts as the installed one only while it is the one Executor supplied last to that organization. A version activated since, and any version of another app, does not count. The answer after a failed deploy uses this.",
    whyNoSurface:
      "The Executor app and its links are set up in the background from published packages, which the hosted test hosts do not have. The test runs the hosted rules on the real storage.",
    imports: ["../testing/executor-app-links.ts"],
  },
  "hosted-executor-app-links-leave-other-apps-alone": {
    file: "apps/hosted/server/test/executor-app-links.test.ts",
    rule: "When an automatic link of the Executor app ends, an account its person also linked to another app keeps its key, so the other app keeps working.",
    whyNoSurface:
      "The Executor app and its links are set up in the background from published packages, which the hosted test hosts do not have. The test runs the hosted rules on the real storage.",
    imports: ["../testing/executor-app-links.ts"],
  },
  "hosted-executor-app-version-and-links-change-together": {
    file: "apps/hosted/server/test/executor-app-links.test.ts",
    rule: "Activating another version of the Executor app and ending its automatic links are one change: when the links or keys cannot be updated, the app keeps the version, links and keys it had.",
    whyNoSurface:
      "No surface can make this one write fail while the rest succeeds. The test has the database refuse it.",
    imports: ["../testing/executor-app-links.ts"],
  },
  "hosted-earlier-changed-executor-app-ends-automatic-links-once": {
    file: "apps/hosted/server/test/executor-app-links.test.ts",
    rule: "A self-hosted server whose Executor app someone changed before links followed the supplied version ends the automatic links of that app once, at a start, with the keys Executor made for them. Accounts people chose stay linked, an account another app uses keeps its key, and links made afterwards stay.",
    whyNoSurface:
      "No released version starts with an Executor app changed under the earlier rules, so no test host can hold one. The test stores that state and runs the startup step on the real storage.",
    imports: ["../testing/executor-app-links.ts"],
  },
  "hosted-executor-app-links-stay-without-a-known-change": {
    file: "apps/hosted/server/test/executor-app-links.test.ts",
    rule: "The startup step changes nothing when the Executor app runs the source Executor supplied, also in a version of its own or moved to this server's address, when the server has no record of the supplied version, when the running version has no commit, as the versions Executor makes itself, or when the record or either source cannot be read. A state it could not read is checked again at the next start.",
    whyNoSurface:
      "No released version starts with an Executor app changed under the earlier rules, so no test host can hold one. The test stores that state and runs the startup step on the real storage.",
    imports: ["../testing/executor-app-links.ts"],
  },
  "hosted-executor-app-moved-elsewhere-is-changed": {
    file: "apps/hosted/server/test/executor-app-links.test.ts",
    rule: "To the startup step, an Executor app with the supplied source except for its address is unchanged when the address is this server's, and changed when it is another.",
    whyNoSurface:
      "No released version starts with an Executor app changed under the earlier rules, so no test host can hold one. The test stores that state and runs the startup step on the real storage.",
    imports: ["../testing/executor-app-links.ts"],
  },
  "hosted-only-executor-app-editor-stays-linked": {
    file: "apps/hosted/server/test/executor-app-links.test.ts",
    rule: "The server does not record who changed the Executor app. The startup step keeps an automatic link only when that person is the only one who ever got one, has ever joined and is a member. In every other case everyone chooses the account the changed app uses.",
    whyNoSurface:
      "No released version starts with an Executor app changed under the earlier rules, so no test host can hold one. The test stores that state and runs the startup step on the real storage.",
    imports: ["../testing/executor-app-links.ts"],
  },
  "hosted-earlier-executor-app-links-wait-for-its-address": {
    file: "apps/hosted/server/test/executor-app-links.test.ts",
    rule: "The startup step ends links only at a start in which the Executor app's address check finished for every organization. Otherwise every link stays, one line is logged, and the next start checks again.",
    whyNoSurface:
      "No released version starts with an Executor app changed under the earlier rules, so no test host can hold one. The test stores that state and runs the startup step on the real storage.",
    imports: ["../testing/executor-app-links.ts"],
  },
  "hosted-earlier-executor-app-links-end-together": {
    file: "apps/hosted/server/test/executor-app-links.test.ts",
    rule: "The startup step ends all automatic links and keys of a changed Executor app or none of them. When one cannot end, the server starts with all of them, and the next start tries again.",
    whyNoSurface:
      "No released version starts with an Executor app changed under the earlier rules, so no test host can hold one. The test stores that state and runs the startup step on the real storage.",
    imports: ["../testing/executor-app-links.ts"],
  },
  "required-accounts-as-the-full-read": {
    file: "apps/hosted/server/test/required-accounts.test.ts",
    rule: "For any set of versions, the scope, provider and cardinality read for each account slot are what reading each version's whole requirements gives. A version that is gone, or has a slot whose scope, provider or cardinality cannot be read, has no answer.",
    whyNoSurface:
      "The MCP server reads the three fields on their own so the shared database sends less, and its answers are the same either way. The test stores versions no build writes, such as one with a slot missing its provider.",
    imports: ["../testing/required-accounts.ts"],
  },
  "required-accounts-unscoped-is-user": {
    file: "apps/hosted/server/test/required-accounts.test.ts",
    rule: "A slot stored without a scope is read as a user requirement, as it is wherever a version's whole requirements are read.",
    whyNoSurface:
      "Only versions deployed before scopes existed store such a slot, and no surface deploys one now. The test stores one.",
    imports: ["../testing/required-accounts.ts"],
  },
  "required-accounts-malformed-fails-alone": {
    file: "apps/hosted/server/test/required-accounts.test.ts",
    rule: "When what a version stores for its accounts is not a set of slots, reading the accounts of many versions gives that version no answer and every other version its own.",
    whyNoSurface: "No surface stores malformed requirements. The test writes them.",
    imports: ["../testing/required-accounts.ts"],
  },
  "required-accounts-refused-text-fails-alone": {
    file: "apps/hosted/server/test/required-accounts.test.ts",
    rule: "When a version's requirements hold text Postgres stores as JSON but cannot take apart, a NUL or half of a surrogate pair, reading the accounts of many versions gives that version no answer and every other version its own.",
    whyNoSurface:
      "An app would have to declare an icon or provider name with a character no editor types. One such app must not stop its organization's other apps from being searched.",
    imports: ["../testing/required-accounts.ts"],
  },
  "required-accounts-fetch-only-needed": {
    file: "apps/hosted/server/test/required-accounts.test.ts",
    rule: "Reading the accounts versions require fetches none of their icons or provider definitions.",
    whyNoSurface:
      "The answers are the same either way; the difference is gigabytes a day leaving the database every organization shares. The test reads the rows the database sends.",
    imports: ["../testing/required-accounts.ts"],
  },
  "local-background-links-carry-the-stored-provider": {
    file: "apps/local/server/test/background-account-links.test.ts",
    rule: "The app links and user links Local gives background work name the provider each account was connected to, including one the app no longer requires, so a schedule or webhook runs on the accounts of the provider it requires now.",
    whyNoSurface:
      "The links are given to the SDK inside the server. A run that skips an outdated account does not show where its provider came from.",
    imports: ["../testing/background-account-links.ts"],
  },
  "local-background-links-leave-out-unusable-accounts": {
    file: "apps/local/server/test/background-account-links.test.ts",
    rule: "The app links and user links Local gives background work leave out an account that was removed, one another owner holds and one linked for another subject.",
    whyNoSurface:
      "Local has one owner and one subject, so no surface can link such an account. The test writes the links.",
    imports: ["../testing/background-account-links.ts"],
  },
  "webhook-source-reads-only-live-subscriptions": {
    file: "packages/sdk/test/managed-webhooks.test.ts",
    rule: "Reconciling one account's webhook source reads only the subscriptions Executor set up for that app and account whose status is not stopped, in id order, whatever other subscriptions the app keeps.",
    whyNoSurface:
      "A source reconciles alike whether or not its stopped history was read; the history of one app that replaces its subscriptions made that read most of what Postgres sent, which no response shows.",
    imports: [
      "../src/contracts/shared.ts",
      "../src/implementation/database.ts",
      "../src/implementation/host-crypto.ts",
      "../src/implementation/storage.ts",
      "../src/implementation/webhooks.ts",
      "fumadb-effect/pglite",
    ],
  },
  "webhook-sweep-outlives-a-failed-pass": {
    file: "packages/sdk/test/worker-recovery.test.ts",
    rule: "The webhook sweep checks immediately for more work after a full batch and waits for the next wake after a failed pass, even when it encounters a defect. Closing its scope stops an in-flight pass.",
    whyNoSurface:
      "Deleting an app exercises normal lease cleanup. A request cannot force an arbitrary defect, mixed failure or interruption in the dispatcher, or show the time of the following sweep.",
    imports: [
      "../src/contracts/shared.ts",
      "../src/contracts/webhooks.ts",
      "../src/implementation/schedule-worker.ts",
    ],
  },
  "declared-fields-keep-their-names": {
    file: "packages/sdk/test/declared-fields.test.ts",
    rule: "A `pattern` on an account field or a field of a sign-in reply changes neither which fields are kept nor their types and lengths. Fields that declare a pattern for their names are not read at all.",
    whyNoSurface:
      "An app built with `apps` lists its fields by name, so no journey can publish one with a pattern for names.",
    imports: ["../src/implementation/declared-fields.ts"],
  },
  "declared-fields-check-has-a-limit": {
    file: "packages/sdk/test/declared-fields.test.ts",
    rule: "Checking an account's fields or a sign-in reply against an app's declaration ends after at most 20,000 steps. A declaration may refer to named definitions, also from within themselves, and has at most 500 entries with those written out, where ten choices count as one.",
    whyNoSurface:
      "The answer to fields that take too many steps is the one for fields that do not fit. The test tells them apart.",
    imports: ["../src/implementation/declared-fields.ts"],
  },
  "credential-template-is-filled-as-written": {
    file: "packages/sdk/test/credential-templates.test.ts",
    rule: "When an app sends a header or query parameter written as its provider's template says, with the account's readable fields and the stand-ins for its secret ones, the service receives the same text with the real values. Any other text around a stand-in is refused.",
    whyNoSurface:
      "A journey can send a few values, but not cover the fields a person can type or what a template can put beside them.",
    imports: [
      "../src/implementation/credential-handles.ts",
      "../src/implementation/placement-match.ts",
    ],
  },
  "credential-template-divides-a-value-one-way": {
    file: "packages/sdk/test/credential-templates.test.ts",
    rule: "A value that fits a credential template is divided among its parts in one way: a readable field takes as little text as it can, base64 as much as it can, and earlier parts come first. The work grows with the length of the template times that of the value and ends at a limit.",
    whyNoSurface:
      "The request a service receives reads the same however the value was divided. The test compares the division with every possible one.",
    imports: [
      "../src/implementation/credential-handles.ts",
      "../src/implementation/placement-match.ts",
    ],
  },
  "event-filter-values-fit-their-declaration": {
    file: "packages/sdk/test/event-filters.test.ts",
    rule: "The arguments of an event subscription fit when each names a filter the event declares and its value passes that filter's type, choices, length and bounds, also through references and combined schemas. No filter is required.",
    whyNoSurface:
      "A journey can subscribe with a few values, but not cover every way a filter can be declared.",
    imports: ["../src/implementation/event-filters.ts"],
  },
  "event-filter-check-has-a-limit": {
    file: "packages/sdk/test/event-filters.test.ts",
    rule: "Checking a subscription's arguments ends after at most 2,000 steps. Filters that need more, or that are not a schema, are reported as such, not as arguments that do not fit.",
    whyNoSurface:
      "An app built with `apps` declares only filters of plain values, so no journey can publish one that refers to itself.",
    imports: ["../src/implementation/event-filters.ts"],
  },
  "event-filter-pattern-is-not-applied-to-subscribers": {
    file: "packages/sdk/test/event-filters.test.ts",
    rule: "A filter's `pattern` and `format` describe the values an app emits. They never refuse a subscription, whose value is compared with the emitted one. Its type and length still count.",
    whyNoSurface:
      "A journey can subscribe with a few values, but not cover every way a filter can be declared.",
    imports: ["../src/implementation/event-filters.ts"],
  },
  "event-delivery-outlives-a-failed-pass": {
    file: "packages/sdk/test/worker-recovery.test.ts",
    rule: "Event delivery keeps draining full batches and runs again after a failed pass, even when it encounters a defect. Closing its scope stops an in-flight delivery.",
    whyNoSurface:
      "The API can record events but cannot inject a dispatcher defect or interrupt a single pass. The test controls the outcome of each batch and observes the time of the next delivery.",
    imports: ["../src/contracts/shared.ts", "../src/implementation/event-worker.ts"],
  },
  "repeating-job-outlives-a-failed-pass": {
    file: "packages/sdk/test/worker-recovery.test.ts",
    rule: "Scheduled maintenance jobs keep their interval after a failure, a defect or an interruption of a single pass. Closing the server scope stops an in-flight job.",
    whyNoSurface:
      "No request can make repository recovery, workflow reconciliation, grant expiry or log pruning fail on demand. The test controls individual passes and closes the scope during the next one.",
    imports: ["../src/contracts/shared.ts", "../src/implementation/repeating-job.ts"],
  },
  "apps-host-dashboard-follows-redeploy": {
    file: "packages/apps-host/test/dashboard-deployments.test.ts",
    rule: "A dashboard view reused across requests returns the active version's tool list, index and details on the first read after a redeploy. Reads within one request share its deployment lookup.",
    whyNoSurface:
      "A journey cannot switch versions between two reads in the same request or control whether multiple requests reach the same long-lived dashboard view.",
    imports: [
      "../src/node/dashboard-view.ts",
      "../src/node/executor.ts",
      "../src/node/request-deployments.ts",
      "../src/node/storage.ts",
      "@executor-js/sdk/core",
    ],
  },
  "apps-host-skills-of-the-version-in-hand": {
    file: "packages/apps-host/test/deployment-skills.test.ts",
    rule: "Listing, bundling and reading an app's skills read the packaged skills by the id of the deployment the request already holds, so a deploy that lands after that deployment was read changes neither the version nor the skills in the answer.",
    whyNoSurface:
      "The deploy has to land between two database reads inside one request. The test lands it there with the real gateway, control plane and storage; only the app's host process is a stand-in.",
    imports: ["../testing/deployment-skills.ts"],
  },
  "apps-host-skills-retry-reads-the-new-version": {
    file: "packages/apps-host/test/deployment-skills.test.ts",
    rule: "When the version a skills request started with cannot serve its catalog and another version has replaced it, the answer has the new version's id, its packaged skills and its catalog's skills, and does not say the catalog is unavailable.",
    whyNoSurface:
      "The old version has to stop answering and be replaced within one request, which a deploy on a real host does only by chance.",
    imports: ["../testing/deployment-skills.ts"],
  },
  "apps-host-packages-every-readable-skill": {
    file: "packages/apps-host/test/packaged-skills.test.ts",
    rule: "A deploy of a new-format app packages each folder under skills/ with the name and description its SKILL.md states in YAML, or line by line where the YAML does not parse, and the folder's name where it states none. A skill that no answer could list is left out and reported with its file and what is wrong.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test reads the files with the function every host's deploy uses.",
    imports: ["../src/node/packaged-skills.ts"],
  },
  "apps-host-parses-a-limited-skill-header": {
    file: "packages/apps-host/test/packaged-skills.test.ts",
    rule: "A deploy reads at most 8,192 characters of one skill's header. A longer header leaves its skill out with that reason, whatever it holds.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The time a deploy may take on a server that others share is what the limit holds.",
    imports: ["../src/node/packaged-skills.ts"],
  },
  "apps-host-parses-limited-skill-headers-together": {
    file: "packages/apps-host/test/packaged-skills.test.ts",
    rule: "A deploy parses at most 65,536 characters of all of an app's skill headers as YAML. Past that, headers are read line by line, and a description over several lines leaves its skill out with that reason.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The time a deploy may take on a server that others share is what the limit holds.",
    imports: ["../src/node/packaged-skills.ts"],
  },
  "apps-host-packages-skills-without-yaml": {
    file: "packages/apps-host/test/packaged-skills.test.ts",
    rule: "Packaging an app's skills never fails. When the YAML reader cannot be loaded or fails on a header, that header is read line by line, and a description over several lines leaves its skill out with that reason.",
    whyNoSurface: "The YAML reader is part of the host, and no app can make it fail to load.",
    imports: ["../src/node/packaged-skills.ts"],
  },
  "apps-host-limits-left-out-skill-messages": {
    file: "packages/apps-host/test/packaged-skills.test.ts",
    rule: "A deploy says the file and the reason of the first 20 skills it leaves out, and names up to 50 more in one message with the number of the rest, so its answer stays short however many there are.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test reads the messages of the function every host's deploy uses.",
    imports: ["../src/node/packaged-skills.ts"],
  },
  "apps-host-reads-one-line-of-a-skill-header": {
    file: "packages/apps-host/test/packaged-skills.test.ts",
    rule: "Where a skill's header is read line by line, its name and description come from their own lines only. An empty one counts as missing, and a value that goes on below leaves the skill out with that reason.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test reads the files with the function every host's deploy uses.",
    imports: ["../src/node/packaged-skills.ts"],
  },
  "apps-host-names-refused-skills": {
    file: "packages/apps-host/test/refused-skills.test.ts",
    rule: "A deploy of a new-format app names each skill that the app's own MCP server registers and had to leave out, with its address and at most 300 characters of the reason, under the code of any other skill left out.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test gives the messages the description such an app's host answers.",
    imports: ["../src/node/refused-skills.ts"],
  },
  "apps-host-leaves-out-only-unusable-skills": {
    file: "packages/apps-host/test/unusable-skills.test.ts",
    rule: "A stored skill whose name or description a skills answer may not carry is left out of the app's listing and bundle, which say its name and what is wrong with it. The app's other skills and its tools, and the skills of every other app in the same answer, are unaffected.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach, and a later deploy may refuse to store such a skill. The test stores one with the real gateway, control plane and storage.",
    imports: ["../testing/deployment-skills.ts"],
  },
  "apps-host-tools-read-no-skills": {
    file: "packages/apps-host/test/deployment-skills.test.ts",
    rule: "No statement run for tools/list in any tool mode, for a search or for a tool call selects a deployment's skills, and one skills listing selects them once for each app.",
    whyNoSurface:
      "The answers are the same either way. Only the bytes read from the database differ, and an app's skills can be megabytes.",
    imports: ["../testing/deployment-skills.ts"],
  },
  "apps-host-describe-reads-only-its-tools": {
    file: "packages/apps-host/test/described-tools.test.ts",
    rule: "Describing tools that all exist reads only those tools of each app, in one statement for each app however many are named, and never an app's whole tool list.",
    whyNoSurface:
      "The answers are the same either way. Only the rows and bytes read from the database differ, and an app can have thousands of tools or megabytes of schemas.",
    imports: ["../testing/deployment-skills.ts", "../testing/described-tools.ts"],
  },
  "apps-host-describe-answers-as-from-the-whole-list": {
    file: "packages/apps-host/test/described-tools.test.ts",
    rule: "Describe returns, byte for byte, what it returns when it reads each app's whole list: the last of two tools with one name, suggestions for names that are not tools, no tools a connection may not use, and the same state for apps that list per member, cannot be listed or have no version. It asks an app for its list no more often.",
    whyNoSurface:
      "No surface can ask for the whole-list answer to compare with, and none shows how often an app was asked for its list.",
    imports: ["../testing/deployment-skills.ts", "../testing/described-tools.ts"],
  },
  "apps-host-tool-pages-hold-the-limit": {
    file: "packages/apps-host/test/tool-pages.test.ts",
    rule: "Listing an app's tools with a limit returns at most that many, with a cursor exactly while more remain. The pages together hold each tool once, for apps with one list and for apps that list per member. Two tools with one name are both listed, whichever page each is on. A cursor has only printable ASCII characters, a tool's name works as one, and a tool whose name looks like a cursor is listed like any other.",
    whyNoSurface:
      "Tests of the products install no app written for apps 2, because its Effect comes from npm. The test lists the tools of one with the real gateway, control plane and storage.",
    imports: ["../testing/deployment-skills.ts", "../testing/tool-pages.ts"],
  },
  "apps-host-tool-pages-follow-a-deploy": {
    file: "packages/apps-host/test/tool-pages.test.ts",
    rule: "A cursor stays valid when another version of the app is deployed between two pages. The next page holds the new version's tools that sort after the cursor, whether or not the tool the cursor was taken from still exists.",
    whyNoSurface:
      "Tests of the products install no app written for apps 2, because its Effect comes from npm. The test deploys two versions of one with the real gateway, control plane and storage.",
    imports: ["../testing/deployment-skills.ts"],
  },
  "apps-host-skills-content-and-revision": {
    file: "packages/apps-host/test/deployment-skills.test.ts",
    rule: "Listing, bundling and reading serve the packaged skills, less those the app's own catalog replaces, then the catalog's. All three answer with one revision, taken from packaged files and from the digests the app lists for its own, so a version keeps its revision while its skills stay the same.",
    whyNoSurface:
      "Journeys show that packaged skills are listed and read. A revision that changed for every app at once would still look valid to each of them; the test compares it with recorded values.",
    imports: ["../testing/deployment-skills.ts"],
  },
  "skills-tool-opens-a-page-given-as-the-name": {
    file: "packages/apps-host/test/skills-tool.test.ts",
    rule: "The skills tool takes a page's path, with or without its skill's name in front or .md behind, as the name of a skill. It opens the page when one skill of the named app lists it. A real skill's name wins. When several skills list it or none does, it refuses and names the exact call for each candidate, and it never looks in another app. Apps of both formats behave alike.",
    whyNoSurface:
      "It needs two apps in each app format whose skills list the same page, and no lab host serves both formats.",
    imports: ["../testing/deployment-skills.ts", "../testing/skills-tool.ts"],
  },
  "skills-tool-opens-a-page-given-twice": {
    file: "packages/apps-host/test/skills-tool.test.ts",
    rule: "When no skill has the given name, and the name and the file are the same page, the skills tool treats the call as if only the page had been given: it opens the page when one skill of the app lists it, and names the call for each candidate when several do. SKILL.md as the file counts as no file. Any other name and file that are different pages are refused. Apps of both formats behave alike.",
    whyNoSurface:
      "It needs an app in each format with two skills that list the same page, and no lab host serves both formats.",
    imports: ["../testing/deployment-skills.ts", "../testing/skills-tool.ts"],
  },
  "skills-tool-revision-is-short": {
    file: "packages/apps-host/test/skills-tool.test.ts",
    rule: "The skills tool prints a revision as its first 12 characters in lists and documents. It accepts those or all 64, and refuses either once the app's skills changed. Apps of both formats behave alike.",
    whyNoSurface:
      "The app's skills must change between two reads, in each app format, and no lab host serves both formats.",
    imports: ["../testing/deployment-skills.ts", "../testing/skills-tool.ts"],
  },
  "skills-tool-invalid-revision-opens-with-a-notice": {
    file: "packages/apps-host/test/skills-tool.test.ts",
    rule: "A revision of another length or with other characters never refuses a skill read. The answer is the current one, and it starts with a notice that the revision was not checked and names the current one.",
    whyNoSurface:
      "Journeys read with the revision they were given. The test cuts digits off the whole one at several places, in both app formats.",
    imports: ["../testing/deployment-skills.ts", "../testing/skills-tool.ts"],
  },
  "skills-tool-claims-no-change-it-cannot-see": {
    file: "packages/apps-host/test/skills-tool.test.ts",
    rule: "When an app's own server does not list its skills, the skills tool does not claim that they changed since a revision. It says that it cannot tell, and names the call that reads without that check.",
    whyNoSurface:
      "The app's server has to stop listing its skills between two reads, which a lab host does only by chance.",
    imports: ["../testing/deployment-skills.ts", "../testing/skills-tool.ts"],
  },
  "skills-tool-page-costs-two-requests": {
    file: "packages/apps-host/test/skills-tool.test.ts",
    rule: "The skills tool opens a page of a skill an app serves from its own MCP server with one skill list and one file read, also when only the page's name is given, with or without .md.",
    whyNoSurface:
      "The answer is the same however many files are read. Only the app's own server sees the requests.",
    imports: ["../testing/deployment-skills.ts", "../testing/skills-tool.ts"],
  },
  "skills-tool-unreadable-page-is-not-missing": {
    file: "packages/apps-host/test/skills-tool.test.ts",
    rule: "A page that an app lists but does not hand over is refused as unreadable, with the call to repeat, and never as missing. It still counts when several skills list a page of that name.",
    whyNoSurface: "It needs an app whose own server fails for single files, which no lab host has.",
    imports: ["../testing/deployment-skills.ts", "../testing/skills-tool.ts"],
  },
  "skills-tool-miss-names-an-incomplete-list": {
    file: "packages/apps-host/test/skills-tool.test.ts",
    rule: "While an app's own server does not list its skills, the skills tool opens a page that one of the other skills lists. The answer says that another skill may have the page too, also when it names the call for each of several. When it finds none, it says that the list is incomplete and the page may still exist, and the failure is reported.",
    whyNoSurface:
      "The app's server has to stop listing its skills, which a lab host does only by chance.",
    imports: ["../testing/deployment-skills.ts", "../testing/skills-tool.ts"],
  },
  "skills-tool-list-and-page-are-one-copy": {
    file: "packages/apps-host/test/skills-tool.test.ts",
    rule: "With a revision given, the skills tool compares it with the list it picks the page from and reads no file when they differ. A file that differs from that list is refused.",
    whyNoSurface:
      "The app's server has to answer with a file that does not belong to its list, which no lab host does.",
    imports: ["../testing/deployment-skills.ts", "../testing/skills-tool.ts"],
  },
  "skills-tool-left-out-skill-hides-no-change": {
    file: "packages/apps-host/test/skills-tool.test.ts",
    rule: "A skill that is left out for a fault of its own is not a list that could not be read. The skills tool still says that the app's skills changed since a revision and names the call that reads the current copy.",
    whyNoSurface:
      "The app's skills must change between two reads while one of them has a faulty header, and no lab host deploys such an app.",
    imports: ["../testing/deployment-skills.ts", "../testing/skills-tool.ts"],
  },
  "skills-tool-refusals-name-the-next-call": {
    file: "packages/apps-host/test/skills-tool.test.ts",
    rule: "Every refusal of the skills tool for what the caller sent says what was wrong in words and names the next call, which succeeds when sent as it is. Schema errors never reach the caller.",
    whyNoSurface:
      "A journey records one refusal as it is. The test sends the named call back for every kind of mistake, in both app formats.",
    imports: ["../testing/deployment-skills.ts", "../testing/skills-tool.ts"],
  },
  "apps-host-served-skills-keep-one-order": {
    file: "packages/apps-host/test/deployment-skills.test.ts",
    rule: "The skills an app serves from its own MCP server follow its packaged ones by name, in whatever order that server lists them. So while a version's skills and their contents stay the same, listing, bundling and reading them always answer with the same order and revision. Which skill of a name is served doesn't change.",
    whyNoSurface:
      "An app registers its skills at once, and which comes first differs from start to start. The test turns the app's answer round, which no journey can.",
    imports: ["../testing/deployment-skills.ts"],
  },
  "apps-host-skill-read-reads-its-file-alone": {
    file: "packages/apps-host/test/skill-reads.test.ts",
    rule: "Reading one file of a skill an app serves from its own MCP server asks that server for the skill list and that file only, however many skills it lists.",
    whyNoSurface:
      "The answer is the same either way until the server lists so many skills, or answers so slowly, that reading them all passes the limit. The number of reads is the rule, and no surface shows it.",
    imports: ["../testing/deployment-skills.ts", "../testing/slow-remote.ts"],
  },
  "apps-host-skill-bundle-reads-several-at-once": {
    file: "packages/apps-host/test/skill-reads.test.ts",
    rule: "Reading every skill an app serves from its own MCP server reads several at once, and never more than the limit in contracts/limits.ts, so 24 skills on a slow server arrive inside the time limit.",
    whyNoSurface:
      "How many reads are under way at once is visible only to the app's own server, and the lab hosts have no remote server this slow.",
    imports: ["../testing/deployment-skills.ts", "../testing/slow-remote.ts"],
  },
  "apps-host-skill-failure-stays-its-own": {
    file: "packages/apps-host/test/skill-reads.test.ts",
    rule: "A skill whose files never arrive or fail to read is left out of a bundle and fails when it is read, with its own reason. The app's other skills are served, and a packaged skill it replaces is not served in its place.",
    whyNoSurface:
      "It needs a remote server on which single skills hang and fail while the rest answer, which no lab host has.",
    imports: ["../testing/deployment-skills.ts", "../testing/slow-remote.ts"],
  },
  "apps-host-skill-read-asks-only-for-listed-files": {
    file: "packages/apps-host/test/skill-reads.test.ts",
    rule: "A skill the app does not list for the caller, a file its skill does not list, and any skill while the list cannot be read are refused as before, and the app is asked for no file.",
    whyNoSurface:
      "The refusals look the same whether or not the app was asked for the file first. Only its server can tell.",
    imports: ["../testing/deployment-skills.ts"],
  },
  "apps-host-skills-of-a-removed-app-fail": {
    file: "packages/apps-host/test/deployment-skills.test.ts",
    rule: "A skills request whose app is removed after its deployment was read fails: with AppNotFound once the app is gone, and with a storage error while only its deployments are. It never answers that the app has no packaged skills.",
    whyNoSurface: "The removal has to land between two database reads inside one request.",
    imports: ["../testing/deployment-skills.ts"],
  },
  "apps-host-calls-before-search-relists": {
    file: "packages/apps-host/test/search-relists.test.ts",
    rule: "On a host that runs its apps in one process, the apps whose tool lists a search finds stale do not start listing until no tool call has run for two seconds, or a listing has waited five.",
    whyNoSurface:
      "The answers are the same either way. Only the time the call takes differs, and it depends on how many apps start and how busy the machine is.",
    imports: ["../src/node/relist-turns.ts", "../testing/search-relists.ts"],
  },
  "apps-host-calls-before-connect-relists": {
    file: "packages/apps-host/test/search-relists.test.ts",
    rule: "On a host that runs its apps in one process, the apps whose tool lists a request for prompts, resources or resource templates finds stale list their tools one at a time, and none starts until no tool call has run for two seconds, or it has waited five.",
    whyNoSurface:
      "The answers are the same either way. Only the time the call takes differs, and it depends on how many apps start and how busy the machine is.",
    imports: ["../src/node/relist-turns.ts", "../testing/search-relists.ts"],
  },
  "apps-host-relists-share-one-line": {
    file: "packages/apps-host/test/search-relists.test.ts",
    rule: "On a host that runs its apps in one process, an app waits for its turn to list its tools at most once, however many searches and requests for prompts, resources or resource templates find it stale meanwhile.",
    whyNoSurface:
      "An app that waited twice would still list its tools once. The second turn only delays the apps behind it, by up to two seconds.",
    imports: ["../src/node/relist-turns.ts", "../testing/search-relists.ts"],
  },
  "apps-host-search-relists-take-turns": {
    file: "packages/apps-host/test/search-relists.test.ts",
    rule: "On a host that runs its apps in one process, the apps that searches found stale list their tools one at a time, and an app several searches found stale lists them once.",
    whyNoSurface:
      "No answer shows how many apps list their tools at a time. The test counts the listings with the real gateway, control plane and storage; only the app's host process is a stand-in.",
    imports: ["../src/node/relist-turns.ts", "../testing/search-relists.ts"],
  },
  "apps-host-member-relists-take-turns": {
    file: "packages/apps-host/test/search-relists.test.ts",
    rule: "On a host that runs its apps in one process, the lists kept for each member that a search finds stale are listed again one at a time and after the same pause as the lists kept for everyone.",
    whyNoSurface:
      "No answer shows how many apps list their tools at a time. The test counts the listings with the real gateway, control plane and storage; only the app's host process is a stand-in.",
    imports: ["../src/node/relist-turns.ts", "../testing/search-relists.ts"],
  },
  "apps-host-search-relists-never-stall": {
    file: "packages/apps-host/test/search-relists.test.ts",
    rule: "An app that does not finish listing its tools gives up its turn after two seconds, and tool calls hold an app back for at most five seconds after it joined the line, so every other app a search found stale is still listed.",
    whyNoSurface:
      "It takes an app that never answers, a call that never ends and a clock the test moves. A journey can control none of them on a real host.",
    imports: ["../src/node/relist-turns.ts", "../testing/search-relists.ts"],
  },
  "apps-host-relists-start-in-time": {
    file: "packages/apps-host/test/relist-line.test.ts",
    rule: "On a host that runs its apps in one process, an app that waits for its turn to list its tools starts at most seven seconds after it joined the line, plus two seconds for each app ahead of it, whatever tool calls and the other listings do.",
    whyNoSurface:
      "It takes hundreds of apps, tool calls that never pause and a clock the test moves. A journey can control none of them on a real host.",
    imports: ["../src/node/relist-turns.ts", "../testing/relist-line.ts"],
  },
  "apps-host-relist-line-keeps-its-rules": {
    file: "packages/apps-host/test/relist-line.test.ts",
    rule: "Apps list their tools again in the order they joined the line, one turn at a time. A turn starts as soon as no tool call has run for two seconds or its app has waited five, and not before. It ends when the app has listed its tools, or after two seconds. A cancelled or failed call, a listing that fails or never ends, a changed system clock and a server that stops change none of this.",
    whyNoSurface:
      "No answer shows when an app lists its tools. The rule covers every order of events, which only a generated sequence with a clock the test moves can reach.",
    imports: ["../src/node/relist-turns.ts", "../testing/relist-line.ts"],
  },
  "apps-host-used-apps-relist-at-once": {
    file: "packages/apps-host/test/search-relists.test.ts",
    rule: "Describing or calling a tool of an app whose tool list is stale starts a new listing of that app at once, even while other apps wait for their turn after a search.",
    whyNoSurface:
      "A new tool shows a few seconds earlier or later either way. The order in which apps list their tools shows in no answer.",
    imports: ["../src/node/relist-turns.ts", "../testing/search-relists.ts"],
  },
  "apps-host-replaced-apps-leave-the-line": {
    file: "packages/apps-host/test/search-relists.test.ts",
    rule: "An app that is deployed again or removed while it waits for its turn does not list the tools of the deployment a search found stale, neither for everyone nor for a member, and the apps behind it still list theirs.",
    whyNoSurface:
      "The new deployment has its own list, so no answer shows the needless one. It would only start the app and store a list nobody reads.",
    imports: ["../src/node/relist-turns.ts", "../testing/search-relists.ts"],
  },
  "apps-host-relists-outlast-a-restart": {
    file: "packages/apps-host/test/search-relists.test.ts",
    rule: "On a host that runs its apps in one process, an app whose turn comes while that process restarts waits up to ten seconds for it to answer before it lists its tools.",
    whyNoSurface:
      "The process restarts only when it crashes or runs out of memory, for a second or two. The next search would list the apps in any case.",
    imports: ["../src/node/relist-turns.ts", "../testing/search-relists.ts"],
  },
  "apps-host-relists-reach-every-app": {
    file: "packages/apps-host/test/search-relists.test.ts",
    rule: "Whatever searches, connects, tool calls, cancelled calls, deploys and removals happen in whatever order on a host that runs its apps in one process, every app a search finds stale ends with a fresh list of its latest deployment, and no cancelled call keeps later turns waiting.",
    whyNoSurface:
      "It takes a call cancelled at a chosen point and a clock the test moves. The test reads the stored lists and the listings each app was asked for, with the real gateway, control plane and storage.",
    imports: ["../src/node/relist-turns.ts", "../testing/search-relists.ts"],
  },
  "mcp-lists-read-only-the-callers-apps": {
    file: "apps/hosted/self-host/test/served-apps.test.ts",
    rule: "Answering tools/list, prompts/list or resources/list, a hosted MCP request asks the app host only which new-format apps the caller's own organization has, and about apps the caller may use that have no version in today's format. The new-format apps it shows are exactly those of the caller's organization that the caller's groups and grant allow and the app host serves: never one with an active version in today's format, one never deployed, or another customer's.",
    whyNoSurface:
      "An answer never shows another customer's apps, whether or not the request read them. The test records every app the request asks about.",
    imports: ["../testing/served-apps.ts"],
  },
  "mcp-lists-without-new-format-apps-read-once": {
    file: "apps/hosted/self-host/test/served-apps.test.ts",
    rule: "When the caller's organization has no new-format app, prompts/list, resources/list, resources/templates/list and tools/list in the default tool mode each run one statement to find that out, and never read the organization's app list or who may use its apps.",
    whyNoSurface:
      "The answers are the same either way. The statements show only as load on the database and a slower answer.",
    imports: ["../testing/served-apps.ts"],
  },
  "mcp-first-new-format-app-shows-next-request": {
    file: "apps/hosted/self-host/test/served-apps.test.ts",
    rule: "That an organization has no new-format app is remembered only for the MCP request that read it. The first one it deploys shows in the next request's lists.",
    whyNoSurface:
      "A surface shows the first app, but a journey cannot tell a late answer from a slow deploy. The test lists in every way before the deploy, and once after it.",
    imports: ["../testing/served-apps.ts"],
  },
  "mcp-list-opens-no-other-app": {
    file: "apps/hosted/self-host/test/served-apps.test.ts",
    rule: "A hosted MCP request that listed apps is still refused every app its caller may not use. Another customer's new-format app answers as an app that does not exist, and a colleague's that is not shared with the caller answers as forbidden.",
    whyNoSurface:
      "An MCP client names apps by slug, and a slug the caller may not use never becomes an app's id. The test names the ids directly.",
    imports: ["../testing/served-apps.ts"],
  },
  "mcp-served-apps-failed-read-asked-again": {
    file: "apps/hosted/self-host/test/served-apps.test.ts",
    rule: "A read of which apps the app host serves that failed, or has not answered yet, never makes a later read in the same MCP request treat a new-format app as undeployed.",
    whyNoSurface:
      "No surface can make one database read of a request fail or run late and the next one succeed.",
    imports: ["../testing/served-apps.ts"],
  },
  "mcp-failed-owner-read-asked-again": {
    file: "apps/hosted/self-host/test/served-apps.test.ts",
    rule: "When the read of which new-format apps the caller's organization has fails, the MCP request never takes the organization to have none: the next list in that request reads it again and shows them.",
    whyNoSurface:
      "No surface can make one database read of a request fail and the next one succeed.",
    imports: ["../testing/served-apps.ts"],
  },
  "apps-page-says-deployments-unread": {
    file: "apps/hosted/self-host/test/served-apps.test.ts",
    rule: "The answer the hosted Apps page reads says when the app host could not be asked which apps it serves and a listed app has no known version. When the read works, or no listed app depends on it, the answer has no such field.",
    whyNoSurface:
      "No surface can make one database read of a request fail and the next one succeed.",
    imports: ["../../server/src/contracts/resource-access.ts", "../testing/served-apps.ts"],
  },
  "app-read-fails-when-deployment-unread": {
    file: "apps/hosted/self-host/test/served-apps.test.ts",
    rule: "Showing one app never answers that nothing is deployed when the app host could not be asked about it: the read fails, and may be tried again. An app with a version in today's format is still read.",
    whyNoSurface:
      "No surface can make one database read of a request fail and the next one succeed.",
    imports: ["../testing/served-apps.ts"],
  },
  "app-answers-fail-when-deployment-unread": {
    file: "apps/hosted/self-host/test/served-apps.test.ts",
    rule: "When the app host could not be asked about an app, asking for the address of its page or for its tools fails as a read that may be tried again. Only an app known to have no version is said to be not deployed.",
    whyNoSurface:
      "No surface can make one database read of a request fail and the next one succeed.",
    imports: ["../testing/served-apps.ts"],
  },
  "app-work-goes-on-when-deployment-unread": {
    file: "apps/hosted/self-host/test/served-apps.test.ts",
    rule: "Checking whether someone may use an app before doing work with it does not fail because the app host could not be asked about the app. It still refuses an app the person may not use.",
    whyNoSurface:
      "No surface can make one database read of a request fail and the next one succeed.",
    imports: ["../testing/served-apps.ts"],
  },
  "app-sign-in-finishes-when-deployment-unread": {
    file: "apps/hosted/self-host/test/served-apps.test.ts",
    rule: "A request to the address that finishes signing in to an app reaches the handler that finishes it, also when the app host could not be asked whether it serves the app.",
    whyNoSurface:
      "No surface can make one database read of a request fail and the next one succeed.",
    imports: ["../testing/served-apps.ts"],
  },
  "app-page-retries-when-deployment-unread": {
    file: "apps/hosted/self-host/test/served-apps.test.ts",
    rule: "An app's own page answers 503 and asks to try again when the app host could not be asked whether it serves the app. Apps in today's format still open.",
    whyNoSurface:
      "No surface can make one database read of a request fail and the next one succeed.",
    imports: ["../testing/served-apps.ts"],
  },
  "app-page-stays-readable-when-deployment-unread": {
    file: "apps/hosted/self-host/test/served-apps.test.ts",
    rule: "When the app host could not be asked whether it serves an app, someone opening the app sees the page This app couldn’t be opened, with a Try again button.",
    whyNoSurface:
      "No surface can make one database read of a request fail and the next one succeed.",
    imports: ["../testing/served-apps.ts"],
  },
  "local-mcp-lists-start-from-granted-apps": {
    file: "apps/local/server/test/served-apps.test.ts",
    rule: "An MCP list on Local reads the apps its grant allows, asks the app host only about those with no version in today's format, and asks nothing when there are none.",
    whyNoSurface:
      "The answers are the same either way. The test counts the statements of each list and what it asks the app host.",
    imports: ["../testing/served-apps.ts"],
  },
  "local-api-reads-new-format-apps": {
    file: "apps/local/server/test/served-apps.test.ts",
    rule: "What a running new-format app declares, its version, tools, skills, schedules, webhooks and workflows, is answered by Local's API as by the dashboard. An app that was never deployed is still refused as not deployed.",
    whyNoSurface:
      "Only a running app host deploys such an app, and no in-process Local starts one. The test reads stored deployments.",
    imports: ["../testing/served-apps.ts"],
  },
  "local-api-reads-fail-when-deployment-unread": {
    file: "apps/local/server/test/served-apps.test.ts",
    rule: "When the app host could not be asked about an app, Local's API fails the reads of what the app declares with an error that may be tried again. It doesn't refuse the app as not deployed.",
    whyNoSurface:
      "No surface can make one database read of a request fail and the next one succeed.",
    imports: ["../testing/served-apps.ts"],
  },
  "local-mcp-lists-read-only-granted-apps": {
    file: "apps/local/server/test/served-apps.test.ts",
    rule: "An MCP list request on Local asks the app host only about the apps its grant allows that have no version in today's format, and shows exactly those of them the app host serves.",
    whyNoSurface:
      "An answer never shows an app outside the grant, whether or not the request read it. The test records every app the request asks about.",
    imports: ["../testing/served-apps.ts"],
  },
  "local-events-follow-the-accounts-a-client-runs-with": {
    file: "apps/local/server/test/event-recipients.test.ts",
    rule: "An app's event reaches the clients that may run the app with exactly the accounts the event names: an event that names accounts reaches those that may use each of them, and an event that names none reaches those that may run the app as itself.",
    whyNoSurface:
      "Which accounts an event names is recorded by the app host when the app emits it, and a client that may not receive it sees nothing.",
    imports: ["../testing/event-recipients.ts"],
  },
  "relayed-events-name-the-accounts-subscribed-with": {
    file: "apps/local/server/test/event-recipients.test.ts",
    rule: "An event another server delivers to a subscription names the accounts the app subscribed with, so it reaches clients as any event that names them does, and a delivery signed for other accounts is refused.",
    whyNoSurface:
      "The accounts are kept with the subscription, and the other server only learns whether its delivery was taken.",
    imports: ["../testing/event-recipients.ts"],
  },
  "apps-host-relays-events-with-the-client-s-accounts": {
    file: "packages/apps-host/test/relayed-events.test.ts",
    rule: "An app reaches another server's events with the accounts the client runs the app with, in a call the app host treats as that client's own, as it treats its tool calls.",
    whyNoSurface:
      "Which account the app signs a subscription with is seen only by the other server, and the shipped fixtures have none that delivers events.",
    imports: ["../testing/relayed-events.ts"],
  },
  "local-event-subscriptions-are-the-operators": {
    file: "apps/local/server/test/event-subscriber.test.ts",
    rule: "On Local, an event subscription belongs to the operator, whichever grant makes it, so an event an app emits for the operator matches it. It is kept under the grant that made it, whose access is checked at each delivery.",
    whyNoSurface:
      "Only an app in the new format emits an event for one member, and building one installs packages from a registry, which tests cannot reach.",
    imports: ["../testing/event-subscriber.ts"],
  },
  "apps-host-records-the-account-an-event-names": {
    file: "packages/apps-host/test/app-event-accounts.test.ts",
    rule: "An app's event is recorded with exactly the account the app names. An event that names an account is for a member, and one that names an account but no member, or by an id that is not Executor's, is refused without holding up the others.",
    whyNoSurface:
      "Which account an event names is recorded by the app host, and a client that may not receive the event sees nothing.",
    imports: ["../testing/app-event-accounts.ts"],
  },
  "apps-host-per-member-app-keeps-server-icons": {
    file: "packages/apps-host/test/per-member-icons.test.ts",
    rule: "Activating a version stores the icons its MCP server declares, in order and with their themes, even when listing tools requires a member's account.",
    whyNoSurface:
      "The shipped journey fixtures have no app whose MCP server declares themed icons during initialization and then refuses tools/list without a member.",
    imports: ["../testing/per-member-icons.ts"],
  },
  "apps-host-per-member-aged-read-only-mark": {
    file: "packages/apps-host/test/per-member-read-only.test.ts",
    rule: "A member's call goes by a tool's read-only mark only while the listing it came from is current. An aged listing that marks the tool read-only is read again first, once for calls made together, and the new mark decides. When the app does not answer within ten seconds, or the member's accounts changed meanwhile, the call counts as one that may make changes, and the list request it started ends with its wait. A list that a search starts meanwhile runs on.",
    whyNoSurface:
      "A member's listing ages after five minutes, too long for a test on a surface. The test ages the stored listing and reads the kind that decides whether a call asks for approval.",
    imports: ["../testing/per-member-read-only.ts"],
  },
  "apps-host-unfinished-build-checked-first": {
    file: "packages/apps-host/test/deploy-texts.test.ts",
    rule: "A build of a new-format app that runs into a time limit says to check what the deploy did before deploying again. The page's own build may have run beside it.",
    whyNoSurface:
      "Its limits are minutes long and no surface can make the package registry or the builder that slow.",
    imports: [
      "../src/contracts/deploy-texts.ts",
      "../src/worker/records.ts",
      "../testing/stopped-deploy.ts",
    ],
  },
  "apps-host-unfinished-load-checked-first": {
    file: "packages/apps-host/test/deploy-texts.test.ts",
    rule: "When a new-format app does not finish loading in time, the answer says that its code may have run and to check first. It does not say that nothing was deployed.",
    whyNoSurface:
      "The limit is a minute long, and the stuck app would hold the app host of every other test.",
    imports: [
      "../src/contracts/deploy-texts.ts",
      "../src/worker/records.ts",
      "../testing/stopped-deploy.ts",
    ],
  },
  "apps-host-migrated-without-answer-may-be-live": {
    file: "packages/apps-host/test/deploy-texts.test.ts",
    rule: "When the app host stops answering a deploy whose migrations ran, the answer names them and says that the new version may be live. It does not say which version runs.",
    whyNoSurface:
      "The app host has to stop in the moment after the migrations, which no surface can time.",
    imports: [
      "../src/contracts/deploy-texts.ts",
      "../src/worker/records.ts",
      "../testing/stopped-deploy.ts",
    ],
  },
  "apps-host-stopped-deploy-may-be-live": {
    file: "packages/apps-host/test/deploy-texts.test.ts",
    rule: "The app's record of a deploy that stopped after its migrations ran says that the version may be live. The host can stop right after activating it.",
    whyNoSurface:
      "The app host has to stop between activating a version and finishing the deploy, which no surface can time.",
    imports: [
      "../src/contracts/deploy-texts.ts",
      "../src/worker/records.ts",
      "../testing/stopped-deploy.ts",
    ],
  },
  "apps-host-stopped-deploy-may-have-migrated": {
    file: "packages/apps-host/test/deploy-texts.test.ts",
    rule: "When the app host stops during a new-format deploy, the app's record says that the version may be live and its migrations may have run. It does not say that nothing changed.",
    whyNoSurface:
      "The app host has to stop while a migration runs, which no surface can time. The test stops a real app host there and starts the next one on the same files.",
    imports: [
      "../src/contracts/deploy-texts.ts",
      "../src/worker/records.ts",
      "../testing/stopped-deploy.ts",
    ],
  },
  "apps-host-unread-help-promises-nothing": {
    file: "packages/apps-host/test/deploy-texts.test.ts",
    rule: "When a new-format app's setup help cannot be checked, the answer does not say that nothing was saved. The app's code ran before that check.",
    whyNoSurface: "No test host can make only the Markdown reader fail.",
    imports: [
      "../src/contracts/deploy-texts.ts",
      "../src/worker/records.ts",
      "../testing/stopped-deploy.ts",
    ],
  },
  "apps-host-database-ahead-may-be-live": {
    file: "packages/apps-host/test/deploy-texts.test.ts",
    rule: "The API describes migrations that a stopped deploy ran without promising that the version that ran them is not live.",
    whyNoSurface: "It is the text of the API's own description.",
    imports: [
      "../src/contracts/deploy-texts.ts",
      "../src/worker/records.ts",
      "../testing/stopped-deploy.ts",
    ],
  },
  "apps-host-database-ahead-message": {
    file: "packages/apps-host/test/deploy-texts.test.ts",
    rule: "After a deploy that stopped with its migrations run, the app's health and its wake records say that the new version may be live. They do not say that the running source lacks those migrations.",
    whyNoSurface:
      "The app host has to stop between running the migrations and finishing the deploy, which no surface can time.",
    imports: [
      "../src/contracts/deploy-texts.ts",
      "../src/worker/records.ts",
      "../testing/stopped-deploy.ts",
    ],
  },
  "apps-host-stopped-deploy-warning-first": {
    file: "packages/apps-host/test/deploy-texts.test.ts",
    rule: "A message about a deploy that stopped after its migrations says that the new version may be live before it names the migrations. The app's records cut long messages off, and the warning has to survive that.",
    whyNoSurface:
      "The app host has to stop between running the migrations and finishing the deploy, which no surface can time.",
    imports: [
      "../src/contracts/deploy-texts.ts",
      "../src/worker/records.ts",
      "../testing/stopped-deploy.ts",
    ],
  },
  "unfinished-deploys-checked-first": {
    file: "packages/sdk/test/unsure-deploys.test.ts",
    rule: "When Executor could not complete a new-format deploy normally, the answer says that the app's code and migrations may have run and the new version may be live, and to check first. It is never marked as retryable.",
    whyNoSurface: "No test host can make the app host fail in the middle of a deploy.",
    imports: ["../src/contracts/apps.ts", "../src/contracts/version.ts"],
  },
  "failed-build-description-promises-nothing": {
    file: "packages/sdk/test/unsure-deploys.test.ts",
    rule: "The API's description of a failed build says to check the app before deploying again, unless the answer says otherwise. It covers failures after the app was made or its code and migrations ran.",
    whyNoSurface: "It is the text of the API's own description.",
    imports: ["../src/contracts/apps.ts", "../src/contracts/version.ts"],
  },
  "apps-host-live-version-keeps-its-source": {
    file: "packages/apps-host/test/interrupted-deploy.test.ts",
    rule: "A new-format version's files are kept before the version is recorded as active, so they are there also when the caller of the deploy leaves right after.",
    whyNoSurface:
      "The caller has to leave within the moment between the version going live and its files being kept, which no surface can time.",
    imports: ["../testing/interrupted-deploy.ts"],
  },
  "apps-host-undeclared-lists-not-asked": {
    file: "packages/apps-host/test/undeclared-lists.test.ts",
    rule: "Listing prompts, resources or resource templates over MCP sends no request to a new-format app whose MCP server declared at its last tool listing that it serves none of them.",
    whyNoSurface:
      "The lists are the same either way. The requests show only as load on the app host and a slower answer.",
    imports: ["../testing/undeclared-lists.ts"],
  },
  "apps-host-declared-lists-asked-as-the-caller": {
    file: "packages/apps-host/test/undeclared-lists.test.ts",
    rule: "A new-format app whose MCP server declares prompts or resources, or packages a skill, is asked for that list on every request, as the member who asks, so each member sees the prompts and resources the app gives them.",
    whyNoSurface:
      "A journey can show what a list holds, not whether the app was asked again or as whom. The test records every request the app host sends an app.",
    imports: ["../testing/undeclared-lists.ts"],
  },
  "apps-host-unknown-declaration-asked": {
    file: "packages/apps-host/test/undeclared-lists.test.ts",
    rule: "When what a new-format app's MCP server declares is not known, because its version was stored before this was kept, the stored description cannot be read, or its tools could not be listed, the app is asked for its prompts, resources and resource templates. It is never taken to have none.",
    whyNoSurface:
      "A surface cannot make a version stored by an older release, or an unreadable description.",
    imports: ["../testing/undeclared-lists.ts"],
  },
  "apps-host-failed-call-says-what-may-have-changed": {
    file: "packages/apps-host/test/call-outcomes.test.ts",
    rule: "When a call to a new-format app fails, the failure says that data may have changed if the app's code may have run, unless the tool is known to only read. An error the tool itself answers with does not show that nothing changed, and neither does an earlier part of the call that reached the app. A call that never reached the app says that it did not run, and gives no such warning.",
    whyNoSurface:
      "Most of these failures need the app host to break at one exact moment of a call, which no surface can cause.",
    imports: ["@executor-js/sdk/core", "../testing/call-outcomes.ts"],
  },
  "apps-host-per-member-app-keeps-its-declaration": {
    file: "packages/apps-host/test/undeclared-lists.test.ts",
    rule: "What the MCP server of a new-format app declares is kept when listing its tools requires a member, at deploy and at every later listing.",
    whyNoSurface:
      "The declaration is never shown. The test compares which lists the app is asked for.",
    imports: ["../testing/undeclared-lists.ts"],
  },
  "apps-host-new-declaration-shows-with-the-tools": {
    file: "packages/apps-host/test/undeclared-lists.test.ts",
    rule: "Prompts or resources a new-format app starts to declare are listed once the deploy or the settings change that added them has listed its tools again, and at once while a settings change has not yet done so. Without either, the first list request after the tool list is due starts that listing and the next one shows them, whether or not anyone lists tools.",
    whyNoSurface:
      "A journey cannot change what a running app declares without a deploy, or hold a settings change before its listing.",
    imports: ["../testing/undeclared-lists.ts"],
  },
  "apps-host-forced-relist-stores-declaration": {
    file: "packages/apps-host/test/undeclared-lists.test.ts",
    rule: "When a call names a tool that a new-format app's stored list lacks, the listing it starts stores what the app's MCP server declares with the tools, so the next prompts and resources lists ask the app for what it serves now and for nothing else.",
    whyNoSurface:
      "Which lists the app is asked for is never shown. The test records every request the app host sends an app.",
    imports: ["../testing/undeclared-lists.ts"],
  },
  "apps-host-listing-keeps-description": {
    file: "packages/apps-host/test/undeclared-lists.test.ts",
    rule: "Listing a new-format app's tools again, or changing its settings, changes only what the listing learned in the stored description. The accounts, settings, events and public paths the version declares stay as they were deployed.",
    whyNoSurface:
      "A journey cannot wait the minutes until a listing is due, and the stored description is not shown whole anywhere.",
    imports: ["../testing/undeclared-lists.ts"],
  },
  "apps-host-settings-change-outlasts-older-listing": {
    file: "packages/apps-host/test/undeclared-lists.test.ts",
    rule: "A tool listing of a new-format app that began before the app's settings changed is not stored after the change: neither its tools, what the MCP server declared, nor its search entries.",
    whyNoSurface: "A journey cannot hold a listing open while the settings change.",
    imports: ["../testing/undeclared-lists.ts"],
  },
  "apps-host-late-listing-stored": {
    file: "packages/apps-host/test/undeclared-lists.test.ts",
    rule: "Unless the app's settings changed or a new version went live after it began, a finished tool listing of a new-format app is stored, however long it took and whichever other listing of the app began while it ran.",
    whyNoSurface: "A journey cannot hold a listing open while another one begins.",
    imports: ["../testing/undeclared-lists.ts"],
  },
  "apps-host-skipped-apps-relisted-in-fours": {
    file: "packages/apps-host/test/undeclared-lists.test.ts",
    rule: "On a host made for each request, one request for prompts, resources or resource templates lists the tools of at most four of the apps it leaves out at the same time.",
    whyNoSurface:
      "The answer does not wait for these listings. They show only as load on the machine or Worker that runs the apps.",
    imports: ["../testing/undeclared-lists.ts"],
  },
  "apps-host-member-only-lists-asked": {
    file: "packages/apps-host/test/undeclared-lists.test.ts",
    rule: "Once a member's own tool listing finds that a new-format app's MCP server declares prompts or resources to a member and not to Executor, every member's list requests ask that version of the app, whatever later listings without a member find.",
    whyNoSurface:
      "No app built with the apps package declares by member, so no journey fixture has such an app.",
    imports: ["../testing/undeclared-lists.ts"],
  },
  "apps-host-lists-ask-only-reachable-apps": {
    file: "packages/apps-host/test/undeclared-lists.test.ts",
    rule: "Listing prompts, resources or resource templates neither asks nor shows a new-format app that is closed to the member or was removed, whatever it declared.",
    whyNoSurface:
      "An answer never shows such an app, whether or not the request asked it. The test records every request the app host sends an app.",
    imports: ["../testing/undeclared-lists.ts"],
  },
  "apps-failure-script-filter": {
    file: "packages/apps/test/app-failure.test.ts",
    rule: "A script load error opens the app failure dialog and sends a trace only for same-origin JavaScript bundles under /_executor/assets/ or root-relative scripts declared in the app document. The trace contains the asset path without the query or fragment.",
    whyNoSurface:
      "The overlay runs before app modules load. The in-process hosts cannot inject a script into an app page and block its request in the browser.",
    imports: [
      "node:vm",
      "../src/implementation/browser-scripts.gen.ts",
      "../src/implementation/ui-document.ts",
    ],
  },
  "apps-skill-catalog-cache-oversized-entry": {
    file: "packages/apps/test/skill-catalog-cache.test.ts",
    rule: "A single skill larger than a cache entry can be loaded and read again from the app cache with every file intact.",
    whyNoSurface:
      "The API returns the same content whether the app fetched a publication again or read the cached one. Only the app can observe its upstream requests and the size of each cache operation.",
    imports: [
      "../src/skills.ts",
      "./skill-cache.ts",
      "@executor-js/app-cache/contracts",
      "node:crypto",
    ],
  },
  "apps-skill-catalog-cache-oversized-batch": {
    file: "packages/apps/test/skill-catalog-cache.test.ts",
    rule: "A catalog larger than a cache read batch can be loaded in bounded batches and read offline with its original contents.",
    whyNoSurface:
      "The API returns the same content whether the app fetched a publication again or read the cached one. Only the app can observe its upstream requests and the size of each cache operation.",
    imports: [
      "../src/skills.ts",
      "./skill-cache.ts",
      "@executor-js/app-cache/contracts",
      "node:crypto",
    ],
  },
  "apps-skill-frontmatter-compatibility": {
    file: "packages/apps/test/github-skills.test.ts",
    rule: "The fileSkill parser preserves the full document and normalizes optional nested metadata and tool lists to the portable string fields.",
    whyNoSurface:
      "The app author receives normalized metadata before publishing a skill. A reader can only observe the fields the author chose to publish.",
    imports: ["../src/skills.ts", "./skill-cache.ts", "node:crypto", "node:zlib"],
  },
  "apps-github-skills-large-catalog": {
    file: "packages/apps/test/github-skills.test.ts",
    rule: "A GitHub publication within the text and file budgets retains every text reference and reports each omitted binary or invalid skill by path.",
    whyNoSurface:
      "The loader runs inside app code. Its omission callback, raw response cancellation and byte accounting are observable only to the app author.",
    imports: ["../src/skills.ts", "./skill-cache.ts", "node:crypto", "node:zlib"],
  },
  "apps-github-skills-transfer-budget": {
    file: "packages/apps/test/github-skills.test.ts",
    rule: "A cold GitHub read counts Git responses and skipped file bytes against one transfer budget, including when an app cache is supplied.",
    whyNoSurface:
      "Only the app author controls the cache and observes which fetch responses contributed to the loader failure.",
    imports: ["../src/skills.ts", "./skill-cache.ts", "node:crypto", "node:zlib"],
  },
  "apps-github-skills-load-errors": {
    file: "packages/apps/test/github-skills.test.ts",
    rule: "An entirely invalid GitHub publication names the failed document, and a failed HTTP request never yields a partial publication.",
    whyNoSurface:
      "Only app code can distinguish the typed loader failures before the app converts them to a host error.",
    imports: ["../src/skills.ts", "./skill-cache.ts", "node:crypto", "node:zlib"],
  },
  "apps-build-publishes-without-a-half-written-dist": {
    file: "ci/test/apps-build-publish.test.ts",
    rule: "The apps build writes a complete build into a scratch directory beside dist and brings it into dist file by file, each file moved over its place in one rename and a file whose bytes are already identical left alone, and only then removes what the new build no longer has; so after every step each file in dist holds the old build's bytes or the new one's, a file both builds have is never missing, and the end is exactly the new build.",
    whyNoSurface:
      "The build is tooling, not the product. A run that reads dist while another command in the same checkout rebuilds it fails at its product's start, for a reason that is not the code under test, and only when the two happen to overlap.",
    imports: ["../../packages/apps/scripts/publish-build.ts", "@effect/platform-node", "node:fs"],
  },
  "reuse-only-here": {
    file: "ci/test/reused-results.test.ts",
    rule: "A checkout marked only-here publishes no build outputs or typecheck records to the shared store. It can still reuse local results and read results from the shared store.",
    whyNoSurface: "The shared result store operates across checkouts before any product starts.",
    imports: ["@executor-js/lab/patched-copy", "@executor-js/test-policy", "@effect/platform-node"],
  },
  "reused-result-equals-a-full-build": {
    file: "ci/test/reused-results.test.ts",
    rule: "The apps and framework builds use a finished result, also one from another checkout, only while every file it read has the same bytes, every file it missed is still missing, the same names and package links are where it looked, and the settings, Node version and platform are the same; the files it leaves are byte for byte those of a full build.",
    whyNoSurface:
      "The build is tooling, not the product. A result wrongly taken as current leaves tests and checks reading an old package, which fails or passes them for a reason that is not the code under test.",
    imports: [
      "../src/implementation/reuse/results.ts",
      "../src/implementation/reuse/steps.ts",
      "@executor-js/lab/patched-copy",
      "@executor-js/test-policy",
      "@effect/platform-node",
    ],
  },
  "uncertain-result-is-never-reused": {
    file: "ci/test/reused-results.test.ts",
    rule: "A build or type check that failed or did not end, whose outputs are not the ones it made, whose input was written, added or removed while it ran, that read a file outside the checkout, started another program or wrote a file that is not one of its known outputs is not kept for reuse; a kept file whose bytes no longer match its digest is not used; and CI neither keeps nor uses results.",
    whyNoSurface:
      "Whether an edit lands inside a build depends on when an editor saves, and the build's output does not show which bytes it read.",
    imports: ["@executor-js/lab/patched-copy", "@executor-js/test-policy", "@effect/platform-node"],
  },
  "reused-typecheck-equals-a-full-one": {
    file: "ci/test/reused-results.test.ts",
    rule: "The type check of a project is skipped only while the files, configuration, package types and file names that its last passing check read are unchanged; an error from any of them is reported as a full check reports it.",
    whyNoSurface:
      "The type check is tooling, not the product. A skipped error shows only later, in CI.",
    imports: ["@executor-js/lab/patched-copy", "@executor-js/test-policy", "@effect/platform-node"],
  },
  "code-scanning-stops-a-new-serious-problem": {
    file: "ci/test/code-scanning.test.ts",
    rule: "A pull request's code scan is red for every open problem of severity high, critical or error in its language that main doesn't have, and for no other.",
    whyNoSurface:
      "It shows only as a check on a pull request on GitHub, so the test runs the same script with a stand-in for GitHub's answers.",
    imports: ["@effect/platform-node", "node:url"],
  },
  "code-scanning-judges-only-confirmed-results": {
    file: "ci/test/code-scanning.test.ts",
    rule: "A pull request's code scan is green only after GitHub confirmed that scan's own results, filed under that pull request and language with none newer, and both lists of open problems were read.",
    whyNoSurface:
      "It shows only as a check on a pull request on GitHub, so the test runs the same script with a stand-in for GitHub's answers.",
    imports: ["@effect/platform-node", "node:url"],
  },
  "code-scanning-leaves-out-only-unread-changes": {
    file: "ci/test/code-scanning.test.ts",
    rule: "Code scanning leaves out Actions, C, Go and Rust only when it can compare the change with main and every changed file is of a type none of their scans reads.",
    whyNoSurface:
      "It shows only as a check on a pull request on GitHub, so the test runs the same script with a stand-in for GitHub's answers.",
    imports: ["@effect/platform-node", "node:url"],
  },
  "code-scanning-clears-a-removed-problem": {
    file: "ci/test/code-scanning.test.ts",
    rule: "Once a pull request needed Actions, C, Go and Rust scanned, its later states are scanned for them too, because a removed problem stays listed until its language is scanned again. A state follows what the one before it decided, and one whose decision can't be read counts as needing them.",
    whyNoSurface:
      "It shows only as a check on a pull request on GitHub, so the test runs the same script with a stand-in for GitHub's answers.",
    imports: ["@effect/platform-node", "node:url"],
  },
  "apps-published-only-by-the-release-workflow": {
    file: "ci/test/apps-publish-guard.test.ts",
    rule: "Before npm publishes the apps package, the package's own check passes in a GitHub Actions job, and outside one only when every registry npm was given is on 127.0.0.1 and no scope is set. Anywhere else it ends the publish with one sentence that names the release workflow.",
    whyNoSurface:
      "Publishing is tooling, not the product. A publish by hand would reach the public npm registry, so the test runs the same script through npm without publishing.",
    imports: ["@effect/platform-node", "node:url"],
  },
  "dashboard-translated-pages-keep-working": {
    file: "packages/dashboard-start/test/translated-pages.test.ts",
    rule: "When the browser translates a dashboard page, and so replaces the texts that React made, the page keeps updating: every text and element appears in its place and goes when it should, whether it was translated or not. Removing something that was never on the page still fails.",
    whyNoSurface:
      "The browsers of the journeys cannot translate a page. The test replaces the texts the way page translation does.",
    imports: ["./translated-dom.ts", "react"],
  },
  "route-drawn-marker-installed-once": {
    file: "packages/dashboard-start/test/route-drawn.test.ts",
    rule: "Making any number of routers over one route tree leaves each route's component, error and not-found views, and a router's default views, wrapped with the drawn marker exactly once: the views after the hundredth router are the same functions as after the first.",
    whyNoSurface:
      "A dashboard server makes a router for every document over one route tree kept by the whole process; a view wrapped again on each document renders the same HTML, so no page shows how deep the views have grown, only the process's memory and render time do, and those are not structure a test can compare.",
    imports: [
      "../src/implementation/route-drawn.ts",
      "@tanstack/react-router",
      "react",
      "react-dom/server",
    ],
  },
  "route-drawn-marker-holds-no-request-state": {
    file: "packages/dashboard-start/test/route-drawn.test.ts",
    rule: "Documents rendered at the same time, each with its own router, over one route tree or over route trees whose routes have the same ids, each complete and each give the HTML they give rendered alone: the drawn marker keeps nothing from one document or route tree that another reads.",
    whyNoSurface:
      "Whether two renders in one server process share state is decided inside that process; a page request shows one document at a time, and two requests sent together are not guaranteed to be rendered at the same time.",
    imports: [
      "../src/implementation/route-drawn.ts",
      "@tanstack/react-router",
      "react",
      "react-dom/server",
    ],
  },
  "split-views-keep-the-server-view-through-page-updates": {
    file: "packages/dashboard-start/test/split-views.test.ts",
    rule: "An urgent update to the page around a split view, made after the browser has started hydrating and before the view's code has loaded, leaves the view as the server drew it: once the code loads, React hydrates the server's elements, keeping what the person already did to them such as opening a details element, and then shows the update.",
    whyNoSurface:
      "A journey's browser loads the dashboard's code as fast as the machine serves it; no driver can hold one chunk request open while the page's live data changes, so whether an update reaches a split view before its code has loaded shows on no page a test reaches, only as timing. The webhooks journey lost an opened configuration this way on CPU-starved machines a few times in fifty runs.",
    imports: ["./split-views-page.ts", "./split-views-cases.ts"],
  },
  "split-views-survive-effect-replay": {
    file: "packages/dashboard-start/test/split-views-strict.test.ts",
    rule: "A split view's boundary that is still waiting for its view's code keeps waiting when React runs its effects' cleanup and setup again without unmounting it, as StrictMode does in development: only the view's content or loading state committing, or the boundary unmounting, ends the wait.",
    whyNoSurface:
      "React replays effects only in development builds under StrictMode, which no journey runs; whether a replay ends the wait shows only as the same lost state the page-update rule guards, under timing no driver controls.",
    imports: ["./split-views-development.ts", "./split-views-cases.ts", "./split-views-page.ts"],
  },
  "split-views-keep-the-server-view-through-context-changes": {
    file: "packages/dashboard-start/test/split-views.test.ts",
    rule: "An urgent change to a context value provided above a split view, made after the browser has started hydrating and before the view's code has loaded, leaves the view as the server drew it: once the code loads, React hydrates the server's elements, keeping what the person already did to them such as opening a details element, and then shows the change.",
    whyNoSurface:
      "A journey's browser loads the dashboard's code as fast as the machine serves it; no driver can hold one chunk request open while the page's live data changes, so whether an update reaches a split view before its code has loaded shows on no page a test reaches, only as timing. The webhooks journey lost an opened configuration this way on CPU-starved machines a few times in fifty runs.",
    imports: ["./split-views-page.ts"],
  },
  "split-views-show-another-tab-at-once": {
    file: "packages/dashboard-start/test/split-views.test.ts",
    rule: "A tab selected while the split view the server drew for the previous tab is still waiting for its code is drawn in the same commit as the selection: the new tab's content, or its loading state when its own code has not loaded, replaces the previous tab's server HTML at once, and nothing of the previous tab stays on the page.",
    whyNoSurface:
      "A journey's browser loads the dashboard's code as fast as the machine serves it; no driver can hold one chunk request open while the page's live data changes, so whether an update reaches a split view before its code has loaded shows on no page a test reaches, only as timing. The selection, not the content, is what a person sees change first, so a tab body that lags behind it shows only while a chunk is slow.",
    imports: ["./split-views-page.ts"],
  },
  "split-views-never-hold-another-organization": {
    file: "packages/dashboard-start/test/split-views.test.ts",
    rule: "Switching organization while an app's split view is waiting, drawn by the server and waiting for its code or opened in the browser and loading, commits every page under the new organization with the new organization's details: only a refresh of the same organization's details may wait for a split view the server drew to hydrate.",
    whyNoSurface:
      "A journey's browser loads the dashboard's code as fast as the machine serves it; no driver can hold one chunk request open while the page's live data changes, so whether an update reaches a split view before its code has loaded shows on no page a test reaches, only as timing. A page that commits once with the previous organization's details and then catches up shows for one frame, which no driver observes reliably.",
    imports: ["./split-views-page.ts"],
  },
  "split-views-opened-in-the-browser-hold-nothing": {
    file: "packages/dashboard-start/test/split-views.test.ts",
    rule: "While the only split views on the page were opened in the browser, an urgent change to a context value provided above them is committed in its own urgent render: no commit shows a value older than the latest.",
    whyNoSurface:
      "A split view opened in the browser has no server HTML to keep, so holding a value back there changes only which frame shows it; one stale frame is not something a driver observes reliably.",
    imports: ["./split-views-page.ts"],
  },
  "split-views-add-no-renders-when-nothing-waits": {
    file: "packages/dashboard-start/test/split-views.test.ts",
    rule: "When no split view the server drew is waiting for its code, because its content has hydrated or the only split views were opened in the browser, each urgent change to a context value provided above split views renders and commits its provider exactly once, as without split views.",
    whyNoSurface:
      "A render that changes nothing on the page is invisible to a person or a driver; only counting the provider's commits shows it.",
    imports: ["./split-views-page.ts"],
  },
  "remote-sweep-takes-only-stopped-machines": {
    file: "ci/test/remote-machines.test.ts",
    rule: "A sweep of boat.dev machines deletes exactly this repository's machines whose state is a stopped one, and leaves every other machine of this repository with the reason; a machine that is up is never deleted by a sweep, whatever state word the provider reports for it.",
    whyNoSurface:
      "bun run remote is tooling, not the product, and the decision is a pure function of the provider's list; running a sweep against the account would delete the machines other workstreams are using.",
    imports: ["../src/implementation/remote-machines.ts"],
  },
  "remote-delete-only-from-its-own-checkout": {
    file: "ci/test/remote-machines.test.ts",
    rule: "bun run remote delete deletes a machine only when the checkout that asks is the one its name says started it, and otherwise refuses, naming the checkout it belongs to; an id that is not a run machine of this repository is refused.",
    whyNoSurface:
      "bun run remote is tooling, not the product, and the decision is a pure function of the provider's list, the id and the asking checkout; trying it against the account would delete a machine.",
    imports: ["../src/implementation/remote-machines.ts"],
  },
  "remote-rents-only-above-the-minimum": {
    file: "ci/test/remote-budget.test.ts",
    rule: "bun run remote rents a machine, and keeps one during a run, only while the last reading of the account's paid machine time is above the minimum; at the minimum, below it, or with a minimum that is not a number, it stops.",
    whyNoSurface:
      "bun run remote is tooling, not the product, and the decision is a pure function of the readings; reaching it for real would use up the account's machine time.",
    imports: ["../src/implementation/remote-budget.ts"],
  },
  "remote-stops-when-the-balance-stays-unread": {
    file: "ci/test/remote-budget.test.ts",
    rule: "An answer without a usable amount counts as unread, never as money: no run starts on an unread balance, and a run under way ends only when fifteen minutes have passed between the last good reading and the latest failed one.",
    whyNoSurface:
      "bun run remote is tooling, not the product, and the decision is a pure function of the readings; reaching it for real would use up the account's machine time.",
    imports: ["../src/implementation/remote-budget.ts"],
  },
  "remote-run-outlives-a-failed-look": {
    file: "ci/test/remote-starter.test.ts",
    rule: "A run of bun run remote counts the command that started it as gone only after two looks in a row found it gone; a look that failed, or found it there, starts the count again.",
    whyNoSurface:
      "bun run remote is tooling, not the product, and the decision is a pure function of what the run last saw; reaching it for real rents a machine.",
    imports: ["../src/implementation/remote-starter.ts"],
  },
  "remote-run-alone-ends-unless-kept": {
    file: "ci/test/remote-starter.test.ts",
    rule: "A run whose starting command is gone goes on for fifteen minutes, or until five minutes before its own time limit when that is sooner, and then ends; asked for with bun run remote keep, in advance or within that time, it never ends for that reason.",
    whyNoSurface:
      "bun run remote is tooling, not the product, and the decision is a pure function of what the run last saw; reaching it for real rents a machine.",
    imports: ["../src/implementation/remote-starter.ts"],
  },
  "remote-starter-is-known-by-its-start": {
    file: "ci/test/remote-starter.test.ts",
    rule: "The starting command is known by its process number together with its start time: a later process with the same number, or one that has ended and only waits to be collected, is not it, and an unreadable answer says neither.",
    whyNoSurface:
      "bun run remote is tooling, not the product, and the decision is a pure function of what the run last saw; reaching it for real rents a machine.",
    imports: ["../src/implementation/remote-starter.ts"],
  },
  "remote-work-lands-in-the-temporary-folder": {
    file: "ci/test/remote-starter.test.ts",
    rule: "bun run remote keeps a run's files below the system's temporary folder, and below /tmp only when that path is too long for the sockets of its connections or holds characters ssh reads differently; it looks for old ones in both places.",
    whyNoSurface:
      "bun run remote is tooling, not the product, and the decision is a pure function of what it saw on this machine; reaching it for real rents a machine.",
    imports: ["../src/implementation/remote-starter.ts"],
  },
  "remote-clears-only-what-nobody-uses": {
    file: "ci/test/remote-starter.test.ts",
    rule: "What an ended run left is deleted an hour after its last change, and only when each process recorded as using it, the starting command and the runner alike, was looked up by number and start time and is gone; a folder without that record waits seven hours, longer than any run.",
    whyNoSurface:
      "bun run remote is tooling, not the product, and the decision is a pure function of what it saw on this machine; reaching it for real rents a machine.",
    imports: ["../src/implementation/remote-starter.ts"],
  },
  "remote-runs-only-its-own-suites-here": {
    file: "ci/test/remote-budget.test.ts",
    rule: "When no machine is rented, only bun run with one of the repository's listed suites, which start from scratch, runs on the caller's own machine; a shell line, a deploy, any other command, an argument that points outside the clean copy or a setting for the rented machine does not start. A path to bring back lies inside the checkout and outside its .git.",
    whyNoSurface:
      "bun run remote is tooling, not the product, and the decision is a pure function of the command.",
    imports: ["../src/implementation/remote-budget.ts"],
  },
  "release-note-corrections-can-be-published": {
    file: "ci/test/release-note-corrections.test.ts",
    rule: "Every correction of a release note already on main is itself a note that can be published, names a text no other correction names, and has the audience stated for the text it replaces. A bad one fails on its pull request, not in a release or a deploy.",
    whyNoSurface:
      "The release notes script is not the product and has no surface a test can start; the corrections are a list it reads.",
    imports: [
      "../../scripts/releases/note-audiences.ts",
      "../src/contracts/release-note-corrections.ts",
      "@executor-js/utils/release-notes",
    ],
  },
  "release-note-correction-changes-one-note": {
    file: "ci/test/release-note-corrections.test.ts",
    rule: "A correction replaces a release note only in the change of the pull request it names and only when the text matches exactly; every other note is published as written.",
    whyNoSurface:
      "The release notes script is not the product and has no surface a test can start; this is a pure function of a change's title and note.",
    imports: ["../src/contracts/release-note-corrections.ts"],
  },
  "release-store-writes-only-from-the-pipeline": {
    file: "ci/test/release-rules.test.ts",
    rule: "The product store lets any run of this repository read, and lets a run write only when it is the release pipeline's workflow, at an allowed branch, and not a pull request; another repository may do neither.",
    whyNoSurface:
      "The product store's Worker applies this rule to a verified OIDC token; the rule itself is a pure function of the token's claims, and a live probe can show only the claims one run carries.",
    imports: [
      "../src/contracts/proof-store.ts",
      "../src/contracts/product-store.ts",
      "../src/contracts/release-rules.ts",
    ],
  },
  "release-path-by-what-must-be-built": {
    file: "ci/test/release-rules.test.ts",
    rule: "A release is a promotion when every release product is stored for its inputs and version, restamped when only versioned products are missing, and inline when any version-free product is missing.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; this decision is a pure function of the inputs the pipeline gives it, and a rehearsal shows only one case of it.",
    imports: [
      "../src/contracts/proof-store.ts",
      "../src/contracts/product-store.ts",
      "../src/contracts/release-rules.ts",
    ],
  },
  "release-channels-never-move-back": {
    file: "ci/test/release-rules.test.ts",
    rule: "A channel may move from what it names to a version only when that version is the same or newer; it never moves back, and never between versions that cannot be ordered.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; this decision is a pure function of the inputs the pipeline gives it, and a rehearsal shows only one case of it.",
    imports: [
      "../src/contracts/proof-store.ts",
      "../src/contracts/product-store.ts",
      "../src/contracts/release-rules.ts",
    ],
  },
  "release-publish-order-leaves-nothing-dangling": {
    file: "ci/test/release-rules.test.ts",
    rule: "Publishing in the declared order and stopping after any step leaves no channel (npm, the formula, the image tag, the feed) pointing at release assets or an image that is not public yet.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; this decision is a pure function of the inputs the pipeline gives it, and a rehearsal shows only one case of it.",
    imports: [
      "../src/contracts/proof-store.ts",
      "../src/contracts/product-store.ts",
      "../src/contracts/release-rules.ts",
    ],
  },
  "release-export-only-allowed-files": {
    file: "ci/test/release-rules.test.ts",
    rule: "The public export lets a file leave only when it lies in the allowed set of public paths, is a plain file, has no secret-shaped name (save the listed public exceptions) and sits in no directory that never leaves; anything else refuses the whole export.",
    whyNoSurface:
      "The export's filter is the boundary between this private repository and the public one; a rehearsal exports one tree, while the rule must hold for every path a commit could add.",
    imports: ["../src/contracts/public-export.ts"],
  },
  "release-export-names-its-version": {
    file: "ci/test/release-rules.test.ts",
    rule: "Stamping the export sets apps/cli/package.json's version and the apps/cli workspace's version in bun.lock to the release version and changes nothing else in either file.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; this decision is a pure function of the inputs the pipeline gives it, and a rehearsal shows only one case of it.",
    imports: ["../src/contracts/public-export.ts"],
  },
  "release-export-no-private-details": {
    file: "ci/test/release-rules.test.ts",
    rule: "The public export refuses any exported line that holds an account's workers.dev subdomain, a pages.dev project address, a tailnet address or a home directory, and refuses no line that holds none; the only files excepted are the rule's own test and the check step's test, whose examples are invented.",
    whyNoSurface:
      "The export's filter is the boundary between this private repository and the public one; a rehearsal exports one tree, while the rule must hold for every line a commit could add.",
    imports: ["../src/contracts/public-export.ts"],
  },
  "webhook-configuration-titles": {
    file: "packages/ui/test/webhook-titles.test.ts",
    rule: "Each webhook configuration title identifies the provider and account, adding the account ID only when titles coincide.",
    whyNoSurface:
      "The webhook journeys cover individual accounts. Testing the title mapping with fixed IDs distinguishes accounts with the same label, provider and ID prefix across reordering and removal of a duplicate. Journeys normalize generated IDs in recordings.",
    imports: ["@executor-js/sdk", "../src/implementation/dashboard/webhook-titles.ts"],
  },
  "release-decided-before-building": {
    file: "ci/test/release-rules.test.ts",
    rule: "A release or candidate is refused before any builder starts when its version is already public or a newer one of its channel is, when a release's commit is already released, when another run holds the publication lock (for a release), or when the workflows running are not the ones in the commit being built.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; this decision is a pure function of the inputs the pipeline gives it, and a rehearsal shows only one case of it.",
    imports: ["../src/contracts/release-rules.ts", "../src/contracts/release.ts"],
  },
  "release-jobs-from-one-plan": {
    file: "ci/test/release-decision.test.ts",
    rule: "The release decision plans the closure of the release products once, against the store, and gives each builder job exactly the products a plan of that job's own closure would build; a job whose closure reaches past the release products' closure is refused before anything is decided.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; the decision is a function of the product graph and what the store holds, and the release jobs cannot be rehearsed from a branch.",
    imports: [
      "../src/contracts/products.ts",
      "../src/contracts/store.ts",
      "../src/implementation/engine.ts",
      "../src/implementation/inputs.ts",
      "../src/implementation/recipe.ts",
      "../src/implementation/release-decision.ts",
      "../src/implementation/store-local.ts",
      "@effect/platform-node",
    ],
  },
  "release-next-beta-passes-every-release": {
    file: "ci/test/release-channels.test.ts",
    rule: "The next beta counts one up from the newest beta while no stable release has passed it, and starts at the next minor's beta 1 once one has, so it is newer than every release; the 2.0.0 that npm holds from a stale tag is no release and never changes the number. Until the first stable release, a beta of a later version is refused, because it would keep that release from ever being the newest.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; this decision is a pure function of the inputs the pipeline gives it, and a rehearsal shows only one case of it.",
    imports: [
      "../src/contracts/release-channels.ts",
      "../src/contracts/release-rules.ts",
      "../src/implementation/publication.ts",
      "../src/implementation/version.ts",
      "@executor-js/utils/release-version",
    ],
  },
  "release-preview-moves-only-preview-names": {
    file: "ci/test/public-names.test.ts",
    rule: "The real publisher, run over stand-ins for npm, GitHub, the image registry and the Homebrew tap, moves exactly the names of a preview's own channel. It never moves npm's latest, the Docker tags latest and 2, the formula executor, the stable feed files or GitHub's latest release, and its GitHub release is marked as a prerelease.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; what a publication changes can only be seen in public, or over stand-ins as here.",
    imports: ["../testing/public-names.ts", "@effect/platform-node"],
  },
  "release-stable-leaves-executor-1-names": {
    file: "ci/test/public-names.test.ts",
    rule: "The real publisher, run over the same stand-ins, moves the stable names of version 2 and the preview names a stable release takes along, and nothing else. The Docker tag latest and GitHub's latest release, which Executor 1 reads, stay where they are.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; what a publication changes can only be seen in public, or over stand-ins as here.",
    imports: ["../testing/public-names.ts", "@effect/platform-node"],
  },
  "release-channels-kept-apart": {
    file: "ci/test/release-channels.test.ts",
    rule: "A beta of 2.0.0 moves only the beta names (npm, the image tag, the formula, the feed files), and every later preview moves only the next names. A stable release moves the stable names, the beta names along with them, and the next names once they exist and it is at or above every one of them. No name moves back, no release of version 2 moves the Docker tag latest, and the release after any sequence is not refused. An installed beta or stable release is offered only the newest of its own names, never a preview; an installed preview is offered the newest preview or stable release.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; this decision is a pure function of the inputs the pipeline gives it, and a rehearsal shows only one case of it.",
    imports: [
      "../src/contracts/release-channels.ts",
      "../src/contracts/release-rules.ts",
      "../src/implementation/publication.ts",
      "../src/implementation/version.ts",
      "@executor-js/utils/release-version",
    ],
  },
  "release-stable-only-when-proven": {
    file: "ci/test/release-channels.test.ts",
    rule: "A stable release is refused before any builder starts unless stable releases are switched on, a person started it from main as a new run (no push, schedule, account marked as a bot or re-run can), it names a published beta built from the very same commit whose run published nothing else and passed every platform's check and the proof after publishing, it is above every beta when it is the first, its commit holds the newest stable release's, and, when it would be offered to people on the newest beta, it holds that beta's commit too.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; this decision is a pure function of the inputs the pipeline gives it, and a rehearsal shows only one case of it.",
    imports: [
      "../src/contracts/release-channels.ts",
      "../src/contracts/release-rules.ts",
      "../src/implementation/publication.ts",
      "../src/implementation/version.ts",
      "@executor-js/utils/release-version",
    ],
  },
  "release-stable-begins-in-a-new-run": {
    file: "ci/test/release-channels.test.ts",
    rule: "Re-running a run's failed jobs skips the decision, so a re-run may only finish a stable release, and only while its run holds the publication lock. Once the lock is released by hand, or was never taken, no re-run publishes. Betas are not affected.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; this decision is a pure function of the inputs the pipeline gives it, and a rehearsal shows only one case of it.",
    imports: [
      "../src/contracts/release-channels.ts",
      "../src/contracts/release-rules.ts",
      "../src/implementation/publication.ts",
      "../src/implementation/version.ts",
      "@executor-js/utils/release-version",
    ],
  },
  "release-failed-check-fails-its-job": {
    file: "ci/test/release-facts.test.ts",
    rule: "After publishing, a platform's job fails when any of its checks failed or none ran, once it has run them all. A stable release relies on these jobs.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start, and a real release does not fail a check on demand.",
    imports: [
      "../src/contracts/release-rules.ts",
      "../src/contracts/release.ts",
      "../src/implementation/patient.ts",
      "../src/implementation/release-facts.ts",
      "../testing/release-record.ts",
      "effect/http",
      "effect/process",
    ],
  },
  "release-newest-beta-known-without-its-record": {
    file: "ci/test/release-facts.test.ts",
    rule: "Which betas are public comes from the release tags and npm, never from the records of past runs. While a newer public beta has no record, a stable release from an older one is refused: people on the newer beta could be offered older code, and the checks of the older beta's run could be the newer one's.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start, and it needs a public beta whose record was lost.",
    imports: [
      "../src/contracts/release-rules.ts",
      "../src/contracts/release.ts",
      "../src/implementation/patient.ts",
      "../src/implementation/release-facts.ts",
      "../testing/release-record.ts",
      "effect/http",
      "effect/process",
    ],
  },
  "release-messages-shortened-after-hiding": {
    file: "ci/test/hidden.test.ts",
    rule: "The commands that decide, publish, record and verify a release take the job's sign-ins out of an answer before they shorten it for a retry line or a failure, so no part of one is left.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start, and a real command does not show a sign-in on demand.",
    imports: [
      "../src/implementation/forge.ts",
      "../src/implementation/hidden.ts",
      "../src/implementation/patient.ts",
      "effect/process",
    ],
  },
  "release-messages-hold-no-sign-in": {
    file: "ci/test/hidden.test.ts",
    rule: "What the publisher prints, reports and records about its commands and their answers holds no sign-in, neither as it is nor encoded in an address or a header.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; the publisher passes every command line, answer and report through this one function.",
    imports: [
      "../src/implementation/forge.ts",
      "../src/implementation/hidden.ts",
      "../src/implementation/patient.ts",
      "@effect/platform-node",
      "effect/process",
    ],
  },
  "release-waits-out-rate-limits": {
    file: "ci/test/patient-commands.test.ts",
    rule: "A command of the release that GitHub refuses because of a rate limit, which it answers with 403 or 429, runs again every minute. All commands of one job share one waiting time, whether they run at once or in steps of their own, and none begins to wait late in the job, so the job can still say what stopped it before GitHub ends it. A refusal for any other reason, 403 and 404 included, comes back at once, so nothing waits for an answer that cannot change.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start, and GitHub cannot be asked to refuse.",
    imports: ["../src/implementation/patient.ts", "@effect/platform-node"],
  },
  "release-waits-end-before-the-job": {
    file: "ci/test/patient-commands.test.ts",
    rule: "Once the last minute for waiting has passed, no command of the job begins to wait or joins a wait, whether a rate limit or a lost connection stopped it, so the job can say what stopped it before GitHub ends it.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start, and GitHub cannot be asked to refuse.",
    imports: ["../src/implementation/patient.ts", "@effect/platform-node"],
  },
  "release-limit-read-from-the-failure": {
    file: "ci/test/patient-commands.test.ts",
    rule: "Whether a rate limit refused a command is read from its error alone. A release description that mentions rate limits never makes the job wait.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start, and GitHub cannot be asked to refuse.",
    imports: ["../src/implementation/patient.ts", "@effect/platform-node"],
  },
  "release-repeats-only-while-allowed": {
    file: "ci/test/patient-commands.test.ts",
    rule: "Before the publisher repeats a command of a stable release, it checks again that its run holds the publication lock. A release someone unlocked during a wait does not go on.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start, and GitHub cannot be asked to refuse.",
    imports: ["../src/implementation/patient.ts", "@effect/platform-node"],
  },
  "release-stable-stops-without-its-lock": {
    file: "ci/test/publication-hold.test.ts",
    rule: "Right before every step that makes a stable release public, the publisher checks that its run still holds the publication lock. If someone released the lock in between, it stops there, changes nothing more, and names what already points to the release. The steps of a beta run as before.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start, and releasing the lock between two steps needs a run that waits for it.",
    imports: ["../src/contracts/release-rules.ts", "../src/implementation/publication-hold.ts"],
  },
  "release-publication-held-by-one-run": {
    file: "ci/test/release-rules.test.ts",
    rule: "The publication lock is taken by a run only when no run holds it, kept when the same run (a re-run of its failed jobs) claims it again, and refused to every other run, so a second release can never write public surfaces over a publication that began and has not finished.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; who may publish is a pure function of the lock and the claiming run, and a rehearsal shows only one case of it.",
    imports: ["../src/contracts/release-rules.ts", "../src/contracts/release.ts"],
  },
  "release-due-on-push": {
    file: "ci/test/release-rules.test.ts",
    rule: "Under the cadence the pipeline uses, a push to main that finds a release due, with no release running or held and main's head unreleased, starts it; a due release never waits for GitHub to run the scheduled check, which it may run hours late.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; whether a push starts a release is a pure function of the cadence and the facts the pipeline gives it.",
    imports: ["../src/contracts/release-rules.ts", "../src/contracts/release.ts"],
  },
  "release-candidate-cadence": {
    file: "ci/test/release-rules.test.ts",
    rule: "Nothing starts on an event the cadence does not act on, or while a Release run is queued or running. A publication that holds the lock comes first: its run is resumed while it has had fewer attempts than the limit, and otherwise the check fails and nothing else builds or releases. Otherwise a candidate is built only when main changed since the last release, its interval has passed and main's head has none; a release follows only under a cadence that releases when ready. A failed candidate, or a release that failed before its first public write, does not stop the next check from trying main's head again.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; this decision is a pure function of the inputs the pipeline gives it, and a rehearsal shows only one case of it.",
    imports: ["../src/contracts/release-rules.ts", "../src/contracts/release.ts"],
  },
  "gate-only-a-recorded-promise-can-be-broken": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A checkpoint's before and after may differ without failing unless its recording existed before the change and the change neither modified it nor altered the journey harness; a checkpoint whose recording the change added needs no before at all.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; which pairs it holds to their recording is a pure function of the plan.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "handle-wait-counts-only-the-tests-handles": {
    file: "lab/test/handles.test.ts",
    rule: "The after-each wait ignores a handle exactly when the first frame that opened it, outside Node and the tracker, belongs to the test runner; a handle the test, the product or a dependency opened is counted.",
    whyNoSurface:
      "The wait belongs to the harness, not the product. A product test cannot tell a wait that skipped the runner's own timer from one that waited for it and happened to finish.",
    imports: ["../src/implementation/handles.ts"],
  },
  "desktop-stop-ends-within-its-limit": {
    file: "lab/test/desktop-stop.test.ts",
    rule: "Stopping the desktop app asks its process to quit and ends on that process exiting within the quit limit; a process still running at the limit is killed, and the outcome says it was still running and how the kill ended.",
    whyNoSurface:
      "The stop belongs to the journey driver, not the product. A journey cannot tell a stop that waits with a limit from one without, until the app fails to exit and the run hangs.",
    imports: ["../src/implementation/desktop-stop.ts"],
  },
  "desktop-unclosed-output-fails": {
    file: "lab/test/desktop-stop.test.ts",
    rule: "After the desktop app exits, the stop waits for its output to close within a limit; an output still open at the limit is reported as a problem saying that an uncaught error may have been missed, and an output that closed is reported as nothing.",
    whyNoSurface:
      "Reading the app's output belongs to the journey driver. A journey that passes cannot show that the output it read was cut short.",
    imports: ["../src/implementation/desktop-stop.ts"],
  },
  "desktop-uncaught-errors-are-named": {
    file: "lab/test/desktop-stop.test.ts",
    rule: "Every line the desktop app logs for an uncaught error is found in its output, with its origin, what it was closing and the error text, and no other line is.",
    whyNoSurface:
      "Reading the app's output belongs to the journey driver. A journey that passes cannot show that an uncaught error it missed was there.",
    imports: ["../src/implementation/desktop-stop.ts"],
  },

  "gate-plans-what-a-change-reaches": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A journey is planned exactly when the change reaches the Local product's code, the journey harness, the journey's own files or its feature; a checkpoint is expected to change exactly when its recorded tree was modified, and a newly recorded tree is not an expected change.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-pull-request-base-is-the-base-as-merged": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A pull request's merge commit is compared with its first parent, the base as GitHub merged it, so what the base gained after the branch was cut is never counted as this pull request's change, in its plan or its keys.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
      "../../journeys/src/journeys/index.ts",
    ],
  },
  "gate-journey-harness-is-machinery": {
    file: "ci/test/gate-plan.test.ts",
    rule: "Only the machinery that runs journeys is the journeys harness: the generated list of behavior ids, the feature map and recordings plan no journey of their own and are outside the journeys harness key.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
      "../../journeys/src/journeys/index.ts",
    ],
  },
  "gate-apps-2-tests-run-for-what-they-load": {
    file: "ci/test/gate-plan.test.ts",
    rule: "The gate runs the apps 2 tests exactly when the change touches packages/apps-next, the lockfile or patches, the source its OpenAPI copy is checked against, or code outside it that those tests load. Every repository file that packages/apps-next imports, however indirectly, counts, so a new import from another package cannot leave the tests unrun.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate-paths.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/steps.ts",
      "../testing/apps-next-files.ts",
    ],
  },
  "gate-tests-are-not-product-code": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A test file or anything under a test directory, its breaks included, is not code a product runs: it plans neither every journey nor the hosted tests, while a changed hosted test file plans the hosted tests.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
      "../../journeys/src/journeys/index.ts",
    ],
  },
  "gate-nothing-a-journey-loads-is-unplanned": {
    file: "ci/test/gate-plan.test.ts",
    rule: "The plan never leaves out the journeys a change can break because the changed file sits outside the workspaces: every repository file that the products, the lab or a journey imports by a relative path plans a journey when it changes alone, and every one that the hosted products or the commands that run their tests import plans the hosted tests.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/journeys/index.ts",
      "../src/contracts/gate-paths.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/workspaces.ts",
      "../testing/apps-next-files.ts",
    ],
  },
  "gate-late-verdict-names-its-cause": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A verdict posted past its limit says so in its own text, naming the last job it waited for, when that job ended, and the step of it most over what the same step takes on the other machines of its kind, so the cause is read without opening a job's log.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; the sentence is a pure function of the run's timeline.",
    imports: ["../src/implementation/gate/report.ts"],
  },
  "gate-harness-lockfile-ignores-product-deps": {
    file: "ci/test/gate-plan.test.ts",
    rule: "The journeys harness key, which marks a pool's measured machine costs stale when it changes, tracks only journey-harness packages, their transitive runtime dependencies, their patches, and their trusted-dependency status in bun.lock, ignoring workspace versions and product dependencies or patches; bun.lock and patches still trigger normal full test and journey runs.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; harness lockfile and root manifest digests are pure functions of the lockfile, manifest, and patch blob hashes.",
    imports: ["../src/contracts/gate-paths.ts", "../src/implementation/gate/plan.ts"],
  },
  "proof-verdict-follows-the-plan": {
    file: "ci/test/gate-plan.test.ts",
    rule: "With no evidence, a proof passes only when there is a plan, it plans nothing, at least one check ran and every check passed, and the change does not touch the code that produces proof; a failed check fails it, and anything else is inconclusive.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-flake-recorded-on-disagreement": {
    file: "ci/test/gate-plan.test.ts",
    rule: "The flake watch records a flaky-tests event exactly when a step's outcome, or any test's outcome, differs from the one recorded for the same inputs, and names each test that differs.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "proof-contract-diff-bounded-in-manifest": {
    file: "ci/test/gate-plan.test.ts",
    rule: "However large a change's contract diff, the manifest keeps at most 30 lines of each surface with that surface's true added and removed counts, says when it is cut short, and names contract-diff.json for the rest.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-stale-costs-get-a-margin": {
    file: "ci/test/gate-plan.test.ts",
    rule: "Each measured machine run is stored with the journeys harness key it was measured under. When none of a pool's last five runs was measured under the plan's own harness key, its costs are from another harness and the pool is planned with a 15 percent margin on its fixed cost and on its journeys' time, so it never gets fewer machines than without the margin and each machine still ends by the verdict's clock; once a run under the new key has been recorded, the margin goes.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/machine-costs.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-machines-start-after-the-plan": {
    file: "ci/test/gate-plan.test.ts",
    rule: "The gate keeps each pool's measured costs from the last five runs and plans with the slowest of each (setup, fixed cost, and the pickup between the plan step ending and a machine starting). A machine is planned to start at the moment the plan is made, counted from the push, plus that pickup, and every machine of a pool that is not already at its most machines is planned to end by the verdict's clock; the later the plan is made, the more machines it gets, never fewer.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/machine-costs.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-machines-finish-by-the-verdicts-clock": {
    file: "ci/test/gate-plan.test.ts",
    rule: "Each pool's cost on a journey machine (when it starts after the push, its setup, and the fixed cost of building and starting its product) is measured from a run's timeline as it happened, and the planner uses as few machines per pool as let every machine end by the verdict's clock (the planned verdict less what the gate job takes after it), using each journey's own time; only a pool that already has a machine per journey, or the most machines a pool may have, can be planned to end later. Every planned journey is on exactly one machine.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/machine-costs.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-machine-report-records-the-image-wait": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A journey machine's report carries, as imageWaitMs, the wait for the self-host image that its journeys' setup wrote to the file the gate named, when that file holds whole milliseconds. With no such file the report carries no wait: on a machine that ran no self-host journeys that is all, and on one that did, the report says as imageWaitMissing that the wait was not recorded, never a zero. The wait is read from nowhere else.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-inputs-job-is-said-not-judged": {
    file: "ci/test/gate-plan.test.ts",
    rule: "When the run's machine inputs job, which no job waits for, had failed or been cancelled by the time the verdict is written, the verdict carries one note naming the job and its failing step and saying it does not change the verdict; when it passed, was skipped, had not finished or does not exist, the verdict says nothing about it. The note never changes the verdict.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "egress-allows-only-loopback": {
    file: "lab/test/egress.test.ts",
    rule: "The egress guard lets a test reach loopback and nothing else: no public, private, link-local or unspecified address, and no name but localhost and names under .localhost.",
    whyNoSurface:
      "The guard belongs to the harness, not the product. A product test can only show that the guard caught the addresses that product happened to call, never that it refuses all the others.",
    imports: ["../src/implementation/egress.ts"],
  },
  "egress-admits-only-registered-sockets": {
    file: "lab/test/egress.test.ts",
    rule: "Beyond loopback, the egress guard lets a test's fetch and sockets reach only the exact host and port the harness registered for a container it started (a self-host instance or a stand-in beside it): another port on that host, or that port on another host, is refused.",
    whyNoSurface:
      "The guard belongs to the harness, not the product. A journey reaches only the sockets it registered, so it can never show that the guard refuses the ones it did not.",
    imports: ["../src/implementation/egress.ts"],
  },
  "tool-calls-recorded-waits-until-listed": {
    file: "lab/test/tool-calls-recorded.test.ts",
    rule: "The harness's wait for a journey's tool calls reads the tool call log until it lists exactly the expected statuses for the app, in any order, and returns at that read and not before; when the journey's step limit passes first it fails naming what the log listed against what was expected.",
    whyNoSurface:
      "The wait belongs to the harness, not the product. A journey only ever sees the wait return once its calls are listed, never that it would not return earlier or what it reports when they never are.",
    imports: ["../src/implementation/tool-calls-recorded.ts"],
  },
  "cli-git-uses-executor-credentials-only": {
    file: "lab/test/cli-git.test.ts",
    rule: "A journey's git runs only the clone, add, commit, push, pull, log, status and rev-parse commands with a fixed set of flags, over http or https, in the journey's own working directory, with git's system and global configuration off and Executor's credential helper configured as executor apps git documents (credential.helper reset, then !executor apps credential, with credential.useHttpPath); it asks that helper for the repository's own path, sends the credential it answers, and refuses anything else before running it.",
    whyNoSurface:
      "The git step belongs to the harness, not the product. A journey only ever sees git succeed against Executor, never that git asked the helper for the right path, that nothing else could answer, or that other commands are refused.",
    imports: ["@effect/platform-node", "node:http"],
  },
  "cli-git-prints-whole-commit-ids": {
    file: "lab/test/cli-git.test.ts",
    rule: "A journey's git runs with core.abbrev=40, so every commit id it prints (clone, pull's Updating line, the fetch and push summaries, log --oneline) is a whole 40-character id, which the normaliser masks whatever its characters; a short id made only of digits never reaches a transcript unmasked.",
    whyNoSurface:
      "The git step belongs to the harness, not the product. A journey sees whichever ids its run happens to make, and only about one short id in 26 is all digits, so no journey run can show that such an id is masked.",
    imports: ["@effect/platform-node", "node:http", "node:child_process"],
  },
  "npm-registry-stand-in-serves-only-its-package": {
    file: "lab/test/npm-registry.test.ts",
    rule: "The npm registry stand-in answers GET and HEAD for its one package's document and its one tarball and 404 for every other path and method; the document, full or abbreviated as the client asks, names only that version, a tarball address on the origin it was asked at, and the sha512 integrity and sha1 shasum of exactly the bytes that address serves; and it records every request it answered.",
    whyNoSurface:
      "The stand-in belongs to the harness, not the product. A self-host journey shows only the two requests the product's installer happened to make, never that the stand-in refuses everything else or that its integrity matches its bytes for any package.",
    imports: ["../src/implementation/npm-registry-server.ts"],
  },
  "normaliser-hides-generated-ids": {
    file: "lab/test/normalise.test.ts",
    rule: "Normalising replaces every run of exactly 32 letters and digits, alone or after a lower-case word and an underscore, with <id:N>, whatever mix of upper case, lower case and digits it has, so every id the product's auth generates (grants, users, sessions, organizations, invitations, OAuth clients and codes) is hidden every time; a run of 31 or 33, or one joined to a hyphen or a longer word, is left as it is.",
    whyNoSurface:
      "Every journey compares its recordings through the normaliser, and an id it misses only when the random characters fall a certain way shows as one failed run in hundreds, which no single journey run can show.",
    imports: ["../src/implementation/normalise.ts"],
  },
  "normaliser-hides-shown-relative-times": {
    file: "lab/test/normalise.test.ts",
    rule: "With no controlled clock, normalising replaces a time element whose whole text is a relative time the dashboard's RelativeTime can print in en-US (now, N minutes or hours ago, yesterday, N days ago, last month, N months ago, last year, N years ago) with <time>, in the recorded tree and in the screenshot, and leaves the word now or a phrase like Last year alone anywhere else.",
    whyNoSurface:
      "Journeys compare recorded pages through the normaliser, and a relative time reads now only while the checkpoint comes within a minute of the event, which no single journey run can show to be uncertain.",
    imports: ["../src/implementation/normalise.ts"],
  },
  "normaliser-hides-ids-and-times": {
    file: "lab/test/normalise.test.ts",
    rule: "Normalising replaces every id-shaped token with <id:N>, numbered by first appearance and the same for the same id, and every time with its offset from the test's start, and leaves text with neither unchanged.",
    whyNoSurface:
      "Every surface test asserts through the normaliser, so a surface test cannot tell a normaliser that hides too little from a product that returned nothing to hide.",
    imports: ["../src/implementation/normalise.ts"],
  },
  "published-directory-one-finished-for-concurrent-builders": {
    file: "lab/test/published-directory.test.ts",
    rule: "A directory the lab builds once for several runs, such as the Cloud template, is built aside under a name of its own and moved into place in one step with a mark that it finished; builders that start at once leave exactly one finished directory and the others reuse it, a directory without the mark is never read or replaced but refused by name, and nothing built aside is left behind.",
    whyNoSurface:
      "The template is the lab's own preparation, not the product. A suite cannot start its runs at an exact interleaving, and a race it loses shows as a different failure each time.",
    imports: ["../src/implementation/published-directory.ts"],
  },
  "cloud-start-processes-never-lock-each-other-out": {
    file: "lab/test/cloud-start.test.ts",
    rule: "From before the first of Cloud's processes starts until all of them are up, the lab keeps the databases that they share open, the local runtime's cache and R2, so processes that open them at the same moment all start, in a new storage directory as in one that an earlier Cloud left.",
    whyNoSurface:
      "Several processes sharing one SQLite file is how Cloud runs locally, not the product: on Cloudflare the cache and R2 are the platform's. A journey shows only the rare run where two of them met, as a Cloud that never started.",
    imports: [
      "../src/implementation/shared-databases.ts",
      "../src/implementation/fresh-connections.ts",
      "@alchemy.run/cloudflare-runtime/core",
      "@alchemy.run/cloudflare-runtime/core/bindings",
      "@effect/platform-node",
    ],
  },
  "cloud-start-ends-with-the-error-a-part-reported": {
    file: "lab/test/cloud-start.test.ts",
    rule: "When the local runtime reports that it could not start a part of Cloud, and that part is not up, the lab's start of Cloud ends with the whole reported error in its message. Nothing else ends it before its limit: not the time it takes, not an error a build or the product's own code prints, and not an error of a part that is up.",
    whyNoSurface:
      "How the lab waits for Cloud is not the product. A journey run shows it only when a part fails to start, and then as a wait of ten minutes that names the part without its error.",
    imports: ["../src/implementation/start-errors.ts"],
  },
  "postgres-log-beside-the-product-log": {
    file: "lab/test/postgres-log.test.ts",
    rule: "The lab's Postgres writes its log beside the log of the product it serves, named after it (cloud.log gives cloud-postgres.log), with the time of every connection it receives, so whatever keeps a run's product log, such as a failed gate run's evidence, keeps the database's log too; a line Postgres prints is in that file once the lab has read it, and a line it never prints is named when Postgres's output ends.",
    whyNoSurface:
      "The log is the lab's evidence, not the product. A journey passes or fails the same wherever the log is written; only the next failure's diagnosis shows the log was lost.",
    imports: ["../src/implementation/postgres.ts", "@effect/platform-node", "node:net"],
  },
  "runtime-storage-on-linux-in-memory-or-refused": {
    file: "lab/test/memory-storage.test.ts",
    rule: "On Linux the runtime storage of a lab Cloud or self-host instance goes on a memory filesystem; a root that is not one, or has less free space than one instance's measured storage needs, is refused before the instance starts, naming the path and the filesystem type or free space found. On every other platform the storage stays where it was.",
    whyNoSurface:
      "Where the lab keeps an instance's files is the lab's placement, not the product. A journey shows only the rare run where a sync on a busy disk held the runtime's one thread past a timeout, each time as a different failure.",
    imports: ["../src/implementation/memory-storage.ts", "@effect/platform-node"],
  },
  "runtime-storage-in-memory-holds-and-leaves-nothing": {
    file: "lab/test/memory-storage.test.ts",
    rule: "Storage moved into memory holds what its directory held, behind a link at its path; a memory directory mounted into a container is cleared through the clearing step before it is removed; closing the instance leaves nothing in memory and nothing at the storage path.",
    whyNoSurface:
      "The lab's preparation of an instance is not the product. A storage that lost files would show as a different journey failure each time, and one left behind only as a machine whose memory fills over many runs.",
    imports: ["../src/implementation/memory-storage.ts", "@effect/platform-node"],
  },
  "self-host-build-takes-only-the-pinned-workerd-archive": {
    file: "lab/test/workerd-archive.test.ts",
    rule: "A self-host image build given a workerd archive directory takes workerd from that directory, only when the file it names for the pinned release and architecture has the pinned SHA-256, and fetches nothing; when the file is missing or differs, it stops with an error naming that file. A build given no directory passes no archive arguments.",
    whyNoSurface:
      "Every self-host machine builds the image; a build that quietly fetched workerd on a missing archive would pass every journey until the release host stalls, and a journey cannot tell where its runtime came from.",
    imports: [
      "../../apps/hosted/self-host/scripts/workerd-pin.ts",
      "../src/implementation/self-host.ts",
      "@effect/platform-node",
    ],
  },
  "deploy-ancestry-from-full-history": {
    file: "ci/test/deploy-guard.test.ts",
    rule: "In a checkout with its full history, with or without file contents, the deploy command answers whether one commit contains another from Git's exit status alone: 0 is yes and 1 is no. It asks neither the remote nor GitHub.",
    whyNoSurface:
      "A test may not start a deploy, and production shows a wrong answer only as an older version live or a deploy that stopped; the deploy command runs here on a real Git repository with Cloudflare and GitHub answered in memory.",
    imports: [
      "../src/contracts/deploy.ts",
      "../src/implementation/bundles.ts",
      "../src/implementation/deploy.ts",
      "../src/implementation/github.ts",
      "../src/implementation/proof-git.ts",
      "../src/implementation/rollback.ts",
      "@effect/platform-node",
    ],
  },
  "deploy-ancestry-asks-github-when-git-cannot-tell": {
    file: "ci/test/deploy-guard.test.ts",
    rule: "When a commit is not in the checkout, the checkout is shallow, a commit in between is lost, or Git is missing or fails, the deploy command does not take Git's answer for a no: it asks GitHub to compare the two commits and goes by its answer.",
    whyNoSurface:
      "A test may not start a deploy, and production shows a wrong answer only as an older version live or a deploy that stopped; the deploy command runs here on a real Git repository with Cloudflare and GitHub answered in memory.",
    imports: [
      "../src/contracts/deploy.ts",
      "../src/implementation/bundles.ts",
      "../src/implementation/deploy.ts",
      "../src/implementation/github.ts",
      "../src/implementation/proof-git.ts",
      "../src/implementation/rollback.ts",
      "@effect/platform-node",
    ],
  },
  "deploy-refuses-when-nobody-can-tell": {
    file: "ci/test/deploy-guard.test.ts",
    rule: "When neither Git nor GitHub can tell whether the commit contains the live one, or whether the branch's newer tip contains the commit, the deploy asks GitHub three times, or only once when GitHub wants no more questions for longer than that takes, then changes nothing and is refused with what it could not tell, why, such as a request limit that is used up and until when, and what to do. The same deploy goes on once GitHub answers, and also without GitHub after a rollback to a commit it contains.",
    whyNoSurface:
      "A test may not start a deploy, and production shows a wrong answer only as an older version live or a deploy that stopped; the deploy command runs here on a real Git repository with Cloudflare and GitHub answered in memory.",
    imports: [
      "../src/contracts/deploy.ts",
      "../src/implementation/bundles.ts",
      "../src/implementation/deploy.ts",
      "../src/implementation/github.ts",
      "../src/implementation/proof-git.ts",
      "../src/implementation/rollback.ts",
      "@effect/platform-node",
    ],
  },
  "deploy-never-moves-a-stage-backwards": {
    file: "ci/test/deploy-guard.test.ts",
    rule: "A deploy never replaces the live commit with one that does not contain it, whether older or diverged. When the branch's tip is newer than the deployed commit, that tip is what goes live and is held to this rule, so an old job run again deploys the newest commit or finds it live. When there is no newer tip, or the branch cannot be read, such a deploy is refused and changes nothing. After a rollback to a commit it contains, the deploy of a diverged commit goes on.",
    whyNoSurface:
      "A test may not start a deploy, and production shows a wrong answer only as an older version live or a deploy that stopped; the deploy command runs here on a real Git repository with Cloudflare and GitHub answered in memory.",
    imports: [
      "../src/contracts/deploy.ts",
      "../src/implementation/bundles.ts",
      "../src/implementation/deploy.ts",
      "../src/implementation/github.ts",
      "../src/implementation/proof-git.ts",
      "../src/implementation/rollback.ts",
      "@effect/platform-node",
    ],
  },
  "deploy-gives-way-to-its-branch": {
    file: "ci/test/deploy-guard.test.ts",
    rule: "When the branch's tip is newer and contains the commit, the deploy records that it was superseded. In the deploy workflow it goes on with the tip in the same run, because GitHub may have cancelled the tip's own waiting job in favour of this one, and it fails when it cannot fetch the tip in three tries; started by hand, it ends and leaves the tip to its own deploy.",
    whyNoSurface:
      "A test may not start a deploy, and production shows a wrong answer only as an older version live or a deploy that stopped; the deploy command runs here on a real Git repository with Cloudflare and GitHub answered in memory.",
    imports: [
      "../src/contracts/deploy.ts",
      "../src/implementation/bundles.ts",
      "../src/implementation/deploy.ts",
      "../src/implementation/github.ts",
      "../src/implementation/proof-git.ts",
      "../src/implementation/rollback.ts",
      "@effect/platform-node",
    ],
  },
  "deploy-runs-the-code-it-deploys": {
    file: "ci/test/deploy-guard.test.ts",
    rule: "A deploy that goes on with its branch's newer tip runs that commit's own deploy command: it installs the packages of the tip's lockfile and starts the command from the checked out tip as a new process, with the same stage, branch, options and record file. It ends as that process ends. No program loaded from an older commit builds or deploys a newer one.",
    whyNoSurface:
      "A test may not start a deploy, and production shows a wrong answer only as an older version live or a deploy that stopped; the deploy command runs here on a real Git repository with Cloudflare and GitHub answered in memory.",
    imports: [
      "../src/contracts/deploy.ts",
      "../src/implementation/bundles.ts",
      "../src/implementation/deploy.ts",
      "../src/implementation/github.ts",
      "../src/implementation/proof-git.ts",
      "../src/implementation/rollback.ts",
      "@effect/platform-node",
    ],
  },
  "deploy-only-a-commit-of-its-branch": {
    file: "ci/test/deploy-guard.test.ts",
    rule: "A deploy of a commit the named branch does not hold, asked three times in case it was pushed only just now, is refused and changes nothing. So is a deploy from a branch that does not exist, or that cannot be read unless a push to it started the run. Such a commit would go live unmerged, and every later deploy from the branch would be refused for not containing it.",
    whyNoSurface:
      "A test may not start a deploy, and production shows a wrong answer only as an older version live or a deploy that stopped; the deploy command runs here on a real Git repository with Cloudflare and GitHub answered in memory.",
    imports: [
      "../src/contracts/deploy.ts",
      "../src/implementation/bundles.ts",
      "../src/implementation/deploy.ts",
      "../src/implementation/github.ts",
      "../src/implementation/proof-git.ts",
      "../src/implementation/rollback.ts",
      "@effect/platform-node",
    ],
  },
  "rollback-is-not-held-by-the-deploy-guard": {
    file: "ci/test/deploy-guard.test.ts",
    rule: "A rollback to the previous or a named commit and the automatic rollback after a failed deploy put the older version live, although a deploy may not move a stage backwards, and a later deploy from the branch goes on from the older commit: of the same commit, of a revert, and of the bad commit's old job, which goes on with the revert.",
    whyNoSurface:
      "A test may not start a deploy, and production shows a wrong answer only as an older version live or a deploy that stopped; the deploy command runs here on a real Git repository with Cloudflare and GitHub answered in memory.",
    imports: [
      "../src/contracts/deploy.ts",
      "../src/implementation/bundles.ts",
      "../src/implementation/deploy.ts",
      "../src/implementation/github.ts",
      "../src/implementation/proof-git.ts",
      "../src/implementation/rollback.ts",
      "@effect/platform-node",
    ],
  },
  "deploy-by-hand-deploys-the-live-commit-again": {
    file: "ci/test/deploy-by-hand.test.ts",
    rule: "A Cloud deploy workflow that somebody started by hand deploys the branch's newest commit even if that commit is already live, so that a changed setting of the stage reaches its Workers without a new commit. It builds with the settings of its own run and never takes the build of a push. A run that a push started leaves a commit that is already live as it is.",
    whyNoSurface:
      "A test may not start a deploy, and production would show it only as a setting that never arrives although the deploy is green; the deploy command runs here on a real Git repository with Cloudflare answered in memory.",
    imports: [
      "../src/contracts/deploy.ts",
      "../src/implementation/deploy.ts",
      "../src/implementation/proof-git.ts",
      "@effect/platform-node",
    ],
  },
  "deploy-by-hand-reaches-every-worker": {
    file: "ci/test/deploy-by-hand.test.ts",
    rule: "A Cloud deploy that somebody started by hand names this start for every Worker, and each Worker that reports its release reports the start too. The release it reports stays the commit. A later deploy keeps both for a Worker it leaves alone and drops the start from one it changes.",
    whyNoSurface:
      "A test may not deploy, and production would show it only as a Worker left on an older version; the plan, the settings it hands to Alchemy and the bindings made of them run here.",
    imports: [
      "../src/contracts/deploy.ts",
      "../src/implementation/worker-plan.ts",
      "@executor-js/hosted-cloud/release",
      "@executor-js/hosted-cloud/worker-release",
      "alchemy/AlchemyContext",
    ],
  },
  "deploy-by-hand-waits-for-its-own-start": {
    file: "ci/test/deploy-by-hand.test.ts",
    rule: "A Cloud deploy that somebody started by hand counts as live only once the Workers and Durable Objects report this start, not when the same commit answers from before.",
    whyNoSurface:
      "A test may not deploy, and production would show it only as a deploy called live too early; the probe runs here against answers in memory.",
    imports: ["../src/implementation/probe.ts"],
  },
  "pinned-fetch-retries-only-transient-answers": {
    file: "ci/test/pinned-fetch.test.ts",
    rule: "A pinned download asks again only after a 403, a 429, a 5xx, a timeout or a dropped connection, with no wait between attempts and no more than its bound in all; any other answer stops it at once with an error naming the address, and bytes whose SHA-256 is not the pinned one are refused, naming the pin.",
    whyNoSurface:
      "CI machines fetch Bun and workerd through it only when their cache missed; a journey or test never sees which attempt delivered a toolchain, and a release host's rate limit cannot be called up on demand.",
    imports: [
      "../src/implementation/pinned-fetch.ts",
      "../src/implementation/bun-pin.ts",
      "node:fs",
      "node:zlib",
    ],
  },
  "bun-is-pinned-once": {
    file: "ci/test/pinned-fetch.test.ts",
    rule: "ci/src/contracts/bun.json pins Bun's version and the SHA-256 of a release archive for every platform a CI job runs on (an x64 Linux CPU without AVX2 takes the baseline build); no workflow or action names a Bun version or calls setup-bun, and the self-host Dockerfile's Bun image and the remote base name the pinned version.",
    whyNoSurface:
      "Which Bun a CI job installed is invisible to every test and journey, which pass on any recent Bun; only a release host's outage or a version drift between jobs would show it.",
    imports: [
      "../src/implementation/pinned-fetch.ts",
      "../src/implementation/bun-pin.ts",
      "node:fs",
      "node:zlib",
    ],
  },
  "bun-comes-out-of-its-archive-unchanged": {
    file: "ci/test/pinned-fetch.test.ts",
    rule: "The executable read out of a Bun release archive is exactly the bytes the archive holds for its bun or bun.exe entry, whether stored or deflated and wherever it sits among other entries; an archive with no such entry is refused.",
    whyNoSurface:
      "Every CI job runs the Bun this reads out; a wrong read would fail the version check at install, which says the archive is wrong rather than the reader.",
    imports: [
      "../src/implementation/pinned-fetch.ts",
      "../src/implementation/bun-pin.ts",
      "node:fs",
      "node:zlib",
    ],
  },
  "self-host-stage-is-named-by-its-inputs": {
    file: "lab/test/self-host-inputs.test.ts",
    rule: "A prebuilt stage of the self-host image is tagged by a hash of the whole Dockerfile, which pins its base images, the machine's architecture and every file the COPY lines of that stage and the stages it copies from name (build output directories aside); its tag changes when any of them changes and not otherwise, and it names a registry under .invalid, which no build can reach.",
    whyNoSurface:
      "Journeys run against the image whatever stage it was built from; a stage reused after its sources changed would put an old collector or host binary into every self-host journey with nothing to show it.",
    imports: [
      "../../apps/hosted/self-host/scripts/image-stages.ts",
      "../../apps/hosted/self-host/scripts/image-packages.ts",
      "../src/implementation/self-host.ts",
      "@effect/platform-node",
    ],
  },
  "self-host-build-asks-only-for-images-it-still-reads": {
    file: "lab/test/self-host-inputs.test.ts",
    rule: "A self-host image build handed some prebuilt stages requires on the machine only the base images that the stages it still builds start from or copy from, the final image's base always among them; a digest-pinned one is also named by a tag under that .invalid registry, which survives docker save and load where the digest does not; and it passes each given stage as a named build context and Bun's package cache with EXECUTOR_PACKAGES=cache.",
    whyNoSurface:
      "Which base images a machine needs decides what it pulls; journeys pass the same whether a machine fetched an image it never used or not.",
    imports: [
      "../../apps/hosted/self-host/scripts/image-stages.ts",
      "../../apps/hosted/self-host/scripts/image-packages.ts",
      "../src/implementation/self-host.ts",
      "@effect/platform-node",
    ],
  },
  "self-host-build-is-given-only-what-its-dockerfile-names": {
    file: "lab/test/self-host-inputs.test.ts",
    rule: "A self-host build hands in a prebuilt stage only when the checkout's own Dockerfile has that stage, and Bun's package cache only when it has the stage that installs from it, whatever is on the machine; a base commit's older Dockerfile builds as it stands.",
    whyNoSurface:
      "Only a build from an older commit's checkout uses an older Dockerfile, and no journey runs one, so a build that failed there is reported by no journey as its own failure.",
    imports: [
      "../../apps/hosted/self-host/scripts/image-stages.ts",
      "../../apps/hosted/self-host/scripts/image-packages.ts",
      "../src/implementation/self-host.ts",
      "@effect/platform-node",
    ],
  },
  "self-host-install-is-given-what-bun-lock-resolves": {
    file: "lab/test/self-host-inputs.test.ts",
    rule: "The Bun cache entries linked for the self-host image's install are every cached version of every package bun.lock resolves from the workspaces the Dockerfile's install filters on, followed through workspace dependencies, aliases and nested entries, and no package only other workspaces reach.",
    whyNoSurface:
      "The install runs with no network, so a missing package fails the build where it shows; what this guards is the subset staying complete as the lockfile changes, which no journey reads.",
    imports: [
      "../../apps/hosted/self-host/scripts/image-stages.ts",
      "../../apps/hosted/self-host/scripts/image-packages.ts",
      "../src/implementation/self-host.ts",
      "@effect/platform-node",
    ],
  },
  "api-transcript-hides-secrets-and-run-to-run-values": {
    file: "lab/test/api-transcript.test.ts",
    rule: "An API journey's transcript and recorded exchanges show every credential the journey holds as its label, wherever it appears (path, header, request or response, any field), and show the same text for the same exchange whatever ids, times and listing order a run produced, when the journey declares that order, and whether or not an item the journey declares as left out is there yet: it is shown as one line naming it in either case.",
    whyNoSurface:
      "API journeys compare transcripts through this rendering, so a journey cannot tell a renderer that leaks a key the product echoed, or that shows run-to-run values, from a product that returned none.",
    imports: ["../src/implementation/api-transcript.ts", "../src/implementation/normalise.ts"],
  },
  "journey-failure-follows-network-change": {
    file: "lab/test/journey-failure.test.ts",
    rule: "A failed journey whose browser saw requests aborted for a network change is classified as environment at the place it surfaced, and its detail names the aborted requests and keeps the journey's own failure and where and how it surfaced; with no such request, or when the driver already called it environment, the failure is kept exactly as it surfaced.",
    whyNoSurface:
      "The classification belongs to the journey harness, not the product. A journey cannot make Chromium report a network change on demand, and its result shows only the one classification that run produced.",
    imports: ["../src/implementation/journey-failure.ts"],
  },
  "a-failed-property-reports-its-last-error": {
    file: "lab/test/failure-report.test.ts",
    rule: "When a property fails and the same input then passes in the run that describes the failure, the report names the last error the property had, and says that the input passed when run again.",
    whyNoSurface:
      "The report belongs to the test harness, not the product. The test runs a check that fails a chosen number of times and then passes.",
    imports: ["./failure-report-of.ts"],
  },
  "journey-browser-presents-as-a-person": {
    file: "lab/test/person-browser.test.ts",
    rule: "The user agent the lab's journeys present is the running browser's own with HeadlessChrome replaced by Chrome and nothing else changed, so the product's bot check sees a person's Chrome of the same version. The replacement is proven here; that every context and page a journey opens gets it is held by executor/lab-browser-as-person, which refuses opening one anywhere in the lab or the journeys except through person-browser.ts.",
    whyNoSurface:
      "The user agent is the harness's own choice, not the product's. A journey cannot see which version of a page it was served, and a page served to a crawler differs from a person's only in when it arrives.",
    imports: ["../src/implementation/person-browser.ts"],
  },
  "parked-streamed-html-is-not-settled": {
    file: "packages/dashboard-start/test/streamed-html.test.ts",
    rule: "While React holds streamed content in a hidden part of the document, in any of the wrappers it uses for HTML, SVG, MathML and tables and under any identifier prefix, the page does not match the lab's settled selector. It matches once React has moved that HTML into place, or has dropped it because the page drew that part itself, and then each part is in the document once.",
    whyNoSurface:
      "People never see the hidden HTML, and it lasts only until React's next reveal. A journey meets it only when the page draws before that, so the test runs React's own streamed document and reveal script.",
    imports: ["./streamed-html-page.ts"],
  },
  "early-presses-only-open-what-was-pressed": {
    file: "packages/dashboard-start/test/early-presses.test.ts",
    rule: "A press on a dashboard button before the page's code runs is carried out once, when React has attached the button, and only if the button is a trigger for a menu, a panel, a dialog or a tab that names what it opens. Right before that there must be exactly one such button in the pressed place, enabled, for the same account and organization as when the press began, with the same name and kind, and React must have attached it as such; this is checked again before every event of the late press. A press during which the button changed, or which another press, key or scroll interrupted, is left to the browser as if the script were not there. It is dropped after three seconds, on any other press, key, scroll or change of address, and when the focus has moved elsewhere. A button that acts by itself never fires late.",
    whyNoSurface:
      "How long a page shows its buttons before its code runs depends on the network, and a journey waits until the page is ready before it presses anything. The test drives the page's own script through every combination with a clock of its own.",
    imports: ["./early-presses-document.ts"],
  },
  "early-presses-are-kept-only-for-openers": {
    file: "packages/dashboard-start/test/early-openers.test.ts",
    rule: "A dashboard button whose early press is kept is the trigger of a menu, a panel, a dialog or a tabbed view and nothing more. As the pages' code is written, pressing it changes only what is open on the page: neither the button, what is drawn inside it, a button handed in by the page that uses it, the menu or dialog it belongs to, nor an element around it in the same component runs anything else, submits a form or follows a link. The exceptions are the support dialog and four of the setup tabs, which only record that they were used. What cannot be read from the code, such as properties passed on as a whole, counts as acting.",
    whyNoSurface:
      "A journey can press the buttons there are, but not show that none of them does something else as well, or that the next one marked this way will not. The test reads the pages' code. It does not follow what happens once a menu, panel, dialog or tab is open.",
    imports: ["./early-openers.ts"],
  },
  "overlapping-early-keys-open-only-a-whole-press": {
    file: "packages/dashboard-start/test/early-presses.test.ts",
    rule: "When keys overlap on a dashboard trigger before the page's code runs, only a last press that nothing else interrupted opens it late: Enter with no key after it, or Space pressed and released with no other key and no repeat in between. Each held key counts until a frame after its own release, so letting go of a press that another key cancelled is never taken for an assistive tool's click.",
    whyNoSurface:
      "How long a page shows its buttons before its code runs depends on the network, and a journey waits until the page is ready before it presses anything. The test types random sequences of overlapping keys on the page's own script with a clock of its own.",
    imports: ["./early-presses-document.ts"],
  },
  "browser-step-acts-on-a-settled-page": {
    file: "lab/test/step-gate.test.ts",
    rule: "A browser act or read on one of the product's pages begins waiting for the page to settle before its action and runs the action only after the page has settled, recording the wait when it found the page unsettled; on any other page it does not wait; and the only way round it is actWhileLoading or readWhileLoading, which run the action on a page that is still loading and record the step with its reason.",
    whyNoSurface:
      "When a step may act is the harness's own sequencing, not the product. A journey cannot make a page stay unsettled on demand, and a step that acts early passes almost every time.",
    imports: ["../src/implementation/step-gate.ts"],
  },
  "mcp-transcript-shows-late-fields-unsettled": {
    file: "lab/test/mcp-unsettled.test.ts",
    rule: "When an MCP call marks a field as set some time after it returns, the transcript shows that field as <unsettled> wherever it occurs in the call's result, at any depth, and leaves every other value as it was.",
    whyNoSurface:
      "The transcript is the harness's record, not the product. A journey cannot make the product fill a late field before or after its call returns on demand, so only the run where the order flips shows a fault.",
    imports: ["../src/implementation/agent.ts"],
  },
  "journey-plan-counts-cloud-at-its-whole-suite-peak": {
    file: "lab/test/memory-plan.test.ts",
    rule: "Cloud's entry in the memory plan is its whole group's measured peak over a whole suite, 11,000 MB for its runtimes, dev server and Postgres, with its runtime storage counted on top. Cloud grows through a run for a cause not yet known, and its growth follows work done, not minutes: the run that does the most work on a machine that does not swap sets the figure, since pages swapped out are not resident and a swapping machine reads low; so a whole suite of Local, Cloud and self-host journeys at one or two workers on a machine with 12 to 15 GB available, as a 16 GB machine has, is refused before it starts, naming a machine size that fits.",
    whyNoSurface:
      "The plan is the harness's own preparation, not the product. A Cloud entry that held only for short runs lets a whole suite start on a machine it outgrows, which shows only as a machine that stops part-way, as a different journey's failure each time.",
    imports: ["../src/implementation/memory-plan.ts", "../src/contracts/memory-storage.ts"],
  },
  "cli-git-headers-stay-on-remote": {
    file: "packages/app-management/test/git-redirects.test.ts",
    rule: "The CLI's Git client refuses every redirect, so the sign-in and the --header-env headers only ever reach the app's Git remote.",
    whyNoSurface:
      "Only a host that answers its own Git endpoint with a redirect shows this, and no Executor host does. Calling the Git client against two servers shows that the second receives nothing.",
    imports: ["@executor-js/app-source/git-client"],
  },
  "journey-run-fits-in-memory": {
    file: "lab/test/memory-plan.test.ts",
    rule: "Before any journey starts, a run's memory need is the measured amount for the run, plus one worker's measured amount for the dearest kind of journey selected (Local, self-host or Cloud) for each worker it will use, never more workers than journeys, plus the measured amount for each hosted product the selected journeys start, with headroom; a run whose need is above the memory the machine has available is refused, and the refusal gives the need, what it is made of, where it was measured, what the machine has, and the largest worker count that fits or, when none does, the memory the run asked for needs and what one worker would need.",
    whyNoSurface:
      "The plan is the harness's own preparation, not the product. A journey cannot set how much memory its machine has, and a run that does not fit fails as a different journey each time.",
    imports: ["../src/implementation/memory-plan.ts"],
  },
  "journey-failure-follows-memory-kill": {
    file: "lab/test/journey-failure.test.ts",
    rule: "A journey during which the kernel killed a process in the run's own cgroup or in a container the journey started, or anywhere on the machine where the run has no cgroup to read, for lack of memory has no verdict, whether its steps passed or failed, because the count does not say which process it was: it is classified as environment, at the place a failure surfaced or at the end for one that passed, and never as passed; its detail says so, names where each kill was counted, says when one is only suspected, gives the kernel's kill lines or says the log names none, and keeps a failed journey's own failure and where and how it surfaced. With no kill, a journey's result is exactly what it was without this rule.",
    whyNoSurface:
      "The classification belongs to the journey harness, not the product. A journey cannot make the kernel run out of memory on demand, and a run that does shows a different victim each time.",
    imports: ["../src/implementation/journey-failure.ts"],
  },
  "memory-kills-read-the-runs-own-cgroup": {
    file: "lab/test/memory-kills.test.ts",
    rule: "The memory kills counted during a run are those of its own cgroup and everything below it, whatever the rest of the machine lost. Only where that cgroup has no memory.events, as on cgroup v1, in the root cgroup or without /sys/fs/cgroup, is it the whole machine's count, and then the result says so. A count that cannot be read, at the start on Linux or later, fails instead of reading as none.",
    whyNoSurface:
      "The count belongs to the journey harness, not the product, and a journey cannot choose the cgroup it runs in.",
    imports: ["@effect/platform-node", "../src/implementation/memory-kills.ts"],
  },
  "memory-kills-of-a-container-outlive-its-flag": {
    file: "lab/test/memory-kills.test.ts",
    rule: "A container the run started counts as lost to memory when Docker flags it. One that ended by a SIGKILL Docker did not record is suspected, and the result says so.",
    whyNoSurface:
      "Docker's flag for a container is read by the journey harness. Whether Docker misses a kill is a race no journey can ask for.",
    imports: ["@effect/platform-node", "../src/implementation/memory-kills.ts"],
  },
  "memory-kills-only-the-runs-stop-explains-a-sigkill": {
    file: "lab/test/memory-kills.test.ts",
    rule: "A SIGKILL that ended a container is the run's own only when the run's stop reached its time limit and Docker recorded the SIGKILL. Any other, also one somebody else asked Docker for while the run was stopping the container, leaves it suspected.",
    whyNoSurface:
      "The journey harness stops its containers itself. No journey can have somebody else kill one in the middle of that.",
    imports: ["../src/implementation/memory-kills.ts"],
  },
  "memory-kills-in-the-run-count": {
    file: "lab/test/hosted/memory-kills.test.ts",
    rule: "A process the kernel kills for lack of memory in the run's own container, such as a browser the run started, is counted, and the result names the run's own cgroup.",
    whyNoSurface:
      "The count belongs to the journey harness, not the product. A journey cannot make the kernel run out of memory, so the test gives small containers a limit and lets them pass it.",
    imports: [
      "../../src/implementation/memory-kills.ts",
      "../../src/implementation/memory-kill-containers.ts",
    ],
  },
  "memory-kills-in-started-containers-count": {
    file: "lab/test/hosted/memory-kills.test.ts",
    rule: "When the kernel kills the main process of a container the run started, or only a child process in it, for lack of memory, the result counts it and names that container, also once the container is removed.",
    whyNoSurface:
      "The count belongs to the journey harness, not the product. A journey cannot make the kernel run out of memory, so the test gives small containers a limit and lets them pass it.",
    imports: [
      "../../src/implementation/memory-kills.ts",
      "../../src/implementation/memory-kill-containers.ts",
    ],
  },
  "memory-kills-elsewhere-do-not-count": {
    file: "lab/test/hosted/memory-kills.test.ts",
    rule: "A process the kernel kills for lack of memory outside the run's own container is not counted for the run, although the whole machine's count shows it.",
    whyNoSurface:
      "The count belongs to the journey harness, not the product. A journey cannot make the kernel run out of memory, so the test gives small containers a limit and lets them pass it.",
    imports: [
      "../../src/implementation/memory-kills.ts",
      "../../src/implementation/memory-kill-containers.ts",
    ],
  },
  "journey-run-owns-sign-in-store": {
    file: "lab/test/sign-in-store.test.ts",
    rule: "On Linux a journey run starts its suite under a new session keyring of its own, made with the keyctl call for the machine's architecture before the suite's own command starts, so the CLI's sign-ins never live in a keyring that a login session's end can revoke; a machine without the means to make one refuses the run and names what it lacks; on other systems the run uses the system's own store unchanged.",
    whyNoSurface:
      "The store is the harness's preparation, not the product. A journey cannot end the login session that started its run, and on a machine whose session never ends the CLI saves its sign-ins either way.",
    imports: ["../src/implementation/sign-in-store.ts"],
  },
  "journeys-check-refuses-each-rule": {
    file: "journeys/test/journeys-check.test.ts",
    rule: "features:check accepts journeys and blocked behaviors that keep its rules, in any order, and refuses, naming the rule and the journey: a journey id not <feature-slug>.<name> or used twice; a feature the map does not have; a proved behavior of another feature, not on the journey's surface, or listed twice; a checkpoint id not kebab case or used twice, or naming a behavior the journey does not prove; a proved behavior no checkpoint of a browser journey shows; a browser checkpoint of a behavior the map does not have on that browser; each declaration that does not fit the journey's surface and instance (a signed-in choice, a hosted browser journey on the other instance, the npm registry stand-in, an agent, native approvals, a person beside the journey, an OAuth client, execute limits, a catalog stand-in, left-out items, an API journey's instance or dashboard, a token rule without a provider, a browser named by a journey that is not CLI or API or not matching a CLI journey's instance, a browser journey with no instance or local-web on a hosted one, checkpoints on a journey that keeps a transcript); and a blocked behavior not in the feature map or proved by a journey, naming the journeys that prove it.",
    whyNoSurface:
      "These rules decide what a journey's proof claims; a rule that stopped refusing would let a journey claim a behavior it never shows, or a blocked behavior hide one that is proved, and no journey runs the check.",
    imports: [
      "../src/implementation/journey-check.ts",
      "../src/contracts/journey.ts",
      "../src/features/index.ts",
      "../src/journeys/index.ts",
    ],
  },
  "recorded-order-check-refuses-undeclared-order": {
    file: "journeys/test/recorded-order-check.test.ts",
    rule: "features:check refuses a checkpoint whose recording shows two or more sibling items of a listing the product orders at random (the Apps page's app links), naming the journey, the checkpoint and the unordered declaration to add, at any depth of the tree; it accepts the same recording once that checkpoint declares the items unordered, and still refuses another checkpoint of the journey that does not; and it accepts one such item, items at different depths or under different parents, and a checkpoint with no recording.",
    whyNoSurface:
      "A recording that lists randomly ordered items in the order of one run fails another run; the rule judges the recordings, and no journey can show the check would have refused one.",
    imports: [
      "../src/implementation/listings.ts",
      "../src/contracts/journey.ts",
      "../src/journeys/index.ts",
      "@effect/platform-node",
    ],
  },
  "breaks-check-refuses-each-rule": {
    file: "journeys/test/breaks-check.test.ts",
    rule: "features:check accepts a browser journey and a CLI journey whose breaks are each a patch to product code that applies to the checkout and a description { fails, why } naming one of the journey's checkpoints, or its transcript for a journey that keeps one; and refuses, naming the rule and the journey or file: a break file that belongs to no journey; a journey with no patch or no description, asking only for the file that is missing; a description that is not { fails, why }; one naming where the journey cannot fail, listing where it can; a patch that changes no file; one that changes a test, a journey or the lab rather than product code; and one that no longer applies.",
    whyNoSurface:
      "A journey's break is the proof that the journey can fail; a rule that stopped refusing would let a journey with no break, or one whose break no longer applies, count as proved, and no journey runs the check.",
    imports: [
      "../src/implementation/breaks.ts",
      "../src/contracts/journey.ts",
      "../src/journeys/index.ts",
      "@effect/platform-node",
    ],
  },
  "generated-check-refuses-stale-outputs": {
    file: "journeys/test/generated-check.test.ts",
    rule: "features:check accepts the generated feature listing, coverage listing and behavior ids when each file in the checkout is byte for byte what bun run features writes, and refuses, naming only that file and the command that fixes it, one that differs by any byte (an edit, a lost trailing newline) as stale and one that is absent as missing.",
    whyNoSurface:
      "The generated listings are what reviewers and the gate read for coverage; a stale one would show behaviors as proved or blocked that are not, and no journey reads them.",
    imports: ["../src/implementation/generated.ts", "@effect/platform-node"],
  },
  "feature-map-check-refuses-each-rule": {
    file: "journeys/test/feature-map-check.test.ts",
    rule: "features:check accepts a feature map whose every area has a feature and every feature keeps the map's rules, and refuses, naming the rule and the feature: an area with no features; a feature id used in two areas, not area.kebab-name, or of another area; a title, summary or unsure note that is empty, has surrounding whitespace, spans lines or names an implementation detail, a summary, unsure note, observed or proof text that is not a sentence, and a title or reach step that ends with a period; a reach that repeats an entrypoint or has one its surface cannot have; a web route, HTTP endpoint, CLI command, MCP tool or IPC channel not in its form; a behavior id that is not kebab-case or repeats; and a behavior naming a surface the feature has no reach on.",
    whyNoSurface:
      "The feature map is what journeys prove against; a map rule that stopped refusing would let a feature or behavior into the map that no journey or reader could act on, and no journey runs the check.",
    imports: ["../src/implementation/check.ts", "../src/contracts/feature.ts"],
  },
  "journey-recordings-leave-out-the-default-app": {
    file: "journeys/test/default-app.test.ts",
    rule: "features:check refuses every recording of a Cloud journey, or of a self-host journey that uses the npm registry stand-in, that shows the default app or its account (its card on the Apps page, its account, the Apps page's count, the organisation's count of apps and accounts, or its entry in a listing), with no exceptions, naming what it shows and saying to leave it out with leavesOut or checkpoint a page that does not list it; it accepts such a recording that shows none of these, and does not judge a self-host journey without the stand-in, where nothing installs the default app.",
    whyNoSurface:
      "The rule judges the recordings themselves. The default app arrives at no moment the product exposes, so a recording that shows it passes in one run and fails in another; no journey can show that features:check would have refused it.",
    imports: [
      "../src/implementation/default-app.ts",
      "../src/contracts/journey.ts",
      "../src/journeys/switch-organization.ts",
      "@effect/platform-node",
    ],
  },
  "normaliser-hides-shown-times-and-commits": {
    file: "lab/test/normalise.test.ts",
    rule: "With no controlled clock, normalising replaces every time as a page shows it with <time>, every short commit with <id:N>, the same for the same commit, and every measured duration, in data or shown as milliseconds or tenths of a second, with <duration>, every IPv4 address a session row shows before · Last active with <address:N>, the same for the same address and numbered by first appearance (an address anywhere else, a bare 127.0.0.1 or a four-part version among them, is left as it is), the random characters of a shown API key start (exp_Ab…) with <key-start>, and of a whole shown API key with <key>; a commit of only digits or only letters is replaced where a page shows it as code and left alone in running text. With a controlled clock all of these are left as they are.",
    whyNoSurface:
      "Journeys compare recorded pages and transcripts through the normaliser, so a journey cannot tell a normaliser that leaves a time or a commit in from a product that showed none.",
    imports: ["../src/implementation/normalise.ts"],
  },
  "normaliser-hides-bare-clock-times": {
    file: "lab/test/normalise.test.ts",
    rule: "With no controlled clock, normalising replaces a clock time a page shows without a date (4:05 PM, 12:51:36 AM) with <time>, and leaves times of day without AM or PM and every text under a controlled clock as they are.",
    whyNoSurface:
      "Journeys compare recorded pages through the normaliser, so a journey cannot tell a normaliser that leaves a bare clock time in from a page that showed none.",
    imports: ["../src/implementation/normalise.ts"],
  },
  "catalog-stand-in-speaks-the-product-feed": {
    file: "lab/test/catalog-feed.test.ts",
    rule: "The stand-in catalog feed serves exactly the apps a journey published, as a version 1 feed the product's own CatalogFeed contract decodes, serves each app's source where the feed points with the same package, answers 404 for an app it does not have and 405 to anything but a read, and records every request.",
    whyNoSurface:
      "The feed stands in for the public catalog; a catalog journey only shows the apps that one journey published, never that the feed refuses writes or keeps to the product's contract for any set of apps.",
    imports: ["../src/implementation/catalog-feed.ts", "@executor-js/catalog/contracts"],
  },
  "harness-requests-never-ride-a-reused-connection": {
    file: "lab/test/fresh-connections.test.ts",
    rule: "Every request the harness's own fetch and HTTP client send goes out on a connection of its own, so a server closing a connection the client would otherwise have reused can never fail it.",
    whyNoSurface:
      "The clients belong to the harness, not the product. A journey meets a closing connection only when a server's idle timeout and the harness's next request happen to coincide, which no journey can arrange.",
    imports: ["../src/implementation/one-request-server.ts"],
  },
  "http-recorder-events-pass-as-they-arrive": {
    file: "lab/test/http-recorder.test.ts",
    rule: "The recorder the harness puts in front of self-host passes each event of a text/event-stream answer to the client as it arrives, never holding it until the stream ends, so a client can answer an event the server is waiting on; when the client leaves mid-stream, the recorder closes its request to the server, and the exchange is recorded once either way.",
    whyNoSurface:
      "The recorder belongs to the harness. A journey that answers a prompt mid-call shows only the first event passing, not every event or what the server sees when a client leaves.",
    imports: [
      "../src/implementation/event-stream-server.ts",
      "../src/implementation/http-recorder.ts",
    ],
  },
  "instance-forwarder-admitted-while-it-accepts": {
    file: "lab/test/instance-forwarder.test.ts",
    rule: "The harness's forwarder to an instance outside loopback holds the guard's allowance for the instance's address from the moment it is pointed there until it has stopped accepting: any request that reaches it, however late in the journey's teardown, is forwarded with no egress denial, and once it is closed a request is refused on loopback and never reaches the instance.",
    whyNoSurface:
      "The forwarder and the guard belong to the harness. A journey meets a request after its own scope has ended only when the page's keepalive flush lands in the instant between the journey's teardown and the instance's, which no journey can arrange.",
    imports: [
      "../src/implementation/forwarder.ts",
      "../src/implementation/one-request-server.ts",
      "../src/implementation/session.ts",
    ],
  },
  "page-stylesheets-never-ride-a-reused-connection": {
    file: "lab/test/page-stylesheets.test.ts",
    rule: "Every loopback stylesheet the harness fetches for the page, to serve it with font-display block, goes out on a connection of its own and reaches the page rewritten, so a server closing a connection the harness's client would otherwise have reused can never fail it.",
    whyNoSurface:
      "The fetch belongs to the journey harness, not the product. A journey meets a closing connection only when the server's idle timeout and the harness's next stylesheet happen to coincide, which no journey can arrange.",
    imports: [
      "playwright",
      "../src/implementation/browser.ts",
      "../src/implementation/one-request-server.ts",
    ],
  },
  "page-request-failure-fails-the-step-at-once": {
    file: "lab/test/page-stylesheets.test.ts",
    rule: "When the harness cannot pass on a request of the page, the browser step running fails at once, naming the request and the error, and the request is aborted rather than left waiting.",
    whyNoSurface:
      "The handler belongs to the journey harness, not the product. A journey whose product answers every request never takes this path, and one that does would otherwise show only a page that never finished loading.",
    imports: [
      "playwright",
      "../src/implementation/browser.ts",
      "../src/implementation/one-request-server.ts",
    ],
  },
  "oauth-stand-in-refuses-what-a-provider-refuses": {
    file: "lab/test/oauth-provider.test.ts",
    rule: "With the client lab registers for a journey, the OAuth provider stand-in shows its sign-in only for that client's registered redirect URI, issues a code only to the person's approval, exchanges it only with the client's secret and only once, and lab's record of the stand-in keeps every request it answered, refusals included.",
    whyNoSurface:
      "The provider stands in for a third party; a sign-in journey shows the one path the product took, never that the stand-in would have refused a wrong redirect, a wrong secret or a replayed code.",
    imports: ["../src/implementation/stand-ins.ts"],
  },
  "run-copies-outlive-only-their-run": {
    file: "lab/test/run-copies.test.ts",
    rule: "The test tooling keeps its copies of the code in a folder of its own in the temporary folder, which only its user can open. Each copy records its place and the run that made it: its process id with the time that process started, the machine with its last start, the container and the user. Clearing looks only into that folder, never in a checkout, and removes a copy only if its record names exactly that copy, its run is over on this machine, no process works in it, and no container has it or a folder above it mounted. So neither a process id used again nor another machine's run can cost a live run its copy. Copies without a readable record, checkouts, links and copies with a file named KEEP always stay, also when another clearing runs or an earlier one stopped halfway.",
    whyNoSurface:
      "The copies belong to the test tooling, not the product. The test makes real runs, kills some and leaves others going beside records of other machines.",
    imports: ["./run-copies-made.ts"],
  },
  "a-stopped-run-gives-up-its-copy": {
    file: "lab/test/run-copies.test.ts",
    rule: "A run that makes a copy of the code and is asked to stop by an interrupt, a termination or a hang-up records before it ends that it gave the copy up, so the next clearing removes it.",
    whyNoSurface:
      "The copies belong to the test tooling, not the product. The test sends each signal to a real run.",
    imports: ["./run-copies-made.ts"],
  },
  "a-half-removed-run-copy-keeps-its-record": {
    file: "lab/test/run-copies.test.ts",
    rule: "A run that removes its own copy of the code or its own test data takes the record of who made it last. So if the run is killed halfway, the next clearing still knows whose copy it is and removes the rest.",
    whyNoSurface:
      "The copies belong to the test tooling, not the product. The test kills a real run while it removes its copy.",
    imports: ["./run-copies-made.ts"],
  },
  "hosted-run-image-is-its-own": {
    file: "lab/test/run-image.test.ts",
    rule: "Each run of the hosted tests names its self-host image with its start and a random part, so no other run's build can take the name away, whatever it builds and whenever it starts.",
    whyNoSurface:
      "The image belongs to the test tooling, not the product. Only two runs beside each other on one Docker would show a shared name.",
    imports: ["../src/contracts/run-image.ts"],
  },
  "hosted-run-images-outlive-only-killed-runs": {
    file: "lab/test/run-image.test.ts",
    rule: "A run of the hosted tests removes an image of an earlier run only if the whole name is one that a run makes, the image's label repeats exactly that name, the run started more than a day ago and no container uses it, running or stopped. Images of other tests, other people and runs that may still be going stay.",
    whyNoSurface:
      "The image belongs to the test tooling, not the product. The test gives the rule made-up images.",
    imports: ["../src/contracts/run-image.ts"],
  },
  "journeys-run-image-is-its-own": {
    file: "lab/test/run-image.test.ts",
    rule: "Each run of the journeys names its self-host image with its start and a random part, not with its checkout, so another run in the same checkout can't take the name away when it builds.",
    whyNoSurface:
      "The image belongs to the test tooling, not the product. Only two runs beside each other in one checkout would show a shared name.",
    imports: ["../src/contracts/run-image.ts"],
  },
  "journeys-run-images-outlive-only-killed-runs": {
    file: "lab/test/run-image.test.ts",
    rule: "A run of the journeys removes an image of an earlier run only by the rule of the hosted tests, and only if its name is one that a journeys run makes. Images that journeys once named after their checkout carry no run's mark and stay, as do those of the hosted tests.",
    whyNoSurface:
      "The image belongs to the test tooling, not the product. The test gives the rule made-up images.",
    imports: ["../src/contracts/run-image.ts"],
  },
  "patched-copy-installs-with-no-network": {
    file: "lab/test/patched-copy.test.ts",
    rule: "A patched copy installs its dependencies without running their install scripts, which would reach the network (dugite downloads git from GitHub), and carries over from the checkout what those scripts downloaded there, and then runs the install scripts that download nothing (embedded Postgres's, which links its libraries) so that the copy's Postgres starts, so a break can be proven where nothing reaches beyond loopback.",
    whyNoSurface:
      "The patched copy belongs to the break tooling, not the product; a break run shows only that one copy installed on a machine that had what it needed.",
    imports: ["../src/implementation/patched-copy.ts", "@effect/platform-node"],
  },
  "patched-copy-starts-workerd-itself": {
    file: "lab/test/patched-copy.test.ts",
    rule: "In a patched copy, the workerd command is the installed program, not the package's script. A copy without that program fails to install.",
    whyNoSurface:
      "The patched copy belongs to the break tooling, not the product. The test installs stand-ins for the two workerd packages the way a copy does.",
    imports: ["../src/implementation/patched-copy.ts", "@effect/platform-node"],
  },
  "clock-fires-at-deadline": {
    file: "lab/test/controlled-clock.test.ts",
    rule: "A request that waits two seconds on the controlled clock answers exactly when the test's advances add up to two seconds, never a millisecond before, however the advance is split and however soon after the request it starts.",
    whyNoSurface:
      "The clock is the harness's, and product deadlines read it rather than wait on it. No product endpoint waits on a fixed budget that a test could split at will.",
    imports: ["../src/implementation/clock-probe-server.ts"],
  },
  "clock-lets-answered-work-finish": {
    file: "lab/test/controlled-clock.test.ts",
    rule: "When a test closes its host, work that an already answered request left running gets a limited real time to finish, and once it has finished the test is not told of a wait on the controlled clock.",
    whyNoSurface:
      "The clock is the harness's. Whether a forgotten wait turns a test red is decided when the host closes, after every surface has answered.",
    imports: ["../src/implementation/clock-probe-server.ts"],
  },
  "clock-reports-waits-nobody-ends": {
    file: "lab/test/controlled-clock.test.ts",
    rule: "When a test closes its host, a request that still waits on the controlled clock is reported at once, and work left by an answered request is reported when it still waits after its limited time to finish.",
    whyNoSurface:
      "The clock is the harness's. Whether a forgotten wait turns a test red is decided when the host closes, after every surface has answered.",
    imports: ["../src/implementation/clock-probe-server.ts"],
  },
  "proof-comment-bounded-for-any-plan": {
    file: "ci/test/proof-trust.test.ts",
    rule: "The proof comment on a pull request has a fixed maximum size, below the forge's limit, whatever the size of the plan and however long its captions, details and paths: every list in it is capped and names how many more the viewer holds, and every line is clipped.",
    whyNoSurface:
      "The proof pipeline is not the product and has no surface a test can start; the comment is a pure function of the manifest it is given.",
    imports: [
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
      "../src/implementation/proof-comment.ts",
      "../src/contracts/gate.ts",
      "../src/implementation/gate/report.ts",
    ],
  },
  "proof-outputs-within-limits": {
    file: "ci/test/output-limits.test.ts",
    rule: "Every output the gate writes stays inside its limit for the worst report the declared suite can produce, with every journey failed at its longest and every file changed: the comment, the job summary and the plan's outputs by a fixed budget, and the proof manifest by a fixed part plus a bounded size for each evidence item and feature, the full gate report and plan travelling as bundle files.",
    whyNoSurface:
      "The proof pipeline is not the product and has no surface a test can start; every output is a pure function of the report and plan it is given.",
    imports: [
      "../../journeys/src/journeys/index.ts",
      "../src/contracts/output-limits.ts",
      "../src/implementation/proof-comment.ts",
      "../src/implementation/gate/report.ts",
      "../src/implementation/output-sizes.ts",
    ],
  },
  "proof-bundle-fits-its-budget": {
    file: "ci/test/evidence-budget.test.ts",
    rule: "A run's evidence never passes the bundle's budget while what may not be left out fits it: whole files are left out, first the traces and then the videos of journeys that passed with nothing changed, then the largest traces and videos of the rest, then the screenshots of journeys that passed unchanged; a failed or changed journey's screenshots and every transcript are never left out, a file larger than the store takes is always left out, a file that is absent or empty is never called left out, and each left-out file names why and the artifact that keeps it.",
    whyNoSurface:
      "The proof pipeline is not the product and has no surface a test can start; which files go into a bundle is a pure function of their kinds, sizes and the journeys' outcomes.",
    imports: ["../src/implementation/gate/evidence-budget.ts"],
  },
  "proof-passed-round-sends-what-it-reads": {
    file: "ci/test/passed-evidence.test.ts",
    rule: "A journey machine whose every journey passed sends a smaller copy of its evidence, and the proof built from that copy equals the proof built from all of it, except that the trace of a journey whose recordings the change did not move reads as left out on purpose, with the command that records one, when the plan is larger than the limit under which every trace is kept.",
    whyNoSurface:
      "The proof pipeline is not the product and has no surface a test can start; what a machine sends and what the proof makes of it are functions of the plan, the outcomes and the files.",
    imports: [
      "node:fs",
      "node:os",
      "node:path",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-evidence.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/passed-evidence.ts",
      "../src/implementation/gate/journey-evidence.ts",
      "../../journeys/src/journeys/index.ts",
    ],
  },
  "proof-lost-trace-stays-missing": {
    file: "ci/test/passed-evidence.test.ts",
    rule: "A trace the journeys did not record, or that was lost on the way to the proof, is never called left out: only a trace its machine held and left out by the rule is, and any other absent trace of a passed journey is missing evidence.",
    whyNoSurface:
      "The proof pipeline is not the product and has no surface a test can start; what the proof makes of an absent trace is a function of the plan and the files.",
    imports: [
      "node:fs",
      "node:os",
      "node:path",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-evidence.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/passed-evidence.ts",
      "../src/implementation/gate/journey-evidence.ts",
      "../../journeys/src/journeys/index.ts",
    ],
  },
  "gate-failed-round-keeps-all-evidence": {
    file: "ci/test/passed-evidence.test.ts",
    rule: "Only a journey machine whose verdict is a pass and whose every journey passed names a smaller copy to upload.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; the decision is a function of the machine's report.",
    imports: ["../src/implementation/gate/passed-evidence.ts"],
  },
  "proof-one-verdict-everywhere": {
    file: "ci/test/proof-trust.test.ts",
    rule: "One job decides: when the gate has decided a run, the proof manifest, the proof status's state and first word, and the comment's first line carry the gate's verdict word for word, a manifest that says the gate decided but states another verdict is refused, a manifest built before the gate's verdict was carried is judged by its evidence as before, and a change to proof code adds that it needs the full-send review without changing the verdict.",
    whyNoSurface:
      "The proof pipeline is not the product and has no surface a test can start; the verdict each output carries is a pure function of the gate's decision.",
    imports: [
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
      "../src/implementation/proof-comment.ts",
      "../src/contracts/gate.ts",
      "../src/implementation/gate/report.ts",
    ],
  },
  "proof-store-decides-by-decoding": {
    file: "ci/test/proof-trust.test.ts",
    rule: "A run always offers its manifest and the store decides by decoding it; only when the store refuses does the run read the store's contract, and it says the store is behind only when that contract is one this run's history replaced, and newer or from another branch otherwise, keeping the store's own words.",
    whyNoSurface:
      "The proof pipeline is not the product and has no surface a test can start; how a refusal is read is a pure function of the refusal, the store's contract and this run's record.",
    imports: ["../src/contracts/proof-manifest.ts", "../src/implementation/proof-publish.ts"],
  },
  "proof-verdict-follows-evidence": {
    file: "ci/test/proof-trust.test.ts",
    rule: "A proof says pass only when something was planned and every item passed with every file present and non-empty; it says fail when any item failed; otherwise it is inconclusive, and a manifest that states another verdict is rejected.",
    whyNoSurface:
      "The proof pipeline is not the product and has no surface a test can start; the verdict is a pure function of the evidence it is given.",
    imports: ["../src/contracts/proof-manifest.ts"],
  },
  "proof-upload-only-from-its-run": {
    file: "ci/test/proof-trust.test.ts",
    rule: "The proof store accepts a bundle only from a GitHub-hosted run of the proof workflow in this repository, for the pull request, run, attempt and commit the manifest names; a change to any one of those claims refuses it, and only the creating run may add files.",
    whyNoSurface:
      "The proof store runs on Cloudflare behind GitHub's OIDC issuer; lab has no start for it, and a test cannot mint a GitHub token.",
    imports: [
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
      "../src/implementation/proof-upload-authorization.ts",
    ],
  },
  "proof-token-only-for-proof-audience": {
    file: "ci/test/proof-trust.test.ts",
    rule: "The proof store accepts a token only when it is signed by a key in the issuer's key set and minted for the proof audience.",
    whyNoSurface:
      "Only GitHub's issuer mints these tokens; the store's endpoint cannot be reached with one a test made.",
    imports: [
      "../src/contracts/proof-store.ts",
      "../src/implementation/proof-upload-authorization.ts",
    ],
  },
  "cloud-test-stage-preview-keeps-its-owner": {
    file: "apps/hosted/cloud/test/test-stage-deploy-decision.test.ts",
    rule: "Redeploying a registered slug under an owner other than the one it is registered to is refused, with a message naming both owners on one line each, exactly when the registered stage is retained and evictable, a PR preview eviction may remove; otherwise a registered slug's deploy goes ahead and evicts nothing.",
    whyNoSurface:
      "The deploy that decides runs only against the real stage registry and account; no test can deploy stages, and what it refuses, evicts and says is a pure function of the registry and the deploy it is given.",
    imports: ["../src/contracts/test-stage-lifetime.ts"],
  },
  "cloud-test-stage-no-evict-refuses-any-eviction": {
    file: "apps/hosted/cloud/test/test-stage-deploy-decision.test.ts",
    rule: "With --no-evict, a new slug's deploy that needs any eviction to stay within the limit is refused, naming how many and which stages it would evict and whether it would still go past the limit; one that needs none is not refused.",
    whyNoSurface:
      "The deploy that decides runs only against the real stage registry and account; no test can deploy stages, and what it refuses, evicts and says is a pure function of the registry and the deploy it is given.",
    imports: ["../src/contracts/test-stage-lifetime.ts"],
  },
  "cloud-test-stage-says-when-too-few-are-evictable": {
    file: "apps/hosted/cloud/test/test-stage-deploy-decision.test.ts",
    rule: "A new slug's deploy or plan announces, in order, each stage it evicts, as deploy (Evicting) or as plan (Deploying will evict), and when fewer stages are evictable than it needs, warns how many it needs and how many are evictable, and that a deploy is projected to go past the limit.",
    whyNoSurface:
      "The deploy that decides runs only against the real stage registry and account; no test can deploy stages, and what it refuses, evicts and says is a pure function of the registry and the deploy it is given.",
    imports: ["../src/contracts/test-stage-lifetime.ts"],
  },
  "cloud-test-stage-eviction-rechecks-after-the-lock": {
    file: "apps/hosted/cloud/test/test-stage-deploy-decision.test.ts",
    rule: "A stage eviction chose is torn down only if, read again after its lock, its creation time, owner, database and retention are those eviction chose it with and it is still evictable; a stage no longer in the registry is not refused by this check.",
    whyNoSurface:
      "The deploy that decides runs only against the real stage registry and account; no test can deploy stages, and what it refuses, evicts and says is a pure function of the registry and the deploy it is given.",
    imports: ["../src/contracts/test-stage-lifetime.ts"],
  },
  "cloud-test-stage-eviction-takes-only-evictable-stages": {
    file: "apps/hosted/cloud/test/test-stage-eviction.test.ts",
    rule: "A test stage is evictable when it is temporary, or when it is a retained Neon stage named pr-<n> (n a positive number written without a leading zero) whose owner is exactly this repository's PR preview owner for n. A deploy of a slug counts every other registered stage, needs as many evictions as keep the others within the limit less one, and evicts the oldest evictable others first, never more than it needs, never the slug being deployed, and never a stage that is not evictable, however closely its name or owner resembles a preview's.",
    whyNoSurface:
      "Eviction runs only inside the test-stage deploy, against the real stage registry and account; no test can deploy stages, and the choice of which to tear down is a pure function of the registry it reads.",
    imports: ["../src/contracts/test-stage-lifetime.ts"],
  },
  "cloud-sign-in-endpoints-on-the-issuer-origin": {
    file: "apps/hosted/cloud/test/issuer-endpoints.test.ts",
    rule: "Cloud's authorization-server metadata lists each sign-in endpoint the issuer host answers (authorize, token, register, introspect, revoke, device authorization) on the issuer's origin, with its path and query unchanged, when Better Auth wrote it on the browser origin; every other member, and every endpoint on another origin or path, is published exactly as Better Auth wrote it.",
    whyNoSurface:
      "Only a deployment with role hosts has an issuer on another origin than the browser origin, and lab starts Cloud on one loopback origin without them, so its metadata names the browser origin for both and no test reaches the split.",
    imports: ["../src/contracts/issuer-endpoints.ts"],
  },
  "cloud-background-jobs-run-once": {
    file: "apps/hosted/cloud/test/job-crons.test.ts",
    rule: "Api's crons schedule every Cloud background job, each on exactly one cron, with either API runtime. When the Apps V2 twin (ApiApps) is deployed beside Api against the same database, the twin's crons schedule only the jobs whose work is its own (waking its own schedule coordinator, repository recovery with its sweep of overdue account events, and data steps, since only the twin holds the apps host plane the apps host contract rebuild needs, while the shared data step journal leases each step to one worker at a time); every other job that works on the whole database (organization removal, provisioning, site assets, welcome emails, workflow reconciliation, app domain heartbeat, tool call log pruning, billing reconciliation, agent grant expiry) is scheduled by Api alone, so it runs once per tick.",
    whyNoSurface:
      "Crons fire only on a deployed Cloud with the twin, which lab never starts: lab runs one Api with no twin and triggers jobs by hand, so no journey can see a job run twice.",
    imports: ["../src/contracts/job-crons.ts"],
  },
  "cloud-crons-dispatch-by-worker": {
    file: "apps/hosted/cloud/test/job-crons.test.ts",
    rule: "When Api and ApiApps share the Apps v2 runtime, cron registration uses the hosting Worker's identity. A tick dispatches every job due on that Worker exactly once, including the front-only jobs on the shared minute trigger.",
    whyNoSurface:
      "Lab runs a single API and invokes jobs directly. It cannot observe which jobs the two Workers register for each Cloudflare trigger.",
    imports: [
      "../src/infrastructure/api-worker.ts",
      "../src/infrastructure/background-jobs.ts",
      "alchemy",
      "alchemy/Cloudflare",
    ],
  },
  "cloud-traces-sampled-only-on-the-busiest-workers": {
    file: "apps/hosted/cloud/test/trace-sampling.test.ts",
    rule: "The production stack keeps 1% of Cloudflare's own traces on AppData, AppsHost, Api, McpServer, AppPages, AppsCapabilities, AppsControl and Marketing, and all of them on every other traced Worker, twins and new Workers included. Sampling changes nothing else: every Worker keeps its logs, invocation logs and tail consumer.",
    whyNoSurface:
      "The rate is a setting Cloudflare applies to a deployed Worker, and lab runs Cloud without Cloudflare's tracing. No request can see it.",
    imports: ["../testing/production-workers.ts"],
  },
  "cloud-data-steps-apply-through-on-each-worker": {
    file: "apps/hosted/cloud/test/data-steps-through.test.ts",
    rule: "When CLOUD_DATA_STEPS_APPLY_THROUGH names a data step, Api and the Apps V2 twin each apply every data step they list numbered up to it and report the rest; a named step that production applied and then removed, or the apps host contract rebuild on Api, which has no apps host plane and so does not list it, stands for the listed steps numbered before it, so neither worker falls back to reporting every step. A name that matches no data step applies none.",
    whyNoSurface:
      "Data steps run only from the deployed Cloud's per-minute cron against its production journal, with CLOUD_DATA_STEPS set to apply; lab runs one Api with no twin and no apply-through setting, so no journey can see which steps a worker applies.",
    imports: ["../src/contracts/data-steps-through.ts"],
  },
  "desktop-hosted-identity-isolation": {
    file: "apps/local/desktop/test/hosted-identity.test.ts",
    rule: "Each hosted user in a team has a separate desktop account, menu entry, app links and permissions. Existing account keys survive upgrades, and signing in again restores only the requested user on the same team and server.",
    whyNoSurface:
      "No journey driver runs Electron with a saved profile, switches between two people in the same team or opens installed app links in that profile.",
    imports: [
      "../src/contracts/installed-apps.ts",
      "../src/contracts/servers.ts",
      "../src/implementation/installed-store.ts",
      "../src/implementation/pages.ts",
      "@effect/platform-node",
    ],
  },
  "desktop-sign-in-endpoints-on-the-auth-origin": {
    file: "apps/local/desktop/test/sign-in-endpoints.test.ts",
    rule: "The desktop app accepts a server's authorization-server metadata for sign-in exactly when every endpoint it sends to (authorize, token, register and, when listed, revoke) is a URL on the auth origin the server declares, whether the server's dashboard and API are on that origin or on others.",
    whyNoSurface:
      "Only a deployment with role hosts declares a dashboard on another origin than its sign-in, and lab starts Cloud on one loopback origin without them; no journey driver speaks to the desktop app, whose sign-in starts from its account menu.",
    imports: ["../src/contracts/servers.ts"],
  },
  "cloud-stand-ins-never-on-production": {
    file: "apps/hosted/cloud/test/emulators.test.ts",
    rule: "Cloud uses stand-ins for its outside services only when its own origin is loopback, or on a test-e2e- stage with emulators.dev stand-ins; never on any other origin or stage, and never loopback stand-ins on a deployed stage.",
    whyNoSurface:
      "lab starts Cloud only on a loopback origin with stand-ins; a public origin or a deployed stage cannot be started by a test, so the refusals cannot be reached through Cloud's endpoints.",
    imports: ["../src/infrastructure/emulators.ts"],
  },
  "cloud-auth-limit-never-off-in-production": {
    file: "apps/hosted/cloud/test/auth-rate-limit.test.ts",
    rule: "Cloud's sign-in rate limit is always on in production and on every deployed stage but a test-e2e- one, and Cloud dev turns it off only on a loopback origin or a test stage.",
    whyNoSurface:
      "lab starts Cloud only as local development on loopback; production and deployed stages cannot be started by a test, so their limit cannot be reached through an endpoint.",
    imports: ["../src/infrastructure/stage.ts", "alchemy/Stage"],
  },
  "cloud-mcp-request-body-read-is-bounded": {
    file: "apps/hosted/cloud/test/request-body-limit.test.ts",
    rule: "Cloud's MCP gateway reads a POST body up to its tool input limit and fails a larger one as too large.",
    whyNoSurface:
      "The refusal is proven through Cloud's /mcp by cloud-request-too-large; a response does not show where a read stopped.",
    imports: ["../src/implementation/mcp-forward.ts", "@executor-js/utils/request-body"],
  },
  "cloud-large-body-read-ends-at-its-limit": {
    file: "apps/hosted/cloud/test/request-body-limit.test.ts",
    rule: "A Cloud reader for large bodies accepts a body one byte under or exactly at its limit and fails one byte over as too large, however the body is cut into chunks and whether or not it declares its length; a body that declares more than the limit is refused without being read.",
    whyNoSurface:
      "The network cuts a body into its own chunks, and a response does not show where a read stopped.",
    imports: ["../src/implementation/request-body.ts"],
  },
  "cloud-slow-body-read-is-accepted-and-abandoned-with-its-caller": {
    file: "apps/hosted/cloud/test/request-body-limit.test.ts",
    rule: "A body that arrives slowly is read to its end like any other, and when its caller goes away the read ends and the body's source is cancelled.",
    whyNoSurface:
      "Whether an abandoned request's body source was cancelled is not visible to the caller that went away.",
    imports: ["../src/implementation/request-body.ts"],
  },
  "cloud-membership-forward-body-read-is-bounded": {
    file: "apps/hosted/cloud/test/request-body-limit.test.ts",
    rule: "With a named-organisation list set, Cloud's forward decision for leaving an organisation or removing a member reads the request body up to its limit and fails a larger one as too large.",
    whyNoSurface:
      "lab starts Cloud with no named-organisation list, so the decision is not reached through an endpoint.",
    imports: [
      "../src/infrastructure/accounts-forward.ts",
      "@executor-js/hosted-server/auth",
      "@executor-js/mcp-auth",
    ],
  },
  "cloud-membership-forward-refuses-an-oversized-body": {
    file: "apps/hosted/cloud/test/request-body-limit.test.ts",
    rule: "With a named-organisation list set, Cloud's forward answers 413 to a leave or remove-member body past its limit, and neither runs the handler it guards nor forwards to the twin.",
    whyNoSurface:
      "lab starts Cloud with no named-organisation list, so this refusal is not reached through an endpoint.",
    imports: ["../src/infrastructure/organization-route.ts", "@executor-js/sdk/core"],
  },
  "cloud-sign-in-requests-stay-on-the-front": {
    file: "apps/hosted/cloud/test/twin-sign-in.test.ts",
    rule: "With a named-organisation list set, Cloud's Api forwards no sign-out, social sign-in callback, or endpoint of Better Auth's SSO or passkey plugin to its Apps V2 twin, also when the request names an organisation the twin serves. The twin is built without the SAML, public suffix and passkey libraries, so it could not answer them.",
    whyNoSurface:
      "lab starts Cloud with no named-organisation list and no twin, so no journey can see which of the two Workers answers.",
    imports: [
      "../src/implementation/sso.ts",
      "../src/infrastructure/accounts-forward.ts",
      "@better-auth/passkey",
      "@executor-js/hosted-server/auth",
      "@executor-js/mcp-auth",
    ],
  },
  "app-address-events-refusal-body-read-is-bounded": {
    file: "packages/apps-host/test/events-refusal.test.ts",
    rule: "An app's own address refuses an MCP events request after reading its body up to a fixed limit, and answers a larger one 413 with the JSON-RPC refusal.",
    whyNoSurface: "A response does not show where a read stopped.",
    imports: ["../src/node/events-answer.ts"],
  },
  "hosted-tool-call-log-writes-calls-together": {
    file: "apps/hosted/server/test/tool-call-log-batch.test.ts",
    rule: "The tool calls a request logs while one of its log writes is under way wait and go together in the next write, at most the insert's row limit per write; every call is written exactly once and in order, gets the ID the write returned for it or none, and a call logged after the writes finish starts a new one.",
    whyNoSurface:
      "Which calls share a write depends on when each finishes relative to a write in flight; the Activity list shows the same rows whether they were written one by one or together, so only the writer can show how they were grouped.",
    imports: [
      "../src/implementation/tool-call-log.ts",
      "../src/contracts/organization.ts",
      "@executor-js/sdk/core",
      "@executor-js/sdk/tool-call-log",
    ],
  },
  "hosted-tool-call-log-reports-dropped-writes": {
    file: "apps/hosted/server/test/tool-call-log-batch.test.ts",
    rule: "A tool call log write that fails or outlasts its time limit ends its span as an error, logs an error naming why and how many rows it dropped, and counts those rows as dropped, without failing the tool call that logged them.",
    whyNoSurface:
      "A dropped write leaves only a missing Activity row, which looks the same as a call that never happened; the span status, log and count are telemetry no surface returns, and a write cannot be made to time out from outside.",
    imports: [
      "../src/implementation/tool-call-log.ts",
      "../src/contracts/organization.ts",
      "@executor-js/sdk/core",
      "@executor-js/sdk/tool-call-log",
    ],
  },
  "index-only-storage-versions-change-no-tables": {
    file: "packages/sdk/test/storage-versions.test.ts",
    rule: "A storage version built as index-only has exactly the tables of the version before it, or it is refused; only the index-only versions after the last table change are left for later.",
    whyNoSurface:
      "A product runs only the storage history it ships, which is valid; a history with a wrong index-only version can only be built in a test.",
    imports: ["../src/implementation/storage-migrations.ts", "fumadb-effect/schema"],
  },
  "storage-has-no-app-records-or-profile-triggers": {
    file: "packages/sdk/test/storage-versions.test.ts",
    rule: "Storage migrated to the latest version, whether created fresh or upgraded through the real history from any shipped version, has no executor_app_records table, no profile insert trigger on workflow runs, webhooks or schedules, and none of the functions those triggers called; a history that reached 4.0.13 had all three triggers and functions before the upgrade.",
    whyNoSurface:
      "Nothing reads executor_app_records and the triggers act only on an installation no code writes any more, so a database that kept them behaves the same on every surface; only the database's own catalog shows them.",
    imports: [
      "../src/implementation/storage-migrations.ts",
      "../src/implementation/storage.ts",
      "fumadb-effect/pglite",
      "fumadb-effect/sql",
    ],
  },
  "storage-drops-legacy-tables-and-keeps-retired-columns": {
    file: "packages/sdk/test/storage-versions.test.ts",
    rule: "Storage migrated to 4.0.19, whether created fresh at 4.0.19 or upgraded through the real history from any shipped version, has no executor_installations, executor_profile_app_copies or executor_oauth_clients table and none of the installation, tool search profile or stored OAuth client provider indexes; an upgraded database still has the nine retired installation, profile and provider columns, a fresh one has none, and the 4.0.19 storage reads and writes stored OAuth clients and selects the affected tables on both.",
    whyNoSurface:
      "No code reads the dropped tables or indexes, and the retired columns are nullable and written by nothing, so a database that kept or lost them behaves the same on every surface; only the database's own catalog shows them, and keeping the columns matters only to servers still running the previous release during a rollout.",
    imports: [
      "../src/contracts/oauth.ts",
      "../src/contracts/shared.ts",
      "../src/implementation/storage-migrations.ts",
      "../src/implementation/storage.ts",
      "fumadb-effect/pglite",
      "fumadb-effect/sql",
    ],
  },
  "storage-drops-retired-columns-and-rebuilds-unique-keys": {
    file: "packages/sdk/test/storage-versions.test.ts",
    rule: "Storage migrated to the latest version, whether created fresh, created fresh at 4.0.19 or upgraded through the real history from any shipped version, has none of the nine retired installation, profile and provider columns and none of the legacy tables or their indexes, and has the workflow run scope key and webhook context key as unique indexes over app, actor and key without installation; where only the installation kept rows apart, the row without an installation, then an active webhook, then the newest row keeps its key and every other renames its key to its first 95 characters, a colon and the md5 of its id, keeping its status; both the 4.0.19 and the latest storage read and write stored OAuth clients and select the affected tables.",
    whyNoSurface:
      "The retired columns are written by nothing and the old unique keys only add installation, which is always empty for rows written since 4.0.13, so a database that kept them behaves the same on every surface; only the database's own catalog shows them, and the rows only installation kept apart come from profiles no release can create any more.",
    imports: [
      "../src/contracts/oauth.ts",
      "../src/contracts/shared.ts",
      "../src/implementation/storage-migrations.ts",
      "../src/implementation/storage.ts",
      "fumadb-effect/pglite",
      "fumadb-effect/sql",
    ],
  },
  "repeated-cursor-stops-a-listing": {
    file: "packages/utils/test/paging.test.ts",
    rule: "A listing fails with PagingStalled at the first cursor it has already returned, however long the cycle, and a listing whose cursors are all different is never stopped, however long it is.",
    whyNoSurface:
      "The listings it guards read Executor's own storage and app catalogs, which never repeat a cursor unless they are broken, so no product request can produce one.",
    imports: ["../src/paging.ts"],
  },
  "destination-never-a-private-address": {
    file: "packages/utils/test/url-policy.test.ts",
    rule: "The destination check admits no spelling of a private, loopback, link-local, shared, benchmarking, multicast or reserved address (dotted, integer, hex, octal, short, IPv4-mapped, IPv4-compatible, NAT64, 6to4 or native IPv6) when loopback is disallowed, and nothing but loopback when only loopback is allowed.",
    whyNoSurface:
      "Endpoints that take a URL each check only the spellings their own flow produces, and under the test's egress guard an admitted private address fails the same way a refused one does; the rule over every spelling can only be stated over the check.",
    imports: ["../src/url-policy.ts"],
  },
  "app-egress-reaches-only-listed-private-origins": {
    file: "packages/utils/test/url-policy.test.ts",
    rule: "While private addresses are closed to app code, a URL goes out on a network that reaches private addresses only when its whole origin (scheme, canonical host and port) is one of the origins a self-host operator lists; any spelling of a private, loopback, link-local or metadata address, a listed host under another scheme or port, and an origin a listed entry only starts with or extends are refused, and with no list nothing private is let out.",
    whyNoSurface:
      "A surface shows one destination at a time, and under the test's egress guard a private address that is let out fails the same way a refused one does; the rule over every spelling and every list can only be stated over the check.",
    imports: ["../src/url-policy.ts"],
  },
  "resolved-name-never-reaches-a-private-address": {
    file: "packages/utils/test/url-policy.test.ts",
    rule: "The connection guard refuses a name when any address it resolves to is not public, unless that address is loopback and loopback is allowed, and admits it otherwise.",
    whyNoSurface:
      "What a name resolves to is decided by DNS, which a test may not reach; the guard can be given chosen answers only through its resolver.",
    imports: ["../src/safe-fetch.ts", "../src/url-policy.ts"],
  },
  "mcp-discovery-budget-per-app": {
    file: "packages/mcp/test/discovery-budget.test.ts",
    rule: "Search runs at most discoveryConcurrency listings at once. Each app gets its discovery wait from the time it acquires a slot. An app that never answers times out after its wait and the idle interval have both elapsed, with its queue time excluded from the reported duration.",
    whyNoSurface:
      "A controlled clock and an instrumented backend expose slot acquisition, concurrent listings and the elapsed time of an interrupted listing across multiple waves of apps.",
    imports: ["../src/index.ts", "../src/implementation/execute.ts", "@executor-js/sdk/core"],
  },
  "mcp-discovery-caller-deadline": {
    file: "packages/mcp/test/discovery-budget.test.ts",
    rule: "A shorter execute deadline interrupts all active listings at the caller's deadline, leaves queued apps untouched and returns TimeoutExceeded before any program code runs.",
    whyNoSurface:
      "A caller can see the timeout but cannot measure when each listing was interrupted or whether a queued listing started after cancellation.",
    imports: ["../src/index.ts", "../src/implementation/execute.ts", "@executor-js/sdk/core"],
  },
  "app-data-renewed-list-is-kept": {
    file: "packages/app-data/test/renewed-lists.test.ts",
    rule: "A tool or skill list whose evaluation began after its cached catalogs expired is kept by the app's data supervisor, although that evaluation's own first cache command clears the expired catalogs.",
    whyNoSurface:
      "A caller gets the same tools either way. Only a later search shows the loss, as one more second of waiting, and only once a catalog has gone unread for a day.",
    imports: ["../testing/node-supervisor.ts", "../../sdk/src/implementation/declarations.ts"],
  },
  "app-data-expiry-discards-older-lists": {
    file: "packages/app-data/test/renewed-lists.test.ts",
    rule: "When a cache command clears expired values, the supervisor discards the lists begun by the last moment one of them could be read and refuses them afterwards. Lists begun later stay.",
    whyNoSurface:
      "A surface shows only the tools of the list it was served, not which lists the supervisor dropped, and reaching an expiry takes a day.",
    imports: ["../testing/node-supervisor.ts", "../../sdk/src/implementation/declarations.ts"],
  },
  "app-data-changes-discard-until-now": {
    file: "packages/app-data/test/renewed-lists.test.ts",
    rule: "When a cache command replaces a value with a different one, invalidates a key or claims an explicit refresh, the supervisor discards every list begun until that command, whether or not it also clears an expired value.",
    whyNoSurface:
      "The difference is a list begun in the moments between an expiry and a change. A caller cannot place a request there or see which list was dropped.",
    imports: ["../testing/node-supervisor.ts", "../../sdk/src/implementation/declarations.ts"],
  },
  "app-data-expiry-waits-for-leases": {
    file: "packages/app-data/test/renewed-lists.test.ts",
    rule: "A cached value stays readable past its expiry while a loader holds its lease, so clearing it discards the lists begun until that lease lapsed or was released.",
    whyNoSurface:
      "A caller cannot hold a loader's lease across the exact expiry of a value or see when the lease ended.",
    imports: ["../testing/node-supervisor.ts", "../../sdk/src/implementation/declarations.ts"],
  },
  "app-data-lists-never-outlive-values": {
    file: "packages/app-data/test/renewed-lists.test.ts",
    rule: "After any sequence of cache writes, loads, leases, invalidations, reads and expiries, a kept list holds no value the cache has since cleared, replaced or invalidated, and neither does a list a process holds once it has read the supervisor's change time. The kept list is never older than the one left by discarding every list at each clearing.",
    whyNoSurface:
      "A surface shows one list at a time, not whether a value behind it was dropped. The test follows what each list read through generated histories.",
    imports: ["../testing/node-supervisor.ts", "../../sdk/src/implementation/declarations.ts"],
  },
  "app-data-calls-start-in-turn": {
    file: "packages/app-data/test/call-turns.test.ts",
    rule: "An app's data supervisor starts the calls it has let in one at a time, in the order it let them in. A call starts only after the event loop has passed once since the start before it, so finished calls are answered and new ones taken in between.",
    whyNoSurface:
      "A caller sees only how long its own answer took. The order of starts and answers inside the object shows in no reply.",
    imports: ["../testing/busy-supervisor.ts"],
  },
  "app-data-held-up-calls-start-in-turn": {
    file: "packages/app-data/test/call-turns.test.ts",
    rule: "Calls that one call held up, because it runs alone or has another identity, take their turns like all others once they are let in. A call keeps its turn until the app has it, however long it takes to prepare, so they never start all at once.",
    whyNoSurface:
      "A surface can't hold one call open while others of chosen identities wait, or see when each starts.",
    imports: ["../testing/busy-supervisor.ts"],
  },
  "app-data-waiting-calls-let-new-ones-in": {
    file: "packages/app-data/test/call-turns.test.ts",
    rule: "While calls wait for their turn, the supervisor waits for a confirmed write after every `startsPerConfirmation` starts, because only that makes Cloudflare take in new calls. A failed confirmation never stops the calls behind it.",
    whyNoSurface: "No reply shows what the supervisor waited for between two calls.",
    imports: ["../testing/busy-supervisor.ts"],
  },
  "app-data-running-calls-hold-no-turn": {
    file: "packages/app-data/test/call-turns.test.ts",
    rule: "A call gives its turn on as soon as it has started. A handler that waits, also for a call that comes after it, never keeps another call from starting.",
    whyNoSurface:
      "A surface can't place calls at exact points of each other's run or see that one started.",
    imports: ["../testing/busy-supervisor.ts"],
  },
  "app-data-cancelled-calls-never-start": {
    file: "packages/app-data/test/call-turns.test.ts",
    rule: "A call cancelled before its turn never reaches the app, and the calls behind it still start in order.",
    whyNoSurface:
      "A caller that has gone sees nothing, and the others can't tell which call started.",
    imports: ["../testing/busy-supervisor.ts"],
  },
  "app-data-cut-off-calls-hold-no-turn": {
    file: "packages/app-data/test/call-turns.test.ts",
    rule: "A call gets its turn and the duty to give it back in one step. Cut off at any moment, it leaves no turn behind that nobody gives back.",
    whyNoSurface: "No request can choose the step at which its call is cut off.",
    imports: ["../testing/busy-supervisor.ts"],
  },

  "app-data-waiting-calls-stay-bounded": {
    file: "packages/app-data/test/call-turns.test.ts",
    rule: "Webhook deliveries are taken in only while everything that waits, to be let in or for its turn, holds at most `maxWaitingChars`. One past that is turned away before it starts, and one that finds nothing waiting is taken whatever its size. An ordinary call is never refused for it.",
    whyNoSurface:
      "A refused call looks like any call to a busy app, so no reply shows what the supervisor counted.",
    imports: ["../testing/busy-supervisor.ts"],
  },
  "app-data-deliveries-start-in-time": {
    file: "packages/app-data/test/call-turns.test.ts",
    rule: "A webhook delivery whose turn comes more than `longestWaitMs` after it arrived is turned away before it starts, so a slow app is never busy for minutes with calls that nobody waits for. Turning many away in a row holds nobody up. An ordinary call is never refused for it.",
    whyNoSurface: "By then the sender has hung up, so no reply shows whether the delivery ran.",
    imports: ["../testing/busy-supervisor.ts"],
  },
  "app-data-changes-are-never-forgotten": {
    file: "packages/app-data/test/call-turns.test.ts",
    rule: "While a write runs, storage says a change is owed and an alarm is set, so a supervisor that stops halfway still announces the change. Writes that wait for each other share that mark, and the last one clears it, or the alarm does when the last ones never ran.",
    whyNoSurface:
      "Only a supervisor that stops in the middle of a write needs the mark, and no request can ask for that.",
    imports: ["../testing/busy-supervisor.ts"],
  },
  "app-data-owed-changes-wait-for-no-writer": {
    file: "packages/app-data/test/call-turns.test.ts",
    rule: "The alarm announces a change that is still owed as soon as no write runs. Writes that only wait never put it off.",
    whyNoSurface:
      "It takes a failed save in the object's own storage, which no request can ask for.",
    imports: ["../testing/busy-supervisor.ts"],
  },
  "app-data-reset-objects-end": {
    file: "packages/app-data/test/call-turns.test.ts",
    rule: "Once Cloudflare has reset an object's storage, as on a deploy, the supervisor starts no more calls, turns the deliveries that wait away so that they are tried again, and ends the object. The next call gets a fresh one.",
    whyNoSurface:
      "Only Cloudflare resets a running object's storage, and no request can ask for it at a chosen moment.",
    imports: ["../testing/busy-supervisor.ts"],
  },
  "app-data-reset-objects-answer-everyone": {
    file: "packages/app-data/test/call-turns.test.ts",
    rule: "Once Cloudflare has reset an object's storage, a call that another one keeps out waits no longer. It gets its answer before the object ends, so a delivery can be tried again.",
    whyNoSurface:
      "Only Cloudflare resets a running object's storage, and no request can ask for it at a chosen moment.",
    imports: ["../testing/busy-supervisor.ts"],
  },
  "app-data-reset-objects-wait-for-no-storage": {
    file: "packages/app-data/test/call-turns.test.ts",
    rule: "Once Cloudflare has reset an object's storage, no step waits for that storage any longer. Everything still open there fails at once, so a call that was being prepared gets its answer in time.",
    whyNoSurface:
      "Only Cloudflare resets a running object's storage, and no request can ask for it at a chosen moment.",
    imports: ["../testing/busy-supervisor.ts"],
  },
  "app-data-reset-objects-start-nothing": {
    file: "packages/app-data/test/call-turns.test.ts",
    rule: "The last look at whether Cloudflare has reset the object's storage comes in the same step that hands the call to the app, so no call starts in an object that is about to end.",
    whyNoSurface:
      "Only Cloudflare resets a running object's storage, and no request can ask for it at a chosen moment.",
    imports: ["../testing/busy-supervisor.ts"],
  },
  "app-data-restarts-wait-for-the-queue": {
    file: "packages/app-data/test/call-turns.test.ts",
    rule: "A call that finds the app idle restarts it for a fresh request allowance, except while calls that were let in with it wait for their turn. Then up to `maxCallsInOneLife` calls share one life of the app.",
    whyNoSurface: "No reply tells whether the app was started again for a call.",
    imports: ["../testing/busy-supervisor.ts"],
  },
  "app-cache-leases-survive-failed-renewals": {
    file: "packages/app-cache/test/hold-leases.test.ts",
    rule: "The host attempts to renew every held lease every renewMs even if an earlier request failed or is still pending. An immediate success at least every other tick keeps the lease live until the store refuses renewal.",
    whyNoSurface:
      "A caller cannot stall a particular renewal or observe its timing alongside another key. The cache transport and a controlled clock expose the exact expiry boundary.",
    imports: ["../src/index.ts"],
  },
  "app-cache-lease-renewals-respect-replacement": {
    file: "packages/app-cache/test/hold-leases.test.ts",
    rule: "A late refusal to renew an expired lease leaves a replacement on the same key intact. The host renews the replacement and releases it on close even with a renewal still pending.",
    whyNoSurface:
      "A caller cannot delay a refusal past the next acquisition or directly observe which lease the host releases when the invocation closes.",
    imports: ["../src/index.ts"],
  },
  "app-cache-same-size-rewrites-skip-usage": {
    file: "packages/app-cache/test/stored-size.test.ts",
    rule: "Rewriting a cache entry at the same byte size stores its new value and expiry with one row change and leaves the usage row alone. A new or resized entry also changes the usage row.",
    whyNoSurface:
      "A caller reads back the same entry however many rows its write changed. Only the database's change count shows the extra one.",
    imports: ["../testing/node-sqlite.ts", "../../apps-host/testing/prepare-records.ts"],
  },
  "app-cache-same-size-rewrites-write-two-rows": {
    file: "packages/app-cache/test/stored-size.test.ts",
    rule: "In a Durable Object a same-size rewrite of a cache entry is billed as two written rows, the entry and its expiry index. A resize is billed as three and a new entry as four.",
    whyNoSurface:
      "Written rows appear on the Cloudflare bill and in the storage cursor, never in a reply. The test runs the store in a real workerd and reads the cursor's count.",
    imports: ["../testing/node-sqlite.ts", "../../apps-host/testing/prepare-records.ts"],
  },
  "app-cache-usage-matches-stored-values": {
    file: "packages/app-cache/test/stored-size.test.ts",
    rule: "After every cache command the usage row holds the summed byte size of the stored values and the number of rows, including rows that hold only a lease and rows past their expiry.",
    whyNoSurface:
      "Usage decides only when a full cache refuses a write, so a caller cannot see it drift. The test compares it with the stored values after each generated command.",
    imports: ["../testing/node-sqlite.ts", "../../apps-host/testing/prepare-records.ts"],
  },
  "app-cache-size-limits-refuse-growth": {
    file: "packages/app-cache/test/stored-size.test.ts",
    rule: "A cache at its total byte limit accepts rewrites that keep an entry's size. An entry larger than the limit for one entry is refused with that limit, and changes neither the entries nor their usage.",
    whyNoSurface:
      "A caller sees only a capacity failure, and filling an app's cache to the byte through its tools takes 128 MB of upstream responses. The test fills the store directly.",
    imports: ["../testing/node-sqlite.ts", "../../apps-host/testing/prepare-records.ts"],
  },
  "app-cache-full-makes-room": {
    file: "packages/app-cache/test/full-cache.test.ts",
    rule: "When an app's cache passes 128 MB, the store removes the entries written longest ago, at most about a twentieth of the cache at once, and takes the write. The write's own entries stay, and so does the lease of an entry that is being loaded.",
    whyNoSurface:
      "Filling an app's cache takes 128 MB of upstream answers, and no surface shows which entries went. The test fills the store directly.",
    imports: ["../testing/node-sqlite.ts"],
  },
  "app-cache-many-entries-make-room": {
    file: "packages/app-cache/test/full-cache.test.ts",
    rule: "When an app's cache passes 100,000 entries, the store removes at most about a twentieth of them and takes the write, so it never holds more than the limit.",
    whyNoSurface:
      "No surface shows how many entries a cache holds. The test writes them to the store directly.",
    imports: ["../testing/node-sqlite.ts"],
  },
  "app-cache-eviction-keeps-to-its-own-entries": {
    file: "packages/app-cache/test/full-cache.test.ts",
    rule: "When the cache store makes room, it changes nothing in the app's storage except cache entries and their usage. Every other table keeps every row, and so does another app's store.",
    whyNoSurface:
      "A caller sees its own cache and data, never every table of the store. The test compares the whole database before and after.",
    imports: ["../testing/node-sqlite.ts"],
  },
  "app-cache-evicted-catalogs-load-again": {
    file: "packages/apps/test/full-cache.test.ts",
    rule: "When a full cache removes part of a kept MCP or GraphQL catalog, the entry that names its parts goes first. So the next list or call loads the catalog again, instead of failing or saying that a tool does not exist, also when the catalog was refreshed up to an hour after its parts were written.",
    whyNoSurface:
      "Reaching it takes 128 MB of cached answers, and the time between a catalog's parts and its last refresh. The test fills the store and moves its stored times.",
    imports: [
      "../../app-cache/testing/node-sqlite.ts",
      "../src/implementation/cache.ts",
      "../src/implementation/catalog-cache.ts",
    ],
  },
  "app-cache-unchanged-rewrites-write-nothing": {
    file: "packages/app-cache/test/unchanged-rewrites.test.ts",
    rule: "In a Durable Object, writing entries again with the same values and a retention over a day is billed as no written rows while the stored expiry is within an hour past the request. A missing entry, a changed value or a retention under a day is still written.",
    whyNoSurface:
      "Written rows appear on the Cloudflare bill and in the storage cursor, never in a reply. The test runs the store in a real workerd and reads the cursor's count.",
    imports: [
      "../src/index.ts",
      "../testing/node-sqlite.ts",
      "../../apps-host/testing/prepare-records.ts",
    ],
  },
  "app-cache-expiry-follows-the-latest-write": {
    file: "packages/app-cache/test/unchanged-rewrites.test.ts",
    rule: "After every write with a retention over a day, the entry's expiry is no earlier than that write asked and at most an hour later, whatever earlier writes asked.",
    whyNoSurface:
      "A caller would have to wait days to see an entry outlive its latest request. The test reads the stored expiry and moves the stored times instead.",
    imports: [
      "../src/index.ts",
      "../testing/node-sqlite.ts",
      "../../apps-host/testing/prepare-records.ts",
    ],
  },
  "app-cache-short-retentions-are-exact": {
    file: "packages/app-cache/test/unchanged-rewrites.test.ts",
    rule: "An entry written with a retention under a day expires exactly when that write asked, whether or not the entry was kept longer before.",
    whyNoSurface:
      "A caller would have to wait hours to see the expiry move, and could not tell a few minutes of drift from a late read. The test reads the stored expiry.",
    imports: [
      "../src/index.ts",
      "../testing/node-sqlite.ts",
      "../../apps-host/testing/prepare-records.ts",
    ],
  },
  "app-cache-retention-cap-includes-headroom": {
    file: "packages/app-cache/test/unchanged-rewrites.test.ts",
    rule: "No write stores an expiry more than seven days ahead, with the extra hour counted inside the seven days.",
    whyNoSurface:
      "A caller would have to wait a week to see an entry outlast the cap. The test reads the stored expiry.",
    imports: [
      "../src/index.ts",
      "../testing/node-sqlite.ts",
      "../../apps-host/testing/prepare-records.ts",
    ],
  },
  "app-cache-unchanged-writes-fence-loaders": {
    file: "packages/app-cache/test/unchanged-rewrites.test.ts",
    rule: "Writing the same value over an entry whose lease is live or lapsed replaces the entry and clears the lease, so the loader that held it cannot publish over the write.",
    whyNoSurface:
      "A caller cannot time a write between another loader's claim and its publication. The test sends the commands in that order.",
    imports: [
      "../src/index.ts",
      "../testing/node-sqlite.ts",
      "../../apps-host/testing/prepare-records.ts",
    ],
  },
  "app-cache-parts-outlive-their-manifest": {
    file: "packages/app-cache/test/unchanged-rewrites.test.ts",
    rule: "When a manifest's loader writes its parts for longer than the manifest lives, every refresh leaves all of them stored until at least the manifest's expiry, whatever the time between refreshes and even if one was lost.",
    whyNoSurface:
      "A catalog that lost a part shows only as a failed listing about a day later. The test moves the stored times between refreshes and compares the expiries.",
    imports: [
      "../src/index.ts",
      "../testing/node-sqlite.ts",
      "../../apps-host/testing/prepare-records.ts",
    ],
  },
  "login-shell-path-is-kept-only-when-answered": {
    file: "apps/local/server/test/login-path.test.ts",
    rule: "The folders of the person's login shell are added to the ordinary PATH once the shell names all of them, and are then kept. A shell that can't start, says nothing or only a part leaves the ordinary PATH and is asked again at the next start.",
    whyNoSurface:
      "A running server has one login shell, and the test needs one that fails first and answers later.",
    imports: ["../src/implementation/login-path.ts", "../testing/login-shells.ts"],
  },
  "login-shell-that-hangs-is-ended": {
    file: "apps/local/server/test/login-path.test.ts",
    rule: "A login shell that does not answer in time is ended with its process group, also when the shell itself has left. The ordinary PATH is used, and the shell is asked again after a minute.",
    whyNoSurface:
      "A running server has one login shell, and the test needs several that hang in different ways.",
    imports: ["../src/implementation/login-path.ts", "../testing/login-shells.ts"],
  },
  "command-environment-holds-only-listed-variables": {
    file: "packages/utils/test/command-environment.test.ts",
    rule: "A command started for an app gets the short list for its system, the names the person allows and what the app sets, whose values win. A variable of the server whose name starts with EXECUTOR_ is never passed, also when it is allowed by name. Names are compared without case on Windows only.",
    whyNoSurface:
      "One test run has one operating system, and the list and the way names are compared differ between Linux, macOS and Windows.",
    imports: ["../src/command-environment.ts"],
  },
  "url-secrets-removed-from-text": {
    file: "packages/utils/test/url-policy.test.ts",
    rule: "Cleaned text keeps no URL password, user token, query or fragment, whatever the scheme, the characters around the URL or an @ in its path.",
    whyNoSurface:
      "The cleaning applies to error text from installing an app's dependencies, and a test can only make the errors the product happens to produce, never one holding each shape of URL secret.",
    imports: ["../src/url-policy.ts"],
  },
  "scoreboard-unjudged-and-unstored-runs-counted-apart": {
    file: "ci/test/scoreboard-rules.test.ts",
    rule: "A gate report that says its run had no verdict is never a sample of the verdict's duration and never a first-attempt result, so it is neither a failed verdict nor a late one; the scoreboard counts it on its own, by its cause. A report whose verdict stands but whose proof was not stored is counted by why: the store refused or failed, or the forge could not return the run's evidence, whose status reads that GitHub could not return the run's evidence (artifact download failed) within 140 characters. A Cloud worker that died is counted by worker and side. The page shows each count with the runs behind it, from the report exactly as the gate writes it.",
    whyNoSurface:
      "The scoreboard is a page built from pipeline records, not a product surface; these figures are pure functions of the records it is given.",
    imports: [
      "../src/contracts/scoreboard.ts",
      "../src/contracts/gate.ts",
      "../src/implementation/scoreboard/page.ts",
      "../src/implementation/scoreboard/adapters.ts",
      "../src/implementation/proof-publish.ts",
    ],
  },
  "scoreboard-evidence-that-did-not-arrive-is-named": {
    file: "ci/test/scoreboard-rules.test.ts",
    rule: "The proof job downloads the journey machines' evidence one artifact at a time, each with its own retries, so one artifact that GitHub cannot return does not discard the others; a second pass fetches only the artifacts the first did not finish; when some still did not arrive, the proof is built and stored from the rest, the run's warning names every machine whose evidence is missing, the gate's report records them, and the scoreboard counts that run on its own, apart from runs whose proof was not stored at all.",
    whyNoSurface:
      "The scoreboard is a page built from pipeline records, not a product surface; these figures are pure functions of the records it is given.",
    imports: [
      "../src/implementation/gate/run-artifacts.ts",
      "../src/implementation/gate/commands.ts",
      "../src/implementation/scoreboard/adapters.ts",
      "../src/contracts/scoreboard.ts",
    ],
  },
  "scoreboard-figures-from-counted-runs": {
    file: "ci/test/scoreboard-rules.test.ts",
    rule: "A requirement's typical run is the median of its counted runs and its slowest is their maximum, both by linear interpolation over the sorted times; a slow day (the 90th percentile) is given only from ten counted runs on; a run that is not counted never moves a figure; and when one run is recorded twice, the record with the fuller clock is the one counted.",
    whyNoSurface:
      "The scoreboard is a page built from pipeline records, not a product surface; these figures are pure functions of the records it is given.",
    imports: ["../src/contracts/scoreboard.ts"],
  },
  "scoreboard-keeps-only-what-it-shows-of-a-record": {
    file: "ci/test/scoreboard-rules.test.ts",
    rule: "The scoreboard reads its records one at a time and passes on only the fields it reads from each: the rest of a record's body, and the whole body of one it cannot read, reach neither the board nor its pages, which are the same as from the whole records.",
    whyNoSurface:
      "The scoreboard is a page built from pipeline records, not a product surface; what it holds while it is built shows only as a build that runs out of memory once there are enough records.",
    imports: [
      "../src/contracts/scoreboard.ts",
      "../src/implementation/scoreboard/adapters.ts",
      "../src/implementation/scoreboard/page.ts",
    ],
  },
  "scoreboard-reads-the-last-days-of-gate-runs": {
    file: "ci/test/scoreboard-rules.test.ts",
    rule: "The scoreboard shows the gate reports and flake events filed in the last fourteen days, so what it reads each hour does not grow with its age: it finds where they begin by the numbers of the runs' first attempts, with a few reads, and pulls every first attempt from a day earlier on, every later attempt and every record of another kind, so that no report it shows is missed. Older records stay in the store.",
    whyNoSurface:
      "The scoreboard is a page built from pipeline records, not a product surface; which records it reads is a pure function of their names and dates.",
    imports: ["../src/contracts/scoreboard.ts", "../src/contracts/scoreboard-store.ts"],
  },
  "scoreboard-every-run-on-a-page-the-store-takes": {
    file: "ci/test/scoreboard-rules.test.ts",
    rule: "The scoreboard lists a requirement's runs over as many pages as they need, so that no page is larger than its store takes: every recorded run is on exactly one of them, newest first, each page links to the one with older runs, the newest keeps the requirement's own address, and a link to a run from the scoreboard opens the page that run is on.",
    whyNoSurface:
      "The scoreboard is a page built from pipeline records, not a product surface; its pages are pure functions of the records it is given.",
    imports: [
      "../src/contracts/scoreboard.ts",
      "../src/contracts/scoreboard-store.ts",
      "../src/implementation/scoreboard/page.ts",
    ],
  },
  "scoreboard-one-long-record-leaves-its-page-small-enough": {
    file: "ci/test/scoreboard-rules.test.ts",
    rule: "A run is listed in a bounded space whatever its record holds: a long text is cut short, two runs never share an address, steps that would take too much space are replaced by how many there are, and a run still too long is listed by its time, title and duration with the name of its record.",
    whyNoSurface:
      "The scoreboard is a page built from pipeline records, not a product surface; its pages are pure functions of the records it is given.",
    imports: [
      "../src/contracts/scoreboard.ts",
      "../src/contracts/scoreboard-store.ts",
      "../src/implementation/scoreboard/page.ts",
    ],
  },
  "scoreboard-more-runs-than-the-store-has-pages-for": {
    file: "ci/test/scoreboard-rules.test.ts",
    rule: "The scoreboard never renders more pages than its store takes: when the runs need more, the oldest pages are left out, the oldest page that remains says how many runs are not listed and that their records are kept in the store, the figures still count them, and no link leads to a page that was left out.",
    whyNoSurface:
      "The scoreboard is a page built from pipeline records, not a product surface; its pages are pure functions of the records it is given.",
    imports: [
      "../src/contracts/scoreboard.ts",
      "../src/contracts/scoreboard-store.ts",
      "../src/implementation/scoreboard/page.ts",
    ],
  },
  "scoreboard-front-page-lists-stay-small-enough": {
    file: "ci/test/scoreboard-rules.test.ts",
    rule: "Every list on the scoreboard's front page that grows with its records has a bound, chosen so that the page stays smaller than its store takes: within it everything is listed, and beyond it the newest entries are, with how many are not; the figures beside a list still count all of them.",
    whyNoSurface:
      "The scoreboard is a page built from pipeline records, not a product surface; its pages are pure functions of the records it is given.",
    imports: [
      "../src/contracts/scoreboard.ts",
      "../src/contracts/scoreboard-store.ts",
      "../src/implementation/scoreboard/page.ts",
    ],
  },
  "scoreboard-flaky-means-same-inputs-disagree": {
    file: "ci/test/scoreboard-rules.test.ts",
    rule: "A flaky event is listed for each pair of consecutive results of the same check on the same inputs, from different runs, whose outcomes differ, and never for results on different inputs; it is counted when either run is a real one, a pull request or main, since a rehearsal on a work branch runs the same gate on the same inputs, and is listed but not counted only when both runs are rehearsals; its reason says which of these it was.",
    whyNoSurface:
      "The scoreboard is a page built from pipeline records, not a product surface; which results disagree is a pure function of the results it is given.",
    imports: ["../src/contracts/scoreboard.ts"],
  },
  "scoreboard-store-accepts-only-a-runs-own-record": {
    file: "ci/test/scoreboard-store.test.ts",
    rule: "The scoreboard's store accepts a record only from a run of this repository, from a workflow and a ref its kind allows, named after the run and attempt that files it, describing that same run and attempt, saying the ref it ran on, and not marked as imported; it refuses every other record.",
    whyNoSurface:
      "The store runs on Cloudflare behind GitHub's OIDC issuer; lab has no start for it, and a test cannot mint a GitHub token for another workflow, ref or run.",
    imports: ["../src/contracts/scoreboard-store.ts", "../src/contracts/proof-store.ts"],
  },
  "scoreboard-files-a-gate-report-wherever-proof-is-stored": {
    file: "ci/test/scoreboard-store.test.ts",
    rule: "A gate run pushed to a branch the proof store takes default-branch proof from may file its gate report in the scoreboard's store; a gate run pushed to any other branch is refused for its branch alone, so the proof and its gate report are taken or refused together.",
    whyNoSurface:
      "The store runs on Cloudflare behind GitHub's OIDC issuer; lab has no start for it, and a test cannot mint a GitHub token for another workflow, ref or run.",
    imports: ["../src/contracts/scoreboard-store.ts", "../src/contracts/proof-store.ts"],
  },
  "proof-file-upload-retries-only-a-transient-answer": {
    file: "ci/test/proof-store-failures.test.ts",
    rule: "A proof file's upload, which names its content and is safe to send again, is sent again after a 5xx, a 429, no answer or a store it could not reach, at most three times in all; it ends at once on a 204, and on any other answer as a refusal naming the file, never sent again.",
    whyNoSurface:
      "The store runs on Cloudflare behind GitHub's OIDC issuer; lab has no start for it, and a store that fails on cue cannot be made from a test.",
    imports: [
      "../src/implementation/proof-publish.ts",
      "../src/implementation/proof-store-failure.ts",
    ],
  },
  "proof-store-failure-names-its-request": {
    file: "ci/test/proof-store-failures.test.ts",
    rule: "When the proof store fails a request for a reason it did not decide, it answers 500 with a request id, and logs that id with the operation, the file the request named and the full cause, and never the bundle's token beyond its first eight characters.",
    whyNoSurface:
      "The store runs on Cloudflare behind GitHub's OIDC issuer; lab has no start for it, and a store that fails on cue cannot be made from a test.",
    imports: [
      "../src/implementation/proof-publish.ts",
      "../src/implementation/proof-store-failure.ts",
    ],
  },
  "empty-test-database-is-a-new-database": {
    file: "lab/test/empty-database.test.ts",
    rule: "A test that asks the harness for an empty Postgres database gets what Postgres creates for a new one: the same version, settings, databases, roles, schemas, extensions and relations, and no table of any product. So the test still applies every migration itself.",
    whyNoSurface:
      "The databases tests start from are part of the harness; no person or agent using a product can reach one.",
    imports: ["@electric-sql/pglite"],
  },
  "test-databases-share-nothing": {
    file: "lab/test/empty-database.test.ts",
    rule: "Every empty database the harness gives a test is its own. Nothing written in one is ever in another, open at the same time or opened later.",
    whyNoSurface:
      "The databases tests start from are part of the harness; no person or agent using a product can reach one.",
    imports: ["@electric-sql/pglite"],
  },
  "lab-vendored-files-come-from-lab": {
    file: "lab/test/cloud-own-files.test.ts",
    rule: "When lab starts Cloud for any product checkout, the head's or a base's, it unpacks its own vendored runtime archive from lab's own directory, an absolute path that exists; it never looks for that archive in the checkout it is starting, which may be an older commit without it.",
    whyNoSurface:
      "Which archive the harness unpacks is invisible to a journey: an older checkout without lab's files makes Cloud fail to start before any journey runs.",
    imports: ["../src/implementation/cloud.ts", "@effect/platform-node"],
  },
  "gate-a-machine-that-was-never-prepared-gives-no-verdict": {
    file: "ci/test/no-verdict.test.ts",
    rule: "When the only planned machines (checks, tests, hosted, apps 2 or a journey machine) that gave no result each failed at a step before their own command started, and nothing that did run failed, the run has no verdict: it names each machine with the step that stopped it and its error, says nothing was judged and those machines have to run again, and gives no advice to reproduce or fix. A machine that started its command, whatever then failed in it (its product's build or start included), was cancelled, or has no job keeps a verdict, and so does any run where something that ran failed.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate.ts",
      "../src/implementation/gate/no-verdict.ts",
      "../src/implementation/gate/machine-results.ts",
    ],
  },
  "gate-machine-report-carries-the-test-run": {
    file: "ci/test/no-verdict.test.ts",
    rule: "A journey machine's report takes each journey's result from its test as well as from the journey's own result file: a journey whose test failed after its own steps passed is failed, with the test's first error. When none of the machine's journeys ran, or its product's build failed, the report names that the change's product did not build or did not start, with the build's error or the start error the run logged.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate.ts",
      "../src/implementation/gate/no-verdict.ts",
      "../src/implementation/gate/machine-results.ts",
    ],
  },
  "gate-head-product-failure-fails-the-change": {
    file: "ci/test/no-verdict.test.ts",
    rule: "When a journey machine's product did not build or did not start, that is a failure of the change: a failing step that names the build's or the start's error (the start error the run logged, and the error line of the log it names) and how to reproduce it, which counts as something that ran and failed, so the run is never one with no verdict.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate.ts",
      "../src/implementation/gate/no-verdict.ts",
      "../src/implementation/gate/machine-results.ts",
      "../src/implementation/gate/commands.ts",
      "../src/implementation/gate/report.ts",
      "../src/implementation/gate/journeys.ts",
      "../src/contracts/proof-manifest.ts",
    ],
  },
  "gate-a-cloud-worker-death-names-the-cause": {
    file: "ci/test/no-verdict.test.ts",
    rule: "When Cloud's dev server says one of its Workers runtimes exited unexpectedly and is being replaced, or stopped and was not, lab records the worker, the moment it saw the line and the lines that followed it, and the gate treats that as the product failing under load, never as a run with no verdict. The machine fails, and its cause is named before any journey's own failure as Cloud's worker died during this run, with its reason and time and the journeys that were running then. Every journey that failed and was still running at or after that moment is reported as failed while Cloud's worker was replaced, with no checkpoint to re-record, because each run starts its own Cloud and a replacement can leave later requests hanging for up to 120 s.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate.ts",
      "../../lab/src/contracts/worker-death.ts",
      "../src/implementation/gate/machine-results.ts",
      "../src/implementation/gate/commands.ts",
      "../src/implementation/gate/journeys.ts",
    ],
  },
  "gate-hosted-failures-name-the-test": {
    file: "ci/test/no-verdict.test.ts",
    rule: "When the hosted tests step fails, its report lists, before the log's last lines, every failed test and every file that failed to load, up to twenty, each with its file and name, the first non-empty line of its first error, and a replay through the step's own command, bun run test:hosted, with the run's seed, time zone and locale; more than twenty are counted with one replay for the whole run.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate.ts",
      "../src/implementation/gate/tests.ts",
      "../src/implementation/gate/steps.ts",
    ],
  },
  "gate-a-re-run-keeps-its-clock": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A run attempt's clock starts when that attempt was asked for: at the push for attempt 1, and at the attempt's own start for a later one, read once by the plan and handed down within the attempt. So for any attempt and any delay between the push and a re-run, the planner plans the same machines as for a first run at the same moment of its attempt.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/implementation/gate/attempt-clock.ts",
      "../src/implementation/gate/plan.ts",
      "../src/contracts/gate-paths.ts",
    ],
  },
  "gate-a-re-run-reads-its-own-reports": {
    file: "ci/test/no-verdict.test.ts",
    rule: "A run keeps every attempt's artifacts, and GitHub numbers them in no order a reader can rely on, so every artifact the gate makes inside a run is named for the attempt that made it, and each job reads them with its own attempt in the pattern: the gate and the proof read exactly this attempt's plan, step reports and journey reports, and the proof this attempt's evidence. A later attempt with fewer journey machines than an earlier one reads none of the earlier attempt's reports, the final gate report is never an input to a verdict or a proof, and no download needs a call to GitHub's API per artifact.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: ["../src/implementation/gate/run-artifacts.ts"],
  },
  "verdict-a-re-run-is-timed-from-its-own-start": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "The verdict command and the gate's late check time a run attempt from its clock: the push for attempt 1, and the attempt's own start for a re-run, which the timeline names as a re-run; with no stored report, a re-run is timed from the run's own start for that attempt. So a re-run is late only when it took longer than the requirement itself, never because of the time between the push and the re-run, and only a commit's first attempt is a sample of the verdict's time on the scoreboard, so a re-run neither counts as late nor replaces that time.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not call GitHub, and which answers belong to the asked commit is a pure function of those answers.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/implementation/gate/report.ts",
      "../src/implementation/scoreboard/adapters.ts",
    ],
  },
  "verdict-an-artifact-report-is-the-asked-attempts": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "When the verdict command reads a run's gate-report artifact, it uses it only if the report was made by the attempt the verdict is about; when the newest one left is another attempt's, it reads nothing and says that attempt's report is gone or was never made, naming GitHub's removal of earlier attempts' artifacts when every job is re-run, so a verdict never shows another attempt's causes as its own.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not call GitHub, and which answers belong to the asked commit is a pure function of those answers.",
    imports: ["../src/implementation/verdict.ts", "../src/contracts/gate.ts"],
  },
  "verdict-a-failure-that-does-not-follow-the-change-says-so": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "A failed verdict says what a reader needs to tell a broken change from an unreliable test. When a journey failed on head and the same commit's other gate run passed it with the same product commit and the same journey code, the cause says so, naming that run and its time, and calls the journey flaky until shown otherwise. When a test failed, the cause says at workspace level how the change relates to it: nothing when the test file itself changed; that the change touches the test's own workspace; that the workspace depends on the workspaces it names, which the change touches; that the change touches files outside every workspace, which any test can depend on; or that the change touches none of these, so the failure does not follow the change and is flaky until shown otherwise.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not call GitHub, and which answers belong to the asked commit is a pure function of those answers.",
    imports: ["../src/contracts/verdict.ts", "../src/implementation/gate/change-relation.ts"],
  },
  "verdict-no-verdict-says-what-resolves-it": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "The verdict command tells a run whose results could not be read from a run whose machines did not run, by the gate's annotation title: for the first it says the gate could not read its own results and that re-running the gate job judges them again; for the second it names, in the gate's words, that machines could not be prepared or could not build or start their product while nothing that ran failed, and that those machines have to run again, by a new push or the owner's re-run of the failed jobs, which is not a re-run of a failed test. Both are neither a pass nor a fail, and the proof status and comment for the second say the same.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not call GitHub, and which answers belong to the asked commit is a pure function of those answers.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
      "../src/implementation/gate/no-verdict.ts",
      "../src/implementation/proof-comment.ts",
    ],
  },
  "scoreboard-page-only-for-the-owner": {
    file: "ci/test/scoreboard-store.test.ts",
    rule: "The scoreboard's page is served only for a sign-in issued by the account's own sign-in, for the scoreboard's application, to the owner's address in any letter case; with no application configured it is served to no one.",
    whyNoSurface:
      "Only Cloudflare Access issues these sign-ins, in front of the deployed store; a test cannot sign in as the owner or reach the store behind Access.",
    imports: ["../src/contracts/scoreboard-store.ts"],
  },
  "verdict-only-for-the-asked-commit": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "The verdict the tool prints is for the commit asked about and no other: a stored report or the run's gate report artifact is read only when its head commit is that commit and its run is the gate job's run, and a newer push to the pull request before the gate job finishes ends the wait as superseded, naming the new head, never as that head's verdict; a head GitHub showed before the asked push is not newer.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not call GitHub, and which answers belong to the asked commit is a pure function of those answers.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
    ],
  },
  "verdict-outcome-from-the-gate-job": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "The gate job, the required check, decides: a cancelled job or a cancelled run that did not pass is superseded; a job that ended neither passing nor failing gives no verdict; a pass is inconclusive when the proof says so and a pass otherwise; a failure is no verdict when the job could not read its results; otherwise it is decided from the stored report, else from the run's gate report artifact: a fail when they name a cause; with neither, a fail when the job's annotations name a cause; each outcome exits with its own stable code.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not call GitHub, and the outcome is a pure function of those answers.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
    ],
  },
  "verdict-one-entry-per-cause": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "A failure has one entry per cause: each failing blocking step not already named by its tests or head journeys, each failed test, each failed journey on the head with a command that replays it alone, one for each head machine whose journeys did not run; at most twenty are printed, with one line saying how many more; non-blocking steps and passing items print nothing, so a pass prints the same few lines however many journeys ran.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not call GitHub, and what is printed is a pure function of the stored report.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
    ],
  },
  "verdict-no-fail-without-a-cause": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "A failing gate is reported as a fail, which tells the agent to fix its change, only when the tool has read at least one cause: from the stored report, the run's gate report artifact, or the gate job's annotations. When none of them names a cause, the outcome is no verdict (exit 4) and the next step says nothing points at the code and to open the run and tell the owner. A report that gives the push time measures the timeline from the push.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not call GitHub, and the outcome is a pure function of those answers.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
    ],
  },
  "verdict-stored-report-only-with-its-hash": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "A stored proof's manifest names the gate's full report as a bundle file with its SHA-256 and size; the tool reads that file only when its hash and size are exactly the manifest's, it decodes as the gate's report, and its commit and run are the proof's own. Otherwise no cause is read from the store, and a report that is read gives the timeline its push time.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not read the store, and whether a fetched file is the one the manifest names is a pure function of the file, its digest and the manifest.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
    ],
  },
  "verdict-answer-from-the-asked-run": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "When one commit has a gate run for its pull request and a gate run for a push to its branch, the tool answers from the run of the asked event alone: pull_request when the commit is a pull request's head unless push is asked, push otherwise. Only that run's gate check counts; while it has none, or it has not finished, the tool waits or reports the run as not finished, never the other run's verdict, and the output names the event of the run it read.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not call GitHub, and which run's check and proof belong to the answer is a pure function of those answers.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
    ],
  },
  "verdict-proof-of-the-asked-run": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "When both runs posted proof statuses on one commit, the proof read is the asked run's: a status that points at a run is used only when it is the asked run, and a stored proof found to belong to the other run is skipped for the next status, so the other run's stored proof is read at most once and never answers.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not call GitHub, and which run's check and proof belong to the answer is a pure function of those answers.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
    ],
  },
  "verdict-github-outage-ends-with-the-bound": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "While GitHub keeps failing transiently, the read is tried again, spaced by the wait's own interval, exactly as long as another attempt still fits the wait's bound; then the wait ends saying since when GitHub has not answered and how many attempts were made.",
    whyNoSurface:
      "The tool's surface is GitHub's live answers; a test may not call GitHub, and when a failing read stops being tried is a pure function of the outage, the interval and the bound.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
    ],
  },
  "verdict-github-hiccups-do-not-end-a-wait": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "When GitHub answers a read with a 5xx, a 429, a 403 for the rate limit, or no answer at all (a dropped connection or a timeout), the read is tried again within the wait's bound; the outage is reported once, from its first failure, and counts every attempt. Any other answer (401, 404, a 403 with another reason) ends the wait at once as GitHub's answer.",
    whyNoSurface:
      "The tool's surface is GitHub's live answers; a test may not call GitHub, and whether a failed read is tried again is a pure function of the answer, the outage so far and the time.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
    ],
  },
  "verdict-wait-is-bounded": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "While the gate job has not finished, the tool waits until --max has passed since it started and then gives up, printing the command that resumes the wait for the same commit and pull request; it never gives up earlier and never reports an unfinished job as a verdict.",
    whyNoSurface:
      "The wait's decision at each look is a pure function of the answers and the time; the loop around it only sleeps the fixed interval.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
    ],
  },
  "proof-reading-claims-from-the-map": {
    file: "ci/test/proof-reading.test.ts",
    rule: "The behaviors a change claims are the behaviors whose line in the journeys coverage of the contract diff it adds, changes or removes: a behavior with an added line and no removed one is added, with both is changed, with only a removed one is removed; the proof the map names is the line's journeys, its blocked reason, or none; table rows and every other surface claim nothing.",
    whyNoSurface:
      "The proof page and the tool read the stored proof from the proof store; a test may not read the store, and what a proof shows is a pure function of its manifest, the gate's report and the contract diff.",
    imports: [
      "../src/contracts/proof-reading.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/gate.ts",
    ],
  },
  "proof-reading-unproven-claims-named": {
    file: "ci/test/proof-reading.test.ts",
    rule: "A claimed behavior is proven only when a journey the map names for it passed on the head with every checkpoint passing and no tree moving where the plan expected it to stay, or a listed test whose break was proven verifies it. It has failed when such a journey failed or moved unexpectedly. Every other claimed behavior is unproven and is named on the unproven line. The outcome is failure when anything failed or moved unexpectedly or a head journey did not pass, else unproven when any claim is unproven, else proven, each with its stable exit code.",
    whyNoSurface:
      "The proof page and the tool read the stored proof from the proof store; a test may not read the store, and what a proof shows is a pure function of its manifest, the gate's report and the contract diff.",
    imports: [
      "../src/contracts/proof-reading.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/gate.ts",
    ],
  },
  "proof-reading-tests-are-one-mapping": {
    file: "ci/test/proof-reading.test.ts",
    rule: "Tests prove a behavior through one mapping from the gate's report: when the report lists a change's tests with the behavior each verifies and whether its break was proven, a test with a proven break proves its behavior; a test whose break is not proven, or a behavior no test names, stays unproven with that reason; and while the report lists no tests the reason says so.",
    whyNoSurface:
      "The proof page and the tool read the stored proof from the proof store; a test may not read the store, and what a proof shows is a pure function of its manifest, the gate's report and the contract diff.",
    imports: [
      "../src/contracts/proof-reading.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/gate.ts",
    ],
  },
  "proof-reading-bounded-for-any-proof": {
    file: "ci/test/proof-reading.test.ts",
    rule: "What the tool prints stays within a fixed number of lines for any number of claimed behaviors, journeys and surfaces: at most twenty claims, twelve moved journeys and twelve surfaces, each with a count of the rest, and the unproven line names the first twenty and counts the others.",
    whyNoSurface:
      "The proof page and the tool read the stored proof from the proof store; a test may not read the store, and what a proof shows is a pure function of its manifest, the gate's report and the contract diff.",
    imports: [
      "../src/contracts/proof-reading.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/gate.ts",
    ],
  },
  "surface-snapshots-do-not-depend-on-speed": {
    file: "ci/test/surface-clock.test.ts",
    rule: "While the surface snapshots are recorded, a host starts and answers its probes on one clock on which a sleep fires only when the request being probed makes it and its duration is a declared long poll. A job the host repeats therefore runs once, whether the machine takes seconds or minutes, and a handler that kept the context it was built in still answers a long poll, without waking a background job that sleeps just as long.",
    whyNoSurface:
      "The clock belongs to the program that records the snapshots, not to the product. On real time a job repeated every 10 seconds ran again only on a slow machine, and what it read was recorded as settings of the product, so the same commit passed or failed the snapshot check by how busy the machine was.",
    imports: ["../src/implementation/surface/probe-clock.ts", "../testing/surface-host.ts"],
  },
  "docs-surface-lists-generated-pages-from-their-manifest": {
    file: "ci/test/surface-sites.test.ts",
    rule: "The docs surface lists every page apps/docs/reference/pages.json names exactly once, as generated, beside the content pages and public files, and gives the same listing whether or not a build has left copies of those pages in content/.",
    whyNoSurface:
      "The listing is an input of the surface snapshot itself. The docs build writes those pages into content/ without tracking them, so a listing read from the disk alone would differ between a clean checkout and one that has built the docs, and no journey reads the snapshot.",
    imports: ["../src/implementation/surface/sites.ts"],
  },
  "app-outbound-private-network-only-for-listed-origins": {
    file: "packages/sdk/test/app-egress.test.ts",
    rule: "With private addresses closed, an app's request goes out on the network that reaches private addresses only when its whole origin is one a self-host operator lists, and then with redirect: manual; a private address in any spelling, the metadata address, or a listed host under another scheme or port is refused with NetworkRefused (private_address) and sent nowhere; with Cloud's empty list nothing goes out on that network; any other name goes out only on the public-only network.",
    whyNoSurface:
      "Which network a request leaves on is invisible to app code when the destination answers, and under the test's egress guard a private address sent on either network fails the same way; the routing over every spelling and list can only be stated over the outbound.",
    imports: ["../src/implementation/credential-handles.ts"],
  },
  "app-outbound-private-network-never-follows-redirects": {
    file: "packages/sdk/test/app-egress.test.ts",
    rule: "A redirect a listed private origin answers is returned to the app as it came, never followed on the network that reaches private addresses, and the app's next hop to an unlisted private address (another port or scheme, a name for the same address, an IPv4-mapped spelling, the metadata address or another private address) is refused with NetworkRefused (private_address) without being sent.",
    whyNoSurface:
      "A redirect followed inside the outbound and one refused there both fail under the test's egress guard; whether the private network itself followed it can only be seen at the outbound.",
    imports: ["../src/implementation/credential-handles.ts"],
  },
  "prepared-statements-send-what-hyperdrive-accepts": {
    file: "apps/hosted/cloud/test/prepared-statement-wire.test.ts",
    rule: "A Cloud database pool that prepares its statements names a statement only when its parameters hold at most 64 KB, sends a larger one unnamed, and never sends Close, even after a statement fails; with or without pipelined statement groups.",
    whyNoSurface:
      "Cloudflare Hyperdrive exists only in a deployed Cloud: it refuses Close and answers a named statement of a few megabytes with a second ParseComplete, which broke saving a large approval. A local host has no Hyperdrive, so only the messages sent can be checked.",
    imports: [
      "../src/implementation/sql-tracing.ts",
      "../src/infrastructure/database.ts",
      "../testing/recording-postgres.ts",
    ],
  },
  "large-tables-vacuum-at-a-set-pace": {
    file: "apps/hosted/cloud/test/vacuum-pace.test.ts",
    rule: "Every Cloud deploy gives the large, busy tables a slower autovacuum (the tool call log and its accounts, the tool search index, scheduled runs and refresh tokens), leaves their overflow storage at the server's pace, and changes neither a table with an autovacuum setting of its own nor any other table.",
    whyNoSurface:
      "No answer changes. Only the database's disk load during a vacuum does, which a small local database does not show.",
    imports: ["../src/implementation/vacuum-pace.ts", "../testing/scratch-postgres.ts"],
  },
  "setting-a-vacuum-pace-never-stops-a-vacuum": {
    file: "apps/hosted/cloud/test/vacuum-pace.test.ts",
    rule: "A deploy that finds one of those tables being vacuumed leaves the vacuum running, holds up no read or write, finishes without the pace, and the next deploy sets it.",
    whyNoSurface:
      "It takes an autovacuum running at the moment of a deploy, which no surface can arrange.",
    imports: ["../src/implementation/vacuum-pace.ts", "../testing/scratch-postgres.ts"],
  },
  "app-address-status-is-saved-for-any-number-of-organizations": {
    file: "apps/hosted/cloud/test/app-domain-records.test.ts",
    rule: "Cloud saves the app address status of every organization in groups, and skips an organization that was removed in the meantime.",
    whyNoSurface:
      "A surface shows the status of one organization. The test saves the statuses of many in a real Postgres.",
    imports: ["../src/implementation/app-domain-records.ts", "../testing/scratch-postgres.ts"],
  },
  "app-address-status-groups-are-saved-independently": {
    file: "apps/hosted/cloud/test/app-domain-records.test.ts",
    rule: "When one group of app address statuses is not saved, the groups before and after it are, the run reports it, and the next run saves the rest.",
    whyNoSurface:
      "No surface shows which statuses were saved together. The test reads them from a real Postgres.",
    imports: ["../src/implementation/app-domain-records.ts", "../testing/scratch-postgres.ts"],
  },
  "app-address-runs-read-dns-once": {
    file: "apps/hosted/cloud/test/app-domain-passes.test.ts",
    rule: "A run of the app address job reads the zone's DNS records once for all of its groups, adds and removes only the addresses of organizations that changed, and leaves every other record alone.",
    whyNoSurface:
      "No surface shows how often the job reads the zone. The test runs it against a DNS service in memory.",
    imports: ["../src/implementation/app-domain-stack.ts", "../testing/dns-zone.ts"],
  },
  "sessions-and-events-connect-under-one-name": {
    file: "apps/hosted/cloud/test/database-connection-name.test.ts",
    rule: "Every MCP session object and every Worker event opens its Cloud database connections with the same startup parameters, the application name among them.",
    whyNoSurface:
      "Answers are the same either way. When a pooled server connection passes between clients whose names differ, PgBouncer sends Postgres a SET application_name before the next transaction, which only the database's statement counts show.",
    imports: [
      "../src/infrastructure/database.ts",
      "../src/infrastructure/invocation-database.ts",
      "../src/infrastructure/object-database.ts",
      "../testing/recording-postgres.ts",
    ],
  },
  "traced-statements-keep-their-text": {
    file: "apps/hosted/cloud/test/sql-tracing.test.ts",
    rule: "Where query plans are reused, SQL tracing sends a statement to Postgres with the same text in every trace; elsewhere each sampled statement carries its own trace comment.",
    whyNoSurface:
      "Answers are the same either way. Text that differs per trace makes the connection poolers prepare, and Postgres plan, every statement again, which only the database's CPU shows.",
    imports: ["../src/implementation/sql-tracing.ts", "fumadb-effect/pglite"],
  },
  "cache-prefetch-session-linearizable": {
    file: "packages/sdk/test/cache-prefetch.test.ts",
    rule: "A cache prefetch session serves matching multi-key reads and fresh non-refresh acquires from its prefetched snapshot, invalidates keys on misses, expiry or refresh, clears the snapshot on any mutating cache command, ignores snapshots from another namespace, and emits one bounded ordered hint only when observed keys differ from the prefetched set.",
    whyNoSurface:
      "Cache prefetching is an internal host optimization invisible on product surfaces when correct; stale-read invalidation and hint bounding across arbitrary command sequences can only be asserted directly on the prefetch session.",
    imports: ["../src/contracts/cache-prefetch.ts"],
  },
  "tool-outline-matches-each-listing": {
    file: "packages/sdk/test/tool-outline.test.ts",
    rule: "An outline of several targets lists, for each target, the first tools that listing the target alone returns under the same scopes and router, in the same order, and counts the rest; its tools keep their name and read-only flag, and the first described ones also their argument names in order and their required list. A target whose listing is gone or belongs to another app is reported missing and lists nothing. An app's description comes with the outline only for a target that lists a tool under its scopes, cut to the length asked for, and is left out when Postgres cannot read it.",
    whyNoSurface:
      "tools/list shows the outline as one app's tool, already shortened, so it cannot show that the batched read and each app's own listing agree for every grant; the batch exists to cost the shared Postgres less.",
    imports: [
      "../src/contracts/shared.ts",
      "../src/contracts/tools.ts",
      "../src/implementation/host-crypto.ts",
      "../src/implementation/storage.ts",
      "../src/implementation/tool-search.ts",
      "fumadb-effect/pglite",
    ],
  },
  "app-worker-named-by-host-modules": {
    file: "packages/sdk/test/app-worker-name.test.ts",
    rule: "The name an app Worker or an app's database copy is loaded under covers the bridge and network modules the host loads beside the app. A host release that changes them loads every copy again on its next call. The app's data has a fixed name of its own and is not affected.",
    whyNoSurface: "An app answers the same before and after it is loaded again.",
    imports: [
      "../src/implementation/app-runner.ts",
      "../src/implementation/app-network.ts",
      "../src/implementation/worker-bridge.ts",
      "@executor-js/app-data/cloudflare",
      "node:crypto",
    ],
  },
  "remote-session-stays-with-its-client-session": {
    file: "packages/sdk/test/app-remote-sessions.test.ts",
    rule: "A remote MCP session that an app's code keeps between calls is used only by calls of the client session that opened it, whichever version of the apps framework the app was built with. The app holds a random handle, never the session's id. For any other call the app is told the session is unknown, as a server says it, and opens one.",
    whyNoSurface:
      "Which remote session a call goes on is decided inside the app's runtime and seen only by the remote server; a journey reaches one through a single client.",
    imports: ["../src/implementation/app-network.ts"],
  },
  "remote-session-kept-between-turns": {
    file: "packages/sdk/test/app-remote-sessions.test.ts",
    rule: "Client sessions that take turns on one app each go on the remote session they opened at that address with the same account and headers, so taking turns opens no more sessions and loses nothing a server remembers.",
    whyNoSurface:
      "Which remote session a call goes on is decided inside the app's runtime and seen only by the remote server; a journey reaches one through a single client.",
    imports: ["../src/implementation/app-network.ts"],
  },
  "remote-session-kept-per-account": {
    file: "packages/sdk/test/app-remote-sessions.test.ts",
    rule: "When a call holds several accounts, the account whose credential a request sends decides which remote session it goes on, and each account keeps its own.",
    whyNoSurface:
      "Which remote session a call goes on is decided inside the app's runtime and seen only by the remote server; a journey reaches one through a single client.",
    imports: ["../src/implementation/app-network.ts"],
  },
  "uncertain-remote-session-not-used": {
    file: "packages/sdk/test/app-remote-sessions.test.ts",
    rule: "When the host cannot tell which account a request uses, or the request is for another server, it goes only on a remote session its own call opened. A call never ends a session of another client session.",
    whyNoSurface:
      "Which remote session a call goes on is decided inside the app's runtime and seen only by the remote server; a journey reaches one through a single client.",
    imports: ["../src/implementation/app-network.ts"],
  },
  "remote-session-in-use-not-ended": {
    file: "packages/sdk/test/app-remote-sessions.test.ts",
    rule: "While a call that sent a request on a remote MCP session is running, no other call's request to end that session leaves the app's runtime, whichever version of the apps framework the app was built with. The other call is answered at once.",
    whyNoSurface:
      "An agent sees only that its call failed after 30 seconds, which a slow server causes as well; the request that ends the session is seen only by the remote server.",
    imports: ["../src/implementation/app-network.ts"],
  },
  "refused-remote-tool-call-sent-once": {
    file: "packages/sdk/test/app-remote-sessions.test.ts",
    rule: "On Cloud, when a remote MCP server answers 401 or 403 to a tool call and the app repeats that call on another session with the same account, the app is given the refusal and the server does not get the call again. Each refusal answers one repeat. Other requests, a different tool call, the same one with another account, a later retry and the next call are sent.",
    whyNoSurface:
      "Only apps built with apps 0.0.1-beta.149 to 0.0.1-beta.164 repeat a refused call, and a journey builds its apps with the current one. Only the remote server sees the repeat.",
    imports: ["../src/implementation/app-network.ts"],
  },
  "closed-remote-session-ended": {
    file: "packages/sdk/test/app-remote-sessions.test.ts",
    rule: "A remote MCP session an app closes is ended at the server: at once when no other call is on it, otherwise as soon as the last of them ends, whether it succeeds, fails or leaves its answer unread.",
    whyNoSurface: "Only the remote server sees which of its sessions are still open.",
    imports: ["../src/implementation/app-network.ts"],
  },
  "plain-credential-stays-with-its-origin": {
    file: "packages/sdk/test/app-fetch-redirects.test.ts",
    rule: "A credential an app holds as its plain value stays with the origin it was configured for. At another origin a redirected fetch keeps a fixed list of headers and no body; a redirect that needs the body there is returned to the app.",
    whyNoSurface:
      "A journey can redirect one request, but not cover every status, header name and body, and an app sees only the final answer.",
    imports: ["../src/implementation/app-network.ts"],
  },
  "plain-credential-stays-with-its-origin-in-addresses": {
    file: "packages/sdk/test/app-fetch-redirects.test.ts",
    rule: "The same holds for a credential in the query, path or userinfo of a redirect's address. The error names the address without it.",
    whyNoSurface:
      "A journey can redirect one request, but not cover every form of an address, and an app sees only the final answer.",
    imports: ["../src/implementation/app-network.ts"],
  },
  "plain-credential-stays-with-its-origin-across-chains": {
    file: "packages/sdk/test/app-fetch-redirects.test.ts",
    rule: "The same holds across a chain of redirects. Userinfo in a redirect is not used.",
    whyNoSurface:
      "A journey can redirect one request, but not cover every form of an address, and an app sees only the final answer.",
    imports: ["../src/implementation/app-network.ts"],
  },
  "app-redirect-error-contacts-no-second-address": {
    file: "packages/sdk/test/app-redirect-error.test.ts",
    rule: 'Whatever apps version an app was built with, its request with redirect: "error" ends in a TypeError when the service redirects it, for every redirect status and form of the request, also when the app network refuses the redirect itself because its address holds an account\'s credential. Nothing is sent to the address the service named.',
    whyNoSurface: "Only the service at the second address sees whether anything reached it.",
    imports: ["../testing/redirected-app.ts"],
  },
  "app-redirect-error-answers-arrive": {
    file: "packages/sdk/test/app-redirect-error.test.ts",
    rule: "Such a request reaches the service once, with its method, headers and body, and gives the app the answer when there is no redirect.",
    whyNoSurface:
      "A journey can send one request, but not cover every form of a request an app can write.",
    imports: ["../testing/redirected-app.ts"],
  },
  "app-redirect-other-modes-unchanged": {
    file: "packages/sdk/test/app-redirect-error.test.ts",
    rule: "A request that asks to follow redirects follows them, and one that asks for the redirect itself gets it, whatever form the app writes the request in. The mode counts as it is when the request is made. A request's constructor is the app's Request.",
    whyNoSurface:
      "A journey can send one request, but not cover every form of a request an app can write.",
    imports: ["../testing/redirected-app.ts"],
  },
  "proxied-credential-stays-with-declared-hosts": {
    file: "packages/sdk/test/proxied-redirects.test.ts",
    rule: "A credential the proxy placed stays with the hosts its provider declares, also in the address of a redirect, which the proxy then answers with a refusal.",
    whyNoSurface:
      "A journey can redirect one request, but not cover every form of an address, and an app sees only the final answer.",
    imports: ["../src/implementation/credential-handles.ts"],
  },
  "proxied-challenge-is-whole-or-absent": {
    file: "packages/sdk/test/proxied-challenges.test.ts",
    rule: "An app gets the `WWW-Authenticate` values of a service's answer exactly as sent when together they take at most 8,192 characters, and none of them otherwise. The status, the other headers and the body or connection are the same either way. An answer that switches protocols without a connection and with longer values reaches the app as a 502.",
    whyNoSurface: "An app shows what it made of an answer, not the header it read.",
    imports: ["../src/implementation/credential-handles.ts"],
  },
  "proxied-redirect-passes-unchanged": {
    file: "packages/sdk/test/proxied-redirects.test.ts",
    rule: "Any other redirect reaches the app unchanged, including one to a signed address on another host.",
    whyNoSurface:
      "A journey can redirect one request, but not cover every form of an address, and an app sees only the final answer.",
    imports: ["../src/implementation/credential-handles.ts"],
  },
  "same-origin-redirect-keeps-the-request": {
    file: "packages/sdk/test/app-fetch-redirects.test.ts",
    rule: "For the same app, a 307 or 308 within the origin, or to the https form of the same host, keeps the method, custom headers and body.",
    whyNoSurface:
      "A journey can redirect one request, but not cover every status, header name and body, and an app sees only the final answer.",
    imports: ["../src/implementation/app-network.ts"],
  },
  "handles-keep-platform-redirects": {
    file: "packages/sdk/test/app-fetch-redirects.test.ts",
    rule: "An app that holds only credential handles uses the platform's own redirects. A header that carries a handle is kept on a redirect to another origin, because the proxy checks its host on every request.",
    whyNoSurface:
      "A journey can redirect one request, but not cover every status, header name and body, and an app sees only the final answer.",
    imports: ["../src/implementation/app-network.ts"],
  },
  "listing-icon-inputs-ignore-only-listing-words": {
    file: "packages/sdk/test/listing-icon-inputs.test.ts",
    rule: "A listing takes another build's icon only when that build's code is the published code apart from the listing's own words: two sources compare the same when they differ only in the root README.md, package.json's name, description or executor.title, package.json key order, or ui/public/ files, which builds never load; any other code file, any other package.json field and any other field of its executor block make them differ.",
    whyNoSurface:
      "Which edits keep a listing's icon is decided inside publishing, and a surface shows only the icon it settled on for one pair of commits; the comparison over arbitrary words can only be asserted directly.",
    imports: ["../src/contracts/source.ts", "../src/implementation/listing-icon.ts"],
  },
  "cloud-mcp-roots-without-session": {
    file: "apps/hosted/cloud/test/mcp-sessionless.test.ts",
    rule: "After authentication and grant checks, Cloud refuses a roots list change that names no session exactly as the MCP transport does, for every protocol version and approval mode, without forwarding it to a Durable Object. One the transport might accept, or refuse for a reason the gateway does not know, is forwarded.",
    whyNoSurface:
      "The wire response is identical whether the gateway or the session object refuses the notification. Only a count of object fetches shows whether they can queue behind one another.",
    imports: [
      "../src/implementation/mcp-forward.ts",
      "../src/implementation/mcp-sessionless.ts",
      "@executor-js/hosted-server",
      "effect/ai",
      "effect/http",
    ],
  },
  "cloud-mcp-session-store-restores-earlier-rows": {
    file: "apps/hosted/cloud/test/mcp-session-store.test.ts",
    rule: "A session row Cloud's MCP session store wrote on Effect 4.1.4, the negotiated initialize payload as Effect 4.1.4 encoded it and the level the client set, under the key for its elicitation mode, restores when a request names its session id: the request is answered as that session's, and the row is kept.",
    whyNoSurface:
      "A stored row restores only after a session object loses its memory, on eviction or deploy, and only rows written by the previous Effect release show whether the upgrade still reads them; a surface run writes its rows with the release under test.",
    imports: ["../src/infrastructure/mcp-session-store.ts", "effect/ai", "effect/http"],
  },
  "cloud-mcp-session-store-rows-read-by-earlier-release": {
    file: "apps/hosted/cloud/test/mcp-session-store.test.ts",
    rule: "A session row Cloud's MCP session store writes keeps the time of last use as `at` and the session as `session`, the two fields the release before `usedAgain` reads, so a deploy that goes back to it still restores the session.",
    whyNoSurface:
      "Only a deploy of the earlier release over rows written by this one shows it, and a surface run has one release.",
    imports: ["../src/infrastructure/mcp-session-store.ts", "effect/ai", "effect/http"],
  },
  "cloud-mcp-session-store-expires-idle-sessions": {
    file: "apps/hosted/cloud/test/mcp-session-store.test.ts",
    rule: "A stored session last used more than seven days ago is not restored: the request that names it gets 404 and its row is deleted. Counting that request as use never makes the session current again first.",
    whyNoSurface: "A surface run would have to leave a session unused for seven real days.",
    imports: ["../src/infrastructure/mcp-session-store.ts", "effect/ai", "effect/http"],
  },
  "cloud-session-connections-close-after-a-minute": {
    file: "apps/hosted/cloud/test/session-window.test.ts",
    rule: "A session object on Cloud with no waiting program opens one connection pool for its requests, keeps it usable for as long as a request runs, starts the 60 s again with every request, and closes it 60 s after the last one ends.",
    whyNoSurface:
      "Answers are the same whether the pool was kept or opened again. An open connection keeps the object in memory, which only Cloudflare's bill and the time the next request takes show.",
    imports: ["../testing/session-object.ts"],
  },
  "cloud-waiting-programs-outlive-late-alarms": {
    file: "apps/hosted/cloud/test/session-window.test.ts",
    rule: "While a program waits, its session object keeps a database connection open past the 60 s after the last request, so the program resumes with its variables after 14 minutes when the object's alarms come 45 s late, three minutes late or never. The test plays Cloudflare, which lets a connection keep an object in memory for its first 15 minutes; the pool, the MCP server, the stores and the alarm set while a program exists are the product's.",
    whyNoSurface:
      "Cloudflare decides when an alarm comes and when an object leaves memory, and a surface run would have to wait 14 real minutes.",
    imports: ["../testing/session-object.ts"],
  },
  "cloud-waiting-programs-hold-with-a-new-connection": {
    file: "apps/hosted/cloud/test/session-window.test.ts",
    rule: "The connection that keeps a waiting program's session object in memory is opened when the 60 s after the last request end, never one that requests used before. So a program that starts to wait after 20 minutes of requests on one connection resumes after 14 minutes with no alarm at all.",
    whyNoSurface:
      "Cloudflare stops keeping an object in memory for a connection older than 15 minutes, and a surface run would have to wait half an hour to see it.",
    imports: ["../testing/session-object.ts"],
  },
  "cloud-waiting-programs-replace-a-lost-connection": {
    file: "apps/hosted/cloud/test/session-window.test.ts",
    rule: "When the connection of a waiting program's session object is closed from the other side, the object opens another within 30 s.",
    whyNoSurface:
      "No client can close that connection, and the program looks the same until an alarm is late.",
    imports: ["../testing/session-object.ts"],
  },
  "cloud-session-connections-close-after-the-last-program": {
    file: "apps/hosted/cloud/test/session-window.test.ts",
    rule: "With several waiting programs, a session object keeps a connection until the last one ends, however it ends: answered, denied, cancelled, failed, interrupted by its client, or expired without a request. It closes the connection 60 s later.",
    whyNoSurface:
      "Answers are the same whether the connection closed or not. One that stays open for nothing shows only on Cloudflare's bill.",
    imports: ["../testing/session-object.ts"],
  },
  "cloud-waiting-programs-hold-their-object": {
    file: "apps/hosted/cloud/test/session-window.test.ts",
    rule: "After each request and each alarm, a session object with a program sets an alarm at most 30 s ahead. When the database refuses connections, that alarm alone keeps the object in memory, and a program waiting for approval resumes with its variables ten minutes later. Once the program ends no further alarm is set, and the object leaves memory within 100 s. The test plays Cloudflare's eviction and delivers the alarm on time.",
    whyNoSurface:
      "A surface run would have to stop the database for ten real minutes, and only Cloudflare's bill shows an object that stays in memory for nothing.",
    imports: ["../testing/session-object.ts"],
  },
  "cloud-ended-approvals-outlive-eviction": {
    file: "apps/hosted/cloud/test/session-window.test.ts",
    rule: "A session object that leaves memory still knows for a day how the 4,096 approvals that ended last had ended, whenever they were issued. So answering one of them late gets the same reason before and after.",
    whyNoSurface:
      "Cloudflare decides when an object leaves memory, and a surface run would have to wait 15 minutes for an approval to expire.",
    imports: ["../testing/session-object.ts"],
  },
  "cloud-ends-are-forgotten-in-order": {
    file: "apps/hosted/cloud/test/session-window.test.ts",
    rule: "When the stored record of approvals is pruned, the ones that ended first go first, in the order in which they ended, also within one millisecond. Records from an earlier version that do not say when they ended go before those that do. Open approvals are never pruned and do not count.",
    whyNoSurface:
      "Only a client that answers thousands of approvals within 15 minutes could tell, and the order within a millisecond cannot be steered from outside.",
    imports: ["../testing/approval-store.ts"],
  },
  "cloud-sessions-continue-after-eviction": {
    file: "apps/hosted/cloud/test/session-window.test.ts",
    rule: "A session object with no unfinished program leaves memory 60 s after its last request, when its database connection closes and nothing else is pending, and the next request with the same session id is answered by a new activation from the stored session.",
    whyNoSurface:
      "Cloudflare decides when an object leaves memory, and a client cannot tell a new activation from the old one.",
    imports: ["../testing/session-object.ts"],
  },
  "cloud-sessions-in-use-stay-stored": {
    file: "apps/hosted/cloud/test/session-window.test.ts",
    rule: "A session object stores the 2,048 sessions opened last and, counted apart, the 2,048 used again last, and at most 64 more between two clean-ups. So a client that opens thousands of sessions through one session object does not push out one it used again, and that one continues after the object restarts.",
    whyNoSurface:
      "Only a restart of the object shows which sessions it stored, and Cloudflare decides when that happens.",
    imports: ["../src/infrastructure/mcp-session-store.ts", "../testing/session-object.ts"],
  },
  "cloud-sessions-in-use-keep-their-place": {
    file: "apps/hosted/cloud/test/session-window.test.ts",
    rule: "Storing a session again, as a change of its log level does, keeps it counted among the sessions used again. So the change does not put it back among the sessions only opened, where thousands of new ones could push it out.",
    whyNoSurface:
      "Only a restart of the object shows which sessions it stored, and Cloudflare decides when that happens.",
    imports: ["../src/infrastructure/mcp-session-store.ts", "../testing/session-object.ts"],
  },
  "cloud-sessions-with-a-request-stay-stored": {
    file: "apps/hosted/cloud/test/session-window.test.ts",
    rule: "A session object never drops the stored session of a request that is still running, however many sessions open meanwhile, and counts it as used again. So a session whose first call was running when the object restarted continues, also when the client opens another session first.",
    whyNoSurface:
      "Cloudflare decides when an object restarts, and a surface run cannot place that inside a call.",
    imports: ["../testing/session-object.ts"],
  },
  "mcp-older-clients-read-links-in-place": {
    file: "packages/mcp/test/older-client-answers.test.ts",
    rule: "A client on MCP 2025-03-26, which has no resource links, gets every completed answer. Data shaped like a resource link stays whole where the tool put it, in the answer's JSON text, and images, audio and embedded resources beside it still arrive as their own blocks. Clients on later revisions get the link as a resource_link block.",
    whyNoSurface:
      "The MCP clients our surfaces drive negotiate a later revision, so none of them can show what a client on 2025-03-26 receives. The test speaks that revision to the MCP handler.",
    imports: ["../testing/older-client-answers.ts"],
  },
  "mcp-older-clients-read-app-links-as-text": {
    file: "packages/mcp/test/older-client-answers.test.ts",
    rule: "A resource link that an app puts in its own tool's content or in a prompt reaches a client on MCP 2025-03-26 as text with every field, and clients on later revisions as a resource_link block.",
    whyNoSurface:
      "The MCP clients our surfaces drive negotiate a later revision, so none of them can show what a client on 2025-03-26 receives. The test speaks that revision to the MCP handler.",
    imports: ["../testing/older-client-answers.ts"],
  },
  "mcp-media-content-copy-on-write": {
    file: "packages/mcp/test/media-content.test.ts",
    rule: "executionResultContent returns the original object untouched without cloning when no media block is present, lifts and deduplicates valid media blocks without mutating the input, and preserves own `__proto__` properties safely.",
    whyNoSurface:
      "Referential identity when no media is present and own `__proto__` descriptor preservation are internal allocation and safety invariants of the MCP result formatter not observable through HTTP JSON responses.",
    imports: ["../src/contracts/media.ts"],
  },
  "mcp-tool-mode-outside-oauth-address": {
    file: "packages/mcp-auth/test/tool-mode.test.ts",
    rule: "For every approval mode, connection and parameter order, an MCP URL's single valid tool_mode is named by namedToolMode and leaves the URL's OAuth address, its RFC 8707 resource and its resource metadata URL exactly as without it; a resource that carries tool_mode is no grant target; and a repeated or unknown tool_mode makes the URL no MCP address at all.",
    whyNoSurface:
      "An MCP client reads its OAuth resource from the resource metadata and never sends the URL it was given to the authorization server, so a tool mode that leaked into the address shows only as seeded OAuth resources, audiences and refused sign-ins across the whole product of approval modes, connections and tool modes, which no handful of requests samples.",
    imports: ["../src/index.ts", "@executor-js/mcp/tool-mode"],
  },
  "mcp-grant-tool-mode-resolution": {
    file: "packages/mcp-auth/test/tool-mode.test.ts",
    rule: "A grant's tool mode is the one its record holds, else its connection's, else optimized; an API, desktop or retired app-server grant that records a tool mode is refused; and a sign-in through a connection that picks the connection's own tool mode, or none, records none and follows the connection's later changes, while any other pick is kept.",
    whyNoSurface:
      "Whether a grant follows its connection or keeps its own pick differs only after the connection's tool mode later changes, and across every pairing of recorded, connection and chosen modes; a surface run would sign in through the browser consent page once per pairing.",
    imports: ["../src/index.ts"],
  },
  "mcp-client-family-of-name": {
    file: "packages/mcp-auth/test/tool-mode.test.ts",
    rule: "clientFamilyOfName maps each known MCP client's name, in any letter case, to its family (Antigravity and agy to antigravity), and any other name to other.",
    whyNoSurface:
      "Client families feed analytics attributes and the consent page's defaults, neither of which a product response states for an arbitrary client name.",
    imports: ["@executor-js/mcp/tool-mode"],
  },
  "mcp-tool-surface-legacy-unchanged": {
    file: "packages/mcp/test/tool-surface.test.ts",
    rule: "Legacy mode, an executor-cli client under optimized, a grant with no apps of its own, and a grant whose app list cannot be read receive exactly the generic tools, their original descriptions, and the host's own instructions unchanged, from initialize and from a sessionless 2026-07-28 server/discover, and cannot call a router by name.",
    whyNoSurface:
      "The full product of mode, client family, app count, and naming collisions cannot be sampled by a few journey requests, and the shipped hosts have no apps to show it with.",
    imports: ["../src/index.ts", "@executor-js/sdk/core"],
  },
  "mcp-tool-surface-follows-mode-and-client": {
    file: "packages/mcp/test/tool-surface.test.ts",
    rule: "Per-app and optimized modes list one router tool per authorized app (except executor-cli under optimized, which stays legacy); all-tools lists every <slug>_<tool> direct tool exactly once across tools/list cursor pages of at most 2,500 tools, with the generic tools only on the first page and an unknown cursor refused as invalid params, a valid cursor for a grant that no longer has apps answered with an empty last page, and every listed direct tool is callable. The first page lists the surfaced tools before the generic tools. Tool names are unique, safe, and never collide with built-ins, and search/call descriptions name connected apps. Each surfaced tool is described for the session's negotiated protocol, whether or not requests repeat the MCP-Protocol-Version header: 2025-03-26 sessions get its title as annotations.title and no title or _meta field, later revisions get title and the result-size _meta. A direct tool's input schema is listed as a valid object schema: entries of properties that are not schemas and a required that is not a list are dropped, and its other root keywords, such as additionalProperties and oneOf, are kept on every protocol revision, 2025-03-26 included.",
    whyNoSurface:
      "The full product of mode, client family, app count, and naming collisions cannot be sampled by a few journey requests, and the shipped hosts have no apps to show it with.",
    imports: ["../src/index.ts", "@executor-js/sdk/core"],
  },
  "mcp-tool-surface-instructions-first-line": {
    file: "packages/mcp/test/tool-surface.test.ts",
    rule: "Dynamic MCP instructions place connected app slugs on line 1 with no markdown heading, at most 245 characters including an accurate '+ N more' suffix when truncated, and keep total instruction text within 3,500 characters; a sessionless 2026-07-28 server/discover returns the same instructions as initialize for the same caller.",
    whyNoSurface:
      "The full product of mode, client family, app count, and naming collisions cannot be sampled by a few journey requests, and the shipped hosts have no apps to show it with.",
    imports: ["../src/index.ts", "@executor-js/sdk/core"],
  },
  "mcp-tool-surface-calls-through-call": {
    file: "packages/mcp/test/tool-surface.test.ts",
    rule: "Calling a per-app router tool without an operation searches its own app; explicit router operations (including a real list operation) and all-tools direct tools execute through the shared call pipeline with approval pause and resume, and return the same content blocks (with media lifted) and structured result as the generic call tool for the same path and input; a rejected operation is an error result carrying the rejection message; tools hidden from the active surface are refused as not found.",
    whyNoSurface:
      "The full product of mode, client family, app count, and naming collisions cannot be sampled by a few journey requests, and the shipped hosts have no apps to show it with.",
    imports: ["../src/index.ts", "@executor-js/sdk/core"],
  },
  "mcp-router-pages-end": {
    file: "packages/mcp/test/tool-surface.test.ts",
    rule: "A router call without an operation accepts the previous page's next object as its input or as the whole call, and following next from it through the router or search reads each of the app's tools exactly once and then ends, for every tool count and page size; any other input without an operation is refused with an error that says where next goes, and search refuses keys it does not know.",
    whyNoSurface:
      "The full product of tool counts, page sizes and misplaced cursors cannot be sampled by a few journey requests, and the shipped hosts have no apps to route a router call to.",
    imports: ["../src/index.ts", "@executor-js/sdk/core"],
  },
  "mcp-tool-names-search-their-app": {
    file: "packages/mcp/test/tool-surface.test.ts",
    rule: "When an app's MCP tool name is its slug with each hyphen written as an underscore, search accepts that name as a namespace, alone, as a tools path or followed by a namespace inside the app, and returns the same items and namespaces as for the slug. A name that begins like a general tool's with _app, which may stand for two apps, finds nothing.",
    whyNoSurface:
      "The full product of app names, connected apps and client families cannot be sampled by a few journey requests, and the shipped hosts have no apps to list a tool name for.",
    imports: ["../src/index.ts", "@executor-js/sdk/core"],
  },
  "mcp-router-account-beside-operation": {
    file: "packages/mcp/test/tool-surface.test.ts",
    rule: "A router call that names its account beside the operation makes at most one search index read before it, and none when its input already has the operation's own account. The operation runs exactly once with { accountId, input } when the index says it takes an account, and with the input as given when the index says it takes none, fails, does not answer within 45 seconds or does not know the operation. A call that names two different accounts is refused before any read and never runs.",
    whyNoSurface:
      "A search index that fails, hangs or lacks an operation cannot be arranged through a host, where the same database also runs the call.",
    imports: ["../src/index.ts", "../testing/unanswered-read.ts", "@executor-js/sdk/core"],
  },
  "mcp-tool-surface-calls-without-session": {
    file: "packages/mcp/test/tool-surface.test.ts",
    rule: "A sessionless MCP 2026-07-28 tools/call to an optimized or per-app router operation, or to an all-tools direct tool, runs the tool with the client's own Mcp-Name header, which names the tool it called; an Mcp-Name header that named a different tool than the request body is still rejected with HeaderMismatch (-32020).",
    whyNoSurface:
      "Only clients that speak the sessionless 2026-07-28 protocol send Mcp-Name, the journey MCP clients negotiate a session, and the shipped hosts have no apps to route a router call to.",
    imports: ["../src/index.ts", "@executor-js/sdk/core"],
  },
  "mcp-tool-surface-approvals-follow-mode": {
    file: "packages/mcp/test/tool-surface.test.ts",
    rule: "A per-app router operation or all-tools direct tool that needs approval follows the connection's approval mode exactly as the generic call tool does: automatic mode treats the client's call as the approval and completes it at once, browser mode returns approval-required with the approval link for that session and request and completes on resume once the link is answered, and native mode treats the client's call as the approval and asks the client for a tool's input through one elicitation request on the call's own stream, completing when it accepts.",
    whyNoSurface:
      "The shipped hosts have no apps whose tools need approval to route a router or direct tool call to, and journeys cannot answer a native elicitation mid-call.",
    imports: ["../src/index.ts", "@executor-js/sdk/core"],
  },
  "mcp-resume-listing-fits-every-mode": {
    file: "packages/mcp/test/tool-surface.test.ts",
    rule: "The resume tool lists only requestId as required in the automatic, model and browser approval modes, so a client that keeps one mode's listing can resume in another. In browser mode a response sent with resume never answers the request: it stays pending until its approval link is answered, and that answer decides it. In model mode a resume without a response fails with what to pass and leaves the request waiting for one.",
    whyNoSurface:
      "Real clients read the listing again when they connect, and a journey's client cannot keep the listing of another approval mode.",
    imports: ["../src/index.ts", "@executor-js/sdk/core"],
  },
  "mcp-tool-surface-reads-bounded": {
    file: "packages/mcp/test/tool-surface.test.ts",
    rule: "For a fixed grant, in legacy, optimized, per-app and all-tools modes and for both an ordinary client and executor-cli, an initialize, a first tools/list page, a tools/call to a surfaced router or direct tool, a tools/call to search and a tools/call to an unknown name each call every backend method no more often than the request-rewriting surface did before the surface moved onto effect's request-scoped tool source. An all-tools page cut at 2,500 tools may also open up to seven apps after the one it ends in and make one more page read, because it opens and reads ahead of its page.",
    whyNoSurface:
      "Backend read counts are not visible from any product surface, and the cost that saturated Cloud Postgres on December 10 came from reads per request that a response cannot show.",
    imports: ["../src/index.ts", "@executor-js/sdk/core"],
  },
  "mcp-tool-surface-reads-in-flight-bounded": {
    file: "packages/mcp/test/tool-surface.test.ts",
    rule: "Every catalog read the tool surface makes for one HTTP request (listing apps, a per-app detail, a direct-tool page read or a direct-tool lookup) shares one limit of eight reads in flight, so a 2025-03-26 JSON-RPC batch of several tools/list requests in optimized, per-app or all-tools mode never has more than eight reads in flight, as when the surface handled its lists one after another. In each of these modes even one tools/list over several apps has more than one read in flight.",
    whyNoSurface:
      "Reads in flight are not visible from any product surface, and the fan-out that saturated Cloud Postgres on December 10 came from concurrent reads a response cannot show.",
    imports: ["../src/index.ts", "@executor-js/sdk/core"],
  },
  "mcp-all-tools-list-survives-slow-shared-read": {
    file: "packages/mcp/test/all-tools-list.test.ts",
    rule: "An All tools list opens its apps through one shared read of their state. The first app to wait its full four seconds is opened again on its own, and so is every later one, so a slow shared read costs one wait and hides no app. It makes no difference which apps opened before it: new-format apps and apps with no linked account open without the shared read.",
    whyNoSurface:
      "No surface can slow the shared read alone. A controlled clock and an instrumented backend hold it past an app's wait.",
    imports: ["../testing/all-tools-list.ts"],
  },
  "mcp-all-tools-list-opens-in-turn": {
    file: "packages/mcp/test/all-tools-list.test.ts",
    rule: "An All tools list opens one app at a time. The host evaluates two cold apps at once and an app's wait includes its time in that queue, so the list shows at least every app that opening them one by one shows, for any evaluation times.",
    whyNoSurface:
      "Which cold apps a list leaves out depends on evaluation times and a queue no surface controls. The test holds both on a controlled clock.",
    imports: ["../testing/all-tools-list.ts"],
  },
  "mcp-all-tools-list-slow-reads-hide-nothing": {
    file: "packages/mcp/test/all-tools-list.test.ts",
    rule: "What an All tools list reads ahead of its page may fail or outlast its four seconds because it waits for a connection behind the list's other reads. The list then stops reading ahead, reads that part again with nothing else of its own running, and goes on one read at a time. So for any number of free connections and any read times it shows at least every tool that reading one app after another and 100 tools at a time shows, and costs at most one wait and the reads under way more.",
    whyNoSurface:
      "How many connections are free and how long a read takes cannot be set from any surface. A controlled clock and an instrumented backend set both.",
    imports: ["../testing/all-tools-list.ts"],
  },
  "mcp-all-tools-list-full-page-waits-for-nothing": {
    file: "packages/mcp/test/all-tools-list.test.ts",
    rule: "A page of an All tools list that is full at 2,500 tools or 8,000,000 characters of input schemas is answered no later than reading one app after another answers it, however long the apps after it take to open or read, and nothing it started for them is still running.",
    whyNoSurface:
      "It takes apps that never finish opening after one that fills the page, which no surface arranges. The test holds them on a controlled clock.",
    imports: ["../testing/all-tools-list.ts"],
  },
  "mcp-all-tools-list-large-schemas-bounded": {
    file: "packages/mcp/test/all-tools-list.test.ts",
    rule: "When its apps' input schemas are of one size, an All tools list reads at most its page's 8,000,000 characters of them and one read more, however large each is, so large schemas are never held side by side. Lists of small schemas still read side by side.",
    whyNoSurface:
      "How much a list holds while it reads is not visible from any product surface. It shows as a memory limit reached by the object that also serves the session's other requests.",
    imports: ["../testing/all-tools-list.ts"],
  },
  "mcp-all-tools-pages-as-read-one-by-one": {
    file: "packages/mcp/test/all-tools-list.test.ts",
    rule: "Every page of an All tools list, from its start or any cursor, has the same tools in the same order and the same next cursor as reading one app after another and 100 tools at a time: for app-only tools, apps without a linked account, slugs whose tool names clash, a page cut at 2,500 tools or at 8,000,000 characters of input schemas, and a failed read, which leaves out the rest of its app only. Names are unique across pages and each resolves to the tool it was listed for.",
    whyNoSurface:
      "The combinations of app sizes, cuts and failures cannot be sampled by a few journey requests. The test keeps the one-by-one reading as the reference and compares generated cases with it.",
    imports: ["../testing/all-tools-list.ts"],
  },
  "mcp-all-tools-list-loads-failing-apps-live": {
    file: "packages/mcp/test/all-tools-list.test.ts",
    rule: "An All tools list, and a call that finds its tool by the listed name, wait for a live answer from an app that failed before. They never pass the wait bound with which a search takes a remembered failure, because a client may keep the list for a whole chat.",
    whyNoSurface:
      "The same tools are listed either way unless an app was repaired within the last seconds. The test records how the list asks for each app.",
    imports: ["../testing/all-tools-list.ts"],
  },
  "mcp-all-tools-list-reads-shared-and-bounded": {
    file: "packages/mcp/test/all-tools-list.test.ts",
    rule: "When nothing fails or waits too long, an All tools list opens every app with the same batch, which holds the apps from its cursor onward, and has at most two reads of 100 tools in flight. It never reads the same tools twice, and the last read of a page cut at 2,500 tools asks only for the ones that still fit. Beyond what the page needs it opens at most seven later apps and makes at most one read.",
    whyNoSurface:
      "Reads and how many run at once are not visible from any product surface. More at once hold up the other statements of the same session.",
    imports: ["../testing/all-tools-list.ts"],
  },
  "mcp-tool-surface-follows-grant": {
    file: "packages/mcp/test/tool-surface.test.ts",
    rule: "Two grants sharing one MCP server each see only their own authorized apps in tools/list, InitializeResult.instructions, and tools/call, and a surfaced tool listed earlier in a session is refused once the grant no longer includes its app.",
    whyNoSurface:
      "The full product of mode, client family, app count, and naming collisions cannot be sampled by a few journey requests, and the shipped hosts have no apps to show it with.",
    imports: ["../src/index.ts", "@executor-js/sdk/core"],
  },
  "mcp-calls-carry-their-client-session": {
    file: "packages/mcp/test/tool-surface.test.ts",
    rule: "Every tool call and approval resume Executor's MCP server hands its backend carries a client session (`callerSession`): an opaque digest of the caller and the client's MCP session, the same for every call of one MCP session and different for another MCP session of the same caller.",
    whyNoSurface:
      "The client session travels only inside the host, from the MCP server to the app invocation; a journey sees a tool's answer, and two client sessions of one member never meet in one journey run.",
    imports: ["../src/index.ts", "@executor-js/sdk/core"],
  },
  "apps-call-waits-only-for-its-own-refreshes": {
    file: "packages/apps-host/test/background-refreshes.test.ts",
    rule: "A call to an app counts the catalog refreshes it started in the background and, before it ends, waits for those and for no other call's. A refresh the call waited for is stored.",
    whyNoSurface:
      "Every call has answered before it waits, so a surface can't see how long it waited or for what. The test runs the framework's runtime and the host's database in the real Workers runtime and holds a refresh open itself.",
    imports: ["../testing/background-refreshes-workerd.ts"],
  },
  "apps-call-settles-every-refresh": {
    file: "packages/apps-host/test/background-refreshes.test.ts",
    rule: "A refresh started in the background is settled when it succeeds, fails or is interrupted. The call that started several ends after the last of them.",
    whyNoSurface:
      "Every call has answered before it waits, so a surface can't see how long it waited or for what. The test runs the framework's runtime and the host's database in the real Workers runtime and holds a refresh open itself.",
    imports: ["../testing/background-refreshes-workerd.ts"],
  },
  "apps-one-refresh-of-a-catalog-at-a-time": {
    file: "packages/apps-host/test/background-refreshes.test.ts",
    rule: "Of several listings that find the same stored catalog past its time at once, one refreshes it in the background. The others answer from the stored copy, end without waiting for that refresh and log nothing.",
    whyNoSurface:
      "Every call has answered before it refreshes, so a surface can't see which call refreshed or why one did not. The test runs the framework's runtime and the host's database in the real Workers runtime and holds a refresh open itself.",
    imports: ["../testing/background-refreshes-workerd.ts"],
  },
  "apps-refresh-apart-from-transactions": {
    file: "packages/apps-host/test/background-refreshes.test.ts",
    rule: "A listing may run inside a transaction the app has open. The background refresh it starts, and the note of it, are not part of that transaction: they stand whether it commits or rolls back.",
    whyNoSurface:
      "Every call has answered before it refreshes, so a surface can't see which call refreshed or why one did not. The test runs the framework's runtime and the host's database in the real Workers runtime and holds a refresh open itself.",
    imports: ["../testing/background-refreshes-workerd.ts"],
  },
  "apps-refresh-noted-before-it-runs": {
    file: "packages/apps-host/test/background-refreshes.test.ts",
    rule: "A background refresh notes on the stored catalog when the next one may start before it runs, and the note goes when it succeeds. A refresh ends within a set time of its start, before that note runs out, and with the call that stops waiting for it; later listings answer from the stored copy until that time. The note holds back no other catalog.",
    whyNoSurface:
      "Every call has answered before it refreshes, so a surface can't see which call refreshed or why one did not. The test runs the framework's runtime and the host's database in the real Workers runtime and holds a refresh open itself.",
    imports: ["../testing/background-refreshes-workerd.ts"],
  },
  "apps-deploy-refreshes-afresh": {
    file: "packages/apps-host/test/background-refreshes.test.ts",
    rule: "The note of an unfinished or failed refresh holds back only the build that wrote it: the first listing of another build may refresh the catalog.",
    whyNoSurface:
      "Every call has answered before it refreshes, so a surface can't see which call refreshed or why one did not. The test runs the framework's runtime and the host's database in the real Workers runtime and holds a refresh open itself.",
    imports: ["../testing/background-refreshes-workerd.ts"],
  },
  "apps-refresh-cut-off-holds-no-later-call": {
    file: "packages/apps-host/test/background-refreshes.test.ts",
    rule: "When a call ends before its background refresh does, the refresh ends with it and no later call to the app waits for it.",
    whyNoSurface:
      "Every call has answered before it waits, so a surface can't see how long it waited or for what. The test runs the framework's runtime and the host's database in the real Workers runtime and holds a refresh open itself.",
    imports: ["../testing/background-refreshes-workerd.ts"],
  },
  "apps-webhook-going-back-repeats-nothing": {
    file: "packages/apps-host/test/webhook-members.test.ts",
    rule: "Each member's claim on a webhook delivery also marks the address that builds from before members had their own claims use, as handled once that member's handler succeeds. So when an app goes back to such a build, an event some member's handler ran for is acknowledged there and not handled again.",
    whyNoSurface:
      "It needs an app built with an earlier framework, which no surface can build. The test asks the ledger as that build does.",
    imports: ["../../apps-next/testing/member-deliveries.ts"],
  },
  "apps-webhook-event-once-per-member": {
    file: "packages/apps-host/test/webhook-members.test.ts",
    rule: "When several members' webhooks receive one event with the same delivery id, the app's handler runs once for each of those members, with the account whose webhook received it and that account's own token. A delivery sent again, or sent to a member's second account too, does not run it again for that member, and every one of them is acknowledged.",
    whyNoSurface:
      "It needs a provider that sends one event to the webhooks of several members, which no surface stands in for. The test runs an app's webhooks in the apps/testing host.",
    imports: ["../../apps-next/testing/member-deliveries.ts"],
  },
  "apps-host-registry-drop-fails-one-request": {
    file: "packages/apps-host/test/registry-proxy.test.ts",
    rule: "When the package registry's connection drops partway through an answer, the registry proxy of a page build answers that request 502, or cuts it off if part of it was already sent, records it as refused, and goes on answering other requests. The failure never escapes into the host process.",
    whyNoSurface:
      "It needs a registry that drops a connection partway through an answer during a page's install, and what it broke was the whole server. The test runs the proxy against a registry that drops its answers.",
    imports: ["../src/node/registry-proxy.ts", "../testing/dropping-registry.ts"],
  },
  "apps-host-lists-through-host-fetch": {
    file: "packages/apps-host/test/host-fetch.test.ts",
    rule: "Every listing the control plane reads from an app (its MCP handshake and tools/list) goes through the app host's fetch for that app, never through a fetch or fetch client the surrounding runtime provides, whatever the app's MCP path.",
    whyNoSurface:
      "A different fetch reaches the listing only in a runtime that already provides one for something else (Cloud's telemetry, billing and analytics); the hosted surface's server provides none, so its listings pass either way.",
    imports: ["../src/node/control-plane.ts", "../src/node/host-client.ts", "effect/ai"],
  },
  "apps-host-calls-through-host-fetch": {
    file: "packages/apps-host/test/host-fetch.test.ts",
    rule: "Every tool call the control plane sends into an app goes through the app host's fetch for that app, never through a fetch or fetch client the surrounding runtime provides, whatever the app's MCP path and the call's arguments.",
    whyNoSurface:
      "A different fetch reaches the call only in a runtime that already provides one for something else (Cloud's telemetry, billing and analytics); the hosted surface's server provides none, so its tool calls pass either way.",
    imports: ["../src/node/control-plane.ts", "../src/node/host-client.ts", "effect/ai"],
  },
  "apps-host-refused-address-says-what-allows-it": {
    file: "packages/apps-host/test/private-addresses.test.ts",
    rule: "An app reaches a private address that its Executor's operator lists, over plain http too. A call to another private address is refused before it is sent. The refusal names the address without its path, and says which entry an administrator adds to EXECUTOR_APPS_ALLOW_PRIVATE_ORIGINS, or that no setting allows it. It never repeats the other addresses the operator lists.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test runs the real app host with an app that needs nothing installed.",
    imports: ["../testing/stateless-host.ts"],
  },
  "apps-host-names-a-refused-address": {
    file: "packages/apps-host/test/private-addresses.test.ts",
    rule: "A deploy of a new-format app warns about a private address in a string of its server code, or in a provider's hosts, when the Executor it runs on refuses that address. It names the file or the provider, the address and the entry to add, and never refuses the deploy. About an address the Executor lets apps reach, and about public ones, it says nothing.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test asks the function every host's deploy uses, with the rule the app host applies to a call.",
    imports: ["../src/node/private-addresses.ts", "../src/worker/address-access.ts"],
  },
  "apps-host-takes-no-placeholder-for-an-address": {
    file: "packages/apps-host/test/private-addresses.test.ts",
    rule: "The check for private addresses passes over comments, tests, pages, the base address of a new URL, and a loopback or one-word name without a port, which code writes where any address will do. An app without a private address asks the app host nothing.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test reads the files with the function every host's deploy uses.",
    imports: ["../src/node/private-addresses.ts"],
  },
  "apps-host-limits-refused-address-messages": {
    file: "packages/apps-host/test/private-addresses.test.ts",
    rule: "A deploy names the first five private addresses that its Executor refuses and counts the rest.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test reads the messages of the function every host's deploy uses.",
    imports: ["../src/node/private-addresses.ts"],
  },
  "apps-host-address-check-fails-no-deploy": {
    file: "packages/apps-host/test/private-addresses.test.ts",
    rule: "The check for private addresses runs after the app's new version is live. When the app host does not answer it, or anything else in it fails, the deploy is answered as if it had found nothing.",
    whyNoSurface:
      "No app can make the check fail. The test gives it files that cannot be read and a host that does not answer.",
    imports: ["../src/node/private-addresses.ts"],
  },
  "apps-host-names-a-host-without-its-port": {
    file: "packages/apps-host/test/host-ports.test.ts",
    rule: "A deploy of a new-format app warns about an address with a port in a string of its server code when a provider lists that host only without the port and no provider lists the address. It names the file, the address, the provider and the hosts to write, and says nothing about comments, tests, pages, hosts no provider lists, or more than 1,000,000 characters of code.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test reads the files with the function every host's deploy uses.",
    imports: ["../src/node/host-ports.ts"],
  },
  "apps-host-limits-host-port-messages": {
    file: "packages/apps-host/test/host-ports.test.ts",
    rule: "A deploy names the first five addresses that miss their port in a provider's hosts and counts the rest. It repeats the hosts to write only up to 200 characters, and past that names the entries to add. File and provider names are cut at 200 and 80 characters.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test reads the messages of the function every host's deploy uses.",
    imports: ["../src/node/host-ports.ts"],
  },
  "apps-host-limits-the-host-port-check": {
    file: "packages/apps-host/test/host-ports.test.ts",
    rule: "The check for hosts without their port compares at most 500 different addresses, of the first 5,000 it reads, with at most 100 hosts. With more hosts, or one of more than 260 characters, it says nothing. So its time on a server that others share stays small whatever an app declares.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The time the check takes is hidden by the build beside it.",
    imports: ["../src/node/host-ports.ts"],
  },
  "apps-host-host-port-check-fails-no-deploy": {
    file: "packages/apps-host/test/host-ports.test.ts",
    rule: "The check for hosts without their port runs after the app's new version is live. Whatever fails in it, the deploy is answered as if it had found nothing.",
    whyNoSurface: "No app can make the check fail. The test gives it files that cannot be read.",
    imports: ["../src/node/host-ports.ts"],
  },
  "apps-host-says-what-to-write-instead-of-an-address": {
    file: "packages/apps-host/test/provider-hosts.test.ts",
    rule: "When a deploy of a new-format app is refused because a provider's hosts name an IP address, the refusal says to use the service's host name. For a private address it also says what this Executor's apps reach: on a server whose administrator allows single addresses, which setting that host name has to be added to; on one whose apps reach no private address, that the service has to be on the public internet.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test asks the function every host's deploy uses.",
    imports: ["../src/node/provider-hosts.ts"],
  },
  "apps-host-accepts-host-names": {
    file: "packages/apps-host/test/provider-hosts.test.ts",
    rule: "A provider's hosts may name host names, wildcards of at least two labels, and ports. This computer's own address is accepted only where the server accepts plain HTTP to itself.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test asks the function every host's deploy uses.",
    imports: ["../src/node/provider-hosts.ts"],
  },
  "apps-host-lists-apps-with-any-saved-hosts": {
    file: "packages/apps-host/test/unusual-hosts.test.ts",
    rule: "An app that is already saved is always listed, with the hosts its provider names, whatever those are. It never keeps another app, its page or its accounts from being listed.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test deploys through the wrapper every host uses, with a stand-in for the process that runs apps.",
    imports: ["../testing/unusual-hosts.ts"],
  },
  "apps-host-unreadable-provider-hides-no-app": {
    file: "packages/apps-host/test/unusual-hosts.test.ts",
    rule: "When the provider of a saved app's account cannot be read, the app is listed without that account and the error is logged. Every other app is listed as before.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test deploys through the wrapper every host uses, with a stand-in for the process that runs apps.",
    imports: ["../testing/unusual-hosts.ts"],
  },
  "apps-host-refuses-unusable-providers-before-activation": {
    file: "packages/apps-host/test/unusual-hosts.test.ts",
    rule: "A deploy of a new-format app whose provider names something that is no host name, or cannot be read, is refused with the reason before anything is activated. The version that was active stays active, and an app that had none still has none.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test deploys through the wrapper every host uses, with a stand-in for the process that runs apps.",
    imports: ["../testing/unusual-hosts.ts"],
  },
  "apps-host-corrected-deploy-repairs": {
    file: "packages/apps-host/test/unusual-hosts.test.ts",
    rule: "An app that was saved with a provider a deploy would refuse is repaired by deploying it again with a usable one.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test deploys through the wrapper every host uses, with a stand-in for the process that runs apps.",
    imports: ["../testing/unusual-hosts.ts"],
  },
  "apps-host-accepts-host-names-in-capitals": {
    file: "packages/apps-host/test/unusual-hosts.test.ts",
    rule: "A provider's hosts may write a host name in capitals. The app deploys, its account can be linked, and the account's requests to that host carry the key.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test deploys through the wrapper every host uses, with a stand-in for the process that runs apps.",
    imports: ["../testing/unusual-hosts.ts"],
  },
  "apps-host-refuses-keys-of-unreadable-providers": {
    file: "packages/apps-host/test/unusual-hosts.test.ts",
    rule: "When the provider of a linked account cannot be read, a run that needs the account is refused with the reason. It never goes on with another account, and it works again once the app is deployed with a provider that can be read.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test deploys through the wrapper every host uses, with a stand-in for the process that runs apps.",
    imports: ["../testing/unusual-hosts.ts"],
  },
  "apps-host-keeps-accounts-of-unreadable-providers": {
    file: "packages/apps-host/test/unusual-hosts.test.ts",
    rule: "An account whose provider cannot be read stays saved and linked. Listing the app, running it, a refused deploy and the deploy that repairs it change neither, and the deploy does not say that the account is newly required or no longer required.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test deploys through the wrapper every host uses, with a stand-in for the process that runs apps.",
    imports: ["../testing/unusual-hosts.ts"],
  },
  "apps-host-shows-accounts-of-unreadable-providers": {
    file: "packages/apps-host/test/unusual-hosts.test.ts",
    rule: "The app's Accounts tab shows a linked account whose provider cannot be read, with the reason where a failed check stands.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test deploys through the wrapper every host uses, with a stand-in for the process that runs apps.",
    imports: ["../testing/unusual-hosts.ts"],
  },
  "apps-host-says-the-stated-reason": {
    file: "packages/apps-host/test/stated-reason.test.ts",
    rule: "When a tool of a new-format app fails with the generic text of an internal error and its framework states a reason beside it with this call's own id, the agent is told that reason, and a tool that is not read-only still warns that it may have changed data. Any other text of the app stands as it is.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test reads the answers with the function every host's gateway uses.",
    imports: ["../src/node/gateway.ts", "../../apps-next/src/internal/defects.ts"],
  },
  "app-management-comparison-never-costs-a-deploy": {
    file: "packages/app-management/test/deploy-source-warnings.test.ts",
    rule: "Comparing a deployed version with the saved and running source never fails a deploy and holds a finished deploy back by at most two seconds; when it cannot be done, the answer and the deploy's trace say that nothing was compared and why.",
    whyNoSurface:
      "A host's source store does not fail or hang on request, and sources too large to compare take minutes to deploy.",
    imports: ["../testing/deploy-source-warnings.ts"],
  },
  "app-management-compares-with-the-replaced-version": {
    file: "packages/app-management/test/deploy-source-warnings.test.ts",
    rule: "The version a deploy replaces is looked up before the deploy starts, for at most two seconds, so the new version is never compared with itself however fast it goes live.",
    whyNoSurface:
      "Only a database slower than the whole deploy shows it, and a surface run cannot slow one read down.",
    imports: ["../testing/deploy-source-warnings.ts"],
  },
  "app-management-comparison-time-is-bounded": {
    file: "packages/app-management/test/deploy-source-warnings.test.ts",
    rule: "Lines of more than 500 characters are compared only as a whole and the words compared have a limit, so a source of built or minified code holds the server no longer than ordinary code of the same size.",
    whyNoSurface:
      "The answer is the same either way. What differs is how long the server computes, which on a surface is hidden by the build beside it.",
    imports: ["../testing/deploy-source-warnings.ts"],
  },
  "app-management-warns-only-of-left-out-changes": {
    file: "packages/app-management/test/deploy-source-warnings.test.ts",
    rule: "A deploy names unsaved changes of the version it replaces only when most of them are missing from the new one: not when it keeps, extends or edits them.",
    whyNoSurface:
      "A surface run deploys a few versions, each a real build. The test compares many made-up histories.",
    imports: ["../testing/deploy-source-warnings.ts"],
  },
  "sdk-stored-source-reads-every-size": {
    file: "packages/sdk/test/stored-source.test.ts",
    rule: "Executor reads a new app's first files and a deployed version's files from its storage, answers with a version's files and takes files an agent sends, with the same bytes on Node and on Bun when a binary file is large.",
    whyNoSurface:
      "The test writes the files into storage itself, so that it checks reading them apart from saving them.",
    imports: ["../testing/stored-source.ts"],
  },
  "sdk-repository-recovery-records-saved-apps": {
    file: "packages/sdk/test/stored-source.test.ts",
    rule: "The background recovery job alone sets a pending app's repository to its own code id once Git saves its source. When Git refuses the commit, the repository stays null.",
    whyNoSurface:
      "No request can run just one recovery pass or make Git refuse one app's commit. Reading history would initialize the repository itself.",
    imports: ["../testing/repository-recovery.ts"],
  },
  "sdk-repository-recovery-goes-on": {
    file: "packages/sdk/test/stored-source.test.ts",
    rule: "The job that moves new apps' files into Git skips an app whose stored files it cannot read, also when reading them crashes, and goes on with the others. It reports every crash, and ends when it is interrupted.",
    whyNoSurface: "No request stores a source that Executor cannot read.",
    imports: ["../testing/stored-source.ts"],
  },
  "sdk-source-comparison-reads-within-limit": {
    file: "packages/sdk/test/source-comparison.test.ts",
    rule: "Judging a deploy against the version it replaces reads the running, saved and deployed source one after the other, each only when it fits what the limit leaves, and a built page, which is not compared, only counts for the memory its read takes.",
    whyNoSurface:
      "An answer that nothing was compared looks the same whether or not the sources were read first. The test records every read.",
    imports: ["../testing/source-comparison.ts"],
  },
  "sdk-source-comparison-never-waits-for-room": {
    file: "packages/sdk/test/source-comparison.test.ts",
    rule: "A comparison takes its memory from the room large tool lists share, reads nothing and answers at once when there is none, and reads nothing at all when a commit replaces a version that was saved.",
    whyNoSurface:
      "Only a Cloud API server shares that room, and filling it takes several large tool lists at one moment.",
    imports: ["../testing/source-comparison.ts"],
  },
  "apps-host-running-source-is-read": {
    file: "packages/apps-host/test/kept-source.test.ts",
    rule: "Reading an app's source answers the files of the running version, or of the version asked for, also for an app the app host runs, and its versions are listed newest first, both only for the version owner asked for; an app that runs nothing is still not deployed.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test reads through the functions every host's Executor serves, over a store of kept versions.",
    imports: ["../testing/kept-source.ts"],
  },
  "apps-host-kept-versions-read-every-size": {
    file: "packages/apps-host/test/kept-source.test.ts",
    rule: "The app host reads the versions it has kept with the same bytes on Node and on Bun, also when a binary file in them is large.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test keeps and reads versions through the store Local and self-host use.",
    imports: ["../testing/kept-source.ts"],
  },
  "apps-host-names-a-response-nobody-ran": {
    file: "packages/apps-host/test/unrun-responses.test.ts",
    rule: "A deploy of a new-format app warns when a generator in its server code returns HttpServerResponse.json, file or fileWeb without yield*, which gives back an Effect instead of a response. It names the file, the line and the line to write, and says nothing about functions inside the generator, comments, strings, tests and pages.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test reads the files with the function every host's deploy uses.",
    imports: ["../src/node/unrun-responses.ts"],
  },
  "apps-host-limits-the-unrun-response-check": {
    file: "packages/apps-host/test/unrun-responses.test.ts",
    rule: "A deploy names the first five places that return a response nobody ran and counts the rest. It reads at most 200 returns, and nothing when the server code has more than 1,000,000 characters, so its time and memory on a server that others share stay small whatever an app contains.",
    whyNoSurface:
      "Deploying an app written for apps 2 installs its Effect from npm, which tests do not reach. The test reads the messages of the function every host's deploy uses.",
    imports: ["../src/node/unrun-responses.ts"],
  },
  "apps-host-builds-deployed-app-pins": {
    file: "packages/apps-host/test/released-app-pins.test.ts",
    rule: "The apps release the host ships to its builder satisfies the apps pin every deployed new-format app carries (2.0.0-next.4, exact or as a caret or tilde range), and its Effect peer range admits the Effect those apps install (4.1.6), so an author who edits and redeploys such an app does not have to change its pins first.",
    whyNoSurface:
      "A surface run deploys apps written against the release under test; only an app written before a framework release shows whether the host still builds it, and the build installs from npm, which tests do not reach.",
    imports: ["../src/worker/framework-pins.ts", "../../apps-next/package.json"],
  },
  "apps-host-refusals-are-readable-to-people": {
    file: "packages/apps-host/test/page-notice.test.ts",
    rule: "When Executor cannot show an app's page, a browser opening the address gets a page that says so, and a script or an API client asking the same address gets the answer it always got. Both carry the same status.",
    whyNoSurface:
      "The refusals behind it need an app host that is down or a store that fails, which no request can ask for. The test hands the answers in.",
    imports: ["../src/contracts/page-notice.ts", "../src/node/notice-response.ts"],
  },
  "apps-host-names-unshared-page-files": {
    file: "packages/apps-host/test/page-references.test.ts",
    rule: "When an anonymous visitor may open a page, a deploy names the stylesheet that page uses and the files that stylesheet refers to if the visitor could not load them. Quotes, spaces and letter case around a reference make no difference, and addresses elsewhere are left out.",
    whyNoSurface:
      "Deploying an app with a page needs the packages Executor ships for pages, which tests do not have. The test reads the page and stylesheet as a deploy does.",
    imports: ["../src/node/page-serve.ts"],
  },
  "apps-host-completes-page-documents": {
    file: "packages/apps-host/test/page-document.test.ts",
    rule: "The page an app is served, and the demo on its listing, starts with a doctype and names a viewport, also when its author's ui/index.html leaves them out, so a phone shows it at its own width. What the author wrote there stays as it is.",
    whyNoSurface:
      "Deploying an app with a page needs the packages Executor ships for pages, which tests do not have. The test runs the real build.",
    imports: ["../testing/new-format-build.ts"],
  },
  "apps-host-builds-map-package-imports": {
    file: "packages/apps-host/test/package-imports.test.ts",
    rule: "The server, page and preview builds of an app each map the # imports of the app, of its npm packages and of packages only the page vendor set holds, with that build's own conditions, and a page importing a # name nothing maps fails to build.",
    whyNoSurface:
      "Deploying an app that depends on an npm package installs it from npm, which tests do not reach. The test runs the real build against a registry on loopback.",
    imports: ["../testing/new-format-build.ts"],
  },
  "apps-host-vendor-set-maps-package-imports": {
    file: "packages/apps-host/test/package-imports.test.ts",
    rule: "Building the packages apps share maps their # imports for the Worker, refuses a static import of a target outside the package, and leaves an optional import nothing maps as written.",
    whyNoSurface:
      "Hosts ship prepared vendor sets, and no version prepared today uses # imports; Effect 4.2 does.",
    imports: ["../testing/new-format-build.ts"],
  },
  "apps-host-deploy-names-the-new-format": {
    file: "packages/apps-host/test/deployed-format.test.ts",
    rule: "The answer to a deploy that the app host ran names v2, for a new app and for a new version of one. A copy of such an app names none.",
    whyNoSurface:
      "Only a running app host builds such an app, and no in-process product host starts one.",
    imports: ["../testing/deployed-format.ts", "@executor-js/sdk/core"],
  },
  "apps-host-deploy-starts-one-path": {
    file: "packages/apps-host/test/deploy-routing.test.ts",
    rule: "Deploying an existing app starts one deploy path: today's when the app has an active version in today's format, and never today's when it has none.",
    whyNoSurface:
      "The deploy succeeds either way. Starting today's deploy first only aborts a transaction and records a failed deploy in traces.",
    imports: ["../testing/deploy-routing.ts"],
  },
  "cloud-new-format-build-retries-without-preview": {
    file: "apps/hosted/cloud/test/new-format-build-memory.test.ts",
    rule: "A build of an apps 2 app that ran out of memory on Cloud is made once more without the preview, whose bundle takes several times the memory of the app's own. The app goes live, and the deploy's warning says that its listing shows no preview and why.",
    whyNoSurface:
      "Only Cloudflare enforces the builder Worker's memory limit, so no local surface can make a build run out. The test runs the builder's own route and compiler, measures the compiler's memory and stops a build above 128 MB as Cloudflare does.",
    imports: ["../testing/new-format-build-memory.ts"],
  },
  "cloud-new-format-build-memory-retry-is-single": {
    file: "apps/hosted/cloud/test/new-format-build-memory.test.ts",
    rule: "Cloud builds an apps 2 app a second time only when the first build ran out of memory, and never a third time. When a limit stops the second build too, the answer says that the build ran out of memory, that no new version went live and what to change, and that deploy made and changed nothing. Any other lost build keeps the answer that the outcome is unknown.",
    whyNoSurface:
      "Only Cloudflare enforces the builder Worker's memory limit, so no local surface can make a build run out.",
    imports: ["../testing/new-format-build-memory.ts"],
  },
  "cloud-new-format-deploy-after-build-stays-unknown": {
    file: "apps/hosted/cloud/test/new-format-build-memory.test.ts",
    rule: "Once the build is stored, the app's code may run. An app host that runs out of memory from then on leaves the outcome unknown: nothing is built again, and the answer says that the new version may be live.",
    whyNoSurface:
      "Only Cloudflare enforces the builder Worker's memory limit, so no local surface can make a build run out.",
    imports: ["../testing/new-format-build-memory.ts"],
  },
  "apps-host-own-build-is-never-retried": {
    file: "apps/hosted/cloud/test/new-format-build-memory.test.ts",
    rule: "Local and self-host build apps 2 apps in the process that runs them, so a build without an answer proves nothing about the app. They send each build once and keep the answer that the outcome is unknown.",
    whyNoSurface:
      "No self-host or Local run can be made to answer a build with Cloudflare's memory error.",
    imports: ["../testing/new-format-build-memory.ts"],
  },
  "cloud-build-memory-retry-is-lean": {
    file: "apps/hosted/cloud/test/lean-retry.test.ts",
    rule: "Cloud compiles an app a second time only when the first build ran out of memory, asks that second build to use less memory, and answers with whatever it gives. A second build stopped by the memory or CPU limit answers with the memory failure. No other failure is retried.",
    whyNoSurface:
      "Only Cloudflare enforces the compiler Worker's memory limit, so no local surface can make a build run out.",
    imports: ["../src/implementation/lean-retry.ts"],
  },
  "cloud-lean-build-runs-alone": {
    file: "apps/hosted/cloud/test/lean-retry.test.ts",
    rule: "A build that must use less memory runs with no other build in its compiler Worker, whichever starts first, so it has the Worker's memory to itself. Normal builds still run two at a time.",
    whyNoSurface:
      "The builds give the same app either way. Only the memory they use together differs, and only Cloudflare limits it.",
    imports: ["../src/implementation/build-admission.ts"],
  },
  "apps-host-app-code-no-subrequest-limit": {
    file: "packages/apps-host/test/app-code.test.ts",
    rule: "The code the app host hands Worker Loader for an app sets no subrequest limit, whatever CPU limit, usage measurement and vendor set the app has, so a call or a wake() that fans out to many requests is never cut short by one.",
    whyNoSurface:
      "Local workerd ignores a Worker Loader subrequest limit, so a surface sees every request succeed either way; only Executor Cloud enforces it.",
    imports: ["../src/worker/app-code.ts"],
  },
  "apps-host-app-code-cpu-limit": {
    file: "packages/apps-host/test/app-code.test.ts",
    rule: "The code the app host hands Worker Loader for an app carries exactly the configured CPU limit as its only limit, and no limits when none is configured, alongside the host's outbound fetch and, when usage is measured, its tail.",
    whyNoSurface:
      "The local and self-hosted hosts configure no CPU limit and local workerd does not enforce Worker Loader limits, so only Executor Cloud would stop a call that spends too much CPU.",
    imports: ["../src/worker/app-code.ts"],
  },
  "apps-host-app-code-only-importable-modules": {
    file: "packages/apps-host/test/app-code.test.ts",
    rule: "The app host hands Worker Loader exactly the modules an app's main module reaches through static imports, re-exports and dynamic imports of a literal name, in its own code and in its vendor set, as long as every reached module's imports can be read from its text.",
    whyNoSurface:
      "An app answers the same with modules it never imports; they only take memory in its isolate, which no surface shows.",
    imports: ["../src/worker/app-code.ts"],
  },
  "apps-host-app-code-import-search-is-linear": {
    file: "packages/apps-host/test/app-code.test.ts",
    rule: "Finding which modules an app can import takes time in proportion to the length of its code, whatever the code holds, so nobody can slow the app host down with the code of one app.",
    whyNoSurface:
      "The search runs once when an app is loaded. A surface shows only a slower first call, which has many other causes. The test measures the CPU time of the search alone.",
    imports: ["../src/worker/app-code.ts"],
  },
  "apps-host-app-code-imports-load": {
    file: "packages/apps-host/test/app-code.test.ts",
    rule: "Each kind of import the build writes finds its module in the running app: a static import, a re-export, a text module, a JSON module and a dynamic import of a literal name, even on a line whose text already holds the word from and a quote. A vendor module nothing imports is not compiled, so a broken one does not stop the app.",
    whyNoSurface:
      "Vendor sets hold only code that compiles, and the apps the hosts ship write no such line. The test runs the real app host in workerd with a hand-written app and vendor set.",
    imports: ["../testing/stateless-host.ts"],
  },
  "apps-host-app-code-unfollowable-imports-load": {
    file: "packages/apps-host/test/app-code.test.ts",
    rule: "When an app, or a vendor module it uses, imports by a name it computes or makes a require with createRequire, the host cannot tell which modules it needs, so the app gets its whole vendor set and the module loads.",
    whyNoSurface:
      "The apps the hosts ship import only literal names. The test runs the real app host in workerd with a hand-written app and vendor set.",
    imports: ["../testing/stateless-host.ts"],
  },
  "apps-host-refused-call-says-it-did-not-run": {
    file: "packages/apps-host/test/stateless-calls.test.ts",
    rule: "When the app host refuses a tool call before handing it to the app's code, as it does once the app is removed and while its database is full, the failure gives the host's reason and says that the call did not run.",
    whyNoSurface:
      "A surface would have to fill an app's database up to the host's limit, or remove the app while a call is on its way. The test runs the real app host in workerd with a limit of one byte, and with a removed app.",
    imports: [
      "effect/crypto",
      "../src/contracts/host-api.ts",
      "../src/node/control-plane.ts",
      "../src/node/host-client.ts",
      "../testing/stateless-host.ts",
    ],
  },
  "apps-host-alone-says-a-call-did-not-run": {
    file: "packages/apps-host/test/stateless-calls.test.ts",
    rule: "Only the app host can say that a call did not run: the headers it says so with are removed from every response of an app, with a body or without one.",
    whyNoSurface:
      "The apps the hosts ship set none of these headers. The test runs the real app host in workerd with a hand-written app that does.",
    imports: [
      "effect/crypto",
      "../src/contracts/host-api.ts",
      "../src/node/control-plane.ts",
      "../src/node/host-client.ts",
      "../testing/stateless-host.ts",
    ],
  },
  "apps-host-redirect-error-contacts-no-second-address": {
    file: "packages/apps-host/test/app-code.test.ts",
    rule: 'In an app of the new format, whenever it was deployed, a request with redirect: "error" gets the service\'s answer. When the service redirects it, the request ends in a TypeError and nothing is sent to the address the service named.',
    whyNoSurface:
      "Only the service at the second address sees whether anything reached it. The test runs the real app host in workerd with a hand-written app and two services.",
    imports: ["../testing/listening.ts", "../testing/stateless-host.ts"],
  },
  "apps-host-invocation-outlives-streamed-headers": {
    file: "packages/apps-host/test/stateless-calls.test.ts",
    rule: "A request's invocation, and with it the app's database, stays open until the app has reported after its body ended: a body that streams after its headers runs a transaction with a savepoint rolled back and writes and reads the database, the reply carries what it read, the writes it kept are in the database afterwards, and the call's record ends ok.",
    whyNoSurface:
      "Every app the hosts ship answers its requests before its body streams nothing that touches the database, so a surface sees the same reply either way. The test runs the real app host in workerd with a hand-written stateless app.",
    imports: ["../testing/stateless-host.ts"],
  },
  "a-removal-that-cannot-start-stays-pending": {
    file: "apps/hosted/cloud/test/organization-removal-states.test.ts",
    rule: "When a removal's run can't be started, and nobody can say whether it runs, the job leaves it pending for its next try and starts the others.",
    whyNoSurface:
      "It takes a refusal by the service that runs removals. The test runs the job on real storage with a stand-in for that service.",
    imports: ["../testing/organization-removal-states.ts"],
  },
  "organization-removal-leaves-waiting-records-alone": {
    file: "apps/hosted/cloud/test/organization-removal-states.test.ts",
    rule: "An organization reads as removed in every state of its removal record. The job that starts removals starts a run that erases for running and erasing ones only. A held one gets a run that only cancels billing, once for each time it is held, unless no owner is left to restore it: then it is erased. Beginning a removal again changes no record. Existing records keep their values.",
    whyNoSurface:
      "A surface shows only that an organization was removed, not the state of its record. The test saves each state on real storage and runs the job.",
    imports: ["../testing/organization-removal-states.ts"],
  },
  "apps-host-failed-call-rolls-back-its-transaction": {
    file: "packages/apps-host/test/stateless-calls.test.ts",
    rule: "A call whose app code fails with an interactive transaction open has that transaction rolled back at once by the app host, not when the host's idle limit or its wait for the call's report runs out: the transaction's write is gone and the next call reads the app's database without waiting on it.",
    whyNoSurface:
      "An app built with apps ends its transactions itself, so only app code that fails mid-transaction leaves one open; the test runs the real app host in workerd with a hand-written app that does.",
    imports: ["../testing/stateless-host.ts"],
  },
  "apps-host-app-sql-isolated-from-host": {
    file: "packages/apps-host/test/stateless-calls.test.ts",
    rule: "The SQL an app runs reaches only its own database, the host's AppDatabase in the app host object's facet: the app lists only its own tables and gets no such table for the app host's records and admissions, which it can neither read, change nor drop.",
    whyNoSurface:
      "No product surface lets a person run SQL as the app; the read-only database query runs on the same AppDatabase, but only app code could try to write the host's tables. The test runs the real app host in workerd with a hand-written app that runs the SQL it is sent.",
    imports: ["../testing/stateless-host.ts"],
  },
  "removed-organization-apps-start-nothing": {
    file: "apps/hosted/server/test/removed-organization-starts.test.ts",
    rule: "When the app host asks whether an app may start its own work, the answer is no exactly when the app's organization was removed, whether or not the app host names the owner.",
    whyNoSurface:
      "The question passes only between the app host and its control plane, and a removed organization's app records are deleted within seconds.",
    imports: ["../testing/removed-organization-starts.ts"],
  },
  "apps-host-starts-nothing-while-suspended": {
    file: "packages/apps-host/test/suspended-starts.test.ts",
    rule: "Before the app host starts an app's due work by itself, also right after a deploy, it asks whether the app's owner is suspended. While the answer is yes, or does not come, the app's code is not run and its due work is kept, however long that takes. Without an answer it asks again after a while that grows and differs between apps, and calls to the app don't make it ask sooner. Once the owner is not suspended, the kept work runs once.",
    whyNoSurface:
      "Why due work did not run shows only between the app host and its control plane, and a request cannot make that answer unreadable. The test runs the real app host in workerd and answers for the control plane.",
    imports: ["../testing/start-answers.ts", "../testing/stateless-host.ts"],
  },
  "apps-host-waits-to-ask-again": {
    file: "packages/apps-host/test/suspended-starts.test.ts",
    rule: "While nobody can say whether an app may start its due work, the app host's alarm for that work is the time of its next question, whatever else of it is due or overdue. An app whose database is full keeps that alarm until it was asked. While a deploy holds the app, or it has no build, overdue work sets the alarm a while ahead and never in the past. Otherwise the earliest due time sets the alarm.",
    whyNoSurface:
      "When the app host's alarm goes off shows only inside the app host, and a request cannot make the answer unreadable.",
    imports: ["../src/worker/next-alarm.ts"],
  },
  "apps-host-checks-long-deliveries-now-and-then": {
    file: "packages/apps-host/test/suspended-starts.test.ts",
    rule: "While an app takes longer over its account events than the app host first allowed, the host's alarm for that delivery lies ahead by a whole waiting time again and never in the past.",
    whyNoSurface: "When the app host's alarm goes off shows only inside the app host.",
    imports: ["../src/worker/next-alarm.ts"],
  },
  "apps-host-wake-at-reported-time": {
    file: "packages/apps-host/test/stateless-wakes.test.ts",
    rule: "Work a call stores for later is run by exactly one wake() from the app host's own alarm, at or after the time the call's report gave, and once that wake() reports nothing left the app is not woken again: there is no wake loop and no idle check.",
    whyNoSurface:
      "When an app's wake() runs, and how often, shows only in the app host's records; a surface sees only that a scheduled job or workflow ran eventually. The test runs the real app host in workerd with a hand-written app that stores work for later.",
    imports: ["../testing/stateless-host.ts"],
  },
  "apps-host-wake-reported-during-wake-kept": {
    file: "packages/apps-host/test/stateless-wakes.test.ts",
    rule: "The next wake a call reports while a wake() runs is kept, even when that wake()'s own report, read before the call stored its work, says nothing is due: the app host wakes the app again for it and the work runs.",
    whyNoSurface:
      "The race needs a call to store work in the moment between a wake() reading its next wake and reporting it; a surface cannot time it. The test's app reads its next wake first and then holds its wake() open.",
    imports: ["../testing/stateless-host.ts"],
  },
  "apps-host-one-wake-at-a-time": {
    file: "packages/apps-host/test/stateless-wakes.test.ts",
    rule: "The app host runs at most one wake() of an app at a time: a deploy that lands while a wake() runs stops it, tells it so through stopped(), and starts the new build's wake() only once the running one has ended or 5 s have passed since it was told; a stopped wake() has no database.",
    whyNoSurface:
      "Two wake()s at once show only as the app's due work running twice at the same moment, which no surface times. The test's app tells a local observer when each wake() starts and ends.",
    imports: ["../testing/stateless-host.ts"],
  },
  "apps-host-no-lifetime-subrequest-budget": {
    file: "packages/apps-host/test/subrequest-freedom.test.ts",
    rule: "An app's calls make more than ten thousand outbound requests between them on one app host object and one database, and every request and every call succeeds: the app host counts none of them, lets no app go for them and never starts the app again.",
    whyNoSurface:
      "Cloudflare counted a facet's outbound requests over its whole life and refused those past ten thousand only on Executor Cloud; local and self-hosted workerd count none, so no surface reaches it. The test runs the real app host in workerd and has the app fetch a local server ten thousand times.",
    imports: ["../testing/stateless-host.ts"],
  },
  "mcp-lists-read-no-requirements": {
    file: "apps/hosted/server/test/mcp-app-list.test.ts",
    rule: "Answering tools/list in the default tool mode, prompts/list or resources/list reads the caller's apps once and never selects what their versions require. The apps the caller may use are listed whether they run in today's format, are served by the app host or have nothing deployed.",
    whyNoSurface:
      "The answers are the same either way; the difference is megabytes a minute leaving the database every organization shares. The test sends the requests through the hosted MCP handler and reads the statements they make.",
    imports: ["../testing/mcp-app-list.ts"],
  },
  "mcp-app-accounts-as-read-alone": {
    file: "apps/hosted/server/test/mcp-app-list.test.ts",
    rule: "For any mix of apps, requirements for one or many accounts, app or user scope, links and grants, the accounts an MCP request lists and searches each app with are those that reading that app and its version alone gives, and an app that reading alone refuses is refused with the same error, new-format apps included.",
    whyNoSurface:
      "A surface shows one way of reading. The test keeps the one-app reads as the reference and compares both on the real storage and access tables.",
    imports: ["../testing/mcp-app-list.ts"],
  },
  "mcp-all-tools-lists-follow-access": {
    file: "apps/hosted/server/test/mcp-app-list.test.ts",
    rule: "An All tools list shows tools only of apps the caller may use and the grant covers, new-format apps included, even though it reads the access to all of them at once. That read belongs to one request: an app the caller can no longer use is gone from the session's next list.",
    whyNoSurface:
      "Journeys connect one person whose access does not change between two lists of a session. The test changes the real access tables between two requests of one session.",
    imports: ["../testing/mcp-app-list.ts"],
  },
  "app-and-access-start-together": {
    file: "apps/hosted/server/test/app-and-access.test.ts",
    rule: "When the hosted server lists an app's tools, it starts reading the app and the caller's access to it at the same time, whether or not the app needs accounts, and reads the access in one statement.",
    whyNoSurface:
      "The answers are the same either way; the difference is one round trip to the database in every list. The test holds both reads and looks at which have started.",
    imports: ["../testing/app-and-access.ts"],
  },
  "app-and-access-refuse-as-in-turn": {
    file: "apps/hosted/server/test/app-and-access.test.ts",
    rule: "Listing an app's tools gives the answer that reading the app first and the caller's access second gives: what the access read finds comes before what the app read does, except that an app read that breaks is reported as such. It does so for members, admins and people who left, for shared, private, group, undeployed, unlisted and missing apps and another owner's, whichever read ends first and whichever fails.",
    whyNoSurface:
      "No surface decides which of two reads ends first or makes one fail. The test keeps the reads in turn as the reference and compares both on the real storage and access tables.",
    imports: ["../testing/app-and-access.ts"],
  },
  "app-and-access-refusal-hides-apps": {
    file: "apps/hosted/server/test/app-and-access.test.ts",
    rule: "Listing an app's tools tells a person who is no longer a member the same for every app, existing or not, and tells a member the same about another owner's app as about one that does not exist, whichever read ends first and also when the app cannot be read. Every app is checked with the same statement.",
    whyNoSurface:
      "A surface turns away a person who left before it lists an app, and none decides which of two reads ends first. The test asks the listing itself about every kind of app.",
    imports: ["../testing/app-and-access.ts"],
  },
  "app-and-access-leave-nothing-running": {
    file: "apps/hosted/server/test/app-and-access.test.ts",
    rule: "Once listing an app's tools has answered, been refused or failed, or its caller has given up, neither the read of the app nor the read of the caller's access is still running.",
    whyNoSurface:
      "A read left behind shows on no surface; it holds a database connection. The test tracks both reads and makes either break.",
    imports: ["../testing/app-and-access.ts"],
  },
  "mcp-requirements-by-version": {
    file: "apps/hosted/server/test/mcp-app-list.test.ts",
    rule: "An MCP request pairs each app with the requirements of the version it read for that app. When versions are activated after the request listed its apps, its accounts are the listed versions', and a search that takes its access and app list from another request's later read uses the later versions with their own requirements.",
    whyNoSurface:
      "It takes a deploy between two reads of one request while two others hold the shared read, which no surface can arrange. The test holds the shared reads and activates every app in between.",
    imports: ["../testing/mcp-app-list.ts"],
  },
  "mcp-lost-version-fails-its-app": {
    file: "apps/hosted/server/test/mcp-app-list.test.ts",
    rule: "When the version an MCP request listed for an app is not in storage, or what it requires cannot be read, listing its accounts and searching it fail with a storage error, and are never answered as if the app needed no accounts. The caller's other apps answer as before.",
    whyNoSurface:
      "Storage keeps an active version while its app exists, so no surface removes one, and none stores requirements this build cannot read. The test deletes or damages the row under the app.",
    imports: ["../testing/mcp-app-list.ts"],
  },
  "mcp-search-one-requirements-read": {
    file: "apps/hosted/server/test/mcp-app-list.test.ts",
    rule: "An MCP search reads what its apps' versions require in one statement, however many apps it covers.",
    whyNoSurface:
      "Statements show only as load on the database every organization shares. The test sends a search over thirty apps through the hosted MCP handler and counts them.",
    imports: ["../testing/mcp-app-list.ts"],
  },
  "mcp-accounts-as-linked": {
    file: "apps/hosted/server/test/mcp-account-links.test.ts",
    rule: "For any apps, requirements, grants and links, the accounts an MCP request lists for an app are those that reading the caller's own links alone and applying the grant gives, in the same order. Links to another member's account, a departed member's account or one the caller keeps in another organization are left out, and so are the links the whole app shares.",
    whyNoSurface:
      "A surface shows one way of reading. The test keeps the separate read as the reference and compares both on the real storage and access tables.",
    imports: ["../testing/mcp-app-list.ts"],
  },
  "mcp-shared-access-keeps-grant": {
    file: "apps/hosted/server/test/mcp-account-links.test.ts",
    rule: "An MCP request lists only the accounts its own grant allows, whichever request read the links. Requests of the same person, grant and connection waiting together share one read; a different person or grant reads its own and is given none of theirs.",
    whyNoSurface:
      "It takes several requests of different callers waiting on one read at the same moment, which no surface can arrange. The test holds the shared reads and releases them together.",
    imports: ["../testing/mcp-app-list.ts"],
  },
  "mcp-call-checks-links-again": {
    file: "apps/hosted/server/test/mcp-account-links.test.ts",
    rule: "A tool call reads its app's links when it runs and uses only accounts linked at that moment. An account unlinked after the same request listed it is not used, and the call is refused with AccountRequired when no other linked account fits.",
    whyNoSurface:
      "The account has to be unlinked between two steps of one request, which no surface can time. The test unlinks it between listing the accounts and calling the tool.",
    imports: ["../testing/mcp-app-list.ts"],
  },
  "mcp-accounts-without-combined-read": {
    file: "apps/hosted/server/test/mcp-account-links.test.ts",
    rule: "When the read that answers an MCP request's access and links together fails, each app's access and the caller's links are read on their own, and the apps are listed with the same accounts under the same grant. An app the caller has lost is still refused.",
    whyNoSurface:
      "Storage holds no row this read cannot decode, so no surface makes it fail. The test links an account whose ID cannot be read and compares the answers with those from before.",
    imports: ["../testing/mcp-app-list.ts"],
  },
  "mcp-search-one-links-read": {
    file: "apps/hosted/server/test/mcp-account-links.test.ts",
    rule: "An MCP search, and a program that searches, read the caller's linked accounts in one statement.",
    whyNoSurface:
      "Statements show only as load on the database every organization shares and as time spent waiting. The test sends both through the hosted MCP handler and counts them.",
    imports: ["../testing/mcp-app-list.ts"],
  },
  "mcp-owner-read-replaces-one": {
    file: "apps/hosted/server/test/mcp-app-list.test.ts",
    rule: "An MCP list asks once which new-format apps the caller's organization has, and never again by app. That read is the only statement when there are none and the list names no apps. Otherwise it replaces the read by app, or adds one statement when no app the caller may use needed that read. The one exception is a tools list that names apps: it reads the caller's apps at the same time, and asks by app if those answer first.",
    whyNoSurface:
      "The answers are the same either way. The test sends every list in every tool mode through the hosted MCP handler and compares its statements with those of a host that names no owner.",
    imports: ["../testing/mcp-app-list.ts"],
  },
  "mcp-looks-up-only-new-format-apps": {
    file: "apps/hosted/server/test/mcp-app-list.test.ts",
    rule: "An MCP list or search looks up the new-format deployment of each app its own app list found to be a new-format one, once. An app listed with a version, or with nothing deployed, is never looked up.",
    whyNoSurface:
      "The answers are the same either way. The test sends lists and searches in every tool mode through the hosted MCP handler and counts the apps their statements ask about.",
    imports: ["../testing/mcp-app-list.ts"],
  },
  "mcp-owner-read-same-lists": {
    file: "apps/hosted/server/test/mcp-app-list.test.ts",
    rule: "For any mix of apps and grants, in every tool mode, the MCP lists answered from the organization's new-format apps are those answered by asking about each of the caller's apps.",
    whyNoSurface:
      "A surface shows one way of reading. The test sends every list through the hosted MCP handler both ways and compares the answers.",
    imports: ["../testing/mcp-app-list.ts"],
  },
  "mcp-lists-naming-apps-read-both-at-once": {
    file: "apps/hosted/server/test/mcp-app-list.test.ts",
    rule: "In every tool mode that names apps, tools/list asks for the caller's apps without waiting for the read of the organization's new-format apps.",
    whyNoSurface:
      "The answers are the same either way; the difference is one database round trip. The test sends the list through the hosted MCP handler and records which statements were running when the app list was sent.",
    imports: ["../testing/mcp-app-list.ts"],
  },
  "mcp-default-list-reads-no-apps": {
    file: "apps/hosted/server/test/mcp-app-list.test.ts",
    rule: "In the default tool mode, tools/list for an organization with no new-format app sends one statement and never reads the app list, for any mix of apps and grants.",
    whyNoSurface:
      "The answers are the same either way; the difference is two statements for most tools lists on Cloud. The test sends the list through the hosted MCP handler and counts its statements.",
    imports: ["../testing/mcp-app-list.ts"],
  },
  "mcp-late-owner-read-same-list": {
    file: "apps/hosted/server/test/mcp-app-list.test.ts",
    rule: "A tools list that names apps shows the same apps and tools whether the read of the organization's new-format apps answers before the app list, after it or never. Answering after it costs one more statement. A failed read leaves out only the tools with a page, which no list can show without it.",
    whyNoSurface:
      "No surface can make one database read of a request fail or run late. The test does both to that one statement and compares the lists.",
    imports: ["../testing/mcp-app-list.ts"],
  },
  "mcp-only-one-list-starts-both-reads": {
    file: "apps/hosted/server/test/mcp-app-list.test.ts",
    rule: "In every tool mode that names apps, only a request that is one tools/list starts the app list beside the read of the organization's new-format apps. A batch, a tool call and a page read wait for that read as before.",
    whyNoSurface:
      "The answers are the same either way; the difference is which statements a request sends. The test sends each request through the hosted MCP handler and records which statements were running when the app list was sent.",
    imports: ["../testing/mcp-app-list.ts"],
  },
  "mcp-failed-app-list-leaves-the-rest": {
    file: "apps/hosted/server/test/mcp-app-list.test.ts",
    rule: "When the caller's app list cannot be read, tools/list answers in every tool mode that names apps with the tools that belong to no app, also for an organization with new-format apps.",
    whyNoSurface:
      "No surface can make one database read of a request fail. The test fails that one statement and compares the answer with the default list.",
    imports: ["../testing/mcp-app-list.ts"],
  },
  "mcp-closed-connection-stops-the-list": {
    file: "apps/hosted/server/test/mcp-app-list.test.ts",
    rule: "In every tool mode that names apps, closing the connection of a tools/list stops the read of the organization's new-format apps, of the app list or of the caller's access at once, and the session's next list is whole.",
    whyNoSurface:
      "The client has left, so it sees nothing. The test holds each statement in turn, closes the connection and checks that the statement was given up.",
    imports: ["../testing/mcp-app-list.ts"],
  },
  "mcp-skill-listing-reads-together": {
    file: "apps/hosted/server/test/mcp-skill-listing.test.ts",
    rule: "An MCP skills/list reads which apps the caller has, their versions, access and accounts once, each in one statement however many apps there are. After skills load, the apps whose loads finish together are checked again in shared statements, so fifty apps whose skills are kept cost fewer than one statement for every two apps. An app whose own code runs costs one more, made just before it runs. The connection is checked once a second. It is also checked, with whether the credentials were replaced, for the apps whose code is about to run, in statements they share.",
    whyNoSurface:
      "A caller gets the same skills either way. Statements show only as time spent waiting and as load on the database every organization shares. The test sends skills/list through the hosted MCP handler, with one SDK per request as on Cloud, and counts them.",
    imports: ["../testing/mcp-skill-listing.ts"],
  },
  "mcp-skill-listing-as-read-alone": {
    file: "apps/hosted/server/test/mcp-skill-listing.test.ts",
    rule: "For any mix of roles, groups, audiences, linked accounts, account requirements and grants, an MCP skills/list gives each app the skills that reading that app's skills alone gives, run with the same accounts, and leaves out an app that reading alone refuses, for the same reason.",
    whyNoSurface:
      "A surface shows one way of reading. The test keeps the one-app read as the reference and compares both on the real storage and access tables.",
    imports: ["../testing/mcp-skill-listing.ts"],
  },
  "mcp-skill-listing-checks-after-each-load": {
    file: "apps/hosted/server/test/mcp-skill-listing.test.ts",
    rule: "An MCP skills/list checks the caller's access to an app again after that app's skills load and before it returns them, whether they came from the app's own code, a kept copy or the app's package. When access was lost meanwhile the app is left out, and the other apps, checked in the same statements, are listed.",
    whyNoSurface:
      "Access has to change between two reads of one request while one app's load is held open, which no surface can arrange. The test holds the load and withdraws access.",
    imports: ["../testing/mcp-skill-listing.ts"],
  },
  "mcp-skill-listing-current-accounts": {
    file: "apps/hosted/server/test/mcp-skill-listing.test.ts",
    rule: "When a personal or app-wide account linked to an app is replaced while an MCP skills/list loads that app's skills, the skills loaded with the old account are dropped, and the list answers with those loaded with the account linked now.",
    whyNoSurface:
      "The account has to change while one app's load is held open, which no surface can arrange. The test holds the load and replaces the link.",
    imports: ["../testing/mcp-skill-listing.ts"],
  },
  "mcp-skill-listing-as-read-now": {
    file: "apps/hosted/server/test/mcp-skill-listing.test.ts",
    rule: "Whatever happens to access, groups and linked accounts while overlapping MCP skills/list requests run, every app a list shows was usable, with the account it was loaded with, at some moment between the end of its load and the answer. An app that stayed usable is never missing, also when its account changed. An app's code never starts with an account that was replaced before its checks.",
    whyNoSurface:
      "The changes have to fall at chosen moments between a list's statements, which no surface can arrange. The test replays generated changes on a clock it controls, against the real storage and access tables.",
    imports: ["../testing/mcp-skill-listing.ts", "../testing/skill-listing-histories.ts"],
  },
  "mcp-skill-listing-lost-read": {
    file: "apps/hosted/server/test/mcp-skill-listing.test.ts",
    rule: "An MCP skills/list reads its apps, their versions, access and accounts once for all of them. A statement that fails or takes a second is tried once more, for half a second. When that is lost too, the list reads each app alone, with that app's own checks, and still lists every app within its five seconds. An app withdrawn or relinked before its turn is refused or loaded with its new account.",
    whyNoSurface:
      "It takes one failed or hanging database statement and a change at a chosen moment of the same request, which no surface can arrange.",
    imports: ["../testing/mcp-skill-listing.ts", "../testing/skill-listing-histories.ts"],
  },
  "mcp-skill-listing-lost-once": {
    file: "apps/hosted/server/test/mcp-skill-listing.test.ts",
    rule: "A statement that an MCP skills/list makes once for all of its apps, and that fails or hangs once, is made once more. The list then goes on reading its apps together, so it costs at most four statements more than when nothing is lost.",
    whyNoSurface:
      "The skills shown are the same either way. The difference is the number of statements, which the test counts.",
    imports: ["../testing/mcp-skill-listing.ts", "../testing/skill-listing-histories.ts"],
  },
  "mcp-skill-listing-slow-database": {
    file: "apps/hosted/server/test/mcp-skill-listing.test.ts",
    rule: "When every statement takes equally long, 0.4, 0.6 or 0.8 seconds, an MCP skills/list of one, three or eleven apps lists at least as many of them as a list that reads each app by itself, both when the skills are kept and when every app's code has to run.",
    whyNoSurface:
      "It takes a database that is slow for every statement of a list, which no surface can arrange. The test runs the hosted MCP handler on a clock it controls, with four connections.",
    imports: ["../testing/mcp-skill-listing.ts", "../testing/skill-listing-histories.ts"],
  },
  "mcp-skill-listing-current-credentials": {
    file: "apps/hosted/server/test/mcp-skill-listing.test.ts",
    rule: "When an account keeps its id but gets new credentials while an MCP skills/list runs, an app that is checked after that, just before its code runs, uses the new ones and is listed, also when it has a second account that did not change. While checks are shared, code starts at most a second after its check.",
    whyNoSurface:
      "The credentials have to be replaced while the first eight apps of a list are held loading, which no surface can arrange. The test records which credentials each app's code started with.",
    imports: ["../testing/mcp-skill-listing.ts", "../testing/skill-listing-histories.ts"],
  },
  "mcp-skill-listing-lost-check": {
    file: "apps/hosted/server/test/mcp-skill-listing.test.ts",
    rule: "A statement that checks several loaded apps of an MCP skills/list together may fail or hang, once or every time. The apps are then checked alone, so no app is left out for it, and an app that was refused meanwhile is still not shown. A lost statement that only one app needs leaves out that app.",
    whyNoSurface:
      "It takes one failed or hanging database statement at a chosen position of a request, which no surface can arrange.",
    imports: ["../testing/mcp-skill-listing.ts", "../testing/skill-listing-histories.ts"],
  },
  "mcp-skill-listing-lost-connection": {
    file: "apps/hosted/server/test/mcp-skill-listing.test.ts",
    rule: "An MCP skills/list checks its connection again just before any app's code runs, so once the connection is revoked or limited no more app code starts for it, before or after the list has answered. Skills that need no app code are added on a check at most a second old.",
    whyNoSurface:
      "The connection has to change at a chosen moment while a list runs, and code that starts after the answer shows nowhere. The test records when each app's code starts.",
    imports: ["../testing/mcp-skill-listing.ts", "../testing/skill-listing-histories.ts"],
  },
  "mcp-skill-listing-connection-check-age": {
    file: "apps/hosted/server/test/mcp-skill-listing.test.ts",
    rule: "The connection check that lets an MCP skills/list add skills that need no app code is a second old one second after it was asked, however long its answer took.",
    whyNoSurface:
      "The connection has to be revoked just after a slow check of it began, which no surface can arrange.",
    imports: ["../testing/mcp-skill-listing.ts", "../testing/skill-listing-histories.ts"],
  },
  "mcp-skill-listing-shares-without-access": {
    file: "apps/hosted/server/test/mcp-skill-listing.test.ts",
    rule: "Overlapping MCP skills/list requests of one connection share an app's running load also while the read of the caller's access and accounts fails or hangs, so a struggling database is not asked for every app once per list.",
    whyNoSurface:
      "It takes a database that keeps failing one statement while several lists overlap. The test counts how often each app's skills load.",
    imports: ["../testing/mcp-skill-listing.ts", "../testing/skill-listing-histories.ts"],
  },
  "mcp-skill-listing-refuses-one": {
    file: "apps/hosted/server/test/mcp-skill-listing.test.ts",
    rule: "When a check refuses one app of an MCP skills/list, only that app is read again. The apps checked in the same statement are listed without another read. When the connection changed but still allows the apps, those that had already loaded are not loaded again.",
    whyNoSurface:
      "The skills shown are the same either way. The difference is the number of statements and loads, which the test counts.",
    imports: ["../testing/mcp-skill-listing.ts", "../testing/skill-listing-histories.ts"],
  },
  "mcp-skill-listing-shares-one-selection": {
    file: "apps/hosted/server/test/mcp-skill-listing.test.ts",
    rule: "MCP skills/list requests from one connection share an app's running load only while the connection's permissions are the same for both. When a linked account is replaced during that load, the load is made again for all of them, so a request that starts after either changed never answers with the older skills.",
    whyNoSurface:
      "Two requests have to overlap while one app's load is held open and an account or the connection's permissions change between them, which no surface can arrange.",
    imports: ["../testing/mcp-skill-listing.ts"],
  },
  "mcp-skill-listing-slow-apps": {
    file: "apps/hosted/server/test/mcp-skill-listing.test.ts",
    rule: "Each MCP skills/list waits at most five seconds for its apps' skills, counted from when it has read which apps there are, however many other lists wait for the same slow app. An app slower than that is left out of that answer alone, every other app is listed, and the listing's trace says how many apps it asked for and how many were still loading when it answered.",
    whyNoSurface:
      "Lists have to overlap at chosen moments around the five-second limit, and the count is only in telemetry. The test runs the hosted MCP handler on a clock it controls, with a round trip for every statement and four connections.",
    imports: ["../testing/mcp-skill-listing.ts"],
  },
  "mcp-skill-listing-burst": {
    file: "apps/hosted/server/test/mcp-skill-listing.test.ts",
    rule: "Twenty MCP skills/list requests within a second for an organization with 56 apps, over four database connections with 50 ms round trips, each list every app, both when the skills are kept and when each app's code has to run.",
    whyNoSurface:
      "Whether a list is cut depends on how long its statements queue, which a surface on a fast local database never shows. The test runs the hosted MCP handler on a clock it controls.",
    imports: ["../testing/mcp-skill-listing.ts"],
  },
  "skill-prefetch-missing-check-refuses": {
    file: "packages/sdk/test/skill-prefetch.test.ts",
    rule: "After an app's skills load, they are served only when the shared check has an answer for that app and the answer allows it. An app the check has no answer for is refused.",
    whyNoSurface:
      "Today the shared check answers for every app it is asked about, so no surface can make an answer go missing. The test leaves some out.",
    imports: ["../testing/skill-prefetch-checks.ts"],
  },
  "gathered-checks-own-fresh-answers": {
    file: "packages/sdk/test/gathered.test.ts",
    rule: "Checks that share a statement run one round at a time. Each gets the answer for its own item, from a round that began after it asked. When the check running a round is cancelled, the others in the round run it again instead of waiting for ever.",
    whyNoSurface:
      "It takes a cancelled check at a chosen moment among overlapping ones, which no surface can arrange.",
    imports: ["../testing/gathered-checks.ts"],
  },
  "gathered-checks-survive-lost-rounds": {
    file: "packages/sdk/test/gathered.test.ts",
    rule: "A statement that several checks share is tried once more when it fails or takes too long. When the second try is lost too, each check asks alone, and so does every later one. A check waits for at most the tries of the round before its own and of its own, also when the database takes a second to stop a statement that was given up.",
    whyNoSurface:
      "It takes a failed or hanging statement at a chosen moment among overlapping checks, which no surface can arrange.",
    imports: ["../testing/gathered-checks.ts"],
  },
  "workflow-run-ends-without-the-app": {
    file: "apps/hosted/server/test/workflow-app-refusal.test.ts",
    rule: "A workflow run of a person who may no longer use the app ends at once, when it opens and at its next step, whether or not it uses an account. The hosted check's refusal is told apart from storage being down, which the run waits out.",
    whyNoSurface:
      "Access has to end between two steps of one run, and a surface shows only that the run failed, not that it wasn't tried again first.",
    imports: ["../testing/workflow-app-refusal.ts"],
  },
  "workflow-run-outlives-a-short-outage": {
    file: "packages/sdk/test/workflow-run-outage.test.ts",
    rule: "When a workflow run's accounts cannot be read, opening the run is tried again for about half a minute, and a step is tried again as its own retry options or the host's engine say, also when the app runs in a process of its own. No finished step runs again. Only a certain answer ends the run at once: the sign-in has ended, an account is missing or its use is refused.",
    whyNoSurface:
      "Storage or a sign-in service has to fail at one exact read of a run and work again at the next.",
    imports: ["../testing/workflow-outage.ts"],
  },
  "workflow-run-waits-for-a-kept-sign-in": {
    file: "packages/sdk/test/oauth-refused-renewals.test.ts",
    rule: "Executor asks to reconnect an account once its service has refused every renewal for a day, but keeps the saved sign-in and tries it again every few hours. Workflow runs count that as an outage. Only a sign-in the service says has ended is certain and ends the run at once.",
    whyNoSurface:
      "Every state here follows a day of a service refusing renewals, which no journey waits for. The test signs in and renews through the SDK's real OAuth code over a real database and a controlled clock, against a stand-in service.",
    imports: [
      "../testing/oauth-callbacks.ts",
      "../src/implementation/through-outage.ts",
      "../src/implementation/tools.ts",
    ],
  },
  "workflow-run-waits-for-a-missing-client": {
    file: "packages/sdk/test/oauth-refused-renewals.test.ts",
    rule: "An account signed in through the operator's own OAuth client can't be renewed while that client isn't configured. Its saved sign-in still works once the client is back, so workflow runs count that as an outage. A sign-in that has expired and has nothing to renew it with is certain and ends the run at once.",
    whyNoSurface:
      "The operator's client has to go missing after an account signed in and come back later, which no surface can do to a running host.",
    imports: [
      "../testing/oauth-callbacks.ts",
      "../src/implementation/through-outage.ts",
      "../src/implementation/tools.ts",
    ],
  },
  "workflow-starts-overlap": {
    file: "apps/hosted/server/test/workflow-starts.test.ts",
    rule: "Starts of one app's workflows, also with the same account, are saved side by side. None waits until another has been saved.",
    whyNoSurface:
      "It shows only as time a start takes while others are being saved. The test stops real starts on a real Postgres just before they commit.",
    imports: ["../testing/workflow-starts.ts"],
  },
  "workflow-start-sees-its-app-and-accounts": {
    file: "apps/hosted/server/test/workflow-starts.test.ts",
    rule: "A workflow start and a removal of its app, a removal of an account it uses, or a deploy or activation of another version take turns. When the start is saved first, the removal is refused because of the run. When the change is saved first, the start is refused and leaves no run.",
    whyNoSurface:
      "Two requests cannot be made to meet at this moment. The test stops one of them midway on a real Postgres.",
    imports: ["../testing/workflow-starts.ts"],
  },
  "app-changes-go-before-later-starts": {
    file: "apps/hosted/server/test/workflow-starts.test.ts",
    rule: "A deploy, an activation or a removal of an app that waits for workflow starts under way goes before every start that comes after it, however many starts overlap.",
    whyNoSurface:
      "Three requests cannot be made to meet in this order. The test stops a real start on a real Postgres just before it commits.",
    imports: ["../testing/workflow-starts.ts"],
  },
  "workflow-starts-leave-a-gap": {
    file: "apps/hosted/server/test/workflow-starts.test.ts",
    rule: "No workflow start begins to be saved in the last 50 milliseconds of a second, so any other write of its app or accounts gets through although starts overlap.",
    whyNoSurface:
      "It needs starts that overlap without a gap at an exact moment. The test sets the clock and stops a real start on a real Postgres just before it commits.",
    imports: ["../testing/workflow-starts.ts"],
  },
  "workflow-start-beside-older-server": {
    file: "apps/hosted/server/test/workflow-starts.test.ts",
    rule: "While servers are being replaced, a workflow start and one with the same key on a server of the release before, which locks the app before it saves the run, give one run, and neither fails.",
    whyNoSurface:
      "It needs two releases at one moment. The test takes the older server's locks itself on a real Postgres.",
    imports: ["../testing/workflow-starts.ts"],
  },
  "workflow-start-key-gives-one-run": {
    file: "apps/hosted/server/test/workflow-starts.test.ts",
    rule: "Starts with the same app, caller, input and key that run at the same time save one run and all return it.",
    whyNoSurface:
      "Two requests cannot be made to meet at this moment. The test stops one of them midway on a real Postgres.",
    imports: ["../testing/workflow-starts.ts"],
  },
  "workflow-run-page-access-as-one-by-one": {
    file: "apps/hosted/server/test/workflow-run-access.test.ts",
    rule: "For any person, app audience and page of workflow runs, the runs a page shows are exactly those that reading each run, its app and its version one at a time and applying the same access checks would show, in the same order, and it fails with the same error when that would (when runs on the page fail in different ways, with one of those errors), including after a member has left or an account or the app is gone.",
    whyNoSurface:
      "The two ways of reading differ only inside the server; a surface shows one of them. The test keeps the one-at-a-time reads as the reference and compares both on the real storage and access tables.",
    imports: ["../testing/workflow-run-access.ts"],
  },
  "workflow-run-page-hides-by-rule": {
    file: "apps/hosted/server/test/workflow-run-access.test.ts",
    rule: "On a page of workflow runs a person sees runs without an actor and their own, never another person's, and only those whose member accounts they own and whose app accounts the app still has from a current member; a person who may not use the app, or has left the organization, sees none.",
    whyNoSurface:
      "Most of these runs need accounts removed or members gone after a run started, which no surface arranges on one page. The test writes each kind of run to the real storage and reads the page as each person.",
    imports: ["../testing/workflow-run-access.ts"],
  },
  "workflow-run-page-fixed-statements": {
    file: "apps/hosted/server/test/workflow-run-access.test.ts",
    rule: "Checking who may see a page of workflow runs takes a fixed number of database statements, whatever the length of the page.",
    whyNoSurface:
      "Statements show only as load on the database every organization shares. The test counts them on the real storage.",
    imports: ["../testing/workflow-run-access.ts"],
  },
  "apps-host-account-calls-bounded-per-app": {
    file: "packages/apps-host/test/account-call-burst.test.ts",
    rule: "However many tokens, account lists, owners and rejections one app asks for at once, the app host starts at most accountCallLimits.atOnce of them at the host, and starts another only when one ends or has run for accountCallLimits.holdMs; the rest wait in that app's own object and are all answered, and another app's request does not wait behind them.",
    whyNoSurface:
      "The bound shows only as how many of one app's requests are open at the host at the same moment, which no surface counts; on Executor Cloud each holds a connection of the database pool every app shares. The test runs the real app host in workerd and counts the requests its two apps have open.",
    imports: ["../testing/account-calls.ts", "../testing/stateless-host.ts"],
  },
  "apps-host-account-list-reads-do-not-wait-for-the-link": {
    file: "packages/apps-host/test/account-lists.test.ts",
    rule: "Listing the accounts linked for an app's person reads the accounts and checks the person's membership without waiting for the app's dashboard link, and answers once both are read.",
    whyNoSurface:
      "Reading them one after the other gives the same answer, only later by one database answer; no surface shows which read waited. The test holds the link's read open and sees the member check run.",
    imports: ["../testing/account-lists.ts"],
  },
  "apps-host-account-list-failed-read-is-unavailable": {
    file: "packages/apps-host/test/account-lists.test.ts",
    rule: "A list of an app's linked accounts answers Unavailable, saying Executor could not read its saved data, whichever of its reads fails and however many do; it never answers with an empty list.",
    whyNoSurface:
      "No surface can make one of the host's own database reads fail while the others succeed. The test fails each read, and the pairs that can fail together, at the route apps ask.",
    imports: ["../testing/account-lists.ts"],
  },
  "apps-host-account-list-empty-for-a-departed-member": {
    file: "packages/apps-host/test/account-lists.test.ts",
    rule: "A list of the accounts linked for a person who is no longer a member of the organization that owns the app is empty, though the links are still stored.",
    whyNoSurface:
      "The host unlinks a person's accounts soon after they leave, so a surface shows an empty list either way. The test keeps the stored link and leaves the person out of the members.",
    imports: ["../testing/account-lists.ts"],
  },
  "app-token-first-refusal-answers": {
    file: "apps/hosted/server/test/app-account-tokens.test.ts",
    rule: "An app's request for an account token is decided in one order: the app is deployed, it declares the account, the account is linked, the person it is linked for, or who linked it for the app, is still a member, the service has not rejected it, and it belongs to the app's owner. The first that fails is the answer, however many others would fail too, and all but the last are answered without reading the account's credential.",
    whyNoSurface:
      "The dashboard and the app host set these up one at a time and undo most of them together, so no surface can put an app in every combination. The test stores each combination on a hosted organization and on Local and asks the route apps ask.",
    imports: ["../testing/app-account-tokens.ts"],
  },
  "app-token-pins-choose-the-account": {
    file: "apps/hosted/server/test/app-account-tokens.test.ts",
    rule: "When a call is pinned to accounts, a token request for its caller's account gets the first pinned account the caller has linked, or the answer that none is linked; a request naming an account outside the pins gets none. Pins say nothing about another person's account or the app's.",
    whyNoSurface:
      "A surface shows one connection's pins and its account, not which of several linked accounts was chosen when some pins are unlinked. The test asks with each kind of pin list at the route apps ask.",
    imports: ["../testing/app-account-tokens.ts"],
  },
  "app-token-each-slot-gives-its-own-account": {
    file: "apps/hosted/server/test/app-account-tokens.test.ts",
    rule: "A token request names one of the accounts its app declares and gets the token of the account linked under that name, never one linked for the same holder under another name.",
    whyNoSurface:
      "Every surface gives an app the account it asked for; a mix-up would show only in what the app does with it. The test links accounts under two of three names and asks for each at the route apps ask.",
    imports: ["../testing/app-account-tokens.ts"],
  },
  "app-token-departed-member-gets-none": {
    file: "apps/hosted/server/test/app-account-tokens.test.ts",
    rule: "A link for a person who is no longer a member of the organization that owns the app gives no token, though it is still stored. Their unlink hook, while it runs, is given it for ten minutes after the unlink began and never later.",
    whyNoSurface:
      "The host unlinks a person's accounts soon after they leave, so a surface sees no link either way, and none can move the unlink back ten minutes. The test stores the link and the times itself.",
    imports: ["../testing/app-account-tokens.ts"],
  },
  "app-token-unlinked-account-serves-its-hook": {
    file: "apps/hosted/server/test/app-account-tokens.test.ts",
    rule: "Once an account is being unlinked, only a token request that names it gets its token, and only within 30 seconds of the start of its unlink hook.",
    whyNoSurface:
      "The unlink hook starts at once and ends in seconds, so no surface can ask just before it starts or after its time is up. The test starts the hook and moves its start back.",
    imports: ["../testing/app-account-tokens.ts"],
  },
  "app-token-rejected-account-needs-reconnection": {
    file: "apps/hosted/server/test/app-account-tokens.test.ts",
    rule: "An account whose credential the service rejected answers that it needs reconnecting to everything but the app's own check of it, and works again once a person has connected it anew.",
    whyNoSurface:
      "The service's answer decides when an account is rejected, and the check runs inside the app host. The test stores the rejection and asks with and without the check's leave.",
    imports: ["../testing/app-account-tokens.ts"],
  },
  "app-token-retired-one-password-says-what-to-do": {
    file: "apps/hosted/server/test/app-account-tokens.test.ts",
    rule: "An account that a beta saved as a pointer to 1Password gives an app no token, and the app's error says that Executor no longer supports 1Password and to reconnect the account and enter the key.",
    whyNoSurface:
      "Only an earlier beta saved such accounts. The test writes one as that beta did and asks for its token.",
    imports: ["../testing/app-account-tokens.ts"],
  },
  "app-token-account-stays-with-its-owner": {
    file: "apps/hosted/server/test/app-account-tokens.test.ts",
    rule: "The SDK hands an app an account only when the account's owner is the app's owner, even when a link says otherwise, and hands one over to be linked only when it also is for the service the app declares.",
    whyNoSurface:
      "Linking refuses an account of another owner or service, so no surface can store such a link. The test stores one and asks both the route apps ask and the SDK.",
    imports: ["../testing/app-account-tokens.ts"],
  },
  "app-token-link-checked-before-the-credential-is-read": {
    file: "apps/hosted/server/test/app-account-tokens.test.ts",
    rule: "The SDK checks that the account is linked to the app before it sends the first statement that reads the account's credential; an account unlinked after the request began is refused without that statement.",
    whyNoSurface:
      "The answer is the same whether or not the credential was read first; only the statements sent show it. The test unlinks the account in the middle of a request and reads the statements.",
    imports: ["../testing/app-account-tokens.ts"],
  },
  "app-token-link-checked-before-the-sign-in-is-read": {
    file: "apps/hosted/server/test/app-account-tokens.test.ts",
    rule: "The SDK checks that a signed-in account is linked to the app before it sends the first statement that reads the account's credential or its refresh token; an account unlinked after the request began is refused without either.",
    whyNoSurface:
      "The answer is the same whether or not the refresh token was read first; only the statements sent show it. The test unlinks the account in the middle of a request and reads the statements.",
    imports: ["../testing/app-account-tokens.ts"],
  },
  "organization-removal-job-counts-waiting-removals": {
    file: "apps/hosted/cloud/test/organization-removal-counts.test.ts",
    rule: "The job that starts organization removals every minute reports how many organizations are on hold and how many are being erased, whatever their dates. When they cannot be counted it reports neither number, never zero.",
    whyNoSurface:
      "The counts are only in the job's trace. The test runs the job on real storage and reads its span.",
    imports: ["../testing/organization-removal-counts.ts"],
  },
  "organization-removal-job-counts-overdue-removals": {
    file: "apps/hosted/cloud/test/organization-removal-counts.test.ts",
    rule: "The job that starts organization removals every minute reports how many have run for over an hour, those that began on or after Dec 29, 2026 apart from earlier ones. It still starts every removal when they cannot be counted, and then reports no count.",
    whyNoSurface:
      "The counts are only in the job's trace. The test runs the job on real storage and reads its span.",
    imports: ["../testing/organization-removal-counts.ts"],
  },
  "app-token-unlinked-while-renewing": {
    file: "apps/hosted/server/test/app-account-tokens.test.ts",
    rule: "An account unlinked while its access token is being renewed is refused after the renewal, though its new token is ready, and the renewed sign-in is saved for the next link.",
    whyNoSurface:
      "It needs an unlink to land while the service is answering a renewal. The test's service unlinks the account before it answers.",
    imports: ["../testing/app-account-tokens.ts"],
  },
  "app-token-unlinked-while-another-server-renews": {
    file: "apps/hosted/server/test/app-account-tokens.test.ts",
    rule: "A server that waited for another server to renew an account checks the link again before it answers, so an account unlinked during the wait gives no token from either server.",
    whyNoSurface:
      "It needs an unlink to land while one server waits for another's renewal. The test's service answers only once the second server is waiting and the account is unlinked.",
    imports: ["../testing/app-account-tokens.ts"],
  },
  "app-token-late-claim-renews-nothing": {
    file: "apps/hosted/server/test/app-account-tokens.test.ts",
    rule: "A server that read an expired sign-in before another server claimed its renewal cannot claim it afterwards: the refresh token is sent once, and the late server answers with the renewed token.",
    whyNoSurface:
      "A service that accepts a refresh token once ends the sign-in when it is sent twice, but no surface can hold one server's claim back. The test holds it until the other server's refresh has reached the service.",
    imports: ["../testing/app-account-tokens.ts"],
  },
  "app-token-two-servers-renew-once": {
    file: "apps/hosted/server/test/app-account-tokens.test.ts",
    rule: "Two servers that find the same access token expired at the same moment send its refresh token once; the other waits and answers with the renewed token.",
    whyNoSurface:
      "A service that accepts a refresh token once ends the sign-in when it is sent twice, but no surface can make two servers claim a renewal together. The test holds both until each is about to.",
    imports: ["../testing/app-account-tokens.ts"],
  },
  "app-token-account-and-service-in-one-read": {
    file: "apps/hosted/server/test/app-account-tokens.test.ts",
    rule: "A token request reads the account's credential and the service it was connected to in one statement, whether the account holds a key or a sign-in.",
    whyNoSurface:
      "Reading them one after the other gives the same token, only later by one database answer. The test counts the statements that reach the database client.",
    imports: ["../testing/app-account-tokens.ts"],
  },
  "app-token-none-without-its-record": {
    file: "apps/hosted/server/test/app-account-tokens.test.ts",
    rule: "A token is released only after its use is recorded; when the record cannot be written the request answers that Executor could not read its saved data.",
    whyNoSurface:
      "No surface can make this one write fail while every read succeeds. The test has the database refuse it.",
    imports: ["../testing/app-account-tokens.ts"],
  },
  "apps-host-app-account-follows-its-owners-membership": {
    file: "apps/hosted/server/test/app-account-membership.test.ts",
    rule: "On a hosted Executor, an account a member linked for everyone who uses an app is handed to the app and named in its lists while that member belongs to the app's organization, and again if they rejoin. In between the app is answered NotLinked, the dashboard shows the account as needing reconnection, and the link stays stored; its unlink hook runs without the credential when someone replaces it.",
    whyNoSurface:
      "New-format apps can be deployed only on an Executor with an app domain, which no journey or hosted test host has. The test asks at the route apps ask, with the hosted membership rules.",
    imports: ["../testing/app-account-membership.ts"],
  },
  "apps-host-app-account-of-another-member-is-served": {
    file: "apps/hosted/server/test/app-account-membership.test.ts",
    rule: "Each account linked for everyone who uses an app is served by its own owner's membership: an app that holds several gets those whose owners are members, whichever was linked first. A host where one person owns every account checks no membership.",
    whyNoSurface:
      "New-format apps can be deployed only on an Executor with an app domain, which no journey or hosted test host has. The test asks at the route apps ask, with the hosted membership rules.",
    imports: ["../testing/app-account-membership.ts"],
  },
  "apps-host-app-account-credential-is-read-only-for-members": {
    file: "apps/hosted/server/test/app-account-membership.test.ts",
    rule: "Executor reads, and so may renew, the credential of an account linked for everyone who uses an app only while the account's owner is a member. That holds for its own work too: hiding secrets in the message of a failed check, and comparing what an account was granted with what a new version of the app asks for.",
    whyNoSurface:
      "The work happens inside the server and its answers do not say which credentials it read. The test counts the reads.",
    imports: ["../testing/app-account-membership.ts"],
  },
  "apps-host-app-account-unread-membership-is-unavailable": {
    file: "apps/hosted/server/test/app-account-membership.test.ts",
    rule: "When the membership of an account's owner cannot be read, the app's request for the account, its list and its owners answer Unavailable, never NotLinked or an empty list, and the link is unchanged.",
    whyNoSurface:
      "New-format apps can be deployed only on an Executor with an app domain, which no journey or hosted test host has. The test asks at the route apps ask, with the hosted membership rules.",
    imports: ["../testing/app-account-membership.ts"],
  },
  "apps-host-account-line-traced": {
    file: "packages/apps-host/test/account-call-burst.test.ts",
    rule: "Every account request an app makes leaves one span naming the app and the operation, with how long it waited in the app's line, how many were open and waiting, and how many were turned away since the last; a missing or malformed report leaves only those numbers out.",
    whyNoSurface:
      "Traces are read by whoever runs Executor Cloud, not on any surface. The test sends requests to the capability route and reads the spans they leave.",
    imports: ["../testing/account-calls.ts"],
  },
  "apps-host-account-check-leave-ends-with-check": {
    file: "packages/apps-host/test/account-call-burst.test.ts",
    rule: "Whether an app is checking an account, or running its unlink hook, is read when its token request leaves the line for the host, not when it joins, so a request that outwaits the check or hook has no leave from it.",
    whyNoSurface:
      "It needs a token request left waiting behind a full line while the check that made it ends, which no surface arranges. The test holds the line full, ends the check and reads what reaches the host.",
    imports: ["../testing/account-calls.ts", "../testing/stateless-host.ts"],
  },
  "apps-host-account-call-places-come-back": {
    file: "packages/apps-host/test/account-call-burst.test.ts",
    rule: "A place in an app's line of account calls is freed exactly once: when its request ends, or after the hold time if it never does; a request that waits longer than the wait time leaves the line without a place.",
    whyNoSurface:
      "A lost place shows only as the app's account calls slowing down for as long as its object lives, and a place freed twice only as one request too many at the host. The test drives the line itself with short times.",
    imports: ["../testing/account-calls.ts"],
  },
  "apps-host-app-database-keeps-facet-data": {
    file: "packages/apps-host/test/app-database.test.ts",
    rule: "The host's AppDatabase runs in the facet an app's own code ran in before apps were stateless, so the data that code wrote is read and written by the AppDatabase after workerd restarts, with no migration of the data.",
    whyNoSurface:
      "Only an app deployed before apps were stateless has data its own code wrote in the facet; no surface deploys one. The test writes the data with a facet class of the old shape in a real workerd, restarts it, and reads it through AppDatabase.",
    imports: ["../testing/prepare-records.ts"],
  },
  "organization-removal-clears-data-step-records": {
    file: "apps/hosted/server/test/organization-removal.test.ts",
    rule: "Once an organization's removal is finished, the items that data steps recorded hold none of its apps or accounts any more, and a step that was still running records none again. The items of other organizations stay.",
    whyNoSurface:
      "No surface shows the records of the data steps. The test reads them from the database.",
    imports: ["../testing/organization-history.ts"],
  },
  "apps-host-app-sql-results-bounded": {
    file: "packages/apps-host/test/app-database.test.ts",
    rule: "What one statement or batch of an app's SQL returns is bounded by the host while the cursor is read: past 100,000 rows or 16 MB, or a batch of more than 2,000 statements, the call fails with SqlResultRefused instead of being read into the app host's memory; a read-only query's own row, byte and cell limits only narrow the host's; and the database answers the next statement.",
    whyNoSurface:
      "Only an app's own code sends SQL that returns this much, and the failure shows to the app as its statement's error; no surface sends such a statement. The test runs the host's AppDatabase in a real workerd and sends it recursive queries that return too many rows and too many bytes.",
    imports: ["../testing/prepare-records.ts"],
  },
  "apps-host-savepoint-outcome-its-own": {
    file: "packages/apps-host/test/app-database.test.ts",
    rule: "In an app's transaction the outcome the app is given for a savepoint is the savepoint's own, even when the statement before it failed, so the app's nesting and the database's stay the same and the savepoint's writes commit; a 33rd savepoint open at once is refused and the transaction goes on.",
    whyNoSurface:
      "The order of a transaction's commands and their outcomes is between the app's SQL client and the host's database; a surface sees only whether the app's writes landed. The test drives the host's AppDatabase in a real workerd with a scripted feeder.",
    imports: ["../testing/prepare-records.ts"],
  },
  "apps-host-idle-apps-stay-loaded-for-their-idle-time": {
    file: "packages/apps-host/test/idle-apps.test.ts",
    rule: "On an app host that loads apps without names (Local and self-host), an app that is not called stays loaded for EXECUTOR_APP_WORKER_IDLE_SECONDS, longer than workerd keeps an object nobody calls, and is unloaded soon after. Neither a database transaction the app ran nor reading its records keeps it loaded.",
    whyNoSurface:
      "An app answers the same whether it stayed loaded or was loaded again; only the time of the call and the host's memory differ. The test runs the real app host with a short idle time and asks each app whether it is still the copy that answered before.",
    imports: ["../testing/stateless-host.ts"],
  },
  "apps-host-longest-idle-app-unloads-first": {
    file: "packages/apps-host/test/idle-apps.test.ts",
    rule: "An app host that loads apps without names keeps at most EXECUTOR_APP_WORKERS idle and busy apps loaded as long as idle ones can go: the app idle longest is unloaded first, and one with a call or due work running never.",
    whyNoSurface:
      "An app answers the same whether it stayed loaded or was loaded again; only the time of the call and the host's memory differ. The test runs the real app host with room for two apps and asks three of them whether each is still the copy that answered before.",
    imports: ["../testing/stateless-host.ts"],
  },
  "apps-host-transaction-commands-released": {
    file: "packages/apps-host/test/app-database.test.ts",
    rule: "The host's database releases each command it pulls from an app's transaction, in savepoints too and whether the transaction commits or rolls back. A command that is kept holds the call that delivered it open, and with it the app's Worker and its host object.",
    whyNoSurface:
      "An app that stays loaded answers as one that was let go does; only the app host's memory differs. The test drives the host's AppDatabase in a real workerd with commands that count their releases.",
    imports: ["../testing/prepare-records.ts"],
  },
  "apps-host-transaction-lifetime-bounded": {
    file: "packages/apps-host/test/app-database.test.ts",
    rule: "An app's transaction is rolled back once it has been open for the host's longest (20 s, below the 30 s after which Cloudflare resets the object), even while the app sends a command more often than the idle limit, and none of its writes are kept.",
    whyNoSurface:
      "A transaction held open by app code shows to a surface only as the app's own error; the reset it prevents would show as every call of the app failing. The test drives the host's AppDatabase in a real workerd with a feeder that sends a command every 400 ms and a lifetime of 1.5 s.",
    imports: ["../testing/prepare-records.ts"],
  },
  "apps-host-call-sweep-reads-new-calls": {
    file: "packages/apps-host/test/call-record-sweep.test.ts",
    rule: "A sweep for unanswered calls and expired approvals reads only the call records that passed the cutoff since the last sweep, however many finished calls the app has kept.",
    whyNoSurface:
      "What a sweep reads shows only as the app host's storage cost and as the time its other calls wait. The test runs Records in a real workerd and counts the rows its statements read.",
    imports: ["../testing/prepare-records.ts"],
  },
  "apps-host-open-calls-close-on-time": {
    file: "packages/apps-host/test/call-record-sweep.test.ts",
    rule: "A call with no answer is closed as unknown, and an approval nobody answered as denied, by the first alarm or records read after its time is up and never before, though earlier sweeps passed it over.",
    whyNoSurface:
      "A surface shows the outcome when it reads the records, and that read closes the call itself, so it cannot tell whether the alarm did. The test runs the real app host in workerd with a short limit and compares each closing time with the alarm's.",
    imports: ["../testing/stateless-host.ts"],
  },
  "apps-host-open-calls-close-after-restart": {
    file: "packages/apps-host/test/call-record-sweep.test.ts",
    rule: "The first sweep after the app host's object restarts covers every open call and approval, however old, so one left open before the restart is closed.",
    whyNoSurface:
      "No surface restarts the app host's object between two sweeps. The test runs Records in a real workerd and restarts it.",
    imports: ["../testing/prepare-records.ts"],
  },
  "apps-host-late-open-calls-close": {
    file: "packages/apps-host/test/call-record-sweep.test.ts",
    rule: "An open call written with a start time that sweeps have already passed (an approval noted late, a deploy's row written again as running) is closed by the next sweep.",
    whyNoSurface:
      "It needs a record written after a sweep passed its start time, which no surface arranges. The test writes such records to Records in a real workerd.",
    imports: ["../testing/prepare-records.ts"],
  },
  "apps-host-failed-sweep-repeated": {
    file: "packages/apps-host/test/call-record-sweep.test.ts",
    rule: "A sweep whose write fails leaves the calls it was to close to the next sweep.",
    whyNoSurface:
      "A failed storage write cannot be caused from a surface. The test runs Records in a real workerd with a trigger that refuses the write, then removes it.",
    imports: ["../testing/prepare-records.ts"],
  },
  "apps-host-restart-reads-open-calls": {
    file: "packages/apps-host/test/call-record-restart.test.ts",
    rule: "After the app host's object restarts, its sweeps read the calls that have no start, which include every open one, and never the finished calls that have one.",
    whyNoSurface:
      "What a sweep reads shows only as the app host's storage cost. The test runs Records in a real workerd, restarts it and counts the rows its statements read.",
    imports: ["../testing/prepare-records.ts", "../testing/stateless-host.ts"],
  },
  "apps-host-restart-closes-each-open-call": {
    file: "packages/apps-host/test/call-record-restart.test.ts",
    rule: "A running call, a deploy's row and a waiting approval left open by a restart are each closed: by the first call after it as cut off (the approval stays), and by a sweep once their time is up as unknown or expired, with the duration counted from their start.",
    whyNoSurface:
      "No surface restarts the app host's object with a deploy and an approval open. The test runs Records in a real workerd, restarts it and reads the rows.",
    imports: ["../testing/prepare-records.ts", "../testing/stateless-host.ts"],
  },
  "apps-host-open-calls-store-no-start": {
    file: "packages/apps-host/test/call-record-restart.test.ts",
    rule: "A call stored as running or as waiting for approval has no start, whoever wrote it, because the sweeps look for open calls only among the rows without one.",
    whyNoSurface:
      "No caller sends a start with an open call today, so no surface can. The test writes such rows to Records in a real workerd.",
    imports: ["../testing/prepare-records.ts", "../testing/stateless-host.ts"],
  },
  "apps-host-sweeps-match-full-read": {
    file: "packages/apps-host/test/call-record-restart.test.ts",
    rule: "Whatever calls, approvals and deploys an app had and whenever its object restarted, the sweeps leave the same rows as statements that read every call record, and the two can take turns on one app, as they do across a deploy or a revert.",
    whyNoSurface:
      "A surface shows the rows one kind of sweep left, not what the other would have. The test runs both over generated histories in a real workerd and compares every column.",
    imports: ["../testing/prepare-records.ts", "../testing/stateless-host.ts"],
  },
  "apps-host-finish-matches-rewrite": {
    file: "packages/apps-host/test/call-record-finish.test.ts",
    rule: "Finishing a call leaves its record, and the approval it was waiting for, with the same value in every column as writing the whole row again, whatever was written to the row or removed between the call's start and its end.",
    whyNoSurface:
      "A surface shows the finished record but not the row a full rewrite would have left. The test runs Records in a real workerd and compares every column of both.",
    imports: ["../testing/prepare-records.ts"],
  },
  "apps-host-finish-writes-two-rows": {
    file: "packages/apps-host/test/call-record-finish.test.ts",
    rule: "Finishing a call writes the call's row and one index row, and leaves the other indexes alone.",
    whyNoSurface:
      "The rows a statement writes show only as the app host's storage cost. The test runs Records in a real workerd and counts the rows its statements write.",
    imports: ["../testing/prepare-records.ts"],
  },
  "organization-hold-only-where-chosen": {
    file: "apps/hosted/cloud/test/organization-hold-setting.test.ts",
    rule: "Cloud keeps a deleted organization for 14 days only if its setting is on or names that organization. The setting is off by default, and one that can't be read stops the deploy.",
    whyNoSurface: "The setting is off, so no person or agent can see it yet. The test reads it.",
    imports: ["../src/contracts/organization-hold.ts"],
  },
  "organization-deletion-holds-only-with-a-period": {
    file: "apps/hosted/server/test/organization-hold.test.ts",
    rule: "Deleting an organization starts its removal at once. Only a host that sets a period holds the organization instead, and saves the owner who deleted it. Asking for a hold where none is set deletes nothing.",
    whyNoSurface: "Cloud's setting for it is off. The test sets a period.",
    imports: ["../testing/organization-hold.ts"],
  },
  "organization-hold-keeps-its-first-record": {
    file: "apps/hosted/server/test/organization-hold.test.ts",
    rule: "Holding a deleted organization saves who deleted it and when it may be erased. Holding it again keeps that record, and it can't be removed at once while it is held or held while it is removed. An organization that is held a second time after it returned gets a new run.",
    whyNoSurface:
      "No setting turns holds on yet. The test runs the record's statements on real storage.",
    imports: ["../testing/organization-hold.ts"],
  },
  "organization-hold-cancels-only-its-own-billing": {
    file: "apps/hosted/server/test/organization-hold.test.ts",
    rule: "A held organization's run cancels its billing at once and again after every earlier checkout has ended, and starts the emails to its owners once billing has ended. When those can't be started, it goes on. Each cancellation reads the record again, and leaves billing alone when the organization returned or was held anew.",
    whyNoSurface:
      "The second cancellation runs 25 hours after the first, for an organization nobody can open.",
    imports: ["../testing/organization-hold.ts"],
  },
  "only-an-owner-restores-an-organization": {
    file: "apps/hosted/server/test/organization-restore.test.ts",
    rule: "Only an owner of an organization can put it on hold, find it among the held ones and restore it. An admin, an owner of another organization and a stranger can do none of these.",
    whyNoSurface:
      "The page asks only for the signed-in owner's own. The test runs the statements on real storage for other people.",
    imports: ["../testing/organization-restore.ts"],
  },
  "only-a-held-organization-is-restored": {
    file: "apps/hosted/server/test/organization-restore.test.ts",
    rule: "Once an organization's removal has started, its owner no longer finds it among the held ones and can't restore it. Restoring or erasing names one deletion, so an answer left open from an earlier deletion changes nothing about a later one.",
    whyNoSurface: "The page shows only what is still held. The test sets each state of the record.",
    imports: ["../testing/organization-restore.ts"],
  },
  "only-an-owner-erases-a-hold-early": {
    file: "apps/hosted/server/test/organization-restore.test.ts",
    rule: "Only an owner of a held organization can have it erased before its date. That starts a new run, and the organization can't be restored any more.",
    whyNoSurface:
      "The page asks only for the signed-in owner's own. The test runs the statements on real storage for other people.",
    imports: ["../testing/organization-restore.ts"],
  },
  "a-hold-is-erased-only-when-due": {
    file: "apps/hosted/server/test/organization-restore.test.ts",
    rule: "Erasing a held organization starts by itself only when its date has come and 14 full days have passed since it was deleted, by the database's clock.",
    whyNoSurface:
      "No setting turns holds on yet, and it happens 14 days after a deletion. The test moves the saved dates.",
    imports: ["../testing/organization-restore.ts"],
  },
  "due-holds-are-erased-a-few-at-a-time": {
    file: "apps/hosted/server/test/organization-restore.test.ts",
    rule: "When many held organizations are due at once, for example after a pause, at most five of them begin within an hour and at most 100 run or finish within 24 hours. The others follow as soon as those numbers allow, the longest overdue first. Those an owner erased before their date don't count.",
    whyNoSurface:
      "No setting turns holds on yet, and it happens 14 days after a deletion. The test moves the saved dates.",
    imports: ["../testing/organization-restore.ts"],
  },
  "a-hold-ends-with-its-last-owner": {
    file: "apps/hosted/server/test/organization-restore.test.ts",
    rule: "Once the last owner of a held organization has deleted their account, the job that starts removals begins erasing the organization the next time it runs, because nobody could restore it any more. It stays on hold when deleting the account fails, when another member leaves or when another owner remains. Someone who isn't its owner doesn't see it in what deleting their account would do. If it was restored meanwhile and that person is still its only owner, the account and every organization stay as they are. If they restore it while their account is already being deleted, it is deleted like any organization that only they own, unless someone else is an owner by then.",
    whyNoSurface:
      "No page puts an organization on hold yet. The test deletes accounts on real storage.",
    imports: ["../testing/organization-restore.ts"],
  },
  "held-organization-is-never-erased": {
    file: "apps/hosted/server/test/organization-hold.test.ts",
    rule: "A run that erases an organization fails at its first step while the organization is held, before it cancels billing or removes anything. It keeps failing when the organization returns before the step is tried again.",
    whyNoSurface:
      "Only a mistake elsewhere starts such a run for a held organization. The test starts one.",
    imports: ["../testing/organization-hold.ts"],
  },
  "only-the-listed-plans-end": {
    file: "apps/hosted/cloud/test/ending-plans.test.ts",
    rule: "Cancelling a deleted organization's billing leaves the free plan and expired plans alone. A held organization's run first lists the plans, then checks that the organization is still held, and ends only the plans it listed, each by its own ID, a scheduled one before the current one. A change already scheduled on an ended plan ends with it. A plan without an ID stops it.",
    whyNoSurface:
      "It matters only when an organization returns and buys a plan in the seconds while its old one is being cancelled.",
    imports: ["../src/implementation/ending-plans.ts"],
  },
  "a-return-during-a-cancellation-is-reported": {
    file: "apps/hosted/cloud/test/cancelled-on-return.test.ts",
    rule: "Once a held organization's run has asked to cancel a plan, whether that worked or not, it reads again whether the organization is still held. If it isn't, or that can't be read, one report names the organization and its billing customer. The run's own result stays the same.",
    whyNoSurface:
      "It matters only when an organization returns in the moment its plans are being cancelled, and only Executor's error reports show it.",
    imports: ["../testing/cancelled-on-return.ts"],
  },
  "removed-organization-billing-cancelled-again": {
    file: "apps/hosted/server/test/organization-removal.test.ts",
    rule: "After an organization's removal has finished and every earlier checkout has ended, its billing is cancelled once more. The removal is read only then: billing is left alone when the organization is not removed, and when that can't be read nothing is cancelled and the step is tried again.",
    whyNoSurface:
      "The second cancellation runs 25 hours after the removal, for an organization nobody can open any more.",
    imports: ["../testing/billing-cancelled-again.ts"],
  },
  "apps-host-finish-restores-removed-call": {
    file: "packages/apps-host/test/call-record-finish.test.ts",
    rule: "A call whose record was closed as unknown and then removed to keep the records under their size limit is recorded whole when it finishes.",
    whyNoSurface:
      "It needs a call that streams for longer than the sweep's limit in an app whose records are over 500 MB, which no surface arranges. The test closes and removes the record of an open call in a real workerd, then finishes it.",
    imports: ["../testing/prepare-records.ts"],
  },
  "apps-host-clean-up-reads-no-kept-markers": {
    file: "packages/apps-host/test/record-retention.test.ts",
    rule: "Cleaning up an app's records reads only the removal markers it takes away, however many it keeps.",
    whyNoSurface:
      "What a clean-up reads shows only as the app host's storage cost. The test runs Records in a real workerd and counts the rows its statements read.",
    imports: ["../testing/prepare-records.ts"],
  },
  "apps-host-announcements-not-recorded": {
    file: "packages/apps-host/test/list-announcements.test.ts",
    rule: "An app's records hold what its calls did. The announcements its server makes while it registers its tools, resources and prompts are left out, unless one failed or was made inside a call.",
    whyNoSurface:
      "No surface lists traces that belong to no call. The test runs a real tool server, hands its spans to Records in a real workerd and reads every span kept.",
    imports: ["../testing/prepare-records.ts"],
  },
  "apps-host-newest-markers-stay": {
    file: "packages/apps-host/test/record-retention.test.ts",
    rule: "An app keeps a limited number of removal markers. Past the limit exactly the newest stay, whether the traces were removed for their age or to keep the records under their size limit.",
    whyNoSurface:
      "The limit is reached after 262,144 removals, which no surface arranges. The test runs Records in a real workerd with a small limit and removes traces both ways.",
    imports: ["../testing/prepare-records.ts"],
  },
  "apps-host-long-clean-up-in-steps": {
    file: "packages/apps-host/test/record-retention.test.ts",
    rule: "A clean-up of an app's records does a bounded amount of work, counted in rows read and written, and the next one goes on from there. It removes the same records in the same order as one long clean-up would, and stops when the records fit their size limit.",
    whyNoSurface:
      "Filling an app's records far over 500 MB takes longer than any surface test may run. The test runs Records in a real workerd with a small limit and restarts it between the steps.",
    imports: ["../testing/prepare-records.ts", "../testing/stateless-host.ts"],
  },
  "apps-host-begun-batch-finished-first": {
    file: "packages/apps-host/test/record-retention.test.ts",
    rule: "What a clean-up has begun to remove, the next one removes completely before it looks for anything else, whatever was recorded in between.",
    whyNoSurface:
      "No surface can stop a clean-up inside one run. The test runs Records in a real workerd with a small limit and a run of 6,000 steps.",
    imports: ["../testing/prepare-records.ts", "../testing/stateless-host.ts"],
  },
  "apps-host-changed-record-leaves-batch": {
    file: "packages/apps-host/test/record-retention.test.ts",
    rule: "A record that changed after a clean-up chose it is not removed by the next one, unless that one chooses it again.",
    whyNoSurface:
      "No surface can change a run between two steps of a clean-up. The test runs Records in a real workerd with a small limit and changes both records in between.",
    imports: ["../testing/prepare-records.ts", "../testing/stateless-host.ts"],
  },
  "apps-host-busy-app-cleaned-up": {
    file: "packages/apps-host/test/record-retention.test.ts",
    rule: "Once an app's records are clearly over their size limit, a clean-up starts while calls are open too.",
    whyNoSurface:
      "No surface sets a small records limit. The test runs the app host with one, holds a call open and writes past the limit.",
    imports: ["../testing/prepare-records.ts", "../testing/stateless-host.ts"],
  },
  "apps-host-earlier-markers-count": {
    file: "packages/apps-host/test/record-retention.test.ts",
    rule: "Markers written and trimmed by the version that found the oldest ones by reading every marker count toward the limit after a restart, and the two versions can take turns on one app, as they do across a deploy or a revert.",
    whyNoSurface:
      "No surface runs two versions of the app host on one app's records. The test writes and trims markers with the earlier statement in a real workerd, restarts it and cleans up with Records.",
    imports: ["../testing/prepare-records.ts"],
  },
  "apps-host-calls-kept-for-their-period": {
    file: "packages/apps-host/test/record-retention.test.ts",
    rule: "A call that succeeded is removed once it is more than 30 days old, and one that failed (an error, a crash, a refusal, cut off or undelivered) once it is more than 90, and neither earlier.",
    whyNoSurface:
      "No surface can move the app host's clock by a month. The test runs Records in a real workerd with a clock of its own.",
    imports: ["../testing/prepare-records.ts"],
  },
  "apps-host-traces-kept-for-their-period": {
    file: "packages/apps-host/test/record-retention.test.ts",
    rule: "A trace is removed once it is more than 30 days old, or 90 when it holds an error or its call failed, and leaves a marker with its end and removal times that is removed after 30 days more.",
    whyNoSurface:
      "No surface can move the app host's clock by a month. The test runs Records in a real workerd with a clock of its own.",
    imports: ["../testing/prepare-records.ts"],
  },
  "apps-host-stopped-call-stops-the-app": {
    file: "packages/apps-host/test/stateless-calls.test.ts",
    rule: "When the app host stops a call whose body is streaming (a deploy, a removal or a stop of the call), the body it sends ends at once with the stop's reason, the app's side of the body is cancelled, the app's invocation answers stopped() with true, and the call's record ends cut off; a stream does not run on with no database behind it.",
    whyNoSurface:
      "A surface sees a stream end; whether the app's own code was told and its side of the stream cancelled shows only inside the app. The test runs the real app host in workerd with a hand-written app that streams until its body is cancelled and tells a local observer what it was told.",
    imports: ["../testing/stateless-host.ts"],
  },
  "apps-host-report-kept-when-well-formed": {
    file: "packages/apps-host/test/report-check.test.ts",
    rule: "A report an app sends at the end of an invocation whose every field has the contract's type and is within its bounds is kept field for field, without any field the contract does not have.",
    whyNoSurface:
      "Every app built with apps reports in the contract's shape, and no surface shows what the host kept of a report beyond its effects.",
    imports: ["../src/worker/report.ts"],
  },
  "apps-host-report-refused-when-malformed": {
    file: "packages/apps-host/test/report-check.test.ts",
    rule: "A report an app sends with any field of the wrong type, out of range or past its bound is refused whole: the app host keeps nothing an app's code sent that is not of the contract's shape.",
    whyNoSurface:
      "Every app built with apps reports in the contract's shape; only app code that sends its own report could send another, and no surface shows what the host refused.",
    imports: ["../src/worker/report.ts"],
  },
  "apps-account-event-stale-result-changes-nothing": {
    file: "packages/apps-host/test/account-event-claims.test.ts",
    rule: "A hook result changes an account event only when it carries the claim the event still holds: the claim is checked in the update that records the result, so a delivery taken over since cannot record its outcome, a retry wait, a profile or an unlink's link removal.",
    whyNoSurface:
      "Which delivery's result counts is decided inside the event store between two deliveries of one event, as when an app host restarts mid-hook; a surface sees the event's final state either way, and only interleaving the store's own calls shows a late result overwriting a newer claim.",
    imports: ["../testing/account-event-claims.ts"],
  },
  "apps-account-event-unlink-finalized-with-its-link": {
    file: "packages/apps-host/test/account-event-claims.test.ts",
    rule: "An unlink event is finished and its link removed in one transaction: if the link cannot be removed, the event stays pending under the same claim with no attempt counted.",
    whyNoSurface:
      "A link removal that fails after its event is finished leaves no trace a person or agent sees until the reaper removes the link later; only a refused removal in the store shows the event finished without it.",
    imports: ["../testing/account-event-claims.ts"],
  },
  "apps-account-event-start-claims-only-what-it-may-run": {
    file: "packages/apps-host/test/account-event-claims.test.ts",
    rule: "Starting an account event claims it only when it is due, and an unlink only while what is left of its claim, counted from its first start, can run the shortest hook and record its result; every start's claim differs from every earlier one, and an unlink's start reports how much of its claim is left.",
    whyNoSurface:
      "Due-time gating, unique per-delivery claims, and remaining unlink time are decided inside the event store's start call; a surface sees only whether the event eventually finished, not whether a near-expired unlink was claimed or a takeover reused an earlier claim.",
    imports: ["../testing/account-event-claims.ts"],
  },
  "apps-account-event-release-only-own-claim": {
    file: "packages/apps-host/test/account-event-claims.test.ts",
    rule: "Releasing an account event's claim clears it only when the event still holds that claim, so a late release never clears the claim of a delivery that took the event over; a released event is due again at once with no attempt counted.",
    whyNoSurface:
      "Claim release is an internal handshake between the app host and the event store when a delivery stops before running a hook; a surface sees the event retry either way and cannot tell whether a stale release cleared a newer delivery's claim.",
    imports: ["../testing/account-event-claims.ts"],
  },
  "apps-host-removal-carries-on": {
    file: "packages/apps-host/test/app-removal.test.ts",
    rule: "Once a deletion is asked for, the app host finishes it without its caller: it stops the app, removes its files and data, and only then has its records removed, trying a failed step again.",
    whyNoSurface:
      "A surface cannot leave at an exact step or make one step fail. The test does both on the real app host.",
    imports: ["../src/worker/removal-pace.ts", "../testing/app-removal.ts"],
  },
  "apps-host-removal-stops-the-app": {
    file: "packages/apps-host/test/app-removal.test.ts",
    rule: "While an app is being deleted it is listed as such, serves no one, and cannot be deployed or restored; its name stays taken until its files are gone, and a new app of that name shares nothing with it.",
    whyNoSurface:
      "A deletion of a small app is over before a surface can look. The test holds the last step on the real app host.",
    imports: ["../src/worker/removal-pace.ts", "../testing/app-removal.ts"],
  },
  "apps-host-removal-refuses-calls-at-once": {
    file: "packages/apps-host/test/app-removal.test.ts",
    rule: "From the moment an app's deletion is asked for, the app host refuses every new call to it, also while the first step of the deletion has not been answered.",
    whyNoSurface:
      "A surface cannot call the app exactly while the first step is under way. The test holds that step on the real app host.",
    imports: ["../src/worker/removal-pace.ts", "../testing/app-removal.ts"],
  },
  "apps-host-removal-unlinks-accounts-first": {
    file: "packages/apps-host/test/app-removal.test.ts",
    rule: "Deleting an app with a linked account first runs its unlink hook, with a working credential, and only then stops the app and removes its data.",
    whyNoSurface:
      "The hook's record is removed with the app. The test holds the last step on the real app host and reads the record before it.",
    imports: ["../src/worker/removal-pace.ts", "../testing/app-removal.ts"],
  },
  "apps-host-removal-resumes-unlinks": {
    file: "packages/apps-host/test/app-removal.test.ts",
    rule: "When the app host restarts while a deleted app's unlink hook is due, the next try of the deletion waits for that hook before it removes the app.",
    whyNoSurface:
      "A surface cannot restart the app host at an exact step. The test does it on the real app host.",
    imports: ["../src/worker/removal-pace.ts", "../testing/app-removal.ts"],
  },
  "apps-host-removal-outlasts-a-stuck-unlink": {
    file: "packages/apps-host/test/app-removal.test.ts",
    rule: "The removal of an app goes on within 10 seconds when its unlink hook fails, and within 50 seconds when the hook does not answer.",
    whyNoSurface:
      "Nothing of the hook is left once the app is gone. The test makes the hook fail and hang on the real app host.",
    imports: ["../src/worker/removal-pace.ts", "../testing/app-removal.ts"],
  },
  "apps-host-removal-keeps-the-app": {
    file: "packages/apps-host/test/app-removal.test.ts",
    rule: "When the control side answers that a deleted app is kept for a while, the app host deletes nothing before the point the app can go back to is saved, and asks for its files to be set aside instead of deleting them. An app that is still here can't be given back.",
    whyNoSurface:
      "What is kept is for the operator of Executor Cloud only, and no surface shows it. The test answers for the control side on the real app host.",
    imports: ["../src/worker/removal-pace.ts", "../testing/app-removal.ts"],
  },
  "apps-host-removal-asks-once-to-start": {
    file: "packages/apps-host/test/app-removal.test.ts",
    rule: "When a deleted app may not start, the app host asks about it once, leaves its unlink hook out and removes the app.",
    whyNoSurface:
      "How often the app host asks shows in no surface. The test counts it on the real app host.",
    imports: ["../src/worker/removal-pace.ts", "../testing/app-removal.ts"],
  },
  "apps-host-removal-survives-restart": {
    file: "packages/apps-host/test/app-removal.test.ts",
    rule: "A deletion under way when the app host restarts is taken up again by itself.",
    whyNoSurface: "No surface restarts the app host. The test does.",
    imports: ["../src/worker/removal-pace.ts", "../testing/app-removal.ts"],
  },
  "apps-host-removal-beside-older-host": {
    file: "packages/apps-host/test/app-removal.test.ts",
    rule: "An app whose host answers a deletion as the earlier version did is cleaned up by the server.",
    whyNoSurface:
      "No surface runs two versions of the app host. The test answers as the earlier one.",
    imports: ["../src/worker/removal-pace.ts", "../testing/app-removal.ts"],
  },
  "apps-host-removal-asks-before-each-try": {
    file: "packages/apps-host/test/app-removal.test.ts",
    rule: "A host that removes an app whose data is kept asks the control side before every try, also after the app was stopped. While the control side says no, nothing more is set aside or deleted.",
    whyNoSurface: "It takes an hour or more to become true on a surface.",
    imports: ["../src/worker/removal-pace.ts", "../testing/app-removal.ts"],
  },
  "apps-host-removal-reports-late": {
    file: "packages/apps-host/test/app-removal.test.ts",
    rule: "A deletion is reported as late once, after an hour or six failed tries.",
    whyNoSurface: "It takes an hour or more to become true on a surface.",
    imports: ["../src/worker/removal-pace.ts", "../testing/app-removal.ts"],
  },
  "apps-host-files-purge-in-batches": {
    file: "packages/apps-host/test/stored-files-purge.test.ts",
    rule: "An app's stored files are deleted in batches that never hold more than a few thousand names, and only a request that finds none left reports the end.",
    whyNoSurface:
      "The store is reached only by the app host. A surface would need tens of thousands of stored files.",
    imports: ["../testing/stored-files.ts"],
  },
  "apps-host-files-purge-answers-in-time": {
    file: "packages/apps-host/test/stored-files-purge.test.ts",
    rule: "A request that deletes an app's stored files starts no further batch once it has run for a minute.",
    whyNoSurface: "No surface can make the store slow. The test's store takes as long as it says.",
    imports: ["../testing/stored-files.ts"],
  },
  "apps-host-files-purge-keeps-progress": {
    file: "packages/apps-host/test/stored-files-purge.test.ts",
    rule: "A request to delete an app's stored files that fails part way keeps its progress, reports the failure and never touches another app's files.",
    whyNoSurface: "No surface can make the file store fail part way.",
    imports: ["../testing/stored-files.ts"],
  },
  "apps-host-hook-deadline-within-claim": {
    file: "packages/apps-host/test/hook-claims.test.ts",
    rule: "The app host gives an account hook at most what the event store said was left of the event's claim, less the time it keeps back to record the result, and records the result with that claim.",
    whyNoSurface:
      "How much of a claim is left and whether a hook was reached are between the app host and the event store; a surface sees an unlink finished or not, and only the store's own calls show the hook given more time than its claim, or a claim left held by a hook that never ran.",
    imports: ["../testing/hook-claims.ts"],
  },
  "removed-organization-receives-nothing": {
    file: "apps/hosted/cloud/test/removed-organization-doors.test.ts",
    rule: "A webhook or relayed event for a removed organization is answered 410 without its body being read or its handler running. Every other delivery is handled, also in a burst and also when the check is slow.",
    whyNoSurface:
      "A removed organization's records are deleted within seconds, so a surface cannot send to one in time.",
    imports: ["../testing/removed-organization-doors.ts"],
  },
  "removed-organization-admits-no-sign-in": {
    file: "apps/hosted/cloud/test/removed-organization-doors.test.ts",
    rule: "A removed organization's app addresses complete no sign-in. Other sign-ins complete as before.",
    whyNoSurface:
      "A removed organization's records are deleted within seconds, so a surface cannot finish a sign-in in time.",
    imports: ["../testing/removed-organization-doors.ts"],
  },
  "removed-organization-addresses-name-no-app": {
    file: "apps/hosted/cloud/test/removed-organization-doors.test.ts",
    rule: "A removed organization's app addresses, with or without the organization's name, name no app. Every other organization's addresses name theirs as before.",
    whyNoSurface:
      "A removed organization's records are deleted within seconds, so a surface cannot open an address in time.",
    imports: ["../testing/removed-organization-doors.ts"],
  },
  "apps-host-short-claim-released": {
    file: "packages/apps-host/test/hook-claims.test.ts",
    rule: "The app host runs no account hook when too little of the event's claim is left to run it and record the result; it releases the claim instead.",
    whyNoSurface:
      "How much of a claim is left and whether a hook was reached are between the app host and the event store; a surface sees an unlink finished or not, and only the store's own calls show the hook given more time than its claim, or a claim left held by a hook that never ran.",
    imports: ["../testing/hook-claims.ts"],
  },
  "apps-host-unreached-claim-released": {
    file: "packages/apps-host/test/hook-claims.test.ts",
    rule: "A delivery that stops after claiming its event and before running the hook, as when the app is restarted, deployed or removed, runs no hook and records no result; the app host releases the claim, trying again for a bounded time when the event store does not answer.",
    whyNoSurface:
      "How much of a claim is left and whether a hook was reached are between the app host and the event store; a surface sees an unlink finished or not, and only the store's own calls show the hook given more time than its claim, or a claim left held by a hook that never ran.",
    imports: ["../testing/hook-claims.ts"],
  },
  "publishing-listing-icon-from-a-build-of-its-code": {
    file: "packages/app-management/test/listing-icon.test.ts",
    rule: "A listing keeps the icon its app's build of the published commit declared; when that commit was never deployed, it keeps the icon of a recent build whose code is the same apart from the listing's own words (the root README.md and package.json's name, description and executor.title), as after the Publish dialog's Rename and continue. Publishing builds nothing and evaluates no published source, and a commit whose code differs from every build serves no icon rather than another build's.",
    whyNoSurface:
      "A listing's icon shows only as the image /api/registry/icon serves and the preview card draws from it; a journey would need a Cloud app whose real build declares an inline icon, an undeployed package.json commit and a byte comparison of that image. The test runs the SDK's real icon resolution that ATProto publishing calls, over real app storage in a real database, with a stand-in build that declares the icon its app's icon.ts names and counts its builds.",
    imports: ["../testing/listing-icon.ts"],
  },
  "publishing-new-format-listing-icon-from-its-ui-icon": {
    file: "packages/app-management/test/listing-icon.test.ts",
    rule: "A new-format app's listing keeps the ui/icon.svg of the published commit as its icon, read as text and checked as a build checks an icon (one svg element, no script, foreignObject, event handler, outside link, DOCTYPE or processing instruction, at most 64 KiB); publishing builds nothing and runs no published source, and a missing or refused ui/icon.svg leaves the listing without an icon rather than another build's.",
    whyNoSurface:
      "Whether the icon is checked shows only in which bytes the registry serves for an icon that holds a script; hosted-package-registry proves the served blob for a valid one. The test runs the SDK's real icon resolution that ATProto publishing calls, over real app storage in a real database, with a stand-in build that counts its builds.",
    imports: ["../testing/listing-icon.ts"],
  },
  "publishing-new-format-built-page-served-as-is": {
    file: "packages/app-management/test/listing-icon.test.ts",
    rule: "Publishing counts a new-format app's built page under ui/dist/ as files served as they are, like ui/public/, not as code against a listing's 512 code files and 4 MiB of code.",
    whyNoSurface:
      "Reaching the code limit through the API needs an app with hundreds of committed files; the test runs the SDK's real publication readiness over real app storage in a real database.",
    imports: ["../testing/listing-icon.ts"],
  },
  "publication-readiness-reports-a-v1-listing": {
    file: "packages/app-management/test/publication-listing.test.ts",
    rule: "A ready Apps v1 app's publication readiness reports what its Explore listing will show from the files being published: its executor.title and version, the icon a build of the same code declared (none once the code changes and no build of it exists), whether it has a non-empty README.md, its screenshots, and no page or interactive preview.",
    whyNoSurface:
      "The listing shows only in the hosted Publish dialog, which a journey sees for one fixture app at a time; these rules need many source shapes and a deployed build. The test runs the SDK's real publication readiness over real app storage in a real database, with a stand-in build that declares the icon its app's icon.ts names.",
    imports: ["../testing/listing-icon.ts"],
  },
  "publication-readiness-reports-a-v2-listing": {
    file: "packages/app-management/test/publication-listing.test.ts",
    rule: "A ready Apps v2 app's publication readiness reports its checked ui/icon.svg as its listing's icon without building anything, whether it has a page (ui/index.html), and an interactive preview only when it has both a page and a root preview.ts.",
    whyNoSurface:
      "The listing shows only in the hosted Publish dialog, which a journey sees for one fixture app at a time; these rules need many source shapes and a deployed build. The test runs the SDK's real publication readiness over real app storage in a real database, with a stand-in build that declares the icon its app's icon.ts names.",
    imports: ["../testing/listing-icon.ts"],
  },
  "publication-readiness-reports-full-skill-listing": {
    file: "packages/app-management/test/publication-listing.test.ts",
    rule: "Publication readiness lists every valid skill regardless of count. Preview and publish both report an oversize skill file with its path and how to fix it.",
    whyNoSurface:
      "A stand-in registry lets the test distinguish a refusal during readiness from any attempt to write the publication.",
    imports: ["../testing/listing-icon.ts", "@executor-js/sdk/core"],
  },
  "publication-readiness-reports-packed-screenshots": {
    file: "packages/app-management/test/publication-listing.test.ts",
    rule: "The screenshots publication readiness reports are the ones a registry packs: those package.json's executor.screenshots names, in its order, else the PNG, WebP and JPEG images under ui/public/screenshots/ in path order; only files that exist, at most five, each at most 2 MB.",
    whyNoSurface:
      "The listing shows only in the hosted Publish dialog, which a journey sees for one fixture app at a time; these rules need many source shapes and a deployed build. The test runs the SDK's real publication readiness over real app storage in a real database, with a stand-in build that declares the icon its app's icon.ts names.",
    imports: ["../testing/listing-icon.ts"],
  },
  "secretless-registration-is-public-client": {
    file: "packages/sdk/test/oauth-registration.test.ts",
    rule: "A dynamic registration that answers a client_id with no client_secret and no token_endpoint_auth_method is used as a public client when the server's metadata lists no client authentication methods and the app configured none. A registration that issues a secret keeps the requested method, a server that lists `none` registers a public client directly, and a secretless registration is refused when the server lists only secret methods, when the app configured a secret method, or when the reply names a secret method.",
    whyNoSurface:
      "The lab OAuth stand-in issues standards-conforming registrations; this response shape is Refero's. The protocol test serves Refero's metadata and registration answer through an in-memory HTTP client and runs Executor's real discovery and registration.",
    imports: ["../src/implementation/oauth-protocol.ts"],
  },
  "highlevel-mcp-advertised-scopes": {
    file: "packages/sdk/test/oauth-resource-scopes.test.ts",
    rule: "HighLevel MCP sign-in omits the nine permissions rejected by its consent page only when taking scopes from its resource metadata. Declared scopes, challenge scopes and other resources keep their own permissions.",
    whyNoSurface:
      "A local stand-in has a different resource identifier. The protocol test supplies the real resource address through an in-memory HTTP client and compares the resulting sign-in URLs.",
    imports: ["../src/implementation/oauth-protocol.ts"],
  },
  "service-sign-in-errors-replace-signed-tokens": {
    file: "packages/sdk/test/oauth-service-errors.test.ts",
    rule: "What a service says when it refuses a sign-in renewal keeps its words and replaces every signed token among them, however long the token is and wherever the length limit falls. Text that only resembles a signed token stays as written.",
    whyNoSurface:
      "Only a stand-in service can repeat tokens of each length at each position. The protocol test supplies those answers through an in-memory HTTP client.",
    imports: ["../src/contracts/oauth.ts", "../src/implementation/oauth-protocol.ts"],
  },
  "google-sign-in-one-lookup": {
    file: "packages/sdk/test/oauth-google-discovery.test.ts",
    rule: "Finding out how to sign in with Google asks accounts.google.com only for its authorization server metadata, and gives the settings that the protected resource lookups before it gave too. Every other address, including one with a path on that host, still gets the full lookup.",
    whyNoSurface:
      "The settings are the same either way, and only Google's real address takes this path. The protocol test supplies it through an in-memory HTTP client and records what is asked.",
    imports: ["../src/implementation/oauth-protocol.ts"],
  },
  "dashboard-idle-reads-keep-the-connection": {
    file: "packages/ui/test/idle-reads.test.ts",
    rule: "Whenever a page left alone gets an answer, its next read is due less than 28 seconds later, before Chrome closes a quiet HTTP/3 connection at 29 seconds, and at the same moment as one of the 5-second reads of busier pages.",
    whyNoSurface:
      "Only Chrome over HTTP/3 closes the connection, and only a request sent within milliseconds of that is lost. A journey runs over HTTP/1.1 and would have to leave a page open for hours.",
    imports: ["@executor-js/ui/contracts/polling"],
  },
  "account-form-distinguishes-oauth-options": {
    file: "packages/ui/test/account-form-labels.test.ts",
    rule: "The account form labels each OAuth option with its OAuth host when there are several. If methods share a host, the label names the method too. OAuth options come first and keep their method keys.",
    whyNoSurface:
      "The test exercises the connect form's option mapping directly to cover different hosts, shared hosts and single-option providers without launching an OAuth service for each declaration.",
    imports: ["../src/contracts/credentials.ts"],
  },
  "accounts-tab-shows-outdated-links": {
    file: "packages/ui/test/account-choices.test.ts",
    rule: "An account linked to a requirement for an earlier provider definition stays listed as linked on the Accounts tab, after the accounts that fit. An account of the current provider is listed only as the server reports it.",
    whyNoSurface:
      "The test runs the tab's own list rule over linked and unlinked accounts of both definitions, without redeploying an app behind an open tab for every mix.",
    imports: ["../src/contracts/app-accounts.ts"],
  },
  "local-page-errors-unknown-error-has-a-message": {
    file: "apps/local/web/test/page-errors.test.ts",
    rule: "When a part of a page on Local fails with an error the dashboard has no message for, that part gets the general message, so the page stays.",
    whyNoSurface:
      "The type check names every declared error without a message, so a journey has no simple way to meet one. The test asks the dashboard's own messages about made-up errors.",
    imports: ["../src/contracts/errors.ts"],
  },
  "local-hidden-tab-gives-its-connections-back": {
    file: "apps/local/web/test/page-shown.test.ts",
    rule: "A hidden Local dashboard tab gives back live connections. An app title read repeats after 15 seconds and gives up after five. When a tab returns, a storage outage or a missing answer is shown after ten seconds.",
    whyNoSurface:
      "A title read has to hang, fail or answer at an exact moment. A controlled clock drives the live reads and the deadline.",
    imports: ["../src/contracts/page-shown.ts"],
  },
  "connect-an-account-opens-its-form": {
    file: "apps/local/web/test/account-connection-link.test.ts",
    rule: "On Local, the page Connect an account opens for an app built with apps 2 is one the account form reads its own connection and token from, on the dashboard's own origin.",
    whyNoSurface:
      "An app built with apps 2 installs its own Effect from npm when it is deployed, which a test without a network cannot do. The test runs the address the button opens through the form's own reader.",
    imports: ["../src/contracts/account-connection-link.ts"],
  },
  "oauth-form-explains-an-unused-saved-client": {
    file: "packages/ui/test/oauth-client-choice.test.ts",
    rule: "When the person has a client saved for the service an app names, but that service does not confirm the app's sign-in address, the connect form says that the client's details have to be entered again and why. Without such a client, or when another client can be chosen, it says nothing.",
    whyNoSurface:
      "It takes a service and an app whose sign-in names another address, which no test host has. The test runs the form's own sentence over each setup.",
    imports: ["../src/contracts/credentials.ts"],
  },
  "oauth-form-never-guesses-between-saved-clients": {
    file: "packages/ui/test/oauth-client-choice.test.ts",
    rule: "When several saved OAuth clients fit a new account, the connect form starts with none chosen. With one saved client or none it starts with the first choice, and a reconnect starts with the account's current client.",
    whyNoSurface:
      "The test runs the connect form's own starting rule over each mix of saved clients, automatic setup and reconnects without registering clients at a service for every mix.",
    imports: ["../src/contracts/credentials.ts"],
  },
  "oauth-form-never-replaces-a-removed-client": {
    file: "packages/ui/test/oauth-client-choice.test.ts",
    rule: "When the OAuth client someone picked is no longer offered, the connect form asks again instead of moving to another client, on a reconnect too. It opens on client entry when nothing else is left.",
    whyNoSurface:
      "The test runs the connect form's own choice rule over each mix of clients left behind, without removing clients at a running host behind an open form for every mix.",
    imports: ["../src/contracts/credentials.ts"],
  },
  "publish-listing-prompt-names-missing-parts": {
    file: "packages/ui/test/publish-listing.test.ts",
    rule: "The Publish dialog's agent prompt names the app, its slug and package name and whether it is an Apps v1 or v2 app, points the agent at the Executor app's app-publishing skill, and names exactly the missing or short parts of the listing with the fix for that app's version: a defineApp icon for v1, ui/icon.svg for v2, and preview.ts only for a v2 app with a page.",
    whyNoSurface:
      "The prompt is text copied to the clipboard; a journey can press Copy prompt but reads no clipboard, and the dialog shows only the button. The test runs the dialog's own prompt builder over listings of both versions.",
    imports: ["@executor-js/ui/contracts/publish-listing"],
  },
  "publish-listing-prompt-reviews-a-complete-listing": {
    file: "packages/ui/test/publish-listing.test.ts",
    rule: "When a listing has every part, the Publish dialog's agent prompt says what it already has and asks the agent to review it, naming no fixes.",
    whyNoSurface:
      "The prompt is text copied to the clipboard; a journey can press Copy prompt but reads no clipboard, and the dialog shows only the button. The test runs the dialog's own prompt builder over listings of both versions.",
    imports: ["@executor-js/ui/contracts/publish-listing"],
  },
  "apps-host-contract-rebuild-report-only": {
    file: "packages/app-management/test/apps-host-contract-rebuild.test.ts",
    rule: "Data step 16_rebuild_apps_host_on_contract_v2 reports each app whose active apps-host build speaks a contract before 2, or names none, as rebuild when Executor keeps that version's source and source-missing when it does not, and an app already on contract 2 as current; it deploys nothing.",
    whyNoSurface:
      "Data steps run only from Cloud's background job and host startup, and Cloud applies a step only after it is reviewed into the applied range; no surface starts one or shows its report. The test runs the step through the real data step runner and journal over a real database, against deployments recorded with the real apps-host storage; only the redeploy is a stand-in, since a real one needs the app host's worker build.",
    imports: ["../testing/apps-host-contract-rebuild.ts"],
  },
  "apps-host-contract-rebuild-applied-once": {
    file: "packages/app-management/test/apps-host-contract-rebuild.test.ts",
    rule: "Applied, data step 16_rebuild_apps_host_on_contract_v2 redeploys only in-scope apps whose active apps-host build speaks a contract before 2, each from its active version's kept source, and checks the old version is still active before deploying. It leaves an app already on contract 2 on its deployment, and a later run in a new scope rebuilds nothing.",
    whyNoSurface:
      "Data steps run only from Cloud's background job and host startup; no surface starts one or shows its outcomes. The test runs the step through the real data step runner and journal over a real database, against deployments recorded with the real apps-host storage; only the redeploy is a stand-in, since a real one needs the app host's worker build.",
    imports: ["../testing/apps-host-contract-rebuild.ts"],
  },
  "only-a-deploy-or-install-names-a-format": {
    file: "packages/app-management/test/deployed-format.test.ts",
    rule: "The answer to an install from the catalog names the app format it built. A copy of an app, and reading an app, name none.",
    whyNoSurface:
      "An install on a real host needs the public catalog, and a host's copy answer never carries the field. The test runs the SDK's real install and copy; only the compiler is a stand-in.",
    imports: ["../testing/catalog-follow.ts"],
  },
  "catalog-follow-keeps-linked-accounts": {
    file: "packages/app-management/test/catalog-follow.test.ts",
    rule: "Moving a catalog app to a newer release never activates a version whose sign-in, hosts, account requirements or storage differ from the running one. The app keeps its version, its linked accounts keep fitting and its tools keep answering.",
    whyNoSurface:
      "No surface starts this yet: no host calls it. The test runs it over a real database, account link check and guarded deploy; only the compiler and the app's own code are stand-ins.",
    imports: ["../testing/catalog-follow.ts"],
  },
  "catalog-follow-moves-untouched-copies": {
    file: "packages/app-management/test/catalog-follow.test.ts",
    rule: "An untouched catalog copy moves to a reviewed release with its ID, name, slug, origin and linked accounts unchanged. Its saved source moves with it, also when an earlier attempt was interrupted.",
    whyNoSurface:
      "No surface starts this yet: no host calls it. The test runs it over a real database, account link check and guarded deploy; only the compiler and the app's own code are stand-ins.",
    imports: ["../testing/catalog-follow.ts"],
  },
  "catalog-follow-needs-the-saved-source": {
    file: "packages/app-management/test/catalog-follow.test.ts",
    rule: "A catalog app moves to a newer release only while its running version is exactly its saved source, compared by content. After the build the release is saved on condition that nothing newer was saved, and only then goes live, so an edit saved at any moment is kept and stops the move. A release that was saved but did not go live is taken back out of the source, also after an interruption. An app deployed directly, holding an unpublished edit, or whose source cannot be read is left as it is.",
    whyNoSurface:
      "No surface starts this yet: no host calls it. The test runs it over a real database, account link check and guarded deploy; only the compiler and the app's own code are stand-ins.",
    imports: ["../testing/catalog-follow.ts"],
  },
  "catalog-follow-respects-the-choice": {
    file: "packages/app-management/test/catalog-follow.test.ts",
    rule: "An app whose people chose to keep it on its version is never moved to a catalog release, also when they choose so while the release builds or after it was saved: the choice is read again under the app's lock as it goes live. Allowing updates again restores the app exactly as it was.",
    whyNoSurface:
      "No surface starts an update yet: no host calls it. The test runs it over a real database, account link check and guarded deploy; only the compiler and the app's own code are stand-ins.",
    imports: ["../testing/catalog-follow.ts"],
  },
  "catalog-follow-says-who-gets-updates": {
    file: "packages/app-management/test/catalog-follow.test.ts",
    rule: "What Executor says about an app's automatic updates follows the rules the update itself follows: a switch only for an untouched copy of the official catalog on the version it last got, otherwise the reason there is none, and nothing for an app that is no such copy.",
    whyNoSurface:
      "The journeys cannot give Cloud a catalog feed, and reaching every reason through the page would need old catalog versions and background work for each. The test covers them over a real database and source history.",
    imports: ["../testing/catalog-follow.ts"],
  },
  "catalog-follow-leaves-other-apps": {
    file: "packages/app-management/test/catalog-follow.test.ts",
    rule: "Only an untouched copy of the official catalog moves, and only from a version its release was reviewed against. An app that was edited, that someone put back on an older version, that came from elsewhere, that has schedules, webhooks or workflow runs, that stores data, or that is the built-in Executor app is left as it is. A report changes nothing.",
    whyNoSurface:
      "No surface starts this yet: no host calls it. The test runs it over a real database, account link check and guarded deploy; only the compiler and the app's own code are stand-ins.",
    imports: ["../testing/catalog-follow.ts"],
  },
  "catalog-updates-need-the-control": {
    file: "packages/app-management/test/catalog-updates.test.ts",
    rule: "Catalog updates run only while their control exists, can be read and does not say stop. They move only the apps it names, and read it again before each app and right before a release is saved, so stopping takes effect at once and needs no deploy.",
    whyNoSurface:
      "Only operators choose when catalog updates run, and no surface shows the control, the signed list or a step's limits. The test runs the real job over a real database and guarded deploys; the feed, the control and the compiler are stand-ins.",
    imports: ["../testing/catalog-updates.ts"],
  },
  "catalog-updates-need-a-valid-list": {
    file: "packages/app-management/test/catalog-updates.test.ts",
    rule: "Catalog updates move apps only on a list signed with the catalog's key that has not expired and is not older than one already used, and only to files that match it, 24 hours after their release. Anything else stops them.",
    whyNoSurface:
      "Only operators choose when catalog updates run, and no surface shows the control, the signed list or a step's limits. The test runs the real job over a real database and guarded deploys; the feed, the control and the compiler are stand-ins.",
    imports: ["../testing/catalog-updates.ts"],
  },
  "catalog-updates-halt-and-go-back": {
    file: "packages/app-management/test/catalog-updates.test.ts",
    rule: "A step of catalog updates moves at most the number of apps it was given and halts by itself at its number of failures. An app it moved can go back to the version and saved source it had, unless someone changed it since, and is not moved to that release again.",
    whyNoSurface:
      "Only operators choose when catalog updates run, and no surface shows the control, the signed list or a step's limits. The test runs the real job over a real database and guarded deploys; the feed, the control and the compiler are stand-ins.",
    imports: ["../testing/catalog-updates.ts"],
  },
  "catalog-updates-settle-what-was-interrupted": {
    file: "packages/app-management/test/catalog-updates.test.ts",
    rule: "Before an update changes anything of an app, the version it replaces, the one it gets, the release and the step are written down. When the update is cut short, the next tick whose step names the app settles it from that alone, whatever the catalog has released since; no other step touches it. An app that went live counts as moved in the step that moved it and can be put back, a version its owner deployed is never taken for the updater's, and a release that did not go live leaves the saved source, unless someone saved something newer. An app that cannot be settled is given up after several tries, reported, and left for whoever puts it back. Putting back an app whose last update never went live only settles that one; the update before it stays until it is put back too.",
    whyNoSurface:
      "Only operators choose when catalog updates run, and no surface shows the control, the signed list or a step's limits. The test runs the real job over a real database and guarded deploys; the feed, the control and the compiler are stand-ins.",
    imports: ["../testing/catalog-updates.ts"],
  },
  "catalog-updates-look-again": {
    file: "packages/app-management/test/catalog-updates.test.ts",
    rule: "An app that could not follow a release for a reason that can end gets that same release once the reason is gone: within about an hour when updates were off or its source history did not exist yet, within about a day when it was changed.",
    whyNoSurface:
      "Only operators choose when catalog updates run, and no surface shows the control, the signed list or a step's limits. The test runs the real job over a real database and guarded deploys; the feed, the control and the compiler are stand-ins.",
    imports: ["../testing/catalog-updates.ts"],
  },
  "catalog-updates-note-every-skip": {
    file: "packages/app-management/test/catalog-updates.test.ts",
    rule: "A step of catalog updates keeps one note for each copy of a catalog app it names and has come to: what it did, or why it left the copy alone. A copy judged in an earlier step is marked so. An edited copy, one on a version the catalog holds back and one on a version the catalog does not know get different notes; a copy whose saved source cannot be read gets one that says neither. A note never hides that the step moved or failed a copy.",
    whyNoSurface:
      "Only operators choose when catalog updates run, and no surface shows the control, the signed list or a step's limits. The test runs the real job over a real database and guarded deploys; the feed, the control and the compiler are stand-ins.",
    imports: ["../testing/catalog-updates.ts"],
  },
  "catalog-updates-rest-when-done": {
    file: "packages/app-management/test/catalog-updates.test.ts",
    rule: "When a step of catalog updates went through every app and found nothing to do, or has moved as many as it may, it does not read the apps again for an hour. Another control or another release in the catalog ends the rest at once.",
    whyNoSurface:
      "Only operators choose when catalog updates run, and no surface shows the control, the signed list or a step's limits. The test runs the real job over a real database and guarded deploys; the feed, the control and the compiler are stand-ins.",
    imports: ["../testing/catalog-updates.ts"],
  },
  "refused-deploys-only-from-the-supplied-app": {
    file: "packages/sdk/test/deploy-answers.test.ts",
    rule: "An agent reads that a failed deploy changed nothing, and may deploy again at once, only when the product's API refused it before saving anything and the call ran through the installed version of the Executor app. Every other failed call keeps its general answer.",
    whyNoSurface:
      "No surface lets a test choose what the Executor app answers. The test runs the real call path with the app's answers given.",
    imports: ["../testing/deploy-answers.ts"],
  },
  "deploys-reported-only-from-the-supplied-app": {
    file: "packages/sdk/test/deploy-answers.test.ts",
    rule: "The host hears of a deploy only when it succeeded and the version that ran it is the installed version of the Executor app, with or without an approval. Finding that out never holds up the deploy's answer and ends with it: when it is not known by then, the deploy answers as ever and the host hears nothing.",
    whyNoSurface:
      "No surface can make the check of the version fail or stall. The test runs the real call path and the real approval with the app's answers given.",
    imports: ["../testing/deploy-answers.ts"],
  },
  "unanswered-deploys-may-have-changed-data": {
    file: "packages/sdk/test/deploy-answers.test.ts",
    rule: "A deploy whose answer never arrived, whose migration failed or whose server failed keeps the warning that it may have changed data and is not to be repeated automatically, also when the call ran through the installed version of the Executor app.",
    whyNoSurface:
      "No surface can cut off a deploy's answer after the app sent it. The test runs the real call path with the app's failures given.",
    imports: ["../testing/deploy-answers.ts"],
  },
  "live-answers-wait-for-the-viewer": {
    file: "packages/sdk/test/live-answers.test.ts",
    rule: "A live app page on Cloud makes another answer only as its viewer takes the ones before. When a viewer stops reading, at most one finished answer waits for it, however often the data changes, and gets the newest data once it reads again. Every page in a Worker shares its memory, so answers piling up for one slow viewer would end all of them.",
    whyNoSurface:
      "A page shows the newest data either way. How many finished answers wait on the server, and the memory they take, shows on no surface.",
    imports: ["../testing/live-answers.ts"],
  },
  "large-answer-size-recorded-by-sender": {
    file: "packages/sdk/test/large-answer-size.test.ts",
    rule: "On Cloud, the Worker that ran an app records the size of each answer of a million characters or more in the call's trace before sending it: the app, the number of characters and the bytes they take, never the content. A chat session that runs out of memory while receiving the answer loses its own records, so without this nobody can tell which answer it was.",
    whyNoSurface: "Telemetry is not shown on any surface.",
    imports: ["../src/implementation/remote-app-runner.ts"],
  },
  "mcp-direct-listing-same-without-output": {
    file: "packages/mcp/test/direct-listing.test.ts",
    rule: "In all-tools mode tools/list never shows an output schema, so the database leaves them out of the pages it is built from. The answer is the same text as when they are read: every tool, field, nested property, null and number, in the same order.",
    whyNoSurface:
      "A surface shows one answer. The rule compares it with the one built from whole tools, which no surface can still ask for.",
    imports: ["../testing/direct-listing.ts"],
  },
  "mcp-direct-listing-reads-input-definitions": {
    file: "packages/mcp/test/direct-listing.test.ts",
    rule: "A tool's input and output schemas may share definitions, which are stored once beside the tools. A page read without output schemas has every definition an input schema names and none that only output schemas name, and a tool whose output schema had definitions is listed like any other.",
    whyNoSurface:
      "What the database sends for a page is not visible from any product surface, and a tool that cannot be put together again takes its app's tools out of tools/list without an error.",
    imports: ["../testing/direct-listing.ts"],
  },
  "mcp-direct-listing-survives-unreadable-text": {
    file: "packages/mcp/test/direct-listing.test.ts",
    rule: "Postgres stores JSON holding an escaped NUL or half a surrogate pair but fails to take it apart. A tool with either, in any name or text, is read whole, so tools/list in all-tools mode still has it and the app's other tools.",
    whyNoSurface:
      "The failing read takes the app's tools out of tools/list without an error, and the shipped hosts have no app whose tools hold such text.",
    imports: ["../testing/direct-listing.ts"],
  },
  "mcp-signatures-keep-output-types": {
    file: "packages/mcp/test/direct-listing.test.ts",
    rule: "Only tools/list pages leave output schemas out. A search, inside a program or outside, reads each tool's output schema, and the signatures a program's search, describe and execute give show the output type, whether or not input and output share definitions.",
    whyNoSurface:
      "The journeys' apps have no tools whose input and output share definitions, and what a search reads from the database is not visible from any product surface.",
    imports: ["../testing/direct-listing.ts"],
  },
  "mcp-program-holds-no-tool-definitions": {
    file: "packages/mcp/test/large-tool-lists.test.ts",
    rule: "A program or call keeps only the names, routers and read-only marks of the tools of each app it uses, not their descriptions and schemas. What needs a tool's definition reads it again, for the app version the program started with, or fails if it is gone. So a program over many or large apps does not fill the memory of its session, which on Cloud other sessions share, and every result and error stays the same.",
    whyNoSurface:
      "A program returns the same either way. What differs is the memory it holds while it runs, which no surface shows.",
    imports: ["../testing/large-tool-lists.ts"],
  },
  "mcp-unreadable-tool-definition-stays-contained": {
    file: "packages/mcp/test/large-tool-lists.test.ts",
    rule: "Describing tools takes their definitions from the one read of each app's list. When a running program describes a tool after its app was loaded, the definition is read again, for at most the usual discovery wait. If that read fails, takes too long or no longer has the tool, that tool is still returned and says its definition could not be read, and every other tool is described as usual.",
    whyNoSurface:
      "A list that fails or hangs only the second time it is read cannot be arranged from a surface.",
    imports: ["../testing/large-tool-lists.ts"],
  },
  "mcp-one-app-never-fails-the-skills-listing": {
    file: "packages/mcp/test/unlistable-skills.test.ts",
    rule: "Each app's skills are checked against the answer's schema on their own. An app whose skills do not fit is listed as unavailable, and every other app's skills are answered.",
    whyNoSurface:
      "Every host leaves out a skill that cannot be listed before it reaches this answer. The test gives the answer one that was not.",
    imports: ["../testing/unlistable-skills.ts"],
  },
  "mcp-skill-listing-holds-no-files": {
    file: "packages/mcp/test/large-skill-listing.test.ts",
    rule: "An MCP skills listing reads every file of every app's skills, for their digests and sizes. It lets go of an app's file contents once that app's skills are checked, so a caller with many or large skills does not fill the memory of the process that lists them, which on Cloud other sessions share.",
    whyNoSurface:
      "The listing's answer is the same either way. What differs is the memory it takes, which no surface shows.",
    imports: ["../testing/large-skill-listing.ts"],
  },
  "tool-answers-travel-in-the-smaller-form": {
    file: "packages/sdk/test/answer-text.test.ts",
    rule: "On Cloud, an app's answer crosses from the Worker that ran the app to its caller as JSON text. When only a few of its characters lie outside Latin-1, they are escaped so the text takes one byte per character instead of two; when escaping would not make it smaller, it is sent as it is. The value that arrives is the same either way.",
    whyNoSurface:
      "A caller gets the same answer in both forms. What differs is the memory it takes on the way and how large it may be before Cloudflare refuses the message, and lab does not run on Cloudflare.",
    imports: ["node:v8", "../src/implementation/remote-app-runner.ts"],
  },
  "tool-answers-too-large-stay-refused": {
    file: "packages/sdk/test/answer-text.test.ts",
    rule: "On Cloud, an answer that at two bytes per character is over the 32 MiB Cloudflare carries is not shrunk to fit, so it is refused with a clear error. Its reader would need more memory than its process has, and running out ends every session in it.",
    whyNoSurface: "Only Cloudflare refuses messages by size, and lab does not run on Cloudflare.",
    imports: ["node:v8", "../src/implementation/remote-app-runner.ts"],
  },
  "apps-mcp-session-kept-per-client-session": {
    file: "packages/apps/test/mcp-session.test.ts",
    rule: "An MCP router keeps an upstream session between invocations only under the client session the host names for the call (`callerSession`), whatever account it uses: the app's, the caller's own or none. Each client session has a session of its own and keeps it between calls, with what a remote remembers in it.",
    whyNoSurface:
      "Which upstream session a call goes out on is decided inside the app's bundle and seen only by the remote MCP server, as the Mcp-Session-Id it receives; a journey reaches a real remote only through one client, so two client sessions of one member, or a cold isolate that reads the app's cache, never meet in one run.",
    imports: [
      "../src/host.ts",
      "../src/contracts/host.ts",
      "../src/index.ts",
      "../src/mcp.ts",
      "../src/implementation/mcp-session.ts",
      "@executor-js/app-cache/contracts",
      "@executor-js/app-cache/sqlite",
      "node:http",
      "node:sqlite",
    ],
  },
  "apps-mcp-session-not-kept-without-a-client-session": {
    file: "packages/apps/test/mcp-session.test.ts",
    rule: "An MCP router invoked without a client session keeps no upstream session: each call opens its own and ends it.",
    whyNoSurface:
      "Which upstream session a call goes out on is decided inside the app's bundle and seen only by the remote MCP server, as the Mcp-Session-Id it receives; a journey reaches a real remote only through one client, so two client sessions of one member, or a cold isolate that reads the app's cache, never meet in one run.",
    imports: [
      "../src/host.ts",
      "../src/contracts/host.ts",
      "../src/index.ts",
      "../src/mcp.ts",
      "../src/implementation/mcp-session.ts",
      "@executor-js/app-cache/contracts",
      "@executor-js/app-cache/sqlite",
      "node:http",
      "node:sqlite",
    ],
  },
  "apps-mcp-session-kept-in-the-app-cache-per-client-session": {
    file: "packages/apps/test/mcp-session.test.ts",
    rule: "The upstream session an MCP router keeps in the app's cache once a call has answered is stored under the client session that made the call, so a cold isolate finds it again for that client session.",
    whyNoSurface:
      "Which upstream session a call goes out on is decided inside the app's bundle and seen only by the remote MCP server, as the Mcp-Session-Id it receives; a journey reaches a real remote only through one client, so two client sessions of one member, or a cold isolate that reads the app's cache, never meet in one run.",
    imports: [
      "../src/host.ts",
      "../src/contracts/host.ts",
      "../src/index.ts",
      "../src/mcp.ts",
      "../src/implementation/mcp-session.ts",
      "@executor-js/app-cache/contracts",
      "@executor-js/app-cache/sqlite",
      "node:http",
      "node:sqlite",
    ],
  },
  "apps-mcp-calls-that-began-are-not-sent-again": {
    file: "packages/apps/test/mcp-session.test.ts",
    rule: "An MCP router sends a tool call on a kept upstream session again only when the server answered the call's own request with a 404, or with a 400 that names the session. Nothing that fails after the answer began sends it again. After a 401 or 403, to the call or to a reply during it, the router reports the refusal and drops the session, so the tool runs once and the next call opens another session.",
    whyNoSurface:
      "An answer cannot tell one run of a tool from two; only the remote MCP server counts them, and no journey has a remote that refuses a reply in the middle of a call.",
    imports: [
      "../src/host.ts",
      "../src/contracts/host.ts",
      "../src/index.ts",
      "../src/mcp.ts",
      "../src/implementation/mcp-session.ts",
      "@executor-js/app-cache/contracts",
      "@executor-js/app-cache/sqlite",
      "node:http",
      "node:sqlite",
    ],
  },
  "openapi-json-text-ascii-and-same-value": {
    file: "packages/apps/test/document-text.test.ts",
    rule: "A document collected from its decoded chunks, however its bytes were split, is JSON exactly when its own text starts with `{` after whitespace; a JSON document whose non-ASCII characters are few enough that escaping them shrinks its text below two bytes per character is collected as ASCII text that parses to exactly the value its own text parses to, and any other document is collected unchanged.",
    whyNoSurface:
      "A surface sees only the tools compiled from the parsed document, which are the same whether its text was held at one byte per character or two; the difference is the app's memory while it lists its tools, which no surface measures.",
    imports: ["../src/implementation/document-text.ts"],
  },
  "openapi-json-text-invalid-stays-invalid": {
    file: "packages/apps/test/document-text.test.ts",
    rule: "A JSON document whose text has a non-ASCII character right after an escaping backslash is rejected, so escaping never turns invalid JSON into JSON that parses.",
    whyNoSurface:
      "A surface sees an invalid document fail to load either way; only the collected text shows whether escaping turned it into JSON that parses to something the document does not say.",
    imports: ["../src/implementation/document-text.ts"],
  },
  "hosted-apps-list-setup-travels-with-the-page": {
    file: "apps/hosted/web/test/apps-list.test.ts",
    rule: "The answer that names the apps waiting for setup is sent to the browser with the hosted apps page, so the browser draws the same cards as the server and keeps the list.",
    whyNoSurface:
      "A settled page looks the same either way. Without the answer, the browser draws the cards without Needs setup first and adds it once its own request returns.",
    imports: ["./server-contracts.ts"],
  },
  "hosted-page-errors-unknown-error-keeps-the-page": {
    file: "apps/hosted/web/test/page-errors.test.ts",
    rule: "When a part of a hosted page fails with an error the dashboard has no message for, that part shows the general message and the rest of the page stays.",
    whyNoSurface:
      "The type check names every declared error without a message, so a journey has no simple way to meet one. The test draws the dashboard's own failure notice with made-up errors.",
    imports: ["./server-contracts.ts", "@executor-js/sdk", "react", "react-dom/server"],
  },
  "hosted-page-errors-app-reads-say-what-happened": {
    file: "apps/hosted/web/test/page-errors.test.ts",
    rule: "When an app's runs cannot be read because the app is unavailable, its page says that the data could not load. When a database error keeps its accounts from being read, the page shows the general message.",
    whyNoSurface:
      "These two failures need the process behind the app or its database to be down, which a journey can't easily arrange. The test gives the page's own client the server's answers.",
    imports: ["./server-contracts.ts", "@executor-js/sdk", "react", "react-dom/server"],
  },
  "hosted-mcp-browser-origin": {
    file: "apps/hosted/web/test/mcp-decisions.test.ts",
    rule: "Hosted OAuth and device decisions set an origin-only referrer policy and only attribute a refusal to organization access when the server reports a membership failure.",
    whyNoSurface:
      "Journeys run Chromium, which preserves the Origin header even when a page disables referrers. WebKit sends a null origin for the same request. The journey cannot inspect the fetch policy.",
    imports: ["../src/contracts/auth-client.ts"],
  },
  "operator-sessions-recheck-the-operator": {
    file: "apps/hosted/server/test/operator-sessions.test.ts",
    rule: "An operator's access is rechecked on every session lookup, and their sessions end with it.",
    whyNoSurface:
      "Hosted tests have no operator account. The test sends real requests to the hosts' own auth options over an in-memory database.",
    imports: [
      "apps/ui/contracts",
      "../src/contracts/auth.ts",
      "../src/contracts/organization.ts",
      "../src/implementation/app-sessions.ts",
      "../src/implementation/impersonation-policy.ts",
      "../testing/auth-host.ts",
    ],
  },
  "operator-sessions-are-read-only": {
    file: "apps/hosted/server/test/operator-sessions.test.ts",
    rule: "An operator session only reads an account's sign-in settings, tokens and organization access.",
    whyNoSurface:
      "Hosted tests have no operator account. The test sends real requests to the hosts' own auth options over an in-memory database.",
    imports: [
      "apps/ui/contracts",
      "../src/contracts/auth.ts",
      "../src/contracts/organization.ts",
      "../src/implementation/app-sessions.ts",
      "../src/implementation/impersonation-policy.ts",
      "../testing/auth-host.ts",
    ],
  },
  "self-host-has-no-operator-sessions": {
    file: "apps/hosted/server/test/operator-sessions.test.ts",
    rule: "Self-host has no operator sessions and no global admin routes.",
    whyNoSurface:
      "Hosted tests have no operator account. The test sends real requests to the hosts' own auth options over an in-memory database.",
    imports: [
      "apps/ui/contracts",
      "../src/contracts/auth.ts",
      "../src/contracts/organization.ts",
      "../src/implementation/app-sessions.ts",
      "../src/implementation/impersonation-policy.ts",
      "../testing/auth-host.ts",
    ],
  },
  "operator-sessions-need-their-operator": {
    file: "apps/hosted/server/test/operator-sessions.test.ts",
    rule: "An operator session needs its operator to be readable. Other sessions do not depend on it.",
    whyNoSurface:
      "Hosted tests have no operator account. The test sends real requests to the hosts' own auth options over an in-memory database.",
    imports: [
      "apps/ui/contracts",
      "../src/contracts/auth.ts",
      "../src/contracts/organization.ts",
      "../src/implementation/app-sessions.ts",
      "../src/implementation/impersonation-policy.ts",
      "../testing/auth-host.ts",
    ],
  },
  "cloud-approvals-need-own-session": {
    file: "apps/hosted/cloud/test/approval-sessions.test.ts",
    rule: "A tool approval is answered only from the person's own session.",
    whyNoSurface:
      "Hosted tests have no operator account. The test calls the Worker's own RPC over the hosts' auth options.",
    imports: [
      "@executor-js/hosted-server",
      "../../server/testing/auth-host.ts",
      "../src/infrastructure/mcp-browser-grant.ts",
    ],
  },
  "desktop-sessions-stay-in-their-organization": {
    file: "apps/hosted/server/test/desktop-sessions.test.ts",
    rule: "A desktop window lists, reads and manages only the organization it was signed in to, and the person's own browser session manages every organization they administer.",
    whyNoSurface:
      "Hosted journeys have no desktop app. The test sends real requests to the hosts' own auth options over an in-memory database.",
    imports: [
      "../src/implementation/session-organization.ts",
      "../testing/agent-sign-in.ts",
      "../testing/auth-host.ts",
      "../testing/desktop-sign-in.ts",
    ],
  },
  "desktop-sessions-grant-only-their-organization": {
    file: "apps/hosted/server/test/desktop-sessions.test.ts",
    rule: "A desktop window creates organization tokens and approves agents and devices only for the organization it was signed in to. The person's own browser session does so for every organization they belong to.",
    whyNoSurface:
      "Hosted journeys have no desktop app. The test sends real requests to the hosts' own auth options over an in-memory database.",
    imports: [
      "../src/implementation/session-organization.ts",
      "../testing/agent-sign-in.ts",
      "../testing/auth-host.ts",
      "../testing/desktop-sign-in.ts",
    ],
  },
  "sso-sessions-stay-in-their-organization": {
    file: "apps/hosted/cloud/test/sso-sessions.test.ts",
    rule: "A desktop window reads and changes SSO connections only of the organization it was signed in to. The person's own browser session manages those of every organization they administer.",
    whyNoSurface:
      "Hosted journeys have no desktop app. The test sends real requests to Cloud's own SSO plugin over an in-memory database.",
    imports: [
      "../../server/testing/agent-sign-in.ts",
      "../../server/testing/auth-host.ts",
      "../../server/testing/desktop-sign-in.ts",
      "../src/implementation/sso.ts",
    ],
  },
  "hosted-approved-codes-need-membership": {
    file: "apps/hosted/server/test/approved-codes.test.ts",
    rule: "An approved authorization or device code is exchanged only for a current member of the organization.",
    whyNoSurface: "The test reads the stored token rows, which no surface shows.",
    imports: ["../testing/agent-sign-in.ts", "../testing/auth-host.ts"],
  },
  "connection-approval-limits-sign-ins": {
    file: "apps/hosted/server/test/connection-approval.test.ts",
    rule: "A browser or device sign-in through a connection that requires browser approval is refused, and records no grant, unless its approval mode is browser, however the mode and connection are named; a connection without the requirement accepts every mode.",
    whyNoSurface: "No surface can create a connection that requires browser approval.",
    imports: ["@executor-js/mcp-auth", "../testing/agent-sign-in.ts", "../testing/auth-host.ts"],
  },
  "connection-approval-limits-earlier-sign-ins": {
    file: "apps/hosted/cloud/test/connection-approval.test.ts",
    rule: "Each request reads the connection's current approval requirement, so a grant recorded with another approval mode is refused while its connection requires browser approval.",
    whyNoSurface:
      "The test changes the stored connection after the sign-in, which no surface can do.",
    imports: ["@executor-js/mcp-auth", "../testing/auth-database-host.ts"],
  },
  "mcp-request-records-its-address-kind": {
    file: "apps/hosted/cloud/test/mcp-address-kind.test.ts",
    rule: "A request at a URL that names a connection records on its span how that connection relates to its sign-in: its own, the one it consented at, another one of that person's, somebody else's, or none; a request at the plain URL records nothing.",
    whyNoSurface: "The value is only in the host's own traces, which no surface shows.",
    imports: ["@executor-js/mcp-auth", "../testing/auth-database-host.ts"],
  },
  "connection-approval-fixed-at-creation": {
    file: "apps/hosted/server/test/connection-approval.test.ts",
    rule: "Only creating a connection can make it require browser approval. An edit keeps the requirement and cannot add it, creating an existing connection without it conflicts, and a connection without it is stored exactly as before.",
    whyNoSurface: "The test reads the stored connection, which no surface shows.",
    imports: ["@executor-js/mcp-auth", "../testing/auth-host.ts"],
  },
  "hosted-refresh-needs-membership": {
    file: "apps/hosted/server/test/approved-codes.test.ts",
    rule: "A connection's token is refreshed only for a current member of the organization.",
    whyNoSurface: "The test reads the stored token rows, which no surface shows.",
    imports: ["../testing/agent-sign-in.ts", "../testing/auth-host.ts"],
  },
  "hosted-access-outlasts-an-expired-sign-in": {
    file: "apps/hosted/self-host/test/sign-in-end.test.ts",
    rule: "Access that a client can renew works until it expires, although the browser sign-in that approved it expired first. Access that cannot be renewed ends with the sign-in. The client then renews without a sign-in.",
    whyNoSurface:
      "A browser sign-in lasts seven days after its last use, which no surface can bring about. The test moves the stored times.",
    imports: ["../../server/testing/sign-in-end.ts", "../testing/database-host.ts"],
  },
  "hosted-early-renewal-makes-no-burst": {
    file: "apps/hosted/self-host/test/sign-in-end.test.ts",
    rule: "A client that renews its access 60 seconds or five minutes before it expires, and is in use all the time, renews once in the 70 minutes around the end of the browser sign-in that approved it. Its access is never refused in that time.",
    whyNoSurface:
      "A browser sign-in lasts seven days after its last use, which no surface can bring about. The test moves the stored times.",
    imports: ["../../server/testing/sign-in-end.ts", "../testing/database-host.ts"],
  },
  "hosted-endings-cancel-outlasting-access": {
    file: "apps/hosted/self-host/test/sign-in-end.test.ts",
    rule: "Access that outlasts an expired browser sign-in ends at once when the person signs out, signs out everywhere or everywhere else, or changes their password with that choice, when the member or the account is removed, when the connection is revoked, and when the sign-in is cut short instead of running out. Access counts only on a sign-in of the person it was issued to. A visit by the browser that held the sign-in also ends it, and the client renews.",
    whyNoSurface:
      "It takes access that outlasts an expired sign-in, which no surface can bring about. The test moves the stored times and asks the host's own check of the access.",
    imports: ["../../server/testing/sign-in-end.ts", "../testing/database-host.ts"],
  },
  "self-host-sign-in-link-stays-on-configured-origin": {
    file: "apps/hosted/self-host/test/sign-in-address.test.ts",
    rule: "The link the self-host sign-in page offers after refusing an address keeps the page's path and query and always leads to the origin the server is configured with. A page already open at that origin gets no link.",
    whyNoSurface:
      "A browser opens the sign-in page only at its own path. The rule over every address and path can only be stated over the link itself.",
    imports: ["../web/src/contracts/sign-in-address.ts"],
  },
  "self-host-sign-in-cookies-belong-to-one-host": {
    file: "apps/hosted/self-host/test/sign-in-cookies.test.ts",
    rule: "On a self-host served over HTTPS, every cookie that signs a person in is host-only: its name starts with __Host-, it is Secure, its path is / and it names no domain. Over HTTP the cookies keep their plain names.",
    whyNoSurface:
      "A browser keeps cookie names and attributes to itself, and a page looks the same with either name.",
    imports: ["../testing/database-host.ts"],
  },
  "self-host-sign-in-cookies-read-by-exact-name": {
    file: "apps/hosted/self-host/test/sign-in-cookies.test.ts",
    rule: "The self-host dashboard takes a sign-in only from a cookie with exactly the name it set. A cookie whose name differs in any character, including white space, counts as absent.",
    whyNoSurface:
      "Browsers send Executor's own cookies as Executor set them, so a signed-in page looks the same either way.",
    imports: ["../testing/database-host.ts"],
  },
  "cloud-access-outlasts-an-expired-sign-in": {
    file: "apps/hosted/cloud/test/sign-in-end.test.ts",
    rule: "With Cloud's own sign-in settings: access that a client can renew works until it expires, although the browser sign-in that approved it expired first. Access that cannot be renewed ends with the sign-in. The client then renews without a sign-in.",
    whyNoSurface:
      "A browser sign-in lasts seven days after its last use, which no surface can bring about. The test moves the stored times.",
    imports: ["../../server/testing/sign-in-end.ts", "../testing/auth-database-host.ts"],
  },
  "cloud-endings-cancel-outlasting-access": {
    file: "apps/hosted/cloud/test/sign-in-end.test.ts",
    rule: "With Cloud's own sign-in settings: access that outlasts an expired browser sign-in ends at once when the person signs out, signs out everywhere or everywhere else, when the member or the account is removed, when the connection is revoked, and when the sign-in is cut short instead of running out. Access counts only on a sign-in of the person it was issued to. A visit by the browser that held the sign-in also ends it, and the client renews.",
    whyNoSurface:
      "It takes access that outlasts an expired sign-in, which no surface can bring about. The test moves the stored times and asks the host's own check of the access.",
    imports: ["../../server/testing/sign-in-end.ts", "../testing/auth-database-host.ts"],
  },
  "one-membership-per-person": {
    file: "apps/hosted/self-host/test/single-membership.test.ts",
    rule: "A person has one membership in an organization, however many invitations they accept.",
    whyNoSurface:
      "The test counts stored memberships and accepts invitations at the same moment, which no surface shows.",
    imports: ["../testing/database-host.ts"],
  },
  "self-host-database-reuses-deleted-space": {
    file: "apps/hosted/self-host/test/database-upkeep.test.ts",
    rule: "The database self-host opens is vacuumed and its indexes are built anew, so the space of deleted rows is used again instead of the database growing.",
    whyNoSurface: "No surface shows a table's size on disk; the test reads it from the database.",
    imports: ["../testing/upkept-database.ts"],
  },
  "self-host-stores-a-mark-before-its-vacuum": {
    file: "apps/hosted/self-host/test/database-upkeep.test.ts",
    rule: "Self-host waits until storage confirms the mark on a table before it vacuums the table, so a server that is stopped for being silent finds the mark at its next start and leaves the table for a day.",
    whyNoSurface:
      "Only a server killed in the middle of a vacuum shows the difference; the test opens a copy of storage taken when it confirms.",
    imports: ["../testing/upkept-database.ts"],
  },
  "self-host-keeps-data-it-cannot-convert": {
    file: "apps/hosted/self-host/test/older-data.test.ts",
    rule: "Self-host does not start on data that only an older version can convert, says which version to run once, and leaves the data as it was.",
    whyNoSurface:
      "The test compares every row and column before and after a start that is refused, over data of versions no suite installs.",
    imports: ["../testing/older-data.ts"],
  },
  "self-host-starts-with-converted-data": {
    file: "apps/hosted/self-host/test/older-data.test.ts",
    rule: "Self-host starts on older data when nothing in it is left for an older version to convert.",
    whyNoSurface:
      "The test starts on data left by versions no suite installs, some of it from conversions that never finished.",
    imports: ["../testing/older-data.ts"],
  },
  "self-host-upkeep-survives-a-crash": {
    file: "apps/hosted/self-host/test/database-upkeep.test.ts",
    rule: "When self-host ends after a large write to storage in the middle of its database upkeep, it starts again with every row and sound indexes.",
    whyNoSurface:
      "The test copies storage in the middle of a statement and checks the indexes with PostgreSQL's own check, which no surface can do.",
    imports: ["../testing/upkept-database.ts"],
  },
  "self-host-transactions-reach-storage-whole": {
    file: "apps/hosted/self-host/test/product-storage.test.ts",
    rule: "Self-host's database writes a transaction to storage once, when it ends, and starts from storage after a crash with every commit and nothing uncommitted.",
    whyNoSurface: "The test counts storage writes and copies storage mid-transaction.",
    imports: ["../testing/product-storage.ts"],
  },
  "removal-ends-every-membership": {
    file: "apps/hosted/self-host/test/single-membership.test.ts",
    rule: "Removing a person ends every membership they hold in the organization.",
    whyNoSurface: "The test prepares stored rows that a surface cannot create.",
    imports: ["../testing/database-host.ts"],
  },
  "flat-app-address-names-one-app": {
    file: "apps/hosted/server/test/flat-app-address.test.ts",
    rule: "An app's flat address is one DNS label of at most 63 characters that holds the app's name, cut short if it must be, and a code read back as that app's id and no other. The code alone names the app, so an address keeps working after the app is renamed. A host that does not turn flat addresses on answers none.",
    whyNoSurface:
      "Cloud answers flat addresses but no surface hands one out yet, and no surface can try every app name, length and id.",
    imports: [
      "@executor-js/apps-host/contracts/page-notice",
      "@executor-js/sdk/core",
      "apps/ui/auth/contracts",
      "../src/contracts/app-ui.ts",
      "../src/contracts/organization.ts",
      "../src/implementation/app-addresses.ts",
      "../testing/flat-app-address.ts",
      "fumadb-effect/pglite",
    ],
  },
  "flat-app-address-sign-in-stays": {
    file: "apps/hosted/server/test/flat-app-address.test.ts",
    rule: "A sign-in started at an app's flat address is granted at the app's current flat address, or sent to the one that keeps the chosen account apart. A native client may finish it at an address from before a rename. It is refused at any address of another app, scheme, port or site.",
    whyNoSurface:
      "The journeys observe a signed-in page. They cannot start an attempt at one origin and approve it for another.",
    imports: [
      "@executor-js/apps-host/contracts/page-notice",
      "@executor-js/sdk/core",
      "apps/ui/auth/contracts",
      "../src/contracts/app-ui.ts",
      "../src/contracts/organization.ts",
      "../src/implementation/app-addresses.ts",
      "../testing/flat-app-address.ts",
      "fumadb-effect/pglite",
    ],
  },
  "flat-app-address-unknown-alike": {
    file: "apps/hosted/server/test/flat-app-address.test.ts",
    rule: "A visit to a flat address gets the same status, text and headers when its code names no app or its organization is being deleted. An app's flat address, one with an earlier name and its older address all start its sign-in, with cookies held to that address.",
    whyNoSurface:
      "Cloud answers flat addresses but no surface hands one out yet, and no surface can leave an organization half deleted.",
    imports: [
      "@executor-js/apps-host/contracts/page-notice",
      "@executor-js/sdk/core",
      "apps/ui/auth/contracts",
      "../src/contracts/app-ui.ts",
      "../src/contracts/organization.ts",
      "../src/implementation/app-addresses.ts",
      "../testing/flat-app-address.ts",
      "fumadb-effect/pglite",
    ],
  },
  "app-page-cookies-read-by-exact-name": {
    file: "apps/hosted/server/test/app-page-cookies.test.ts",
    rule: "An app page takes its sign-in cookies only from a cookie with exactly their name, sent once. A cookie whose name differs in any character, including white space, counts as absent.",
    whyNoSurface:
      "Browsers send Executor's own cookies as Executor set them, so a signed-in page looks the same either way.",
    imports: [
      "@executor-js/sdk/core",
      "apps/ui/contracts",
      "../src/contracts/app-ui.ts",
      "../src/contracts/executor.ts",
      "../src/contracts/groups.ts",
      "../src/contracts/organization.ts",
      "../src/implementation/app-addresses.ts",
      "../src/implementation/app-ui.ts",
      "effect/http",
    ],
  },
  "app-page-streams-end-by-themselves": {
    file: "apps/hosted/server/test/app-page-stream-life.test.ts",
    rule: "An app page's live streams, its version stream and each query's, check access every 5 seconds while open. Each ends normally after 25 to 30 minutes, closing what it read from.",
    whyNoSurface:
      "The page opens a new stream by itself, so it looks the same either way. It would take a page left open for half an hour to see one end.",
    imports: [
      "@executor-js/sdk/core",
      "apps/ui/contracts",
      "../src/contracts/app-ui.ts",
      "../src/contracts/executor.ts",
      "../src/contracts/groups.ts",
      "../src/contracts/organization.ts",
      "../src/implementation/app-addresses.ts",
      "../src/implementation/app-ui.ts",
      "../src/implementation/request-services.ts",
      "effect/http",
      "effect/http-api",
      "effect/sql",
    ],
  },
  "app-page-streams-end-apart": {
    file: "apps/hosted/server/test/app-page-stream-life.test.ts",
    rule: "Each live stream of an app page draws its own time to end, between 25 and 30 minutes, so streams opened at the same moment do not all end at the same moment.",
    whyNoSurface:
      "One page looks the same whenever its streams end. The difference is how many pages connect in the same second.",
    imports: [
      "@executor-js/sdk/core",
      "apps/ui/contracts",
      "../src/contracts/app-ui.ts",
      "../src/contracts/executor.ts",
      "../src/contracts/groups.ts",
      "../src/contracts/organization.ts",
      "../src/implementation/app-addresses.ts",
      "../src/implementation/app-ui.ts",
      "../src/implementation/request-services.ts",
      "effect/http",
      "effect/http-api",
      "effect/sql",
    ],
  },
  "app-page-version-stream-tells-refusals": {
    file: "apps/hosted/server/test/app-page-stream-life.test.ts",
    rule: "A page that opens its version stream without access gets a `revoked` event, which makes it reload. When access cannot be read it gets a stream that ends without one, so the browser connects again. A request that does not ask for an event stream still gets 401, 403 or 422.",
    whyNoSurface: "It takes access ending in the few seconds between one stream and the next.",
    imports: [
      "@executor-js/sdk/core",
      "apps/ui/contracts",
      "../src/contracts/app-ui.ts",
      "../src/contracts/executor.ts",
      "../src/contracts/groups.ts",
      "../src/contracts/organization.ts",
      "../src/implementation/app-addresses.ts",
      "../src/implementation/app-ui.ts",
      "../src/implementation/request-services.ts",
      "effect/http",
      "effect/http-api",
      "effect/sql",
    ],
  },
  "hosted-app-browser-origins": {
    file: "apps/hosted/server/test/app-browser-session.test.ts",
    rule: "After account switching, each hosted browser account has a distinct app origin under the same team wildcard. A grant can only be issued on its intended origin. Single-account and native launches keep the canonical origin.",
    whyNoSurface:
      "The hosted journeys observe a signed-in page. They cannot inspect the intermediate sign-in decision for an attempt started in one origin and approved after switching accounts, including the separate native grant path.",
    imports: [
      "@executor-js/sdk/core",
      "apps/ui/auth/contracts",
      "../src/contracts/app-ui.ts",
      "../src/contracts/auth.ts",
      "../src/contracts/executor.ts",
      "../src/contracts/groups.ts",
      "../src/contracts/organization.ts",
      "../src/implementation/app-addresses.ts",
      "../src/implementation/app-sessions.ts",
      "../src/implementation/app-ui.ts",
    ],
  },
  "api-key-hash-matches-better-auth": {
    file: "apps/hosted/server/test/api-key-hash.test.ts",
    rule: "Executor hashes any API key, empty, non-ASCII or thousands of characters long, to exactly the string Better Auth's api-key plugin stores for it: the unpadded base64url SHA-256 of the key's UTF-8 bytes.",
    whyNoSurface:
      "Bearer checks and Executor's own minted keys look up rows that Better Auth's plugin wrote by this hash. A key made in the dashboard and used once proves one hash agrees; a key whose hash differs is refused as unknown, which a surface cannot tell from a revoked key, and no test can enumerate the keys people paste.",
    imports: ["../src/implementation/api-key-tokens.ts", "@better-auth/api-key"],
  },
  "activity-steps-lose-nothing": {
    file: "apps/hosted/server/test/tool-call-log-walk.test.ts",
    rule: "Reading a list of tool calls in steps, following next until there is none, gives the same calls in the same order as one read of the whole range, for any search text and filters, including calls recorded under a name since changed and calls found by the reader's own account name; a page with fewer calls than asked for that is not the last says how far back it looked.",
    whyNoSurface:
      "A list is read in steps only when the whole range takes over a second and a half, which needs hundreds of thousands of calls; no surface stores that many. The test reads the real table with steps of a few calls.",
    imports: ["../testing/tool-call-log-walk.ts"],
  },
  "activity-slow-read-becomes-steps": {
    file: "apps/hosted/server/test/tool-call-log-walk.test.ts",
    rule: "When reading the whole range passes its time limit, the list is read in steps in the same transaction instead of failing, and the statements after either way of reading run under the ordinary limit.",
    whyNoSurface:
      "Only a very large log makes the read slow. The test makes each stored call slow to read.",
    imports: ["../testing/tool-call-log-walk.ts"],
  },
  "activity-reads-take-turns": {
    file: "apps/hosted/cloud/test/tool-call-log-turns.test.ts",
    rule: "However many reads of the tool call log one organization starts, at most the allowed number run at once. The others wait without a database connection, all of them are answered, and another organization's read runs meanwhile.",
    whyNoSurface:
      "The answers are the same either way. Only other organizations' waits for a database connection differ, so the test counts the reads that run at once.",
    imports: [
      "../../server/src/contracts/tool-call-log.ts",
      "../../server/src/implementation/tool-call-log-turns.ts",
      "../testing/scratch-postgres.ts",
    ],
  },
  "activity-turns-are-given-back": {
    file: "apps/hosted/cloud/test/tool-call-log-turns.test.ts",
    rule: "A read of the tool call log that has not started after the allowed wait fails as busy, also when only its database connection is slow. One that has started is not cut off by that limit, and a turn is free again after its read succeeds, fails or is cancelled.",
    whyNoSurface:
      "It takes several reads that are slow at the same moment, which only a very large log produces.",
    imports: [
      "../../server/src/contracts/tool-call-log.ts",
      "../../server/src/implementation/tool-call-log-turns.ts",
      "../testing/scratch-postgres.ts",
    ],
  },
  "tool-call-pruning-keeps-thirty-days": {
    file: "apps/hosted/server/test/tool-call-log-prune.test.ts",
    rule: "Clearing old tool calls deletes every call that started more than 30 days ago, with its accounts, and no newer call, however many of them started at the same moment.",
    whyNoSurface:
      "Calls are only ever recorded at the present time, so no surface can hold one near the 30 day limit.",
    imports: ["../testing/tool-call-log-prune.ts"],
  },
  "local-access-outlasts-an-expired-sign-in": {
    file: "apps/local/server/test/sign-in-expiry.test.ts",
    rule: "On Local, access that a client can renew works until it expires, although the server's own sign-in that approved it expired first, also after a restart. Access that cannot be renewed ends with that sign-in, a sign-in that is cut short ends all of its access, and revoking a connection ends its access at once.",
    whyNoSurface:
      "The server's own sign-in lasts seven days, which no surface can bring about. The test moves the stored times.",
    imports: ["../testing/local-sign-in.ts"],
  },
  "local-tool-call-pruning-keeps-thirty-days": {
    file: "apps/local/server/test/tool-call-log-prune.test.ts",
    rule: "Local's clearing of old tool calls deletes every call that started more than 30 days ago, with its accounts, and no newer call, however many of them started at the same moment.",
    whyNoSurface:
      "Calls are only ever recorded at the present time, so no surface can hold one near the 30 day limit.",
    imports: ["../testing/tool-call-log-prune.ts"],
  },
  "local-windows-runtime-missing-is-certain": {
    file: "apps/local/server/test/windows-runtime.test.ts",
    rule: "Local says that Microsoft's Visual C++ runtime is missing only when one of its files is not in Windows' own folder and Windows refuses to start the bundled app runtime for lack of a file. With all files there, it starts nothing extra.",
    whyNoSurface:
      "Only a Windows PC without the runtime shows it, and no journey or test host runs on one.",
    imports: ["../src/implementation/windows-runtime.ts"],
  },
  "local-windows-runtime-missing-is-seen-on-bun": {
    file: "apps/local/server/test/windows-runtime.test.ts",
    rule: "When a file of Microsoft's Visual C++ runtime is not in Windows' own folder and Windows refuses to start the bundled app runtime for lack of a file, Local says that this runtime is missing, whether it reads the whole exit status, as on Node, or only its last byte, as on Bun, which the packaged Executor runs on.",
    whyNoSurface:
      "Only a Windows PC without the runtime shows it, and no journey or test host runs on one.",
    imports: ["../src/implementation/windows-runtime.ts"],
  },
  "tool-call-pruning-lets-requests-run": {
    file: "apps/hosted/server/test/tool-call-log-prune.test.ts",
    rule: "Clearing old tool calls reads only about as many calls as it deletes, even in a database with no planner statistics, and a request that arrives while it runs is answered after at most one small batch.",
    whyNoSurface:
      "Self-host answers every request on the thread that deletes, so the wait only shows in a log of many calls older than 30 days, which no surface stores.",
    imports: ["../testing/tool-call-log-prune.ts", "@executor-js/sdk/tool-call-log"],
  },
  "failed-run-keeps-change-warning": {
    file: "packages/ui/test/tool-run-failure.test.ts",
    rule: "When a tool run from a dashboard fails, the advice beside its error warns that it may have made changes, unless the tool only reads or the call never reached the app.",
    whyNoSurface:
      "Some of these failures need the connection to an app to break in the middle of a call, which no surface can cause.",
    imports: ["@executor-js/sdk", "../src/contracts/tool-run-failure.ts"],
  },
  "tool-call-pruning-needs-no-statistics": {
    file: "apps/hosted/server/test/tool-call-log-prune.test.ts",
    rule: "While refreshing the planner statistics of the tool call log fails, calls older than 30 days are still deleted and overdue approvals still expire every five minutes, and the failure is logged.",
    whyNoSurface:
      "No surface can make the database refuse to refresh its statistics, or record a call older than 30 days.",
    imports: ["../testing/tool-call-log-prune.ts", "@executor-js/sdk/tool-call-log"],
  },
  "tool-call-statistics-need-no-pruning": {
    file: "apps/hosted/server/test/tool-call-log-prune.test.ts",
    rule: "While clearing old tool calls fails, the planner statistics of the log are still refreshed every five minutes and the failure is logged. Clearing goes on once it can, and both stop with the server.",
    whyNoSurface:
      "No surface can make the database refuse to delete calls, or read the planner statistics.",
    imports: ["../testing/tool-call-log-prune.ts", "@executor-js/sdk/tool-call-log"],
  },
  "activity-looks-on-within-limits": {
    file: "packages/ui/test/tool-call-look.test.ts",
    rule: "While an answer says how far back it looked instead of reaching the end, Activity asks for the next one from exactly there, one at a time, and keeps every answer in order; it asks for nothing more once the reader stops it, once it has found 50 more matches or once an answer arrives after two minutes, and then goes on from the same place when asked.",
    whyNoSurface:
      "An answer stops short of the end only in a log of hundreds of thousands of calls, which no surface stores, and the time limit takes two minutes to reach.",
    imports: ["@executor-js/sdk", "../src/contracts/tool-call-look.ts"],
  },
  "activity-steps-count-every-call": {
    file: "apps/hosted/server/test/tool-call-log-walk.test.ts",
    rule: "Where Activity counts calls in small steps, the steps count every matching call once.",
    whyNoSurface:
      "Only many combinations of filters, searches and calls that share a moment show that no step skipped or repeated a call.",
    imports: ["../testing/tool-call-log-walk.ts"],
  },
  "activity-reads-let-requests-run": {
    file: "apps/hosted/server/test/tool-call-log-busy.test.ts",
    rule: "On a server whose requests share one database connection, Activity searches and counts in small steps, so another request waits for one step and never for the whole read.",
    whyNoSurface:
      "Only how many calls are read before another request is answered tells one long read from many steps.",
    imports: ["../testing/tool-call-log-busy.ts"],
  },
  "activity-filters-let-requests-run": {
    file: "apps/hosted/server/test/tool-call-log-busy.test.ts",
    rule: "On a server whose requests share one database connection, Activity lists and counts a whole range at once only when reading every match is expected to be quick, and otherwise in steps that each pass over a limited number of calls whatever the filter.",
    whyNoSurface:
      "Only how many calls are read before another request is answered tells one long read from many steps.",
    imports: ["@executor-js/sdk/core", "../testing/tool-call-log-busy.ts"],
  },
  "activity-pages-read-few-calls": {
    file: "apps/hosted/server/test/tool-call-log-busy.test.ts",
    rule: "The clean-up job keeps the planner statistics of the tool call log up to date where the database does not do so itself, so a page reads about the calls it shows and not the whole log, also after the database's own clean-up has vacuumed it.",
    whyNoSurface: "The page is the same either way; only the number of calls read for it differs.",
    imports: [
      "../src/implementation/tool-call-log-walk.ts",
      "../src/implementation/tool-call-log.ts",
      "../testing/tool-call-log-busy.ts",
    ],
  },
  "activity-choices-read-few-calls": {
    file: "apps/hosted/server/test/tool-call-log-busy.test.ts",
    rule: "On a server whose requests share one database connection, Activity finds each member's latest call through the index on members, never by passing over everybody else's calls.",
    whyNoSurface: "The choices are the same either way; only the number of calls read differs.",
    imports: ["../src/implementation/tool-call-log-choices.ts", "../testing/tool-call-log-busy.ts"],
  },
  "activity-filter-choices-match-the-calls": {
    file: "apps/hosted/server/test/tool-call-log-choices.test.ts",
    rule: "Activity offers as filters exactly the members, apps, agents and connections with a call in the range that the viewer may see, latest first, each named as its latest call names it, though the reads step through indexes instead of reading every call.",
    whyNoSurface:
      "Activity shows the choices, but only many combinations of missing tools, sources, members who left, other organizations and old calls show that a step through an index skipped none.",
    imports: [
      "fumadb-effect/pglite",
      "../src/implementation/tool-call-log-choices.ts",
      "../src/implementation/tool-call-log-migration.ts",
    ],
  },
  "activity-status-filter-finds-every-call": {
    file: "apps/hosted/server/test/tool-call-log-matching.test.ts",
    rule: "Activity filtered by a status lists every call shown with that status and no other, including approvals whose time ran out, which are stored as awaiting and shown as expired.",
    whyNoSurface:
      "Activity shows one filter at a time, and an approval takes a day to run out; the test runs the list's condition over every mix of stored status and expiry.",
    imports: ["fumadb-effect/pglite", "../src/implementation/tool-call-log-matching.ts"],
  },
  "activity-list-names-only-set-filters": {
    file: "apps/hosted/server/test/tool-call-log-matching.test.ts",
    rule: "An Activity list read's SQL names only the filters, search, cursor and own-calls restriction its request sets, each compared with a bound value: an unset one adds no predicate, no `is null` guard and no value, and the SQL text depends only on which are set, never on the values. The one exception is the kind filter for calls logged without a kind, which is `c.kind is null`.",
    whyNoSurface:
      "The list returns the same rows whichever SQL selects them; what differs is the plan Postgres caches for a statement shared by every filter combination, which shows only as timeouts on an organization with millions of calls, a size no test can build.",
    imports: ["../src/implementation/tool-call-log-matching.ts"],
  },
  "package-bundles-content-addressed": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "A package bundle packed from the same files in any order has the same bytes, CID and sha256 integrity, and changing any single byte of a bundle makes it fail verification against its CID and integrity.",
    whyNoSurface:
      "Packing and hashing are pure functions of the files; the registry's HTTP answers show one bundle's hash, not that every ordering of every file set gives the same one or that every possible byte flip is caught.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "package-identity-pinned-by-did": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "A package's publisher is its DID, not its handle: renaming the organization keeps the DID, a resolve pinned to a DID fails with identity-changed naming both DIDs when the handle now points elsewhere, and a resolve pinned to a DID and integrity still returns that exact release from that DID.",
    whyNoSurface:
      "Moving a handle to another organization needs an organization's slug to be taken over by another organization, which no product surface allows on purpose; the rule is about what the resolver does when that happens.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "package-versions-immutable": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "Once published, a package version keeps its bytes: publishing the same version with different files is refused with version-exists, the same files return the same record, a package's visibility cannot change by publishing, a package is published only from the app it was first published from, and a handle the publisher does not hold is refused.",
    whyNoSurface:
      "Every outcome is a refusal or the same record, which a surface shows only for the inputs a test happens to send; the rule must hold for every version and body.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "package-labels-signal-not-delete": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "Labels never delete: a yanked version is never chosen for a range or latest and an exact request for it pinned by DID alone or integrity alone is refused as yanked, a request pinned by both DID and integrity still returns it with its labels, a negated label stops applying, and the newest label of each kind wins.",
    whyNoSurface:
      "Label order is decided by record keys written within one clock instant in tests; the rule is over the resolver's choice for every sequence of labels, not one HTTP exchange.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "federated-packages-verified-end-to-end": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "A package on another registry or ATProto PDS resolves only when its handle names the DID and the DID document names the handle back, every record's CID and Ed25519 signature verify with the DID document's keys, and the bundle's bytes hash to the CID and integrity the version names, and the resolved bundle URL is the publisher's own PDS getBlob, which serves those bytes; a tampered blob, record or alias is refused, and a package view lists a version only once its record verifies. A newer release with more than 64 skills or companion files does not break resolution of an older pinned release.",
    whyNoSurface:
      "A hostile external PDS cannot be stood up behind a deployed Cloud from a test, and Cloud fetches only public HTTPS origins; the federated reader is exercised against in-process PDS stand-ins injected as its HTTP client.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "hosted-packages-federate-over-xrpc": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "One Executor registry resolves another Executor registry's hosted packages using only that registry's public HTTP routes: the host's /.well-known/atproto-did for the handle, /publishers/:id/did.json for the DID document, and com.atproto.repo.getRecord, listRecords and com.atproto.sync.getBlob for records and the bundle, with the same CID and integrity the publishing registry returned, and a bundle URL on the publishing registry that serves the bundle's bytes. Every version a registry publishes, up to the longest SemVer, resolves through /api/registry/resolve, also behind a >= range.",
    whyNoSurface:
      "Two separate Clouds are not started for one test; the rule is that the routes one registry serves are enough for another to verify its packages, shown by serving one registry's routes as the other's HTTP client.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "package-complete-skill-listings": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "Signed skill metadata keeps all valid skills and UTF-8 companions, even past 64 of either. Explore lists them in order, the file route serves their full contents, and a federated reader verifies the same metadata. Invalid UTF-8 companions are omitted and the description is an excerpt.",
    whyNoSurface:
      "Proving that the same metadata is signed, federates and points to every listed file needs two registries and their HTTP routes together.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "package-skill-budgets-before-publish": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "An oversize skill file, path, skill index or version record is refused before writing a package, version, attestation or blob. A refused update leaves the prior version visible. The exact skill metadata and signed version byte limits publish, and the signed record fits the federated listRecords HTTP response retrieved through its cursor.",
    whyNoSurface:
      "Public HTTP can prove that a rejected listing is absent but cannot show an orphaned blob or a partially written private record.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "package-previews-served-while-published": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "A version published with a preview records it as a content-addressed blob, resolves and lists it with a preview address on its publishing registry (also through another registry over XRPC), and that address serves the preview's page under the sandboxing preview policy (connect-src 'none', an opaque origin) and its other files with nosniff, revalidated on every request: once the version is yanked, or for a private package, the preview is not found.",
    whyNoSurface:
      "The preview route is served by the registry's own routes; proving it answers only while a version shows it needs the publish, label and federated resolve of two registries in one store.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "private-packages-never-public": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "A private package's records, versions, bundle and repository collections are never returned to an anonymous reader or another organization by resolve, package views, bundle reads, owned listings or XRPC reads, and are returned to the organization that published it, with a bundle URL on the organization's authenticated bundle route.",
    whyNoSurface:
      "Proving absence across every read path at once needs the reads the public routes do not expose (owned listings and organization views) alongside them in one store.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "custom-domain-handles-verified-live": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "A custom domain names an organization's packages only while the domain serves the organization's DID at /.well-known/atproto-did: claiming it lists it first in the DID document's alsoKnownAs, publishing under it re-checks the domain live, and once the domain stops serving the DID its names stop resolving and publishing under it is refused with handle-mismatch, while a resolve pinned to the DID and integrity still returns the release. Removing the domain drops it from alsoKnownAs and from publishing; its names then fail with handle-mismatch even while the domain still serves the DID, and a resolve pinned to the DID and integrity still returns the release.",
    whyNoSurface:
      "A test cannot serve HTTPS on a public domain that a deployed Cloud fetches, and Cloud fetches only public HTTPS origins; the registry is exercised against a stand-in for each domain's /.well-known/atproto-did injected as its HTTP client.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "custom-domain-claim-requires-served-did": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "An organization claims a custom domain only when the domain serves that organization's DID at /.well-known/atproto-did: a missing file, an HTML page or another DID, such as a Bluesky did:plc, is refused with handle-mismatch naming the expected DID and any DID the domain serves; Executor's own handles, private or reserved names, domains too long to scope a package name and non-domains are refused with invalid-handle; and a domain never claimed cannot be published under even while it serves the DID.",
    whyNoSurface:
      "Each refusal depends on what a public domain serves, which a test cannot control behind a deployed Cloud; the registry is exercised against a stand-in for each domain's /.well-known/atproto-did injected as its HTTP client.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "custom-domain-moves-with-served-did": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "When a domain one organization claimed starts serving another organization's DID, names under it fail with handle-mismatch until the new organization claims it; the claim moves the domain, removing it from the first organization's DID document and publishing, and the first organization's releases stay under its own DID, refused with identity-changed for a DID pin and returned for a DID and integrity pin.",
    whyNoSurface:
      "Moving a domain needs a public domain to change the DID it serves between two organizations' claims, which a test cannot arrange behind a deployed Cloud; the registry is exercised against a stand-in for the domain's /.well-known/atproto-did injected as its HTTP client.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "removed-organization-packages-unreachable": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "Once an organization is removed, which takes its Executor handle, none of its packages resolve by its Executor handle, its custom domain or a DID and integrity pin, its handles resolve to nothing, its DID document, XRPC records, repository description and bundles are not found, and purging the organization deletes its publisher identity, so the same owner later gets a new DID.",
    whyNoSurface:
      "Removing an organization on Cloud hides it at once but purges its stored data in a durable background workflow whose finishing no request observes; the rule covers both the hidden reads and what the purge leaves, which only the registry's store shows.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "package-fetches-check-every-redirect": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "The registry follows a redirect from a domain proof, DID document or PDS read only when the target passes the same egress policy as the first URL, so a redirect to plain HTTP, a private or loopback address, or a .local or .internal name is refused with network without being fetched; permitted redirects, relative or to another public host, are followed for at most five hops.",
    whyNoSurface:
      "Cloud fetches only public HTTPS origins, and a test cannot make a public domain answer with a redirect to a private address behind a deployed Cloud; the registry is exercised against a stand-in HTTP client that answers with those redirects.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "package-undecodable-dids-not-found": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "A did:web whose percent escapes do not decode names no document, so resolving a package by it, reading a bundle from it, or following a domain that serves it is answered not-found, and no document is fetched for it.",
    whyNoSurface:
      "Which addresses the registry fetches is invisible in its answer, and no public domain serves such a DID for a test to follow; the registry is exercised against a stand-in HTTP client that records every request.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "apps-runtime-telemetry-waits-for-answers": {
    file: "packages/apps-host/test/runtime-host-requests.test.ts",
    rule: "The app runtime sends its buffered telemetry to the host itself only once a buffer is half full or something has been dropped, then sends everything buffered in one export and keeps nothing; below that it sends nothing and everything recorded stays buffered, whole and in order, for the report that ends the invocation.",
    whyNoSurface:
      "Whether a batch reached the host in an answer or in its own export looks the same in the telemetry a surface shows; only the count of requests the app makes to its host, which no surface reports, tells them apart.",
    imports: ["../../apps-next/src/internal/telemetry.ts"],
  },
  "cloud-public-listing-routes-resolve-and-canonicalize": {
    file: "apps/hosted/cloud/test/public-listing.test.ts",
    rule: "Public listing page URLs under /explore or legacy /apps (canonical, trailing-slash, short bare-scope, @-prefixed, percent-encoded, mixed-case or custom-domain) and card URLs (without trailing slash) resolve through shared revision-1 lookup candidates (expanding bare scopes under executor.community first and falling back to bare, without altering dotted custom domains), reject double-@, embedded-slash and /explore/detail/index.html paths, plan 308 redirects on GET and HEAD for every non-canonical or legacy /apps page path to canonical /explore preserving query parameters while never redirecting the canonical /explore path, point missing or unavailable /explore fallback URLs at the requested path rather than /explore/detail, and deduplicate GET card prewarms with bounded TTL expiry while never prewarming on HEAD.",
    whyNoSurface:
      "The Marketing and AppCards Workers rewrite link-preview metadata and redirects at Cloudflare's edge outside the hosted server; exercising every URL shape, request plan and registry lookup directly proves routing, canonicalization and warm deduplication without standing up Cloudflare's Workers runtime.",
    imports: ["../src/implementation/public-listing.ts", "@executor-js/sdk/core"],
  },
  "explore-catalog-templates-listed-once": {
    file: "packages/app-atproto/test/explore-catalog.test.ts",
    rule: "When a catalog feed is configured, the registry's explore answer lists every distinct catalog entry once, as @executor.executor.community/<id> with the feed's title, description, light icon at the feed's origin, README route and source, after every published app; a published app named as the template or as the package the catalog declares for it replaces the template both in the list and in a lookup by the template's name, and an unreachable feed is read once and lists only the published apps.",
    whyNoSurface:
      "Cloud reads the catalog feed only from its deployed catalog origin, and the journeys hand the lab's catalog stand-in only to a Local instance, so no hosted surface under test lists templates; serving the registry's routes over a stand-in feed proves the merge, the replacement and the offline answer directly.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/explore-catalog.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "explore-catalog-readme-from-source": {
    file: "packages/app-atproto/test/explore-catalog.test.ts",
    rule: "The catalog README route answers a listed entry with the top-level README.md (in any letter case) from the entry's published source as cacheable text/markdown, an empty body when the source has none, 404 without reading anything for an entry the catalog does not list or no entry, and an uncached 502 when the source cannot be read.",
    whyNoSurface:
      "Cloud reads catalog sources only from its deployed catalog origin, which the journeys' Cloud is not pointed at; serving the route over a stand-in feed proves which file it extracts and how it answers each case.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/explore-catalog.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "explore-handle-lists-publisher": {
    file: "packages/app-atproto/test/explore-catalog.test.ts",
    rule: "The registry's explore answer for a handle, given as a full handle, a bare executor.community slug or an @-prefixed mixed-case spelling, lists exactly the merged Explore listings named under that handle as a 60-second public cacheable answer: catalog templates once each under the catalog's handle, a template replaced by a published app of its name or dropped when its declared package is published elsewhere, and nothing for an unknown or malformed handle.",
    whyNoSurface:
      "Cloud reads the catalog feed only from its deployed catalog origin, so no hosted surface under test lists templates beside published apps; serving the registry's routes over a stand-in feed proves the filter, the normalization and the deduplication directly.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/explore-catalog.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "explore-ranking-flagship-community-then-templates": {
    file: "apps/marketing/test/explore-listing.test.ts",
    rule: "Without a search, Explore orders listings by tier whatever order they arrive in: Executor's own apps with screenshots, then its other apps (each newest first), then featured community apps, then popular catalog templates in their curated order, then unfeatured community apps, then the remaining catalog templates by title; the first four tiers are the featured part.",
    whyNoSurface:
      "Explore's order is computed in the visitor's browser from the registry's list; the journeys' Cloud lists no catalog templates and only a few published apps, so no surface shows the order across every tier.",
    imports: ["../src/contracts/explore-listing.ts"],
  },
  "explore-search-boosts-exact-names": {
    file: "apps/marketing/test/explore-listing.test.ts",
    rule: "A search, trimmed and case-insensitive, keeps listings whose title, name or description contain it and orders exact title or package-label matches first, then title or label prefix matches, then the rest, each by tier.",
    whyNoSurface:
      "The search runs in the visitor's browser over the registry's list; the journeys' Cloud lists no catalog templates, so no surface has an exact match competing with prefix and description matches across tiers.",
    imports: ["../src/contracts/explore-listing.ts"],
  },
  "explore-install-prompt-names-the-source": {
    file: "apps/marketing/test/explore-listing.test.ts",
    rule: "The install prompt for a catalog template names its title, apps.install with its catalog entry and its catalog source, and no registry version; for a published app it names the package, version and canonical Explore page.",
    whyNoSurface:
      "The prompt is copied to the visitor's clipboard, which the browser driver does not read, and the journeys' Cloud lists no catalog templates.",
    imports: ["../src/contracts/explore-listing.ts"],
  },
  "cloud-public-listing-catalog-templates-render": {
    file: "apps/hosted/cloud/test/public-listing.test.ts",
    rule: "A catalog template listed under @executor.executor.community resolves from its canonical, short, @-prefixed and trailing-slash page URLs, redirects the non-canonical ones to its canonical /explore page, plans head metadata naming its title, executor as publisher, its canonical page and its og.png card versioned by its CID, round-trips through the page's listing bootstrap, and its card draws its icon inline from an HTTPS URL on its catalog source's origin while reading no icon from the registry's blob route or any other URL.",
    whyNoSurface:
      "The Marketing and AppCards Workers plan listing pages and cards at Cloudflare's edge outside the hosted server, and the journeys' Cloud lists no catalog templates; planning pages and cards over a stand-in registry reader proves templates render like published apps.",
    imports: ["../src/implementation/public-listing.ts", "@executor-js/sdk/core", "effect/http"],
  },
  "explore-publisher-routes-parse": {
    file: "apps/marketing/test/explore-listing.test.ts",
    rule: "A single-segment /explore or legacy /apps path, with or without a trailing slash, names a publisher: a dotted segment names that handle or custom domain and a bare slug names its executor.community handle, each in any letter case and with a single literal or percent-encoded @; the directory paths stay the directory, two-segment paths stay listings, and the reserved detail, profile and index.html segments and double-@, embedded-slash, malformed-encoding or malformed-domain segments name no publisher.",
    whyNoSurface:
      "Explore resolves its location in the visitor's browser from the address alone, and the journeys' Cloud publishes under one handle, so no surface reaches every spelling and reserved segment.",
    imports: ["../src/contracts/explore-listing.ts"],
  },
  "explore-publisher-listings-ranked": {
    file: "apps/marketing/test/explore-listing.test.ts",
    rule: "A publisher's profile lists exactly the listings named under its handle in Explore's tier order and search order whatever order they arrive in, lists a published app under the catalog's handle beside its catalog templates, lists nothing for a handle with no listings or for a parent domain, names Executor's handles official and catalog and others community or domain publishers, and counts published apps or, for the catalog, catalog templates in grouped English numerals.",
    whyNoSurface:
      "The profile's order is computed in the visitor's browser from the registry's list; the journeys' Cloud lists no catalog templates and only a few published apps, so no surface shows a publisher's order across tiers.",
    imports: ["../src/contracts/explore-listing.ts"],
  },
  "cloud-public-listing-publisher-profiles-render": {
    file: "apps/hosted/cloud/test/public-listing.test.ts",
    rule: "Publisher profile pages and og.png cards under /explore or legacy /apps resolve from a full handle, custom domain, or short, @-prefixed, percent-encoded or mixed-case slug, while /explore itself, the reserved detail, profile and index.html segments and listing paths are never profiles; every non-canonical page path 308-redirects on GET and HEAD to /explore/<handle> with its query and without reading the registry; the canonical page reads only that handle's listings, ignoring any other listing the registry answers, and carries @<handle> — Executor Explore, a description naming its count and top apps, its canonical URL, an og.png card versioned by its listings' names and CIDs, and a bootstrap of its count and first page of ranked listings; a handle with no listings answers 404 with an empty bootstrap and no card; an unavailable registry serves the page without its head; and cards are forwarded to the AppCards Worker.",
    whyNoSurface:
      "The Marketing and AppCards Workers plan profile pages and cards at Cloudflare's edge outside the hosted server; planning and dispatching every URL shape over a stand-in registry reader proves routing, canonicalization, metadata and the 404 without standing up Cloudflare's Workers runtime.",
    imports: [
      "../src/implementation/public-listing.ts",
      "@executor-js/marketing/explore-listing",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "gate-test-crashes-are-not-cached": {
    file: "ci/test/gate-run.test.ts",
    rule: "A gate test run that reports no passed or failed test cases, only skipped suites and an unhandled error, fails its current run but is neither stored nor reused as a known result.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; only its known-result store can reveal whether a crashed test run is recorded or reused.",
    imports: ["../src/contracts/gate.ts", "../src/implementation/gate/run.ts"],
  },
  "gate-real-test-failures-stay-cached": {
    file: "ci/test/gate-run.test.ts",
    rule: "A gate test run with an actual failed test keeps the existing known-result behavior, so its failure is recorded and reused for unchanged inputs.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; only its known-result store can reveal reuse of a real test failure.",
    imports: ["../src/contracts/gate.ts", "../src/implementation/gate/run.ts"],
  },
  "gate-timeouts-run-again": {
    file: "ci/test/gate-run.test.ts",
    rule: "A gate test run in which every failed test ran into its time limit decided nothing, so it runs again for the same inputs, with the steps it needs. It stays recorded until it passes, and the gate's log then names both answers. One failure of another kind makes the result count like any real failure.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; only its known-result store can reveal whether a timeout is reused.",
    imports: ["../src/contracts/gate.ts", "../src/implementation/gate/run.ts"],
  },
  "gate-reuses-a-build-only-when-nothing-needs-its-files": {
    file: "ci/test/gate-run.test.ts",
    rule: "The gate's record of a passed step says nothing about the files the step left, which are gone with the machine that ran it. So a step that passed for the same inputs runs again when a step that needs it runs, directly or through another step, and is reused only when every step that needs it is reused.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start. A run cancelled between a build and its tests leaves a record of the build alone, which only two runs of the step runner over one known-result store can show.",
    imports: [
      "../src/contracts/gate.ts",
      "../src/implementation/gate/known.ts",
      "../src/implementation/gate/run.ts",
      "@effect/platform-node",
    ],
  },
  "gate-passes-stay-cached": {
    file: "ci/test/gate-run.test.ts",
    rule: "A passing gate test run keeps the existing known-result behavior, so its pass is recorded and reused for unchanged inputs.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; only its known-result store can reveal reuse of a passing test result.",
    imports: ["../src/contracts/gate.ts", "../src/implementation/gate/run.ts"],
  },
  "hosted-product-analytics-no-start-events": {
    file: "apps/hosted/server/test/product-analytics.test.ts",
    rule: "Hosted product operations and tool executions record their completion or approval outcomes without emitting product-operation-started or tool-execution-started events.",
    whyNoSurface:
      "Hosted analytics are sent to the configured product sink, which is not exposed in a browser or API response; the test supplies a counted sink and inspects its event sequence.",
    imports: [
      "../src/contracts/product-analytics.ts",
      "../src/implementation/product-analytics.ts",
      "@executor-js/sdk/contracts",
      "@executor-js/sdk/core",
      "effect",
    ],
  },
  "local-product-analytics-no-start-events": {
    file: "apps/local/server/test/product-analytics.test.ts",
    rule: "A tool call or a resumed call on Local records one analytics event: tool_execution_completed when it finishes or fails, or tool_approval_requested when it pauses for approval. It records no tool_execution_started event.",
    whyNoSurface:
      "Only released builds send analytics, and they send them to PostHog, so no Local surface shows them; the test records the events itself.",
    imports: ["../src/implementation/product-analytics.ts", "@executor-js/sdk/contracts"],
  },
  "local-database-reuses-deleted-space": {
    file: "apps/local/server/test/database-upkeep.test.ts",
    rule: "Local vacuums the tables of its databases once a day, so the space of changed and deleted rows is used again instead of the table growing.",
    whyNoSurface: "No surface shows a table's size on disk; the test reads it from the database.",
    imports: ["@effect/platform-node", "../src/implementation/storage.ts"],
  },
  "local-database-vacuum-rewrites-nothing": {
    file: "apps/local/server/test/database-upkeep.test.ts",
    rule: "Local's daily vacuum never writes a table or an index into a new file, which would lock the table and need its size again on disk.",
    whyNoSurface: "No surface shows the files of a table; the test reads them from the database.",
    imports: ["@effect/platform-node", "../src/implementation/storage.ts"],
  },
  "local-database-vacuum-waits-after-a-start": {
    file: "apps/local/server/test/database-upkeep.test.ts",
    rule: "Local vacuums nothing in the first five minutes after it starts.",
    whyNoSurface:
      "A vacuum shows on a surface only as a short wait; the test reads from the database which tables were vacuumed.",
    imports: ["@effect/platform-node", "../src/implementation/storage.ts"],
  },
  "local-database-vacuum-pauses-after-each-table": {
    file: "apps/local/server/test/database-upkeep.test.ts",
    rule: "Local's daily vacuum does one table at a time and pauses after each, so requests that waited for it run before the next.",
    whyNoSurface:
      "A vacuum shows on a surface only as a short wait; the test reads from the database which tables were vacuumed.",
    imports: ["@effect/platform-node", "../src/implementation/storage.ts"],
  },
  "local-never-wrong-about-which-release-opens-its-data": {
    file: "apps/local/server/test/data-versions.test.ts",
    rule: "Local says that a release can open its data, or that it can't, only when that is so, and names no release that can't. It always knows for a release that recorded its storage version and for the published ones that record none.",
    whyNoSurface:
      "The rule is over releases that are not published yet and that raise the storage version, which no suite can install.",
    imports: ["../src/implementation/data-versions.ts"],
  },
  "local-goes-back-only-to-a-release-that-keeps-the-data": {
    file: "apps/local/server/test/older-data.test.ts",
    rule: "With no server running, a rollback reads the storage version from the database. It refuses a release that can't open the data or would lose links in it, allows the one that converts it, and changes no row.",
    whyNoSurface: "The test needs data of versions no suite installs, and compares every row.",
    imports: ["@effect/platform-node", "../testing/older-data.ts"],
  },
  "local-app-engines-open-one-port": {
    file: "apps/local/server/test/listening-ports.test.ts",
    rule: "Each app engine Local starts listens on the one port Local reaches it at.",
    whyNoSurface:
      "Which ports a process Local starts listens on is not part of any answer; the test asks the operating system.",
    imports: ["../testing/listening-ports.ts"],
  },
  "local-refusal-reaches-a-client-that-sends-first": {
    file: "apps/local/server/test/unread-upload.test.ts",
    rule: "A Local on Bun that refuses an upload as too large lets a client that is still sending finish and read the 413.",
    whyNoSurface:
      "The other tests run Local on Node, which does not close a connection right after an early answer. Only Bun, which the packaged Local runs on, does.",
    imports: ["../testing/unread-upload.ts"],
  },
  "local-refused-upload-does-not-hold-its-connection": {
    file: "apps/local/server/test/unread-upload.test.ts",
    rule: "A Local on Bun closes the connection of a client that goes on sending after its upload was refused as too large.",
    whyNoSurface:
      "How long a refused connection lives is not part of any answer, and it depends on Bun, which the packaged Local runs on.",
    imports: ["../testing/unread-upload.ts"],
  },
  "local-does-not-start-on-newer-data": {
    file: "apps/local/server/test/older-data.test.ts",
    rule: "Local does not start on data that a newer version has updated, says so, and leaves the data as it was.",
    whyNoSurface:
      "The test compares every row before and after a start that is refused, over data of a version that is not published yet.",
    imports: ["@effect/platform-node", "../testing/older-data.ts"],
  },
  "local-keeps-data-it-cannot-convert": {
    file: "apps/local/server/test/older-data.test.ts",
    rule: "Local does not start on data that only an older version can convert, says which version to run once, and leaves the data as it was.",
    whyNoSurface:
      "The test compares every row before and after a start that is refused, over data of versions no suite installs.",
    imports: ["@effect/platform-node", "../testing/older-data.ts"],
  },
  "local-says-why-older-data-is-refused": {
    file: "apps/local/server/test/older-data.test.ts",
    rule: "A background server that refuses older data tells the client that started it so, with a reason of its own.",
    whyNoSurface:
      "The desktop reads the reason from the server it starts; no suite starts one on data of versions it does not install.",
    imports: ["@effect/platform-node", "../testing/older-data.ts"],
  },
  "local-starts-with-converted-data": {
    file: "apps/local/server/test/older-data.test.ts",
    rule: "Local starts on older data when nothing in it is left for an older version to convert.",
    whyNoSurface: "The test starts on data left by versions no suite installs.",
    imports: ["@effect/platform-node", "../testing/older-data.ts"],
  },
  "desktop-offers-no-reset-for-older-data": {
    file: "apps/local/desktop/test/older-data-page.test.ts",
    rule: "When an older version has to convert Local's data first, the desktop says the data is unchanged, links the guide and does not offer to reset the data.",
    whyNoSurface: "The desktop shows this page only for data of versions no suite installs.",
    imports: ["../src/implementation/recovery.ts"],
  },
  "desktop-offers-no-reset-for-newer-data": {
    file: "apps/local/desktop/test/older-data-page.test.ts",
    rule: "When a newer version has updated Local's data, the desktop says the data is unchanged and to update Executor, and does not offer to reset the data.",
    whyNoSurface:
      "The desktop shows this page only for data of a version that is not published yet, which no suite can install.",
    imports: ["../src/implementation/recovery.ts"],
  },
  "local-database-vacuum-passes-a-damaged-table": {
    file: "apps/local/server/test/database-upkeep.test.ts",
    rule: "When a table cannot be vacuumed, Local logs a warning with its name and the error, and vacuums the others.",
    whyNoSurface: "No surface damages a table or shows the server's log; the test does both.",
    imports: ["@effect/platform-node", "../src/implementation/storage.ts"],
  },
  "local-database-clears-a-backlog-in-steps": {
    file: "apps/local/server/test/database-upkeep.test.ts",
    rule: "When a table over 16 MB was never vacuumed, or more than a fifth of its rows are deleted ones, Local first reads the table a few megabytes at a time, which removes them, then builds each index anew in a statement of its own, and only then vacuums it. It never rewrites the table. A single vacuum would hold the whole server for the time all of that takes.",
    whyNoSurface:
      "A surface shows only how long a request waited, which depends on the device; the test reads the statements and the files from the database.",
    imports: ["@effect/platform-node", "../src/implementation/storage.ts"],
  },
  "local-database-bounds-its-write-ahead-log": {
    file: "apps/local/server/test/database-upkeep.test.ts",
    rule: "Local writes a checkpoint once the write-ahead log holds more than 32 MB since the last one, so the log does not grow for as long as the server runs.",
    whyNoSurface: "No surface shows the size of the log; the test reads it from the database.",
    imports: ["@effect/platform-node", "../src/implementation/storage.ts"],
  },
  "local-database-vacuum-puts-off-cut-off-tables": {
    file: "apps/local/server/test/database-upkeep.test.ts",
    rule: "A table whose vacuum was cut off by the server's end is left out after the next start and tried again a day later, so one that takes too long on a slow device ends the server at most once a day. The other tables are vacuumed as usual.",
    whyNoSurface:
      "No surface shows which tables were vacuumed; the test opens a copy of the files taken in the middle of a vacuum, as a killed server leaves them.",
    imports: ["node:fs", "@effect/platform-node", "../src/implementation/storage.ts"],
  },
  "local-database-vacuum-gives-up-after-two": {
    file: "apps/local/server/test/database-upkeep.test.ts",
    rule: "When the server ended twice during a table's vacuum, no server of that version vacuums the table again. Each start logs one warning that names the table and says what to change. The next version tries it again.",
    whyNoSurface:
      "No surface shows which tables were vacuumed; the test opens copies of the files taken in the middle of two vacuums, as killed servers leave them.",
    imports: ["node:fs", "@effect/platform-node", "../src/implementation/storage.ts"],
  },
  "installed-executor-apps-keep-every-operation": {
    file: "apps/hosted/cloud/test/installed-executor-app.test.ts",
    rule: "The built-in Executor app imports every operation of Cloud's and Self-host's API documents and leaves none out, and only the health check needs no sign-in, with the current apps package and with apps 0.0.1-beta.69, which installed copies still run and which drops an operation naming a sign-in other than the browserSession and oauth their settings know.",
    whyNoSurface:
      "An installed copy keeps the apps version and settings it was created with, while the document it reads is the live one. Every host a test starts installs a new copy, so no surface shows an old one.",
    imports: ["../testing/installed-executor-app.ts"],
  },
  "app-page-link-names-the-owning-organization": {
    file: "apps/hosted/server/test/app-page-link.test.ts",
    rule: "The dashboard link for an app opens the app under the organization that owns it, whichever other organizations there are.",
    whyNoSurface:
      "An app sees the link only when one of its accounts or settings needs a person. The test reads the link for apps of two organizations from the real storage.",
    imports: [
      "../src/apps-host-accounts.ts",
      "../src/implementation/organization-removal-schema.ts",
      "@executor-js/sdk/core",
      "fumadb-effect/pglite",
    ],
  },
  "app-page-link-needs-an-owning-organization": {
    file: "apps/hosted/server/test/app-page-link.test.ts",
    rule: "The dashboard link for an app fails with a storage error when the app or its organization is gone, or when its owner is not an organization, even if the owner's text ends in an organization's id. It never opens another organization's page.",
    whyNoSurface:
      "Every app a hosted surface creates has an existing organization as its owner, so no surface can reach an app without one.",
    imports: [
      "../src/apps-host-accounts.ts",
      "../src/implementation/organization-removal-schema.ts",
      "@executor-js/sdk/core",
      "fumadb-effect/pglite",
    ],
  },
  "app-page-link-reads-one-organization": {
    file: "apps/hosted/server/test/app-page-link.test.ts",
    rule: "Finding an app's dashboard link reads one organization by its id under a generic plan, however many organizations there are.",
    whyNoSurface:
      "The link is the same whichever plan finds it. A read of every organization shows only as load on the database they all share.",
    imports: [
      "../src/apps-host-accounts.ts",
      "../src/implementation/organization-removal-schema.ts",
      "@executor-js/sdk/core",
      "fumadb-effect/pglite",
    ],
  },
  "search-index-renews-in-one-statement": {
    file: "packages/sdk/test/search-index-writes.test.ts",
    rule: "Writing a tool list to the search index sends one statement when the index already holds the same tools for it, also when that write retires an older list of the same accounts or brings back a retired one. A list with other tools, and removing lists retired past the retention, take a transaction.",
    whyNoSurface:
      "The answer is the same either way. A transaction of several statements shows only as a database connection that stays taken while its client is busy, so the test counts the statements.",
    imports: ["../testing/search-index-writes.ts"],
  },
  "search-index-keeps-the-newest-list": {
    file: "packages/sdk/test/search-index-writes.test.ts",
    rule: "After any order of writes each tool list in the search index holds the tools of its newest write, older lists of the same app and accounts are marked retired, and a write removes the lists retired longer than the retention together with their tools.",
    whyNoSurface:
      "Hosts write the index in the background and search keeps answering from the lists they name. A list that is wrongly kept or removed shows only as storage, or as a slower search that lists the app again.",
    imports: ["../testing/search-index-writes.ts"],
  },
  "tool-search-splits-names-into-words": {
    file: "packages/sdk/test/search-words.test.ts",
    rule: "Tool search reads a name joined from words, abbreviations and digits as those words, in order, whether it is written in camel case, snake case or prose. A long run of capitals stays one word.",
    whyNoSurface:
      "Search shows which tools match, not the words each name was read as, so a word joined to its neighbour looks like a tool that does not match.",
    imports: ["../src/implementation/tool-search.ts"],
  },
  "tool-search-reads-only-its-own-listings": {
    file: "packages/sdk/test/ranked-search.test.ts",
    rule: "A tool search reads the tools of the listings it was given and no others. It reads no entry of the word index, which holds the words of every owner's tools, however many of them hold the searched word.",
    whyNoSurface:
      "The answer is the same either way. Reading other owners' tools or entries shows only as a slower search and load on the database every organization shares, so the test counts the rows and entries Postgres read.",
    imports: ["../testing/ranked-search.ts", "../src/contracts/shared.ts"],
  },
  "tool-search-tells-which-operations-take-an-account": {
    file: "packages/sdk/test/ranked-search.test.ts",
    rule: "Asked whether one operation takes an account, a tool search answers from the newest listing of the operation's own app that has the operation, whichever accounts it was read with. It reads at most each tool row of those listings once and no other app's, and answers no for an operation outside the caller's scopes, one no listing has, and an app without listings.",
    whyNoSurface:
      "The rows Postgres reads for the answer, in an app of thousands of operations, do not show in any response.",
    imports: ["../testing/ranked-search.ts", "../src/contracts/shared.ts"],
  },
  "tool-search-work-grows-with-its-tools": {
    file: "packages/sdk/test/ranked-search.test.ts",
    rule: "In a search over whole apps, no step handles more rows than the searched tools have words, for each searched word, when Postgres gathered its statistics before the tools were stored, or has none and the tools are spread over many apps. Searches below one address, and the first searches of a new Local database with a single app, are not covered: a step there can still compare every match with every tool.",
    whyNoSurface:
      "The answer is the same either way. Comparing every tool with every match shows only as a slow search over many tools, so the test counts the rows each step of the plan handled.",
    imports: ["../testing/ranked-search.ts", "../src/contracts/shared.ts"],
  },
  "tool-search-follows-a-changed-kind": {
    file: "packages/sdk/test/ranked-search.test.ts",
    rule: "When a tool list is read again and only a tool's kind changed, or whether that kind is confirmed, the search index takes the new list, so search never keeps calling a tool a confirmed read after its app stopped saying so.",
    whyNoSurface:
      "No surface changes only a tool's kind while its app's version and accounts stay the same. The test writes both lists to the index and searches it.",
    imports: ["../testing/ranked-search.ts"],
  },
  "tool-search-ranks-like-the-plain-formula": {
    file: "packages/sdk/test/ranked-search.test.ts",
    rule: "A tool search returns what scoring every permitted tool of its targets with BM25 returns: tools that hold a searched word themselves or by their target's labels, best score first, ties in target and then name order, the same tool of one app once with every target that has it, and the count left after the page.",
    whyNoSurface:
      "Search shows an order but not the scores or targets behind it, and its few-tool examples cannot show that the statement and the formula agree for every mix of ties, labels, scopes, repeated targets and pages.",
    imports: ["../testing/ranked-search.ts", "../src/contracts/shared.ts"],
  },
  "tool-search-reads-are-bounded": {
    file: "packages/sdk/test/large-search.test.ts",
    rule: "One page of a tool search reads at most 4 MiB of tools, routers and shared definitions, or one tool when it alone is larger, and carries a router or definition once however many tools use it. What does not fit is counted as remaining, so the next page starts there.",
    whyNoSurface:
      "Only Cloud's Postgres client refuses a larger answer, and no surface shows how much a search read. The test counts the bytes its database answered.",
    imports: ["../testing/large-search.ts", "../src/contracts/shared.ts"],
  },
  "tool-search-checks-skip-working-routers": {
    file: "packages/sdk/test/large-search.test.ts",
    rule: "Checking whether a kept tool list is current reads the routers that failed to list their tools and no others, however large those are.",
    whyNoSurface:
      "Only Cloud's Postgres client refuses a larger answer, and no surface shows how much the check read. The test counts the bytes its database answered.",
    imports: ["../testing/large-search.ts", "../src/contracts/shared.ts"],
  },
  "direct-call-hint-within-tool-catalog": {
    file: "packages/authorization/test/direct-call-hint.test.ts",
    rule: "A grant lets a direct slug.tool call skip the tool catalog only for an app that catalog lists for it; an app the grant selects for events alone, or for no tools, is never hinted.",
    whyNoSurface:
      "A hinted call to an app the catalog leaves out is refused either way; only the refusal's kind differs (a forbidden tool instead of an unknown one), and which apps a grant may hint is a pure function of the grant.",
    imports: ["@executor-js/authorization"],
  },
  "account-limited-calls-trust-the-version-they-read": {
    file: "apps/hosted/self-host/test/known-old-format.test.ts",
    rule: "An app with a version is never a new-format app. A hosted MCP call that has read the app's version, under a grant that names an account, does not ask the database for the app's format as well.",
    whyNoSurface:
      "The answer is the same either way. The test reads the statements each call sent.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "calls-find-an-app-that-changed-format": {
    file: "apps/hosted/self-host/test/known-old-format.test.ts",
    rule: "What one call of a program learned about an app's format does not decide the next. An app that became a new-format one in between is called as one, with the accounts the grant names.",
    whyNoSurface:
      "No surface can change an app's format in place yet. The test changes the stored rows while a program runs on the self-host MCP server.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "calls-recheck-the-format-when-a-version-is-gone": {
    file: "apps/hosted/self-host/test/known-old-format.test.ts",
    rule: "When an app turns out to have no version after a call read one, the database is asked whether it is a new-format app now. The version read earlier does not answer that.",
    whyNoSurface:
      "No surface can change an app's format in place yet. The test changes the stored rows right after the call's own reads.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "new-format-calls-carry-the-grants-accounts": {
    file: "apps/hosted/self-host/test/known-old-format.test.ts",
    rule: "A call to a new-format app under a grant that names accounts is allowed as those accounts and hands exactly those to the app. A call that could not read the app's version asks the database, and never takes the app for one in today's format.",
    whyNoSurface:
      "No surface shows which accounts a call handed to the app host, or can fail only the call's first reads. The test runs the self-host MCP server over a stand-in app host that records them.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "remembered-app-slug-is-checked": {
    file: "apps/hosted/self-host/test/remembered-apps.test.ts",
    rule: "A hosted MCP client remembers the caller's apps by slug, so a call can skip the tool catalog. Before a remembered app's tool runs, the call's own snapshot confirms that the app still has the slug. When it does not, the call reaches the app that has the slug now, or none.",
    whyNoSurface:
      "Whether a call used the memory is not visible in its answer. The test runs the self-host MCP server and reads which path each call took from its trace.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "remembered-app-access-is-checked": {
    file: "apps/hosted/self-host/test/remembered-apps.test.ts",
    rule: "A call to a remembered app that was hidden from the caller or removed, or that the grant no longer covers, runs nothing and gets the answer the tool catalog gives.",
    whyNoSurface:
      "Whether a call used the memory is not visible in its answer. The test runs the self-host MCP server and reads which path each call took from its trace.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "only-versioned-apps-are-remembered": {
    file: "apps/hosted/self-host/test/remembered-apps.test.ts",
    rule: "Hosted MCP remembers only apps whose stored row has a version. The gateway shows a new-format app with its deployment as its version, and a remembered one would fail the check before every call and be listed again each time.",
    whyNoSurface:
      "A remembered new-format app would answer the same, only slower. The test counts the statements its calls send.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "remembered-app-calls-skip-the-catalog": {
    file: "apps/hosted/self-host/test/remembered-apps.test.ts",
    rule: "A hosted MCP call to a remembered app lists no apps and sends only statements the call itself needs, on a host that serves new-format apps too.",
    whyNoSurface:
      "The answer is the same either way. The test reads the statements each call sent.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "remembered-apps-keep-grant-refusals": {
    file: "apps/hosted/self-host/test/remembered-apps.test.ts",
    rule: "A grant for an app's events alone, for its read-only tools or for named accounts never uses the memory, so its refusals keep the tool catalog's words.",
    whyNoSurface:
      "Whether a call used the memory is not visible in its answer. The test runs the self-host MCP server and reads which path each call took from its trace.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "remembered-apps-keep-tool-suggestions": {
    file: "apps/hosted/self-host/test/remembered-apps.test.ts",
    rule: "A call to a tool a remembered app does not have gets the closest tool names, or the advice a program gets, that the tool catalog gives.",
    whyNoSurface:
      "Whether a call used the memory is not visible in its answer. The test runs the self-host MCP server and reads which path each call took from its trace.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "failed-reads-keep-remembered-apps": {
    file: "apps/hosted/self-host/test/remembered-apps.test.ts",
    rule: "A hosted MCP call whose reads fail runs nothing. It says nothing about the app, so the app stays remembered.",
    whyNoSurface:
      "Whether a call used the memory is not visible in its answer. The test runs the self-host MCP server and reads which path each call took from its trace.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "remembered-apps-report-an-outage-as-the-catalog": {
    file: "apps/hosted/self-host/test/remembered-apps.test.ts",
    rule: "When the caller's apps cannot be read and no tool ran, a hosted MCP client that remembers apps gets the answer the tool catalog gives: the storage error, that the request can be sent again, its reference, and no tool calls.",
    whyNoSurface:
      "The answer shows it only when the database fails partway through one request. The test runs the self-host MCP server and refuses chosen statements.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "finished-calls-outlive-a-failed-listing": {
    file: "apps/hosted/self-host/test/remembered-apps.test.ts",
    rule: "In one MCP `call` request, a remembered app's call that needs the app list and cannot read it fails alone. A call that already finished keeps its result, and the request is not reported as failed, so nobody is told to send it again and repeat a write.",
    whyNoSurface:
      "The answer shows it only when the database fails partway through one request. The test runs the self-host MCP server and refuses chosen statements.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "running-calls-outlive-a-failed-listing": {
    file: "apps/hosted/self-host/test/remembered-apps.test.ts",
    rule: "In one MCP `call` request, a remembered app's call that needs the app list and cannot read it does not interrupt the calls still running. Each runs once and returns its result.",
    whyNoSurface:
      "The answer shows it only when the database fails partway through one request. The test runs the self-host MCP server and refuses chosen statements.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "programs-that-ran-a-tool-are-not-retried": {
    file: "apps/hosted/self-host/test/remembered-apps.test.ts",
    rule: "When a static `execute` that uses remembered apps already ran a tool and then cannot read the app list, its answer gives the storage error and what ran, and does not advise a retry.",
    whyNoSurface:
      "The answer shows it only when the database fails partway through one request. The test runs the self-host MCP server and refuses chosen statements.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "remembered-apps-check-group-membership": {
    file: "apps/hosted/self-host/test/remembered-apps.test.ts",
    rule: "Before a remembered app shared with groups runs a tool, the call's own snapshot confirms that the caller is still in one of them.",
    whyNoSurface:
      "Whether a call used the memory is not visible in its answer. The test runs the self-host MCP server and reads which path each call took from its trace.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "remembered-apps-check-organization-membership": {
    file: "apps/hosted/self-host/test/remembered-apps.test.ts",
    rule: "Before a remembered app runs a tool, the call's own snapshot confirms that the caller is still a member of the organization.",
    whyNoSurface:
      "Whether a call used the memory is not visible in its answer. The test runs the self-host MCP server and reads which path each call took from its trace.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "remembered-sign-ins-and-apps-are-both-checked": {
    file: "apps/hosted/self-host/test/remembered-apps.test.ts",
    rule: "Cloud remembers a client's sign-in as well as its apps. A call that uses both still signs in again and still checks the app and its slug before the tool runs.",
    whyNoSurface:
      "Whether a call used either memory is not visible in its answer. The test joins the hosted MCP server's own parts as Cloud's session object does and reads which path each call took from its trace.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "relisted-slugs-stay-remembered": {
    file: "apps/hosted/self-host/test/remembered-apps.test.ts",
    rule: "When a slug changed hands, a call forgets only the app it tried, never the app another call in the same request has found since.",
    whyNoSurface:
      "Forgetting it would only list the apps once more. The test reads which path the next call took from its trace.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "remembered-apps-answer-as-the-catalog": {
    file: "apps/hosted/self-host/test/remembered-apps.test.ts",
    rule: "Whatever happens to its apps and its grant between calls, a hosted MCP client that remembers apps runs the same tools and gets the same answers, for `call` and for a static `execute`, as a client with the same grant that remembers nothing.",
    whyNoSurface:
      "Whether a call used the memory is not visible in its answer. The test runs the self-host MCP server and reads which path each call took from its trace.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "waiting-calls-of-a-chat-share-one-read": {
    file: "apps/hosted/self-host/test/shared-call-reads.test.ts",
    rule: "Tool calls of one Cloud MCP session that wait for a database connection for the same reads send them once: the app and its version, the accounts, the caller's access and links, the account grants and the caller's OAuth token. Each call still checks its sign-in, authorizes its tool, resolves its credentials, runs the app and writes its own call record. A call that does not wait sends the statements it sent before calls could share.",
    whyNoSurface:
      "The answers are the same with and without sharing. The test counts the statements and batches the database gets and reads the call records.",
    imports: ["../testing/shared-call-reads.ts"],
  },
  "calls-share-reads-only-with-the-same-caller": {
    file: "apps/hosted/self-host/test/shared-call-reads.test.ts",
    rule: "Tool calls share a read only when everything that decides it is the same: MCP session, user, client, organization, role, grant, its policy with the order of its pins, its target, the address, the app, and the accounts and grants to read in their order.",
    whyNoSurface:
      "Whether two calls shared a read is not visible in their answers. The test holds every caller in one line and counts the batches.",
    imports: ["../testing/shared-call-reads.ts"],
  },
  "shared-reads-begin-after-their-calls-arrived": {
    file: "apps/hosted/self-host/test/shared-call-reads.test.ts",
    rule: "A shared read begins after every call that uses it arrived. When a person leaves, an app is hidden, a connection ends or loses the app, an account is unlinked or a pin moves while a read runs, the calls that arrived during it read again and run no app code.",
    whyNoSurface:
      "It takes a change between two reads of one session, which no surface can time. The test makes it when the first shared read has ended and before anyone uses it.",
    imports: ["../testing/shared-call-reads.ts"],
  },
  "shared-reads-fail-or-end-for-one-call-alone": {
    file: "apps/hosted/self-host/test/shared-call-reads.test.ts",
    rule: "When a waiting call is cancelled, the others go on. When the call that reads for the others is cancelled, one of them reads. When the read fails or its connection is lost, the calls that waited for it get in line once more and succeed. Each is marked on its own span.",
    whyNoSurface:
      "It takes a cancelled request or a database failure during one read. The test causes them inside the session.",
    imports: ["../testing/shared-call-reads.ts"],
  },
  "personal-access-tokens-are-read-for-each-call": {
    file: "apps/hosted/self-host/test/shared-call-reads.test.ts",
    rule: "Calls with a personal access token share nothing and never wait in line. Each sends the statements it sent before calls could share, its own read of the token among them, which also records when the token was last used. Once the token is deleted, the next calls run nothing.",
    whyNoSurface:
      "The answers are the same with and without sharing. The test compares the statements the database gets, and deletes the token while a program runs.",
    imports: ["../testing/shared-call-reads.ts"],
  },
  "shared-reads-wait-only-for-a-connection": {
    file: "apps/hosted/self-host/test/shared-call-reads.test.ts",
    rule: "A session's tool calls start their own read at once while fewer reads run than the session has connections. Beyond that they wait in one line: calls for the same read together, each group in its turn. A call whose shared read fails or takes over a second gets in line once more, and is marked on its own span. Only when that read also fails, or takes over five seconds, it reads alone. Until then no more reads run than there are connections. No read answers a call that arrived after it began.",
    whyNoSurface:
      "Pure scheduling. The test drives the line on a test clock with arrivals, departures, failures and reads that never end.",
    imports: ["../testing/shared-call-reads.ts"],
  },
  "sharing-reads-changes-no-answer": {
    file: "apps/hosted/self-host/test/shared-call-reads.test.ts",
    rule: "Whatever changes between the calls of a program, its answer, the calls that ran and the accounts they used are the same with and without shared reads.",
    whyNoSurface:
      "It compares two ways of reading. The test runs the same program and changes on a session that shares reads and on one that does not.",
    imports: ["../testing/shared-call-reads.ts"],
  },
  "programs-keep-the-accounts-of-their-first-call": {
    file: "apps/hosted/self-host/test/program-accounts.test.ts",
    rule: "On a connection that allows an app certain accounts, at least one of them the caller's, a program's call to an app with a stored version runs with the accounts of the program's first call to that app, requirement by requirement and those linked for everyone included, or it runs nothing. That holds when pins, links, a shared account or the app's requirements change while a tool runs or while the program waits for an approval or an answer. The next request uses the accounts chosen then. A new-format app picks its linked account itself at each call, so under unchanged pins the program's next call is not refused when an account is linked, unlinked or replaced. A connection limited to the accounts linked for everyone uses the ones linked at each call.",
    whyNoSurface:
      "The answer shows it only when the accounts change while one program runs. The test runs the self-host MCP server, changes them from inside a tool and while a question waits, and reads which accounts each call got.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "programs-go-on-with-the-same-accounts": {
    file: "apps/hosted/self-host/test/program-accounts.test.ts",
    rule: "On a pinned connection, a program that uses an app with a stored version goes on when a change leaves the app's accounts the same: another pin or link changes, the account signs in again, its token is renewed, or the app is deployed or renamed.",
    whyNoSurface:
      "It takes a change while one program runs. The test runs the self-host MCP server, makes the change from inside a tool and while a question waits, and answers the token renewals itself.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "calls-side-by-side-use-one-set-of-accounts": {
    file: "apps/hosted/self-host/test/program-accounts.test.ts",
    rule: "The accounts of a program's first call to an app are kept before that call starts. On a pinned connection, calls to an app with a stored version that a program starts side by side never run with two sets of accounts, whichever of their reads the change falls between.",
    whyNoSurface:
      "It takes a change between two reads of one request, which no surface can time. The test makes the change after each read in turn.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "call-requests-use-one-set-of-accounts": {
    file: "apps/hosted/self-host/test/program-accounts.test.ts",
    rule: "On a pinned connection, the calls of one MCP `call` request never run an app with a stored version with two sets of accounts, as in a program.",
    whyNoSurface:
      "It takes a change between two reads of one request, which no surface can time. The test makes the change after each read in turn.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "refused-calls-leave-the-programs-accounts": {
    file: "apps/hosted/self-host/test/program-accounts.test.ts",
    rule: "A call refused for other accounts does not change which accounts its program keeps: the same call is refused again, and runs once the first accounts are back.",
    whyNoSurface:
      "The answer shows it only when the accounts change while one program runs. The test runs the self-host MCP server and changes them while the program waits.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "one-pinned-call-binds-the-program": {
    file: "apps/hosted/self-host/test/program-accounts.test.ts",
    rule: "Once a program called an app with a stored version under a pin, or was refused for it, the program keeps the app's first accounts to its end, also after the connection loses its pins.",
    whyNoSurface:
      "It takes two changes to the connection while one program runs. The test runs the self-host MCP server and makes them while the program waits.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "unpinned-programs-use-the-linked-accounts": {
    file: "apps/hosted/self-host/test/program-accounts.test.ts",
    rule: "A program on a connection without pins uses the accounts linked at each call.",
    whyNoSurface:
      "The answer shows it only when the accounts change while one program runs. The test runs the self-host MCP server, changes them from inside a tool and while a question waits, and reads which accounts each call got.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "each-program-has-its-own-accounts": {
    file: "apps/hosted/self-host/test/program-accounts.test.ts",
    rule: "The accounts a program keeps are its own. Another program of the same session uses the accounts linked when it runs, also while the first one waits.",
    whyNoSurface:
      "The answers show it only when the accounts change while one program waits. The test runs the self-host MCP server and starts a second program in between.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "account-refusals-do-not-ask-for-a-rerun": {
    file: "apps/hosted/self-host/test/program-accounts.test.ts",
    rule: "The answer of a program refused for other accounts marks the calls that ran. It tells the agent to ask the user before writing with the accounts linked now, and to do what is left in a new request. It never asks for the whole program again, because earlier calls may have written.",
    whyNoSurface:
      "It takes a change while one program runs. The test runs the self-host MCP server, makes the change while the program waits and reads the answer.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "programs-keep-a-new-format-apps-pins": {
    file: "apps/hosted/self-host/test/program-accounts.test.ts",
    rule: "On a pinned connection, a program's call to a new-format app runs only while the connection allows the accounts it allowed at the program's first call to that app, in the same order. An app that changes format is called with the caller's accounts it used before, or not at all.",
    whyNoSurface:
      "The answer shows it only when the pins change while one program runs. The test runs the self-host MCP server and reads which accounts the app's host was offered.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "programs-are-refused-only-for-other-accounts": {
    file: "apps/hosted/self-host/test/program-accounts.test.ts",
    rule: "Whatever happens to a connection's pins, an app's links, its shared account and its requirements during a program, each call to an app with a stored version runs with the accounts chosen at that moment or is refused. For such an app, `AppAccountsChanged` answers only a program that called the app under a pin and would now use accounts other than its first.",
    whyNoSurface:
      "The answer shows it only when the accounts change while one program runs. The test runs the self-host MCP server and compares each call with the accounts the state at that moment names.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "calls-are-recorded-with-a-late-kind": {
    file: "apps/hosted/self-host/test/recorded-kinds.test.ts",
    rule: "A call that names no kind is answered without waiting for its app's tools to be listed, and is recorded with the kind the list gives its tool, however late the list arrives within the record's own limit.",
    whyNoSurface:
      "The answer never shows the kind, and Activity shows it only when the list happens to be slower than the call. The test runs the MCP server, holds the list until the call has been answered and reads the record.",
    imports: ["../testing/recorded-kinds.ts"],
  },
  "written-records-get-their-kind-later": {
    file: "apps/hosted/self-host/test/recorded-kinds.test.ts",
    rule: "A failed call, and a call whose app takes longer to list than a record waits, is recorded once without its kind, and that record gets the kind when the list arrives.",
    whyNoSurface:
      "Activity shows it only when the list is slower than the call and its record. The test runs the MCP server, holds the list until the record is written and reads the record before and after.",
    imports: ["../testing/recorded-kinds.ts"],
  },
  "new-format-calls-are-recorded-with-their-kind": {
    file: "apps/hosted/self-host/test/recorded-kinds.test.ts",
    rule: "Each call to a new-format app's listed tool is recorded once, with whether that tool only reads.",
    whyNoSurface:
      "The answer never shows the kind. The test runs the MCP server with a new-format app and reads the records.",
    imports: ["../testing/recorded-kinds.ts"],
  },
  "unknown-call-kinds-are-not-guessed": {
    file: "apps/hosted/self-host/test/recorded-kinds.test.ts",
    rule: "A call to a tool its app does not have, or to an app whose tools cannot be listed, is recorded once and without a kind.",
    whyNoSurface:
      "The answer never shows the kind. The test runs the MCP server, lets the list fail and reads the record.",
    imports: ["../testing/recorded-kinds.ts"],
  },
  "approved-new-format-calls-run-under-pins": {
    file: "apps/hosted/self-host/test/answered-calls.test.ts",
    rule: "On a pinned connection whose pins and linked accounts stay the same, an approved call to a new-format app runs, with the account it was asked for. That holds however it was approved, in the client or on the approval page, and also when the connection does not allow a call without an account.",
    whyNoSurface:
      "The answer shows it only when the connection or its links change while one call waits. The test runs the self-host MCP server, changes them in between and reads which account the app's host was handed.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "answered-new-format-questions-go-on-under-pins": {
    file: "apps/hosted/self-host/test/answered-calls.test.ts",
    rule: "On a pinned connection whose pins and linked accounts stay the same, a new-format app's call goes on once its question is answered, with the account it used before. That holds in the client, on the approval page and for a single call answered after a restart.",
    whyNoSurface:
      "The answer shows it only when the connection or its links change while one call waits. The test runs the self-host MCP server, changes them in between and reads which account the app's host was handed.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "approved-calls-questions-go-on": {
    file: "apps/hosted/self-host/test/answered-calls.test.ts",
    rule: "On a connection with automatic approvals, a question from a new-format app's tool that makes changes is saved and answered like one from a tool that only reads. A single call goes on when it is answered after a restart, with the account it used before, and runs nothing when the connection allows another account by then.",
    whyNoSurface:
      "The answer shows it only when the server restarts or the connection changes while one call waits. The test runs the self-host MCP server, does both in between and reads which account the app's host was handed.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "answered-calls-follow-the-current-approval-rule": {
    file: "apps/hosted/self-host/test/resumed-approvals.test.ts",
    rule: "A single call to a new-format app whose question is answered, also after a restart, follows the approval rule its tool has when the call is sent. If that rule asks a person, nothing runs until they approve, the answer is kept for the approved call, and the call runs at most once. A connection with automatic approvals is asked only when the app itself asks for approval.",
    whyNoSurface:
      "The answer shows it only when the app lists its tool differently while one call waits. The test runs the self-host MCP server, changes the list in between, with and without a restart, and reads what the app's host was sent.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "approvals-cover-one-answered-call": {
    file: "apps/hosted/self-host/test/resumed-approvals.test.ts",
    rule: "An approval covers one call: its input, the tool's definition and the linked accounts at that moment. When a person approved a call before its tool asked a question, the answered call goes on without another approval, also after a restart. If the definition or the accounts have changed, nothing runs until a person approves it again, and the prompt says why.",
    whyNoSurface:
      "The answer shows it only when the app lists its tool differently while one call waits. The test runs the self-host MCP server, changes the list in between, with and without a restart, and reads what the app's host was sent.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "an-answer-sends-a-call-on-once": {
    file: "apps/hosted/self-host/test/resumed-approvals.test.ts",
    rule: "The answer to a new-format app's question sends its call on only once the saved question is removed. When storage cannot remove it, nothing more runs, and the same answer sent again, also after a restart, runs the call at most once.",
    whyNoSurface:
      "It needs storage that fails while one answer arrives. The test runs the self-host MCP server, makes that one delete fail in the database, restarts, answers again and reads what the app's host was sent.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "stopped-calls-say-what-ran-before-the-question": {
    file: "apps/hosted/self-host/test/resumed-approvals.test.ts",
    rule: "When a new-format app's call has asked a question and does not finish, its answer says that the part before the question may have changed data, unless all of it only reads. This holds for every way the call stops: a declined approval, lost access, a removed app or tool and failing storage, with and without a restart.",
    whyNoSurface:
      "It needs storage that fails, or access that ends, while one call waits. The test runs the self-host MCP server, changes one thing in between and reads the answer and what the app's host was sent.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "answered-calls-keep-their-pins": {
    file: "apps/hosted/self-host/test/answered-calls.test.ts",
    rule: "A new-format app's call that waited for an approval or an answer runs nothing when the connection allows other accounts for the app by then, the same ones in another order, none any more, or its first ones.",
    whyNoSurface:
      "The answer shows it only when the connection or its links change while one call waits. The test runs the self-host MCP server, changes them in between and reads which account the app's host was handed.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "restarts-keep-the-order-of-pins": {
    file: "apps/hosted/self-host/test/answered-calls.test.ts",
    rule: "A single call whose question is answered after the server restarted is sent again only if the connection still lists the same accounts for the app in the same order.",
    whyNoSurface:
      "The answer shows it only when the connection or its links change while one call waits. The test runs the self-host MCP server, changes them in between and reads which account the app's host was handed.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "answered-calls-keep-their-linked-accounts": {
    file: "apps/hosted/self-host/test/answered-calls.test.ts",
    rule: "On a pinned connection, a new-format app's call that waited runs nothing when a pinned account of the caller, or one linked for everyone, was linked, unlinked or replaced for the app in between. A pinned account that was unlinked is never replaced by the next one.",
    whyNoSurface:
      "The answer shows it only when the connection or its links change while one call waits. The test runs the self-host MCP server, changes them in between and reads which account the app's host was handed.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "approval-pages-offer-only-what-can-run": {
    file: "apps/hosted/self-host/test/answered-calls.test.ts",
    rule: "The approval page of a new-format app's request answers that the request is unavailable while the connection's pins, their order or the accounts linked under them differ from those it was asked with. It names no reason and does not use the request up: once they are back, the page offers it again and the approved call runs.",
    whyNoSurface:
      "It takes a change to the connection or its links while one request waits. The test runs the self-host MCP server, makes the change and reads what the page is answered.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "answered-calls-check-access-again": {
    file: "apps/hosted/self-host/test/answered-calls.test.ts",
    rule: "An answered call to a new-format app runs nothing for a person who can no longer use the app or left the organization, with or without pins, also after a restart.",
    whyNoSurface:
      "The answer shows it only when the connection or its links change while one call waits. The test runs the self-host MCP server, changes them in between and reads which account the app's host was handed.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "answered-calls-without-pins-use-the-linked-accounts": {
    file: "apps/hosted/self-host/test/answered-calls.test.ts",
    rule: "On a connection without pins, an answered call to a new-format app uses the accounts linked at that moment. On a pinned connection, an answered call to an app with a stored version runs with the account saved with it.",
    whyNoSurface:
      "The answer shows it only when the connection or its links change while one call waits. The test runs the self-host MCP server, changes them in between and reads which account the app's host was handed.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "answered-calls-run-only-as-asked": {
    file: "apps/hosted/self-host/test/answered-calls.test.ts",
    rule: "Whatever happens to a connection's pins and an app's links while a new-format app's call waits, a pinned call runs with the account it was asked for or runs nothing.",
    whyNoSurface:
      "The answer shows it only when the connection or its links change while one call waits. The test runs the self-host MCP server, changes them in between and reads which account the app's host was handed.",
    imports: ["../testing/remembered-apps.ts"],
  },
  "failing-lists-are-retried-with-growing-waits": {
    file: "packages/sdk/test/failing-lists.test.ts",
    rule: "While an app's tool list fails within a second each time, MCP search reports the failure it remembers without waiting and loads the list again in the background, at most once at a time, 1, 2, 4, 8 and 16 seconds after the last failure. A search 30 seconds after the last failure loads it and waits.",
    whyNoSurface:
      "Seconds between a failure and its retry pass only on a controlled clock, and a surface shows neither how often a service was asked nor which search asked it.",
    imports: ["../testing/failing-lists.ts"],
  },
  "search-finds-a-repaired-app-again": {
    file: "packages/sdk/test/failing-lists.test.ts",
    rule: "Once an app's tool list loads again, the first search more than 30 seconds after its last failure finds the app, or an earlier one that follows a background retry.",
    whyNoSurface:
      "Seconds between a failure and its retry pass only on a controlled clock, and a surface shows neither how often a service was asked nor which search asked it.",
    imports: ["../testing/failing-lists.ts"],
  },
  "a-loaded-list-ends-earlier-failures": {
    file: "packages/sdk/test/failing-lists.test.ts",
    rule: "A tool list that loads, for a search or an MCP tool list, removes the failure within a second remembered before it. When loading fails again, the first retry comes 1 second later, as after a first failure.",
    whyNoSurface:
      "Seconds between a failure and its retry pass only on a controlled clock, and a surface shows neither how often a service was asked nor which search asked it.",
    imports: ["../testing/failing-lists.ts"],
  },
  "lost-retries-hide-no-app": {
    file: "packages/sdk/test/failing-lists.test.ts",
    rule: "A background retry of a failed tool list that the host refuses or stops leaves nothing behind that keeps later searches from trying again. If the host refuses all of them, a search 30 seconds after the last failure loads the list itself.",
    whyNoSurface:
      "No host refuses or stops background work on request; a deploy or a closing request does. The test's host does either at a chosen moment.",
    imports: ["../testing/failing-lists.ts"],
  },
  "failed-loads-replace-no-good-list": {
    file: "packages/sdk/test/failing-lists.test.ts",
    rule: "A tool list that loaded before is still searched, without waiting, while loading it again fails, for as long as its age allows.",
    whyNoSurface:
      "Seconds between a failure and its retry pass only on a controlled clock, and a surface shows neither how often a service was asked nor which search asked it.",
    imports: ["../testing/failing-lists.ts"],
  },
  "passing-failures-are-loaded-again": {
    file: "packages/sdk/test/failing-lists.test.ts",
    rule: "A rate limit or a failure of the app's data that comes within a second is never reported to a search from memory. Nor is a storage or account error or an API that is changing, however long it took. Each search loads the list again and waits. A failure remembered before it stays as it was for its 30 seconds.",
    whyNoSurface:
      "A surface cannot make Executor's own storage or a deploy fail on request. The test's app fails in each way.",
    imports: ["../testing/failing-lists.ts"],
  },
  "denied-access-is-asked-about-again": {
    file: "packages/sdk/test/failing-lists.test.ts",
    rule: "When an app's service, its MCP server or the app itself reports within a second that access is denied (HTTP 403), no search answers from memory. The next one asks the service again, so access granted there, with the same account and credentials, shows at once.",
    whyNoSurface:
      "No service in a test host grants access while a chat runs. The test's service denies access and then lists its tools.",
    imports: ["../testing/failing-lists.ts"],
  },
  "slow-failures-hold-up-one-search": {
    file: "packages/sdk/test/failing-lists.test.ts",
    rule: "A tool list that fails after a second or more, its turn behind other lists included, is reported from memory by the searches of the next 30 seconds, whatever the failure, and each of them asks the service again in the background. So only the first search waits that long, and a repaired app shows on the search after the next.",
    whyNoSurface:
      "The answers are the same either way; only how long a search waits differs. The test measures the waiting on a controlled clock.",
    imports: ["../testing/failing-lists.ts"],
  },
  "denied-renewals-are-reported-beside-the-list": {
    file: "packages/sdk/test/failing-lists.test.ts",
    rule: "When the daily renewal of a kept tool list is denied access, later searches show the kept list with a notice that says so, until a renewal succeeds or the list expires after seven days.",
    whyNoSurface:
      "A kept list is renewed only once it is a day old. The test passes the week on a controlled clock.",
    imports: ["../testing/failing-lists.ts"],
  },
  "failures-in-the-future-are-expired": {
    file: "packages/sdk/test/failing-lists.test.ts",
    rule: "A remembered failure that lies later than the clock now shows is never reported. The next search loads the list and waits, and the failure it finds is remembered as usual.",
    whyNoSurface:
      "A host's clock is set back only by its operator or a time server. The test sets it back.",
    imports: ["../testing/failing-lists.ts"],
  },
  "stopped-loads-are-remembered-as-timeouts": {
    file: "packages/sdk/test/failing-lists.test.ts",
    rule: "A tool list load that ran for 45 seconds with nobody waiting, or that the host stopped, is remembered and reported as a timeout, and the next search starts it again. A load that still runs is reported as running, never as failed.",
    whyNoSurface:
      "A load takes 45 seconds to be stopped, and a host stops one only while it closes a request. The test does both on a controlled clock.",
    imports: ["../testing/failing-lists.ts"],
  },
  "only-search-answers-from-a-remembered-failure": {
    file: "packages/sdk/test/failing-lists.test.ts",
    rule: "The dashboard's tool list, a tool's description, a call's lookup and an MCP tool list always load a failing app's tools live. What they find replaces the remembered failure for the next search.",
    whyNoSurface:
      "Seconds between a failure and its retry pass only on a controlled clock, and a surface shows neither how often a service was asked nor which search asked it.",
    imports: ["../testing/failing-lists.ts"],
  },
  "failures-belong-to-one-version-and-its-accounts": {
    file: "packages/sdk/test/failing-lists.test.ts",
    rule: "A remembered tool list failure is reported only for the app version, linked accounts and credentials it happened with. Another of any of these, or a refresh of the app's cached data, loads the list at once.",
    whyNoSurface:
      "Seconds between a failure and its retry pass only on a controlled clock, and a surface shows neither how often a service was asked nor which search asked it.",
    imports: ["../testing/failing-lists.ts"],
  },
  "remembered-failures-need-access": {
    file: "packages/sdk/test/failing-lists.test.ts",
    rule: "A search checks that its caller may still use the app's accounts before it reports a remembered failure or starts a retry, as it does before it shows a kept tool list.",
    whyNoSurface:
      "A person loses access between two searches of one chat within seconds. The test takes the access away between them and counts what the service was asked.",
    imports: ["../testing/failing-lists.ts"],
  },
  "search-reads-shared-between-sdks": {
    file: "packages/sdk/test/shared-search-reads.test.ts",
    rule: "Search reads one SDK made ahead for many apps serve any SDK built from the same options: it finds the tools that reading each app alone finds, and sends no statement of its own.",
    whyNoSurface:
      "The answers are the same either way; only the statements show which SDK's reads were used. The test builds two SDKs over one database and counts what the second sends.",
    imports: ["../testing/shared-search-reads.ts"],
  },
  "search-reads-only-for-what-they-were-made": {
    file: "packages/sdk/test/shared-search-reads.test.ts",
    rule: "A search read made ahead serves only the actor, version, accounts and owner it was made for, and only once. Any other read sends the statements, and gets the answer, that it would with nothing read ahead.",
    whyNoSurface:
      "The host asks for each app under the caller and target it read ahead, so no surface offers one read to another. The test offers a read made for one to each of the others.",
    imports: ["../testing/shared-search-reads.ts"],
  },
  "program-search-reads-its-apps-together": {
    file: "apps/hosted/server/test/execute-search.test.ts",
    rule: "A search inside a program sends the statements that the search tool sends, however many apps it covers, when each step of the program has its own SDK as on Cloud. It finds the same tools in the same order.",
    whyNoSurface:
      "Statements show only as a slower search and load on the database every organization shares. The test runs a program over twenty or more apps through the hosted MCP handler and counts them.",
    imports: ["../testing/execute-search.ts"],
  },
  "missing-account-notices-stay-within-reach": {
    file: "apps/hosted/server/test/missing-account.test.ts",
    rule: "Search, describe, call and a program say that an app needs an account only for an app the caller may use and the connection allows. For any other app they answer as they do for an app that does not exist. When the connection leaves out the account that is linked, they say one is needed without naming it. An app whose tools the connection leaves out is not said to need an account.",
    whyNoSurface:
      "A surface shows one answer, not that it equals the answer for an app that does not exist. The test compares both through the hosted MCP handler.",
    imports: ["../testing/execute-search.ts"],
  },
  "missing-account-notices-stay-few": {
    file: "apps/hosted/server/test/missing-account.test.ts",
    rule: "A search over every app names at most three apps that need an account, those whose name shares the largest part of its words with the search. It checks them with one statement, sent only when there is one to name.",
    whyNoSurface:
      "Statements show only as a slower search and load on the database every organization shares. The test counts them over a dozen apps without an account.",
    imports: ["../testing/execute-search.ts"],
  },
  "program-search-survives-a-failed-shared-read": {
    file: "apps/hosted/server/test/execute-search.test.ts",
    rule: "When the read that a program's search shares between its apps fails, each app is read alone and the search finds every app's tools, whether or not they were indexed before.",
    whyNoSurface:
      "No surface can fail one storage read and let the next ones answer. The test fails the shared access read inside the hosted MCP handler.",
    imports: ["../testing/execute-search.ts"],
  },
  "search-and-describe-carry-the-tools-kind": {
    file: "apps/hosted/server/test/execute-search.test.ts",
    rule: "Each tool the search tool, a program's search and describe return says whether it only reads and whether that is confirmed, as the app lists it. What the app does not say is left out, so a client never takes a claimed read for a confirmed one.",
    whyNoSurface:
      "A person does not see these fields; an MCP client reads them to decide whether to ask before a call. The test compares them with what the app lists, for every mix of the two.",
    imports: ["../testing/execute-search.ts"],
  },
  "a-new-sign-in-ends-a-remembered-refusal": {
    file: "apps/hosted/server/test/execute-search.test.ts",
    rule: "A service that refuses an account's sign-in is asked once, and later searches report the refusal from memory. Signing in again gives the account new credentials, so the next search asks the service with them and finds the app.",
    whyNoSurface:
      "No service in a test host refuses a sign-in on request, and only the requests it receives show that a search answered from memory. The test's service refuses until the account is signed in again.",
    imports: ["../testing/execute-search.ts"],
  },
  "a-failing-app-holds-up-only-the-first-search": {
    file: "apps/hosted/server/test/execute-search.test.ts",
    rule: "Once a search waited for an app whose tools could not be loaded, later searches of the search tool and of a program name the app unavailable in the same words without asking its service. The service is asked again beside a later search, and once it answers, the app is found. Describing or calling the app's tools always asks it.",
    whyNoSurface:
      "The answers are the same either way; only how long they take differs. The test holds the service's answer back and shows which requests finish without it.",
    imports: ["../testing/execute-search.ts"],
  },
  "program-calls-check-access-again": {
    file: "apps/hosted/server/test/execute-search.test.ts",
    rule: "A program cannot call an app that stopped being shared with the caller after its search read who may use it, even though that search still lists the app. It can call an app that is still shared.",
    whyNoSurface:
      "It takes an app unshared between two reads of one search, which no surface can time. The test unshares it as the shared access read answers.",
    imports: ["../testing/execute-search.ts"],
  },
  "ended-plan-sends-no-seats": {
    file: "apps/hosted/cloud/test/organization-seats.test.ts",
    rule: "An organization whose plan ended has no seats to send, so the daily seat check passes over it. That is noted once, on the first check after the plan ended. When the organization takes a plan again, the next check sends its seats, even if its members did not change in between.",
    whyNoSurface:
      "A plan ends at the billing service, and only the daily check shows which counts it sent there.",
    imports: ["../testing/organization-seats.ts"],
  },
  "seat-check-reports-each-organization": {
    file: "apps/hosted/cloud/test/organization-seats.test.ts",
    rule: "When billing cannot answer for some organizations, the daily seat check still sends the seats of the others, names those it could not check once, and reports a partial run. It reports a failed run only when no organization could be checked.",
    whyNoSurface: "The daily check runs on a timer and its outcome is only recorded in telemetry.",
    imports: ["../testing/organization-seats.ts"],
  },
  "published-guide-copies-renew": {
    file: "apps/hosted/server/test/published-guide-copies.test.ts",
    rule: "Where copies of Executor's published guides are renewed, the version in the index changes with the text and once per interval. An app that kept a copy with files of two texts, because servers answered with different ones while a change or its undo rolled out, loads it whole once the interval has passed, and until then reads it with one request.",
    whyNoSurface:
      "One product under test never serves two texts at once, and waiting an hour is not possible there.",
    imports: ["../testing/published-guides.ts"],
  },
  "published-guide-copies-stay-whole": {
    file: "apps/hosted/server/test/published-guide-copies.test.ts",
    rule: "Loading a guide that fails partway replaces nothing: the kept copy stays whole and is used again while its version is current, and the next read loads all files.",
    whyNoSurface:
      "A surface run cannot make one file of Executor's own guide fail between two reads of its index.",
    imports: ["../testing/published-guides.ts"],
  },
  "apps-host-serves-older-exact-pins": {
    file: "packages/apps-host/test/released-app-pins.test.ts",
    rule: "A host that runs a newer apps 2 release still deploys an app that pins an older one exactly, from 2.0.0-next.4 on, and says which release built it. It refuses a pin newer than its own release or of another major version.",
    whyNoSurface:
      "One product under test ships one apps release, so no surface can show it meeting pins of releases before and after its own.",
    imports: ["../src/worker/framework-pins.ts"],
  },
  "packed-texts-come-back-unchanged": {
    file: "apps/hosted/cloud/test/packed-text.test.ts",
    rule: "The authoring Worker carries its texts compressed. Unpacked, every text has the name and the content it had, whatever characters it holds.",
    whyNoSurface:
      "Skill reads show the texts of one release only. The property packs generated texts, characters outside ASCII included.",
    imports: ["../src/implementation/packed-text.ts"],
  },
  "format-mismatch-reads-long-sources": {
    file: "packages/apps-host/test/format-mismatch.test.ts",
    rule: "The comparison of a failed build's declared apps version with its code reads each source file once, line by line. It finds the code after hundreds of thousands of characters of blank or unfinished lines or export names. It leaves the build's own error as it is for a source over its size limit and whenever the comparison itself fails.",
    whyNoSurface:
      "A deploy shows the comparison only for ordinary sources. The test hands it long ones directly, without building them.",
    imports: ["../testing/format-mismatch.ts"],
  },
  "format-mismatch-reads-ordinary-imports": {
    file: "packages/apps-host/test/format-mismatch.test.ts",
    rule: "An app's format is read from its imports and exports however they are written: on one line or several, with type imports, renamed names, either quote, or Windows line ends. An import counts only at the top of a file, before other code; one further down, as in a string or a comment, leaves the build's own error as it is.",
    whyNoSurface:
      "Every spelling would need a failed deploy of its own. The test compares them directly.",
    imports: ["../testing/format-mismatch.ts"],
  },
  "format-mismatch-keeps-uncertain-answers": {
    file: "packages/apps-host/test/format-mismatch.test.ts",
    rule: "When a failed deploy may have run the app's code or migrations, its message stays as it is. It does not name the apps version the code is written for and does not say to deploy again.",
    whyNoSurface:
      "Its limits are minutes long, and no surface can make a load or the package registry that slow.",
    imports: ["../testing/format-mismatch.ts"],
  },
  "format-mismatch-keeps-uncertain-reasons": {
    file: "packages/apps-host/test/format-mismatch.test.ts",
    rule: "When a failed deploy may have run the app's code or migrations, the JSON that executor apps deploy prints has the failure's own reason in its details.",
    whyNoSurface:
      "Its limits are minutes long, and no surface can make a load or the package registry that slow. The test hands the command line the answer from a stand-in host.",
    imports: ["../testing/format-mismatch.ts"],
  },
  "format-mismatch-hints-beside-quoted-advice": {
    file: "packages/apps-host/test/format-mismatch.test.ts",
    rule: "A compiler error that quotes Executor's advice to check a deploy first, as when the app's source has that text, still names the apps version the code is written for.",
    whyNoSurface:
      "The build's own answer has to quote each of Executor's texts. The test compares them directly.",
    imports: ["../testing/format-mismatch.ts"],
  },
  "format-mismatch-hints-beside-quoted-limits": {
    file: "packages/apps-host/test/format-mismatch.test.ts",
    rule: "A compiler error that quotes Executor's message about its time limit for loading an app still names the apps version the code is written for.",
    whyNoSurface:
      "The build's own answer has to quote Executor's text. The test compares them directly.",
    imports: ["../testing/format-mismatch.ts"],
  },
  "format-mismatch-keeps-deletion-answers": {
    file: "packages/apps-host/test/format-mismatch.test.ts",
    rule: "When a deploy is refused because the app is being deleted, its message stays as it is. It does not say to deploy again.",
    whyNoSurface: "No surface can hold an app in the middle of its deletion while a deploy fails.",
    imports: ["../testing/format-mismatch.ts"],
  },
  "format-mismatch-keeps-deletion-reasons": {
    file: "packages/apps-host/test/format-mismatch.test.ts",
    rule: "When a deploy is refused because the app is being deleted, the JSON that executor apps deploy prints has that reason in its details.",
    whyNoSurface:
      "No surface can hold an app in the middle of its deletion while a deploy fails. The test hands the command line the answer from a stand-in host.",
    imports: ["../testing/format-mismatch.ts"],
  },
  "self-host-lists-every-connected-agent": {
    file: "apps/hosted/self-host/test/long-lists.test.ts",
    rule: "The list of connected agents holds every agent that has access, however many there are, beside 110 agents without access and beside an agent with 131 live tokens. Its order stays the same from one read to the next, and all 621 agents in it can be revoked, which ends nobody else's.",
    whyNoSurface:
      "Connecting hundreds of agents through a surface would take many minutes. The test copies one connected agent's records.",
    imports: ["../../server/testing/long-lists.ts", "../testing/database-host.ts"],
  },
  "self-host-lists-every-saved-connection": {
    file: "apps/hosted/self-host/test/long-lists.test.ts",
    rule: "The list of saved connections holds all of them, oldest first. Deleting a saved connection ends every agent connected through it, 130 included.",
    whyNoSurface:
      "Saving and connecting more than a hundred through a surface would take many minutes. The test copies the records of one.",
    imports: ["../../server/testing/long-lists.ts", "../testing/database-host.ts"],
  },
  "self-host-ends-every-other-sign-in": {
    file: "apps/hosted/self-host/test/long-lists.test.ts",
    rule: "Signing out everywhere else ends every other sign-in of the person in one request, 751 included, with those that expired in the last hour and the access they hold. A request without a live sign-in of its own ends none. The current sign-in and other people's stay, and an agent that can renew its access keeps working once it renews.",
    whyNoSurface:
      "Signing in hundreds of times through a surface would take many minutes. The test copies one sign-in.",
    imports: ["../../server/testing/long-lists.ts", "../testing/database-host.ts"],
  },
  "self-host-lists-every-organization-and-invitation": {
    file: "apps/hosted/self-host/test/long-lists.test.ts",
    rule: "A person in 621 organizations sees them all, and an owner sees all 621 pending invitations.",
    whyNoSurface:
      "Creating more than a hundred of each through a surface would take many minutes. The test copies the records of one.",
    imports: ["../../server/testing/long-lists.ts", "../testing/database-host.ts"],
  },
  "cloud-lists-every-connected-agent": {
    file: "apps/hosted/cloud/test/long-lists.test.ts",
    rule: "With Cloud's own sign-in settings: the list of connected agents holds every agent that has access, however many there are, beside 110 agents without access and beside an agent with 131 live tokens. Its order stays the same from one read to the next, and all 621 agents in it can be revoked, which ends nobody else's.",
    whyNoSurface:
      "Connecting hundreds of agents through a surface would take many minutes. The test copies one connected agent's records.",
    imports: ["../../server/testing/long-lists.ts", "../testing/auth-database-host.ts"],
  },
  "cloud-lists-every-saved-connection": {
    file: "apps/hosted/cloud/test/long-lists.test.ts",
    rule: "With Cloud's own sign-in settings: the list of saved connections holds all of them, oldest first. Deleting a saved connection ends every agent connected through it, 130 included.",
    whyNoSurface:
      "Saving and connecting more than a hundred through a surface would take many minutes. The test copies the records of one.",
    imports: ["../../server/testing/long-lists.ts", "../testing/auth-database-host.ts"],
  },
  "cloud-ends-every-other-sign-in": {
    file: "apps/hosted/cloud/test/long-lists.test.ts",
    rule: "With Cloud's own sign-in settings: signing out everywhere else ends every other sign-in of the person in one request, 751 included, with those that expired in the last hour and the access they hold. A request without a live sign-in of its own ends none. The current sign-in and other people's stay, and an agent that can renew its access keeps working once it renews. The security audit names exactly the ended ones.",
    whyNoSurface:
      "Signing in hundreds of times through a surface would take many minutes. The test copies one sign-in.",
    imports: ["../../server/testing/long-lists.ts", "../testing/auth-database-host.ts"],
  },
  "cloud-lists-every-organization-and-invitation": {
    file: "apps/hosted/cloud/test/long-lists.test.ts",
    rule: "With Cloud's own sign-in settings: a person in 621 organizations sees them all, and an owner sees all 621 pending invitations.",
    whyNoSurface:
      "Creating more than a hundred of each through a surface would take many minutes. The test copies the records of one.",
    imports: ["../../server/testing/long-lists.ts", "../testing/auth-database-host.ts"],
  },
  "self-host-lists-every-sign-in": {
    file: "apps/hosted/self-host/test/long-lists.test.ts",
    rule: "The list of sign-ins holds all 622 live ones of the person, newest first and in a fixed order for those of the same moment, beside 750 ended ones and beside another person's.",
    whyNoSurface:
      "Signing in hundreds of times through a surface would take many minutes. The test copies one sign-in.",
    imports: ["../../server/testing/long-lists.ts", "../testing/database-host.ts"],
  },
  "self-host-lists-every-way-in": {
    file: "apps/hosted/self-host/test/long-lists.test.ts",
    rule: "A person with more than a hundred linked accounts and approvals of agents gets all of them listed.",
    whyNoSurface:
      "Adding more than a hundred through a surface would take many minutes. The test writes the records.",
    imports: ["../../server/testing/long-lists.ts", "../testing/database-host.ts"],
  },
  "cloud-lists-every-sign-in": {
    file: "apps/hosted/cloud/test/long-lists.test.ts",
    rule: "With Cloud's own sign-in settings: the list of sign-ins holds all 622 live ones of the person, newest first and in a fixed order for those of the same moment, beside 750 ended ones and beside another person's.",
    whyNoSurface:
      "Signing in hundreds of times through a surface would take many minutes. The test copies one sign-in.",
    imports: ["../../server/testing/long-lists.ts", "../testing/auth-database-host.ts"],
  },
  "cloud-lists-every-way-in": {
    file: "apps/hosted/cloud/test/long-lists.test.ts",
    rule: "With Cloud's own sign-in settings: a person with more than a hundred passkeys, linked accounts and approvals of agents gets all of them listed.",
    whyNoSurface:
      "Adding more than a hundred through a surface would take many minutes. The test writes the records.",
    imports: ["../../server/testing/long-lists.ts", "../testing/auth-database-host.ts"],
  },
  "local-lists-every-approval-and-agent": {
    file: "apps/local/server/test/long-lists.test.ts",
    rule: "Local lists all 131 approvals of agents and all 131 connected agents, the agents in the same order each time.",
    whyNoSurface:
      "Connecting more than a hundred agents through a surface would take many minutes. The test writes the records.",
    imports: ["../testing/long-lists.ts"],
  },
  "apps-host-kept-format-is-a-change": {
    file: "packages/apps-host/test/failed-deploys.test.ts",
    rule: "A deploy reserves the app for its app format and gives that back when it fails. If giving it back fails, the app can no longer be deployed in the other format, so the answer never says that nothing changed.",
    whyNoSurface:
      "No test host can make the database refuse one step of a deploy. The test runs the real deploy path and storage with a stand-in for the compiler.",
    imports: ["../testing/failed-deploys.ts"],
  },
} as const satisfies Readonly<Record<string, Invariant>>;

export type InvariantId = keyof typeof invariants;
