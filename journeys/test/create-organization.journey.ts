import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { blankCloud, nameCloud } from "../src/journeys/create-organization.ts";
import { signUpInBrowser } from "./support/people.ts";

journey(nameCloud, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* signUpInBrowser(web, hosted);
    yield* web.act("skip the passkey", async (page) => {
      await page.getByRole("button", { name: "Not now" }).click();
      await page.getByText("Create your team").first().waitFor();
    });
    yield* web.checkpoint("form");
    yield* web.act(`name the team Lab ${hosted.unique}`, async (page) => {
      await page.getByRole("textbox", { name: "Team name" }).fill(`Lab ${hosted.unique}`);
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByText("Create your team").first().waitFor({ state: "detached" });
    });
    yield* web.checkpoint("setup");
    const address = yield* web.read("read the address", async (page) => new URL(page.url()));
    expect(address.pathname.startsWith(`/org/lab-${hosted.unique}/setup`)).toBe(true);
  }),
);

journey(blankCloud, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* signUpInBrowser(web, hosted);
    yield* web.act("skip the passkey", async (page) => {
      await page.getByRole("button", { name: "Not now" }).click();
      await page.getByText("Create your team").first().waitFor();
    });
    yield* web.act("create a team with a blank name", async (page) => {
      await page.getByRole("textbox", { name: "Team name" }).fill("   ");
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("alert").waitFor();
    });
    const refused = yield* web.checkpoint("refused");
    expect(refused).toContain("Enter a team name.");
    yield* web.act("reload", async (page) => {
      await page.reload();
      await page.getByText("Create your team").first().waitFor();
    });
    yield* web.checkpoint("still-new");
  }),
);
