import type { BehaviorId, Blocked } from "../contracts/journey.ts";
import type { Surface } from "../contracts/feature.ts";

const selfHostImages =
  "ci/src/contracts/gate-paths.ts (journeyPoolOf) sends every desktop journey to the desktop pool, and .github/workflows/proof.yml prepares the self-host images only for machines of the self-host pool, so a desktop journey cannot start a self-hosted server in the gate; needs the desktop pool to prepare those images for the journeys that sign in to self-host";
const notOnCloudYet = (journey: string) =>
  `On Cloud nothing is missing in the harness: a desktop journey that declares signsInTo: "cloud" gets Cloud started beside the desktop app, and the desktop driver signs in to it through the system browser. ${journey}`;
const hostedBeside = (what: string) =>
  `needs a hosted server beside the desktop app${what}. Self-host: ${selfHostImages}. ${notOnCloudYet("The Cloud journey is not written yet")}`;
const hostedDeployedApp = hostedBeside(
  ', plus an app with a page deployed on that server, to install in the desktop (Remove from this computer… must take its installed apps with it) or to give an install link (self-host builds one only with npmRegistry: "stand-in", which journeys/src/implementation/journey-check.ts allows only for a self-host instance, not for a desktop journey that signs in to one)',
);
const selfHostSignIn = `needs a self-hosted server beside the desktop app: ${selfHostImages}. The journey, recorded and with a proven break, is in the commit titled "Put the desktop's hosted sign-in journeys in a file of their own" on branch ci-revamp-desktop-r4; it was blocked there because the gate's former admission ran ten copies of the file at once, each with its own Cloud and self-host image, and that admission no longer exists`;
const cloudSignIn = notOnCloudYet(
  "The journey for it, desktop-sign-in.cloud, recorded and with a proven break, is in the commit titled \"Put the desktop's hosted sign-in journeys in a file of their own\" on branch ci-revamp-desktop-r4. It was blocked there only because the gate's former admission ran ten copies of the file at once, each with its own Cloud, and that admission no longer exists; it has not been restored and run on this commit, which is what unblocks it. It puts Cloud's start in the desktop shard",
);
const twoPeople = hostedBeside(
  ", with two people of one team signed in to the desktop, then switching between them in the account menu",
);
const signInAgainAsSomeoneElse = hostedBeside(
  ", with a person signed in, their sign-in ended on the server, and Sign in again completed in the system browser as another person",
);
const accountForLink = hostedBeside(
  ", with two people of one team signed in to the desktop and an install link from that team's dashboard handed to the app",
);
const signInClock =
  "a sign-in waits 10 minutes on the desktop main process's wall clock (consentTimeout in hosted-servers.ts), which no journey controls and must not wait out; needs a clock seam for the desktop main process, or a declared shorter consent limit the journey can set, plus a hosted server";
const installedAppSeam = (what: string) =>
  `the desktop driver installs and opens an app with a page (the desktop-installed-apps.install journey did, before it was blocked on the background server's start supervisor, below), but ${what}`;
const shortcut = installedAppSeam(
  "pressing a global shortcut needs key events from outside the app (XTest, for example xdotool on the runner's display); Playwright's keyboard reaches only a page, not a global shortcut",
);
const trayAndNotifications = installedAppSeam(
  "a menu-bar item and a notification are shown by the system: on Linux through a StatusNotifier host and a notification daemon on the session bus, and journeys run with no session bus; needs a journey-owned session bus (dbus-daemon) with a stand-in StatusNotifierWatcher and org.freedesktop.Notifications that record what the app shows, plus an app fixture that asks for them",
);
const startAtLogin = installedAppSeam(
  "a login is not yet replayed: needs the journey to turn Start at login on in the app's Desktop section, quit, and start the app again with the Exec line of the autostart entry it wrote in ~/.config/autostart (as a Linux session does at login), then see the installed app's window; not written in this pass",
);
const systemAudio = installedAppSeam(
  "needs an app fixture whose page asks for system audio (getDisplayMedia with audio) on a click, and a way to read what the page received; not written in this pass",
);
const macOnly =
  "the operating system blocking a device is macOS's privacy permission (systemPreferences.askForMediaAccess); Linux has none to deny. Needs a macOS runner, which belongs in release verification, not the pull request gate";
