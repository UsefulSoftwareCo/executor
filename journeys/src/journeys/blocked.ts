import type { Blocked } from "../contracts/journey.ts";
import { apiBlocked } from "./api-blocked.ts";
import { toolsAccountsBlocked } from "./blocked-by-area.ts";
import { hostedBlocked } from "./blocked-hosted.ts";
import { hostedAppsBlocked } from "./blocked-hosted-apps.ts";
import { hostedPeopleBlocked } from "./blocked-hosted-people.ts";
import { localAppsBlocked } from "./blocked-local-apps.ts";

export const blocked: ReadonlyArray<Blocked> = [
  {
    behavior: "desktop.accounts/switch-people-in-one-team",
    surface: "desktop",
    seam: "No journey driver switches between Electron dashboard sessions through the desktop account menu.",
  },
  {
    behavior: "desktop.accounts/wrong-person-signing-in-again",
    surface: "desktop",
    seam: "No journey driver starts reauthentication from a signed-out Electron account and completes it in the system browser.",
  },
  {
    behavior: "desktop.installed-apps/choose-account-for-link",
    surface: "desktop",
    seam: "No journey driver opens a browser install link in Electron and chooses a desktop account.",
  },
  {
    behavior: "desktop.installed-apps/install-in-desktop",
    surface: "desktop",
    seam: "No journey driver runs packaged Executor on macOS and opens the installed app through Finder with Gatekeeper enabled.",
  },
  ...localAppsBlocked,
  ...toolsAccountsBlocked,
  ...hostedBlocked,
  ...apiBlocked,
  ...hostedAppsBlocked,
  ...hostedPeopleBlocked,
];
