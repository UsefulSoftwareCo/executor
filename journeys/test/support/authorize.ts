import type { Effect } from "effect";
import type { JourneyStepFailed } from "@executor-js/lab";
import type { Page } from "playwright";

interface Web {
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
}

export const openConsent = (web: Web, url: string) =>
  web.act("open the client's sign-in", async (page) => {
    await page.goto(url);
    await page.getByRole("heading", { level: 1, name: "Connect to Executor" }).waitFor();
  });

export const answerConsent = (web: Web, button: "Connect" | "Cancel") =>
  web.act(`choose ${button}`, async (page) => {
    await page.getByRole("button", { name: button, exact: true }).click();
    await page.getByRole("heading", { level: 1, name: "Back in the journey's agent" }).waitFor();
  });

export const openConnections = (web: Web, origin: string) =>
  web.act("open Connections", async (page) => {
    await page.goto(`${origin}/connections`);
    await page.getByRole("heading", { level: 1, name: /^Connections/u }).waitFor();
  });