const fromBrowser =
  "needs the browser journey to hand the Open in Executor link to the system: the browser driver aborts navigations to executor:// instead of passing them on, so the link must be read from the page and delivered with desktop.openLink; not written in this pass";
const oauthReturn =
  'the pieces exist and the journey is not written: lab\'s OAuth provider stand-in (provider: "github"), which the harness also starts beside a desktop journey, and the desktop driver, which sees what the app hands to the system browser. The journey would start Connect in the desktop window, approve in the browser the desktop opened, and see the window return to the app';

const at = (
  surface: Surface,
  seam: string,
  behaviors: ReadonlyArray<BehaviorId>,
): ReadonlyArray<Blocked> => behaviors.map((behavior) => ({ behavior, surface, seam }));

const restartedWhileStarting = (journeys: string, rates: string) =>
  `blocked on the background server's start supervisor (apps/local/server/src/implementation/service-client.ts, ensure) as it was before #6645: it replaced a server that was starting but had not answered its info probe within 2 s three times in a row, started another, and gave up after 2 minutes; the window then said Executor could not start its local server. Since #6645 ("Wait for a background server that is still starting") a server registers as starting until it can answer, and the supervisor waits for such a server for up to 30 unanswered probes, about a minute, starting none of its own meanwhile; a ready server that stops answering is still replaced after three. The journey${journeys} has not been run against that yet. Before #6645 it passed 10 of 10 in cells 0 to 4 of the gate's former journey admission matrix and in the latest cell-5 run, but failed through it in its CPU-starved cell with 9 workers: ${rates}. The journey, its recordings and its proven break are in the parent of the commit titled "Block the desktop journeys that cannot be admitted, with their measured causes" on branch ci-revamp-desktop-r4`;
const openInBrowserStopped =
  'blocked on the background server\'s start supervisor (apps/local/server/src/implementation/service-client.ts, ensure) as it was before #6645: it replaced a server that was starting but had not answered its info probe within 2 s three times in a row, started another, and gave up after 2 minutes; the window then showed the page that says the local server did not start, and File › Open in browser answered Could not open Executor in your browser instead of handing the dashboard to the system browser. Since #6645 ("Wait for a background server that is still starting") a server registers as starting until it can answer, and the supervisor waits for such a server for up to 30 unanswered probes, about a minute, starting none of its own meanwhile; a ready server that stops answering is still replaced after three. desktop-local.open-in-browser has not been run against that yet. Before #6645 it ran into the old behaviour in the gate\'s former CPU-starved admission cell with 4 workers (cell 3), running alone in its unit: 1 of 10, 0 of 10, and 5 of 10 when every run took seed 20362053 (in each of the five failing runs the server\'s diagnostics show four starts failing at the lock stage and the desktop giving up at 2 minutes; a server answered 2.5 to 6.3 s after that in three of them, never in two; the app never ran the system opener); 0 of 100 runs of its whole file in the same cell. The journey, its recordings and its proven break are in the parent of the commit titled "Block desktop-local.open-in-browser on F4, which it reached in the CPU-starved cell with four workers" on branch ci-revamp-desktop-r4';

