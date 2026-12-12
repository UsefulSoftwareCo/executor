import type { BehaviorId, Blocked } from "../contracts/journey.ts";

const on = (
  surface: Blocked["surface"],
  seam: string,
  behaviors: ReadonlyArray<BehaviorId>,
): ReadonlyArray<Blocked> => behaviors.map((behavior) => ({ behavior, surface, seam }));

const appPage =
  "needs an app with a page: an authored ui/ page is built and served on the app's own *.localhost origin with its own sign-in; lab has no app with a page and the browser driver does not yet follow Open app into a new tab on another origin";

const otherPlatforms =
  "Install as app shows only on an app with a page, which lab does not have; and Other platforms shows only in a browser that reads as Mac or Windows, while journeys drive Linux Chromium, where the dialog shows its Mac and Windows downloads inline and no Other platforms";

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
  ...on("local-web", appPage, [
    "apps.app-ui/open-page",
    "apps.app-ui/page-follows-deploys",
    "apps.app-ui/not-deployed",
    "apps.app-ui/ended-sign-in",
  ]),
  {
    behavior: "desktop.installed-apps/install-from-browser",
    surface: "local-web",
    seam: "Install as app shows only on an app with a page, which lab does not have; and Open in Executor needs a desktop driver to receive the install link",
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
  ]),
];
