import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { addCloud, promptCloud, refusedCloud } from "../src/journeys/passkeys.ts";
import { openSignedIn } from "./support/hosted.ts";
import { savedPasskeyUserNames, signUpInBrowser, virtualAuthenticator } from "./support/people.ts";

journey(promptCloud, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* signUpInBrowser(web, hosted);
    const offered = yield* web.checkpoint("offered");
    expect(offered).toContain('button "Create a passkey"');
    yield* web.act("choose Not now", async (page) => {
      await page.getByRole("button", { name: "Not now" }).click();
      await page.getByRole("button", { name: "Not now" }).waitFor({ state: "detached" });
    });
    const skipped = yield* web.checkpoint("skipped");
    expect(skipped).toContain("Create your team");
  }),
);

journey(refusedCloud, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* virtualAuthenticator(web, false);
    yield* signUpInBrowser(web, hosted);
    yield* web.act("create a passkey", async (page) => {
      await page.getByRole("button", { name: "Create a passkey" }).click();
      await page
        .getByRole("alert")
        .or(page.getByText("Create your team").first())
        .first()
        .waitFor();
    });
    const failed = yield* web.checkpoint("not-added");
    expect(failed).toContain("Passkey was not added. Try again or choose Not now to continue.");
  }),
);

journey(addCloud, ({ web, hosted }) =>
  Effect.gen(function* () {
    const device = yield* virtualAuthenticator(web, true);
    yield* openSignedIn(web, hosted, "/account/security");
    yield* web.act("add a passkey", async (page) => {
      await page.getByRole("button", { name: "Add passkey" }).click();
      await page
        .getByRole("list", { name: "Passkeys" })
        .or(page.getByRole("alert"))
        .first()
        .waitFor();
    });
    const added = yield* web.checkpoint("added");
    expect(added).toContain('button "Remove Passkey"');
    expect(yield* savedPasskeyUserNames(web, device)).toEqual([hosted.email]);
  }),
);
