import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { manageSelfHost, oldAddressSelfHost, pastExpirySelfHost } from "../src/journeys/tokens.ts";
import { openSignedIn } from "./support/hosted.ts";
import { tokenStatus } from "./support/people.ts";

journey(manageSelfHost, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* openSignedIn(web, hosted, "/account/tokens");
    yield* web.act("create a token named Nightly report for the organization", async (page) => {
      await page.getByRole("button", { name: "Create token" }).first().click();
      const dialog = page.getByRole("dialog", { name: "Create token" });
      await dialog.getByRole("textbox", { name: "Name" }).fill("Nightly report");
      await dialog.getByRole("combobox", { name: "Scope" }).click();
      await page.getByRole("option", { name: "Lab" }).click();
      await dialog.getByRole("button", { name: "Create token" }).click();
      await page.getByRole("dialog", { name: "Save your token" }).waitFor();
    });
    const shown = yield* web.checkpoint("shown");
    expect(shown).toContain("Save your token");
    const token = yield* web.read("read the new token", (page) =>
      page.getByRole("textbox", { name: "New token" }).inputValue(),
    );
    expect(yield* tokenStatus(hosted, token)).toBe(200);
    yield* web.act("close the dialog", async (page) => {
      await page.getByRole("button", { name: "Done" }).click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
    });
    const listed = yield* web.checkpoint("listed");
    expect(listed).toContain("Nightly report");
    yield* web.act("revoke the token", async (page) => {
      await page.getByRole("button", { name: "Revoke Nightly report" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Revoke token" }).click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
    });
    const revoked = yield* web.checkpoint("revoked");
    expect(revoked).not.toContain('button "Revoke Nightly report"');
    expect(yield* tokenStatus(hosted, token)).toBe(401);
  }),
);

journey(pastExpirySelfHost, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* openSignedIn(web, hosted, "/account/tokens");
    yield* web.act("ask for a token that expired in 2020", async (page) => {
      await page.getByRole("button", { name: "Create token" }).first().click();
      const dialog = page.getByRole("dialog", { name: "Create token" });
      await dialog.getByRole("textbox", { name: "Name" }).fill("Last year");
      await dialog.getByLabel("Expires").fill("2020-01-01T09:00");
      await dialog.getByRole("button", { name: "Create token" }).click();
      await dialog
        .getByRole("alert")
        .or(page.getByRole("dialog", { name: "Save your token" }))
        .first()
        .waitFor();
    });
    const refused = yield* web.checkpoint("refused");
    expect(refused).toContain("future");
    yield* web.act("cancel", async (page) => {
      await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
    });
    const unchanged = yield* web.checkpoint("unchanged");
    expect(unchanged).not.toContain("Last year");
  }),
);

journey(oldAddressSelfHost, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* openSignedIn(web, hosted, `/org/${hosted.organization?.slug ?? ""}/api-keys`);
    yield* web.act("see the Tokens page", (page) =>
      page.getByRole("heading", { level: 1, name: "Tokens" }).waitFor(),
    );
    yield* web.checkpoint("tokens");
    const address = yield* web.read("read the address", async (page) => new URL(page.url()));
    expect(`${address.pathname}${address.search}`).toBe(
      `/account/tokens?organization=${hosted.organization?.slug ?? ""}`,
    );
  }),
);
