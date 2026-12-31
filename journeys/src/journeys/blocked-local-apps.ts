import type { BehaviorId, Blocked } from "../contracts/journey.ts";

const on = (
  surface: Blocked["surface"],
  seam: string,
  behaviors: ReadonlyArray<BehaviorId>,
): ReadonlyArray<Blocked> => behaviors.map((behavior) => ({ behavior, surface, seam }));

const notDeployed =
  "map and product disagree: in a browser on Local, an app whose active version has no ui/ page shows no Open app and says nothing; the app page passes This app's active version has no page. only as the reason on the desktop app's disabled Open app button (DesktopAppActions in packages/ui/src/implementation/dashboard/desktop-app.tsx), which a browser without the desktop app never draws";
const followsDeploys =
  "needs a signal for when an open app page has taken a deploy: the page learns of a new version only from a push on /_executor/version and then reloads itself, and no settle mark covers that push, so a journey can only wait for the new version's own text, and a change that stops the push leaves it waiting until the driver's hang detection instead of showing a different page";

const otherPlatforms =
  "Web journeys run Linux Chromium, which shows the Mac and Windows downloads inline. Opening Other platforms requires a Mac or Windows browser. The desktop-download-menu-outside-dialog invariant checks where the menu opens and where its links lead.";

const gitHelper =
  "product defect: on Local, executor apps credential (the helper the Clone dialog and executor apps git tell you to configure) answers NotSignedIn, because it only knows hosted sign-ins; cloning works only with the API key as the password";

const installation =
  "executor upgrade replaces a real installation with a release it downloads; journeys run the CLI from source, which is no installation. Needs a journey-owned standalone install (a built release under runtime/versions) and a stand-in npm registry that serves release tarballs";

export const localAppsBlocked: ReadonlyArray<Blocked> = [
  {
    behavior: "local.open-dashboard/desktop-opens-browser",
    surface: "desktop",
    seam: "no desktop driver: Electron through Playwright's experimental _electron, with the main process on a journey-owned data directory",
  },
  {
    behavior: "local.open-dashboard/desktop-opens-browser",
    surface: "local-web",
    seam: "needs the desktop driver to choose File › Open in browser",
  },
  {
    behavior: "apps.browse-apps/empty",
    surface: "local-web",
    seam: "map and product disagree: Local always installs the built-in Executor app and refuses to delete it, so a person never sees an empty Apps page on Local; a lab switch to start without it would prove a state the product cannot reach",
  },
  ...on("local-web", notDeployed, ["apps.app-ui/not-deployed"]),
  ...on("local-web", followsDeploys, ["apps.app-ui/page-follows-deploys"]),
  ...on(
    "local-web",
    "needs a new-format app with a page in the lab: its build reads the packages Executor ships with a release, which a checkout under test does not hold. packages/apps-next/test-apps/page-in-browser/page-reload.test.ts opens such a page in a browser and ends the sign-in.",
    ["apps.app-ui/ended-while-open"],
  ),
  ...on(
    "local-web",
    "needs a new-format app with a page in the lab: its build reads the packages Executor ships with a release, which a checkout under test does not hold. packages/apps-next/test-apps/page-in-browser/page-reload.test.ts opens such a page in a browser and deploys while text is typed.",
    ["apps.app-ui/keeps-typed-text"],
  ),
  ...on(
    "local-web",
    "needs a new-format app with a page in the lab: its build reads the packages Executor ships with a release, which a checkout under test does not hold. packages/apps-next/test-apps/page-in-browser/page-theme.test.ts opens a page with the theme in a browser, and the apps-host-completes-page-documents invariant builds one.",
    ["apps.app-ui/starts-in-executors-look"],
  ),
  ...on(
    "local-web",
    "The app page journey needs a browser that can block an unrelated script and fail the app bundle independently. The app-failure test exercises both events.",
    ["apps.app-ui/script-load-failure"],
  ),
  {
    behavior: "desktop.installed-apps/install-from-browser",
    surface: "local-web",
    seam: "Open in Executor needs a desktop driver to receive the install link",
  },
  {
    behavior: "desktop.installed-apps/other-platforms-over-dialog",
    surface: "local-web",
    seam: otherPlatforms,
  },
  { behavior: "apps.source/clone-with-git", surface: "local-web", seam: gitHelper },
  { behavior: "apps.source/push-does-not-deploy", surface: "local-web", seam: gitHelper },
  {
    behavior: "apps.deploy/failed-build-keeps-version",
    surface: "local-web",
    seam: "product defect: when Deploy latest fails to build, the Source tab says only App could not build and that the running version is unchanged; it does not name the failing stage, file or line, which the CLI reports for the same build (index.ts:3)",
  },
  { behavior: "apps.source/clone-with-git", surface: "cli", seam: gitHelper },
  { behavior: "apps.source/push-does-not-deploy", surface: "cli", seam: gitHelper },
  {
    behavior: "skills.read-skills/copy-prompt",
    surface: "local-web",
    seam: "map and product disagree: Local opens skills in the editor, which has no Copy prompt on a skill; the only Copy prompt is on the No skills yet panel of the read-only catalog, which Local never shows",
  },
  {
    behavior: "skills.read-skills/unknown-skill",
    surface: "local-web",
    seam: "no path on the Local dashboard: the Skills tab keeps the open skill in the page, not the address, so a person cannot ask it for a skill that does not exist",
  },
  {
    behavior: "skills.read-skills/not-deployed",
    surface: "local-web",
    seam: "map and product disagree: Local shows the skill editor (Give your app its first skill) for an undeployed app, not that skills arrive after deploying",
  },
  ...on("cli", installation, [
    "install.upgrade/upgrade-to-newest",
    "install.upgrade/upgrade-to-version",
    "install.upgrade/rollback-standalone",
    "install.upgrade/downgrade-needs-confirmation",
    "install.upgrade/executor-1-setup-stays",
    "install.upgrade/executor-major-chosen",
    "install.upgrade/beta-stays-on-executor-2",
    "install.upgrade/executor-1-unavailable",
  ]),
];
