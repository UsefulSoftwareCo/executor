import type { Effect } from "effect";
import type { JourneyStepFailed } from "@executor-js/lab";
import type { Page } from "playwright";

interface Web {
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
}

export const runHeartbeatForReview = (web: Web) =>
  web.act("run heartbeat now with browser approvals, and open its review", async (page) => {
    await page.getByRole("combobox", { name: "Approvals for heartbeat" }).click();
    await page.getByRole("option", { name: "Browser approvals" }).click();
    await page.getByRole("button", { name: "Enable" }).click();
    await page.getByRole("button", { name: "Run now" }).click();
    await page.getByText("Run active").waitFor();
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: /^Approvals/ })
      .click();
    await page.getByRole("link", { name: "Review" }).click();
    await page.getByRole("heading", { level: 1, name: "Review tool request" }).waitFor();
  });

export const listNotesWhenIdle = (web: Web) =>
  web.act("once heartbeat is no longer running, list the notes", async (page) => {
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: /^Apps/ })
      .click();
    await page.getByRole("link", { name: "Open Notebook" }).click();
    const tabs = page.getByRole("navigation", { name: "App navigation" });
    await tabs.getByRole("link", { name: "Schedules" }).click();
    await page.getByText("Enabled", { exact: true }).waitFor();
    await tabs.getByRole("link", { name: "Tools" }).click();
    await page.getByRole("button", { name: "list", exact: true }).click();
    await page.getByRole("button", { name: "Run tool" }).click();
    await page.getByRole("region", { name: "Tool result" }).waitFor();
  });
