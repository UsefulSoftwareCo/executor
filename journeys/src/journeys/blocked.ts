import type { Blocked } from "../contracts/journey.ts";
import { apiBlocked } from "./api-blocked.ts";
import { toolsAccountsBlocked } from "./blocked-by-area.ts";
import { hostedBlocked } from "./blocked-hosted.ts";
import { desktopBlocked } from "./blocked-desktop.ts";
import { hostedAppsBlocked } from "./blocked-hosted-apps.ts";
import { hostedPeopleBlocked } from "./blocked-hosted-people.ts";
import { localAppsBlocked } from "./blocked-local-apps.ts";

export const blocked: ReadonlyArray<Blocked> = [
  ...localAppsBlocked,
  ...desktopBlocked,
  ...toolsAccountsBlocked,
  ...hostedBlocked,
  ...apiBlocked,
  ...hostedAppsBlocked,
  ...hostedPeopleBlocked,
];
