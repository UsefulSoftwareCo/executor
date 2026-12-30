import type { Effect } from "effect";
import type { JourneyStepFailed, LocalInstance } from "@executor-js/lab";
import type { Page } from "playwright";

interface Web {
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
}

export const openAppTab = (web: Web, local: LocalInstance, app: string, tab: string) =>
  web.act(`open ${app}'s ${tab} tab`, async (page) => {
    await page.getByRole("link", { name: `Open ${app}` }).click();
    await page.getByRole("heading", { level: 1, name: `${app} overview` }).waitFor();
    await page
      .getByRole("navigation", { name: "App navigation" })
      .getByRole("link", { name: tab })
      .click();
    await page.waitForURL(new RegExp(`view=${tab.toLowerCase()}`));
    return local;
  });

export const openAccounts = (web: Web) =>
  web.act("open the Accounts page", async (page) => {
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: /^Accounts/ })
      .click();
    await page.getByRole("heading", { level: 1, name: /^Accounts/ }).waitFor();
  });