export const desktopBlocked: ReadonlyArray<Blocked> = [
  ...at("desktop", openInBrowserStopped, ["local.open-dashboard/desktop-opens-browser"]),
  ...at("local-web", openInBrowserStopped, ["local.open-dashboard/desktop-opens-browser"]),
  {
    behavior: "local.background-server/desktop-changes-port",
    surface: "desktop",
    seam: "failed 1 of 10 in the gate's former CPU-starved admission cell with one worker: after Save and restart, the reloaded dashboard showed no Account button. The dashboard renders that button only when the desktop bridge answers which account the window is in; the desktop answers only once it has recorded the restarted server as its local one, a failed answer renders the fallback, and nothing asks again. Whether the window asked too early (a product race) or the page read as settled before a late answer (a settle gap) is not shown by the evidence; needs the bridge to answer once the server is recorded, or the dashboard to ask again when the account changes. The journey and its proven break are in the commit before the one that blocked it on branch ci-revamp-desktop-r4",
  },
  ...at(
    "desktop",
    restartedWhileStarting(
      " (starts, restarts)",
      "run-locally failed in 8 of 8 started runs in one measurement and 0 of 10 in two others",
    ),
    ["desktop.run-locally/starts-local-server"],
  ),
  ...at(
    "desktop",
    restartedWhileStarting(
      " (reset, cancel, fails)",
      "reset-data failed in 8 of 8 started runs in one measurement, 3 of 8 in another (evidence lost), 0 of 10 in the latest",
    ),
    ["desktop.reset-data/reset", "desktop.reset-data/cancel", "desktop.reset-data/reset-fails"],
  ),
  ...at(
    "desktop",
    restartedWhileStarting(
      " (up-to-date, ready, fails)",
      "updates failed in 8 of 8 started runs in one measurement and 0 of 18 in two others",
    ),
    ["desktop.updates/up-to-date", "desktop.updates/update-ready", "desktop.updates/update-fails"],
  ),
  ...at(
    "local-web",
    restartedWhileStarting(
      " desktop-updates.ready",
      "8 of 8 started runs of its file in one measurement",
    ),
    ["desktop.updates/update-ready"],
  ),
  ...at(
    "desktop",
    restartedWhileStarting(
      " (invalid-address, plain-warning)",
      "accounts failed in 8 of 9 started runs in one measurement and 0 of 20 in two others",
    ),
    ["desktop.accounts/invalid-address", "desktop.accounts/unencrypted-server-warning"],
  ),
  ...at(
    "desktop",
    restartedWhileStarting(
      " (install, uninstall)",
      "installed-apps failed in 2 of 5 started runs in one measurement and 0 of 20 in two others",
    ),
    ["desktop.installed-apps/uninstall"],
  ),
  ...at(
    "desktop",
    `${restartedWhileStarting(
      " (install, uninstall)",
      "installed-apps failed in 2 of 5 started runs in one measurement and 0 of 20 in two others",
    )}. The map also asks that on macOS the installed app opens from Finder, which needs packaged Executor on a macOS runner with Gatekeeper enabled; that belongs in release verification, not the pull request gate`,
    ["desktop.installed-apps/install-in-desktop"],
  ),
  ...at(
    "local-web",
    restartedWhileStarting(
      " desktop-installed-apps.install",
      "2 of 5 started runs of its file in one measurement",
    ),
    ["desktop.installed-apps/install-in-desktop"],
  ),
  ...at("desktop", selfHostSignIn, ["desktop.accounts/add-self-hosted"]),
  ...at(
    "desktop",
    `${selfHostSignIn}. ${notOnCloudYet("Declining works the same on Cloud, but no Cloud journey for it is written yet")}`,
    ["desktop.accounts/sign-in-cancelled"],
  ),
  ...at("desktop", cloudSignIn, ["desktop.accounts/sign-in-to-cloud"]),
  ...at("desktop", twoPeople, ["desktop.accounts/switch-people-in-one-team"]),
  ...at("desktop", signInAgainAsSomeoneElse, ["desktop.accounts/wrong-person-signing-in-again"]),
  ...at("desktop", accountForLink, ["desktop.installed-apps/choose-account-for-link"]),

  ...at("desktop", hostedDeployedApp, [
    "desktop.accounts/sign-out-and-remove",
    "desktop.installed-apps/link-needs-sign-in",
  ]),
  ...at("desktop", signInClock, ["desktop.accounts/sign-in-times-out"]),
  ...at("desktop", trayAndNotifications, ["desktop.app-permissions/grant-and-deny"]),
  ...at("local-web", trayAndNotifications, ["desktop.app-permissions/grant-and-deny"]),
  ...at("desktop", shortcut, ["desktop.app-permissions/shortcuts-in-use"]),
  ...at("desktop", startAtLogin, ["desktop.app-permissions/start-at-login"]),
  ...at("local-web", startAtLogin, ["desktop.app-permissions/start-at-login"]),
  ...at("desktop", systemAudio, ["desktop.app-permissions/system-audio-needs-permission"]),
  ...at("desktop", macOnly, ["desktop.app-permissions/system-permission-needed"]),
  ...at("desktop", fromBrowser, ["desktop.installed-apps/install-from-browser"]),
  ...at("local-web", fromBrowser, ["desktop.installed-apps/install-from-browser"]),
  ...at("local-web", oauthReturn, ["accounts.connect-oauth/desktop-return"]),
  {
    behavior: "desktop.diagnostics/export",
    surface: "desktop",
    seam: "map and product disagree: the map says Export diagnostics… saves the logs to a chosen file and offers Show in folder; the product asks for no file, writes executor-diagnostics-<time>.zip into the Downloads folder, and opens that folder at once without offering it (apps/local/desktop/src/implementation/diagnostics.ts)",
  },

  {
    behavior: "desktop.run-locally/data-in-use",
    surface: "desktop",
    seam: "map and product disagree: with a real second Executor (executor serve --stdio) holding the data, the window says Executor's data is in use and to quit it, then restart, but not that the data has not been changed, which the map says it does (recovery.ts, reason locked); the journey that shows this on a real second Executor, its proven break and its recorded window are kept with the desktop journeys report's evidence (data-in-use)",
  },
  {
    behavior: "desktop.accounts/server-ended-sign-in",
    surface: "desktop",
    seam: "product defect: after a person revokes Executor desktop from the self-host server's Connect page, the account's window, reloaded, says Organization unavailable (This organization does not exist or you do not have access), and the account menu still lists the account as signed in, with no Sign in again; the desktop learns the sign-in ended only on its own next request to the server. Evidence and the journey that shows it are kept with the desktop journeys report's evidence (server-ended)",
  },
  {
    behavior: "desktop.run-locally/keychain-denied",
    surface: "desktop",
    seam: "needs a keyring the journey can deny and then allow: the app's page says access was denied, to restart and choose Allow, and the proof is that after allowing, the dashboard loads with the same data. Lab's keyring stand-ins (lockedSignInStore, a keyring that says it is locked, and unansweredKeyStore, one that never answers, in lab/src/implementation/cli.ts) are given to the CLI only, the desktop driver passes neither to the app's background server, and neither can deny access and then grant it on Restart; needs such a stand-in the desktop driver can switch between the two",
  },
  {
    behavior: "desktop.run-locally/keeps-data-on-update",
    surface: "desktop",
    seam: "the data it needs now exists: the desktop shares the command line's data folder, and lab/older-data holds Local data folders filled by published betas 85, 100 and 120 (olderData), which the older-data journeys start Local on. But journeys/src/implementation/journey-check.ts allows olderData only for a Local or self-host instance and the harness unpacks it only for those; needs the harness to unpack it into a desktop journey's data folder, then the journey sees the archive's app, Ledger, and its account listed in the window",
  },
  {
    behavior: "local.rotate-api-key/server-that-will-not-stop",
    surface: "desktop",
    seam: "needs a background server that really does not stop: the journey would freeze the server's process (SIGSTOP on the pid in server.json) after the desktop started it, choose Rotate local API key…, and wait for the stop to give up on its own bound; journeys have no step that signals a process yet, and it was not written in this pass",
  },
  {
    behavior: "desktop.updates/manual-install-only",
    surface: "desktop",
    seam: "only a packaged app that cannot update itself (the Linux .deb, isPackaged without APPIMAGE) offers Check for updates… and gets this answer; the gate drives the unpackaged app, where the item is absent. Belongs in release verification on the .deb",
  },
];
