import type { Effect } from "effect";
import type { JourneyStepFailed } from "@executor-js/lab";
import type { Page } from "playwright";

interface Web {
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
}

export const openNewConnection = (web: Web) =>
  web.act("open New connection", async (page) => {
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Connections" })
      .click();
    await page.getByRole("link", { name: "New connection" }).click();
    await page.getByRole("heading", { level: 1, name: "New connection" }).waitFor();
  });

export const chooseTools = (web: Web, app: string, choice: string) =>
  web.act(`allow ${choice} for ${app}`, async (page) => {
    await page.getByRole("combobox", { name: `Tools for ${app}` }).click();
    await page.getByRole("option", { name: choice }).click();
  });
