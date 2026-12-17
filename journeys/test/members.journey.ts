import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { invite, removeSelfHost } from "../src/journeys/members.ts";
import { openOrganizationSettings } from "./support/organization.ts";
import { organizationAccess } from "./support/people.ts";

for (const declaration of [invite.selfHost])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openOrganizationSettings(web, hosted, "members");
      yield* web.act("invite ada@example.com as an Admin", async (page) => {
        await page.getByRole("button", { name: "Add member" }).click();
        const dialog = page.getByRole("dialog", { name: "Add member" });
        await dialog.getByRole("textbox", { name: "Email" }).fill("ada@example.com");
        await dialog.getByRole("combobox", { name: "Invitation role" }).click();
        await page.getByRole("option", { name: "Admin" }).click();
        await dialog.getByRole("button", { name: /Send invitation|Create invite link/u }).click();
      });
      yield* web.act("close the invitation", (page) =>
        page.getByRole("dialog").getByRole("button", { name: "Done" }).click(),
      );
      yield* web.act("see the invitation", (page) =>
        page.getByRole("dialog").waitFor({ state: "detached" }),
      );
      const invited = yield* web.checkpoint("invited");
      expect(invited).toContain("ada@example.com");
      yield* web.act("revoke the invitation", async (page) => {
        await page
          .getByRole("button", { name: /Revoke/u })
          .first()
          .click();
        const confirm = page.getByRole("dialog").getByRole("button", { name: /Revoke/u });
        await confirm.click();
      });
      yield* web.act("see the answer", (page) =>
        page.getByRole("dialog").waitFor({ state: "detached" }),
      );
      const revoked = yield* web.checkpoint("revoked");
      expect(revoked).not.toContain("ada@example.com");
    }),
  );

journey(removeSelfHost, ({ web, hosted }) =>
  Effect.gen(function* () {
    const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
    yield* openOrganizationSettings(web, hosted, "members");
    yield* web.act("see the member", (page) =>
      page.getByRole("row", { name: /Lab Member/u }).waitFor(),
    );
    const listed = yield* web.checkpoint("member");
    expect(listed).toContain(member.email);
    yield* web.act("remove the member", async (page) => {
      await page.getByRole("button", { name: "Remove Lab Member" }).click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: /Remove/u })
        .last()
        .click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await page.getByRole("row", { name: /Lab Member/u }).waitFor({ state: "detached" });
    });
    const removed = yield* web.checkpoint("removed");
    expect(removed).not.toContain(member.email);
    expect(yield* organizationAccess(member)).not.toBe(200);
  }),
);
