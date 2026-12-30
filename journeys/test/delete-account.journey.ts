import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { previewCloud, soleOwnerCloud } from "../src/journeys/delete-account.ts";
import { openSignedIn } from "./support/hosted.ts";

journey(previewCloud, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* openSignedIn(web, hosted, "/account/profile");
    yield* web.act("see what happens to your organizations", (page) =>
      page.getByRole("list", { name: "What happens to your organizations" }).waitFor(),
    );
    const preview = yield* web.checkpoint("preview");
    expect(preview).toContain("listitem: <team> Deleted, with everything in it");
    yield* web.act("open Delete account", async (page) => {
      await page.getByRole("button", { name: "Delete account" }).click();
      await page.getByRole("dialog", { name: "Delete your account?" }).waitFor();
    });
    const confirm = yield* web.checkpoint("confirm");
    expect(confirm).toContain("You are signed out everywhere.");
  }),
);

journey(soleOwnerCloud, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
    yield* openSignedIn(web, hosted, "/account/profile");
    yield* web.act("move to the unavailable Delete account", async (page) => {
      await page
        .locator("[data-disabled-reason]")
        .filter({ has: page.getByRole("button", { name: "Delete account" }) })
        .focus();
      await page.getByRole("tooltip").waitFor();
    });
    const blocked = yield* web.checkpoint("blocked");
    expect(blocked).toContain("Delete the organizations you are the only owner of first.");
  }),
);
