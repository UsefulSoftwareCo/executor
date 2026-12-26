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
    behavior: "apps.app-page/multiple-tabs",
    surface: "local-web",
    seam: "The web lab needs concurrent dashboard tabs sharing one Chromium HTTP/1.1 connection pool and a way to keep their live streams active while navigating another tab.",
  },
  {
    behavior: "apps.app-ui/managed-viewer",
    surface: "cloud-web",
    seam: "The cloud lab cannot provision a user-bound viewer grant with a running Browse Container and private R2 session storage.",
  },
  {
    behavior: "apps.app-ui/managed-viewer",
    surface: "local-web",
    seam: "The web lab has no signed Executor Browse executable, so a paired dashboard cannot open a browser page.",
  },
  {
    behavior: "tools.find-and-call/managed-browser-session",
    surface: "local-api",
    seam: "The lab has no signed Executor Browse executable, so a deployed app cannot open a browser profile.",
  },
  {
    behavior: "tools.find-and-call/browser-watcher",
    surface: "local-api",
    seam: "The lab has no signed Executor Browse executable, so a deployed app cannot open a browser profile.",
  },
  {
    behavior: "tools.find-and-call/managed-browser-session",
    surface: "cloud-api",
    seam: "The cloud lab lacks a Containers binding for the organization Durable Object and a private R2 browser snapshot bucket.",
  },
  {
    behavior: "tools.find-and-call/browser-watcher",
    surface: "cloud-api",
    seam: "The cloud lab lacks a Containers binding for the organization Durable Object and a private R2 browser snapshot bucket.",
  },
  {
    behavior: "desktop.installed-apps/install-in-desktop",
    surface: "desktop",
    seam: "No journey driver runs packaged Executor on macOS and opens the installed app through Finder with Gatekeeper enabled.",
  },
  {
    behavior: "apps.app-ui/managed-viewer",
    surface: "self-host-web",
    seam: "The self-host lab cannot start the optional browser container with Chromium namespace support for an interactive profile.",
  },
  {
    behavior: "tools.find-and-call/managed-browser-session",
    surface: "self-host-api",
    seam: "The self-host lab lacks the browser Compose overlay and persistent snapshot volume for testing isolation across organizations.",
  },
  {
    behavior: "tools.find-and-call/browser-watcher",
    surface: "self-host-api",
    seam: "The self-host lab lacks the browser Compose overlay and persistent snapshot volume for testing isolation across organizations.",
  },
  ...localAppsBlocked,
  ...toolsAccountsBlocked,
  ...hostedBlocked,
  ...apiBlocked,
  ...hostedAppsBlocked,
  ...hostedPeopleBlocked,
];
