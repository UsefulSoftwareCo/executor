import type { BehaviorId, Blocked } from "../contracts/journey.ts";
import { apiBlocked } from "./api-blocked.ts";
import { toolsAccountsBlocked } from "./blocked-by-area.ts";
import { hostedBlocked } from "./blocked-hosted.ts";
import { hostedAppsBlocked } from "./blocked-hosted-apps.ts";
import { hostedPeopleBlocked } from "./blocked-hosted-people.ts";
import { localAppsBlocked } from "./blocked-local-apps.ts";

const cliRenewal =
  "the CLI renews its sign-in only near the access token's expiry, an hour after executor login, and no journey host can shorten that or make the host refuse or fail a renewal; an in-process test against a stand-in token host comes with the lab's request-recording stand-in";
const cliRenewalBehaviors: ReadonlyArray<BehaviorId> = [
  "sign-in.cli-sign-in/stays-signed-in",
  "sign-in.cli-sign-in/renewal-refused",
  "sign-in.cli-sign-in/renewal-host-failed",
];

export const blocked: ReadonlyArray<Blocked> = [
  ...cliRenewalBehaviors.map((behavior) => ({
    behavior,
    surface: "cli" as const,
    seam: cliRenewal,
  })),
  ...localAppsBlocked,
  ...toolsAccountsBlocked,
  ...hostedBlocked,
  ...apiBlocked,
  ...hostedAppsBlocked,
  ...hostedPeopleBlocked,
];
