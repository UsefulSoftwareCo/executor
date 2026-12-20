import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { invalidCloud } from "../src/journeys/email-preferences.ts";

const forged = `${"a".repeat(24)}.${"b".repeat(43)}`;

journey(invalidCloud, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* web.act("open an unsubscribe link Executor did not sign", async (page) => {
      await page.goto(`${hosted.url}/email/unsubscribe#${forged}`);
      await page.getByRole("button", { name: "Unsubscribe" }).waitFor();
    });
    yield* web.checkpoint("offered");
    yield* web.act("unsubscribe", async (page) => {
      await page.getByRole("button", { name: "Unsubscribe" }).click();
      await page.getByRole("button", { name: "Unsubscribe" }).waitFor({ state: "detached" });
    });
    const invalid = yield* web.checkpoint("invalid");
    expect(invalid).toContain("This link is not valid");
  }),
);
