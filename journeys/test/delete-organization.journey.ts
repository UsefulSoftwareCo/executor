import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { ownerOnlyCloud } from "../src/journeys/delete-organization.ts";
import { openOrganizationSettings } from "./support/organization.ts";

journey(ownerOnlyCloud, ({ web, hosted }) =>
  Effect.gen(function* () {
    const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
    yield* openOrganizationSettings(web, member);
    yield* web.act("move to the unavailable Delete organization", async (page) => {
      await page
        .locator("[data-disabled-reason]")
        .filter({ has: page.getByRole("button", { name: "Delete organization" }) })
        .focus();
      await page.getByRole("tooltip").waitFor();
    });
    const refused = yield* web.checkpoint("refused");
    expect(refused).toContain("Only an organization owner can delete the organization.");
  }),
);
