import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { manage, memberRefused } from "../src/journeys/groups.ts";
import { openGroups } from "./support/organization.ts";

for (const declaration of [manage.selfHost, manage.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openGroups(web, hosted);
      yield* web.act("create a group named Engineering", async (page) => {
        await page.getByRole("button", { name: "Create group" }).first().click();
        const dialog = page.getByRole("dialog", { name: "Create group" });
        await dialog.getByRole("textbox", { name: "Group name" }).fill("Engineering");
        await dialog.getByRole("button", { name: "Create group" }).click();
        await dialog.waitFor({ state: "detached" });
      });
      yield* web.act("open the new group", (page) =>
        page.getByRole("link", { name: /^Engineering/u }).click(),
      );
      yield* web.act("see the group", (page) =>
        page.getByRole("button", { name: "Edit group" }).waitFor(),
      );
      yield* web.checkpoint("created");
      yield* web.act("add this person", async (page) => {
        await page
          .getByRole("button", { name: /Add members/u })
          .first()
          .click();
        await page.getByRole("checkbox", { name: `Include ${hosted.email}` }).check();
        await page.getByRole("dialog").getByRole("button", { name: "Save group" }).click();
        await page.getByRole("dialog").waitFor({ state: "detached" });
      });
      const added = yield* web.checkpoint("member-added");
      expect(added).toContain(hosted.product === "cloud" ? "<person>" : "person@example.com");
      yield* web.act("delete the group", async (page) => {
        await page
          .getByRole("button", { name: /Delete group/u })
          .first()
          .click();
        await page
          .getByRole("dialog")
          .getByRole("button", { name: /Delete/u })
          .last()
          .click();
      });
      yield* web.act("see the groups list", (page) =>
        page.getByRole("heading", { level: 1, name: "Groups" }).waitFor(),
      );
      const deleted = yield* web.checkpoint("deleted");
      expect(deleted).not.toContain("Engineering");
    }),
  );

for (const declaration of [memberRefused.selfHost, memberRefused.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
      yield* openGroups(web, member);
      yield* web.act("see the Groups page", (page) =>
        page.getByRole("heading", { level: 1, name: "Groups" }).waitFor(),
      );
      const refused = yield* web.checkpoint("refused");
      expect(refused).toContain("An organization admin can create groups.");
      expect(refused).toContain('button "Create group" [disabled]');
    }),
  );
