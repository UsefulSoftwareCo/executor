import type { Journey } from "../contracts/journey.ts";
import * as diagnostics from "./desktop-diagnostics.ts";
import * as installedApps from "./desktop-installed-apps.ts";
import * as local from "./desktop-local.ts";

export const desktopJourneys: ReadonlyArray<Journey> = [
  local.rotateKey,
  diagnostics.showFolder,
  diagnostics.exportFails,
  installedApps.badLink,
];
