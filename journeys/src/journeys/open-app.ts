import type { Journey } from "../contracts/journey.ts";
import { onBoth } from "./hosted-pair.ts";

export const open = onBoth({
  prefix: "open-app",
  name: "open",
  feature: "apps.app-ui",
  title: (product) =>
    `On ${product}, Open app opens the app's page in a new tab, signed in, showing data from the person's linked account`,
  selfHostBuildsApps: true,
  proves: ["apps.app-ui/open-page"],
  checkpoints: [
    {
      id: "opened",
      behavior: "apps.app-ui/open-page",
      caption: "The app's page opens in a new tab and shows notes from the linked notebook",
    },
  ],
});

export const endedSignIn = onBoth({
  prefix: "open-app",
  name: "ended",
  feature: "apps.app-ui",
  title: (product) =>
    `On ${product}, an app sign-in attempt that has ended says to open the app URL again, and opening it again signs in`,
  selfHostBuildsApps: true,
  proves: ["apps.app-ui/ended-sign-in"],
  checkpoints: [
    {
      id: "ended",
      behavior: "apps.app-ui/ended-sign-in",
      caption: "An ended sign-in attempt says to open the app URL again",
    },
    {
      id: "reopened",
      behavior: "apps.app-ui/ended-sign-in",
      caption: "Opening the app URL again opens the page",
    },
  ],
});

export const notAvailable = onBoth({
  prefix: "open-app",
  name: "missing",
  feature: "apps.app-ui",
  title: (product) =>
    `On ${product}, opening the address of an app that is not there says the app isn't available`,
  selfHostBuildsApps: true,
  proves: ["apps.app-ui/app-not-available"],
  checkpoints: [
    {
      id: "refused",
      behavior: "apps.app-ui/app-not-available",
      caption: "The address says the app isn't available",
    },
  ],
});

export const openLocal = {
  id: "open-app.open-local",
  feature: "apps.app-ui",
  surface: "local-web",
  title:
    "On Local, Open app opens the app's page in a new tab, signed in, showing data from the linked account",
  instance: "local",
  proves: open.cloud.proves,
  checkpoints: open.cloud.checkpoints,
} as const satisfies Journey;

export const endedSignInLocal = {
  id: "open-app.ended-local",
  feature: "apps.app-ui",
  surface: "local-web",
  title:
    "On Local, an app sign-in attempt that has ended says to open the app URL again, and opening it again signs in",
  instance: "local",
  proves: endedSignIn.cloud.proves,
  checkpoints: endedSignIn.cloud.checkpoints,
} as const satisfies Journey;

export const notAvailableLocal = {
  id: "open-app.missing-local",
  feature: "apps.app-ui",
  surface: "local-web",
  title: "On Local, opening the address of an app that is not there says the app isn't available",
  instance: "local",
  proves: notAvailable.cloud.proves,
  checkpoints: notAvailable.cloud.checkpoints,
} as const satisfies Journey;

export const openAppJourneys: ReadonlyArray<Journey> = [
  openLocal,
  endedSignInLocal,
  notAvailableLocal,
  ...[open, endedSignIn, notAvailable].flatMap((pair) => [pair.selfHost, pair.cloud]),
];
