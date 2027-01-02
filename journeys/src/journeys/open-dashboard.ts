import type { Journey } from "../contracts/journey.ts";

export const connect = {
  id: "open-dashboard.connect",
  feature: "local.open-dashboard",
  surface: "local-web",
  title: "A pairing link connects the browser, and works only once",
  instance: "local",
  proves: [
    "local.open-dashboard/pair-link-connects-browser",
    "local.open-dashboard/used-link-is-refused",
  ],
  checkpoints: [
    {
      id: "connected",
      behavior: "local.open-dashboard/pair-link-connects-browser",
      caption: "The pairing link opens the dashboard",
    },
    {
      id: "reloaded",
      behavior: "local.open-dashboard/pair-link-connects-browser",
      caption: "Reloading the dashboard stays signed in",
    },
    {
      id: "link-reused",
      behavior: "local.open-dashboard/used-link-is-refused",
      caption: "Opening the same link again is refused",
    },
  ],
} as const satisfies Journey;

export const unconnected = {
  id: "open-dashboard.unconnected",
  feature: "local.open-dashboard",
  surface: "local-web",
  title: "A browser that is not connected is told how to connect",
  instance: "local",
  proves: ["local.open-dashboard/unconnected-browser-is-told-how"],
  checkpoints: [
    {
      id: "told-how",
      behavior: "local.open-dashboard/unconnected-browser-is-told-how",
      caption: "An unconnected browser sees how to connect",
    },
  ],
} as const satisfies Journey;

export const pairWithoutServer = {
  id: "open-dashboard.pair-without-server",
  feature: "local.open-dashboard",
  surface: "cli",
  title: "executor service pair with nothing running is refused",
  instance: "none",
  proves: ["local.open-dashboard/pair-without-server-is-refused"],
  checkpoints: [],
} as const satisfies Journey;

export const cliOpens = {
  id: "open-dashboard.cli-opens",
  feature: "local.open-dashboard",
  surface: "cli",
  title: "executor starts the background Executor, or joins it, and opens the dashboard",
  instance: "service",
  proves: ["local.open-dashboard/cli-opens-dashboard"],
  checkpoints: [],
} as const satisfies Journey;

export const cliOpensBrowser = {
  id: "open-dashboard.cli-opens-browser",
  feature: "local.open-dashboard",
  surface: "local-web",
  title: "The browser executor opens shows the Apps page with no connection prompt",
  instance: "service",
  proves: ["local.open-dashboard/cli-opens-dashboard"],
  checkpoints: [
    {
      id: "opened",
      behavior: "local.open-dashboard/cli-opens-dashboard",
      caption: "The page executor opened shows the Apps page",
    },
  ],
} as const satisfies Journey;

export const servicePair = {
  id: "open-dashboard.service-pair",
  feature: "local.open-dashboard",
  surface: "cli",
  title: "executor service pair prints a one-use link that connects a browser session",
  instance: "service",
  proves: ["local.open-dashboard/pair-link-connects-browser"],
  checkpoints: [],
} as const satisfies Journey;

export const servicePairBrowser = {
  id: "open-dashboard.service-pair-browser",
  feature: "local.open-dashboard",
  surface: "local-web",
  title: "The link executor service pair prints connects the browser that opens it",
  instance: "service",
  proves: ["local.open-dashboard/pair-link-connects-browser"],
  checkpoints: [
    {
      id: "paired",
      behavior: "local.open-dashboard/pair-link-connects-browser",
      caption: "The printed link opens the dashboard",
    },
    {
      id: "reloaded",
      behavior: "local.open-dashboard/pair-link-connects-browser",
      caption: "Reloading stays signed in",
    },
  ],
} as const satisfies Journey;

export const serverDown = {
  id: "open-dashboard.server-down",
  feature: "local.open-dashboard",
  surface: "local-web",
  title: "With the server down the page says Server unavailable, and Retry works once it is back",
  instance: "local",
  proves: ["local.open-dashboard/server-down-offers-retry"],
  checkpoints: [
    {
      id: "unavailable",
      behavior: "local.open-dashboard/server-down-offers-retry",
      caption: "The page says Server unavailable and offers Retry",
    },
    {
      id: "retried",
      behavior: "local.open-dashboard/server-down-offers-retry",
      caption: "Retry after the server is back shows the dashboard",
    },
  ],
} as const satisfies Journey;

export const manyTabs = {
  id: "open-dashboard.many-tabs",
  feature: "local.open-dashboard",
  surface: "local-web",
  title: "A new dashboard tab loads while seven others are open in the background",
  instance: "local",
  proves: ["local.open-dashboard/hidden-tabs-leave-room"],
  checkpoints: [
    {
      id: "first-tab",
      behavior: "local.open-dashboard/hidden-tabs-leave-room",
      caption: "The first tab, before seven others are opened",
      unordered: {
        items: 'link "Open ',
        because: "the Apps page lists apps in id order, and Local mints app ids at random",
      },
    },
    {
      id: "returned",
      behavior: "local.open-dashboard/hidden-tabs-leave-room",
      caption: "The first tab is live again once it is shown",
      unordered: {
        items: 'link "Open ',
        because: "the Apps page lists apps in id order, and Local mints app ids at random",
      },
    },
  ],
} as const satisfies Journey;

export const pageFails = {
  id: "open-dashboard.page-fails",
  feature: "local.open-dashboard",
  surface: "local-web",
  title: "A page whose files cannot be loaded says so, and Reload page shows it once they can",
  instance: "local",
  proves: ["local.open-dashboard/page-that-fails-to-load-offers-reload"],
  checkpoints: [
    {
      id: "failed",
      behavior: "local.open-dashboard/page-that-fails-to-load-offers-reload",
      caption: "Activity says that it couldn’t load",
    },
    {
      id: "reloaded",
      behavior: "local.open-dashboard/page-that-fails-to-load-offers-reload",
      caption: "Reload page shows Activity",
    },
  ],
} as const satisfies Journey;
