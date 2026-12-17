import type { Blocked } from "../contracts/journey.ts";
import { apiBlocked } from "./api-blocked.ts";
import { toolsAccountsBlocked } from "./blocked-by-area.ts";
import { hostedBlocked } from "./blocked-hosted.ts";
import { hostedAppsBlocked } from "./blocked-hosted-apps.ts";
import { hostedPeopleBlocked } from "./blocked-hosted-people.ts";
import { localAppsBlocked } from "./blocked-local-apps.ts";

export const blocked: ReadonlyArray<Blocked> = [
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
