import { Effect } from "effect";
import type { JourneyStepFailed } from "@executor-js/lab";
import type { Page } from "playwright";
import type { HostedVisitor as HostedPerson } from "../../src/implementation/harness.ts";
import { openSignedIn } from "./hosted.ts";

interface Web {
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
}

export const openOrganizationSettings = (web: Web, person: HostedPerson) =>
  openSignedIn(web, person, `/org/${person.organization?.slug ?? ""}/organization`);

export const openGroups = (web: Web, person: HostedPerson) =>
  openSignedIn(web, person, `/org/${person.organization?.slug ?? ""}/groups`);

export const askToDeleteOrganization = (web: Web, person: HostedPerson) =>
  Effect.gen(function* () {
    yield* openOrganizationSettings(web, person);
    yield* web.act("ask to delete the organization", async (page) => {
      await page.getByRole("button", { name: "Delete organization" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("An owner can restore the organization for 14 days").waitFor();
    });
  });

export const confirmDeletion = (web: Web, person: HostedPerson) =>
  web.act("confirm with the organization URL", async (page) => {
    const dialog = page.getByRole("dialog");
    await dialog
      .getByRole("textbox", { name: "Confirm organization URL" })
      .fill(person.organization?.slug ?? "");
    await dialog.getByRole("button", { name: "Delete organization" }).click();
    await dialog.waitFor({ state: "detached" });
  });
