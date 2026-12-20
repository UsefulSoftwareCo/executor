import type { Journey } from "../contracts/journey.ts";
import * as apiAccounts from "./api-accounts.ts";
import * as apiApps from "./api-apps.ts";
import * as apiConnect from "./api-connect.ts";
import * as apiRuntime from "./api-runtime.ts";

export const apiJourneys: ReadonlyArray<Journey> = [
  ...apiApps.declared,
  ...apiRuntime.declared,
  ...apiAccounts.declared,
  ...apiConnect.declared,
];
