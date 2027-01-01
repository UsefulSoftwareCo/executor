import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { eraseCloud, restoreCloud } from "../src/journeys/restore-organization.ts";
import { openSignedIn } from "./support/hosted.ts";
import { askToDeleteOrganization, confirmDeletion } from "./support/organization.ts";

journey(restoreCloud, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* askToDeleteOrganization(web, hosted);
    const asked = yield* web.checkpoint("asked");
    expect(asked).toContain("An owner can restore the organization for 14 days");
    yield* confirmDeletion(web, hosted);
    yield* openSignedIn(web, hosted, "/account/profile");
    yield* web.act("see the deleted organization", (page) =>
      page.getByRole("list", { name: "Deleted organizations" }).waitFor(),
    );
    const deleted = yield* web.checkpoint("deleted");
    expect(deleted).toContain("You can restore it until");
    yield* web.act("restore it", async (page) => {
      await page.getByRole("button", { name: "Restore " }).click();
      await page.waitForURL(`**/org/${hosted.organization?.slug ?? ""}/apps`);
    });
    yield* web.act("go back to the profile", async (page) => {
      await page.goBack();
      await page.getByRole("list", { name: "What happens to your organizations" }).waitFor();
    });
    const restored = yield* web.checkpoint("restored");
    expect(restored).toContain("listitem: <team> Deleted, with everything in it");
    expect(restored).not.toContain("Deleted organizations");
  }),
);

journey(eraseCloud, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* askToDeleteOrganization(web, hosted);
    yield* confirmDeletion(web, hosted);
    yield* openSignedIn(web, hosted, "/account/profile");
    yield* web.act("type another URL into Erase now", async (page) => {
      await page.getByRole("button", { name: "Erase now" }).click();
      await page
        .getByRole("dialog")
        .getByRole("textbox", { name: "Confirm organization URL" })
        .fill("another-organization");
    });
    const confirm = yield* web.checkpoint("confirm");
    expect(confirm).toContain("The organization can't be restored, by you or by us.");
    expect(confirm).toContain('button "Erase now" [disabled]');
    yield* web.act("type its own URL", async (page) => {
      const dialog = page.getByRole("dialog");
      await dialog
        .getByRole("textbox", { name: "Confirm organization URL" })
        .fill(hosted.organization?.slug ?? "");
      await dialog.getByRole("button", { name: "Erase now" }).click();
      await dialog.waitFor({ state: "detached" });
      for (const name of ["Deleted organizations", "What happens to your organizations"])
        await page.getByRole("list", { name }).waitFor({ state: "detached" });
    });
    const erased = yield* web.checkpoint("erased");
    expect(erased).not.toContain("Deleted organizations");
    yield* web.act("reload the profile", async (page) => {
      await page.reload();
      await page.getByRole("button", { name: "Delete account" }).waitFor();
    });
    const reloaded = yield* web.checkpoint("reloaded");
    expect(reloaded).not.toContain("Deleted organizations");
  }),
);
