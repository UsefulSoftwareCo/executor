import type { JourneyStepFailed } from "@executor-js/lab";
import { Effect } from "effect";
import type { Page } from "playwright";
import type { HostedPerson } from "../../src/implementation/harness.ts";
import { openAppTab } from "./hosted.ts";
import { createNotebook } from "./hosted-apps.ts";

interface Web {
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
}

export const notebook = (hosted: HostedPerson) =>
  createNotebook(hosted, { deploy: true, account: false }).pipe(
    Effect.map((app) => ({ id: app.id, name: "Notebook" })),
  );

export const openApprovals = (web: Web) =>
  web.act("open Approvals", (page) =>
    page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: /^Approvals/u })
      .click(),
  );

export const runHeartbeatNow = (web: Web) =>
  web.act("run heartbeat now with browser approvals", async (page) => {
    await page.getByRole("combobox", { name: "Approvals for heartbeat" }).click();
    await page.getByRole("option", { name: "Browser approvals" }).click();
    await page.getByRole("button", { name: "Enable" }).click();
    await page.getByRole("button", { name: "Run now" }).click();
  });

export const seeRunWaiting = (web: Web) =>
  web.act("see the run waiting for review", (page) =>
    page.getByRole("link", { name: "Review" }).waitFor(),
  );

export const openReview = (web: Web) =>
  web.act("open its review", async (page) => {
    await page.getByRole("link", { name: "Review" }).click();
    await page.getByRole("heading", { level: 1, name: "Review tool request" }).waitFor();
  });

export const answerReview = (web: Web, button: "Approve" | "Decline") =>
  web.act(`choose ${button}`, async (page) => {
    await page.getByRole("button", { name: button }).click();
    await page.getByRole("heading", { level: 1, name: "Response saved" }).waitFor();
  });

export const listNotes = (
  web: Web,
  hosted: HostedPerson,
  app: { readonly id: string; readonly name: string },
) =>
  Effect.gen(function* () {
    yield* openAppTab(web, hosted, app, "Tools");
    yield* web.act("list the notes", async (page) => {
      await page.getByRole("button", { name: "list", exact: true }).click();
      await page.getByRole("button", { name: "Run tool" }).click();
      await page.getByRole("region", { name: "Tool result" }).waitFor();
    });
  });
