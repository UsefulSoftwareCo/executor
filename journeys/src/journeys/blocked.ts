import type { Blocked } from "../contracts/journey.ts";
import { apiBlocked } from "./api-blocked.ts";
import { browserBlocked } from "./blocked-browser.ts";
import { toolsAccountsBlocked } from "./blocked-by-area.ts";
import { hostedBlocked } from "./blocked-hosted.ts";
import { hostedAppsBlocked } from "./blocked-hosted-apps.ts";
import { hostedPeopleBlocked } from "./blocked-hosted-people.ts";
import { localAppsBlocked } from "./blocked-local-apps.ts";

export const blocked: ReadonlyArray<Blocked> = [
  ...localAppsBlocked,
  ...toolsAccountsBlocked,
  ...hostedBlocked,
  ...apiBlocked,
  ...browserBlocked,
  ...hostedAppsBlocked,
  ...hostedPeopleBlocked,
];
