import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { currentCloud, memberCloud } from "../src/journeys/billing.ts";
import { openSignedIn } from "./support/hosted.ts";

journey(currentCloud, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* openSignedIn(web, hosted, `/org/${hosted.organization?.slug ?? ""}/billing`);
    yield* web.act("see the plans", (page) =>
      page
        .getByRole("heading", { level: 2, name: "Free" })
        .or(page.getByRole("alert"))
        .first()
        .waitFor(),
    );
    const plans = yield* web.checkpoint("plans");
    expect(plans).toContain('button "Current plan" [disabled]');
    expect(plans).toContain('button "Start 14-day trial"');
  }),
);

journey(memberCloud, ({ web, hosted }) =>
  Effect.gen(function* () {
    const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
    yield* openSignedIn(web, member, `/org/${hosted.organization?.slug ?? ""}/billing`);
    yield* web.act("move to the unavailable Change plan", async (page) => {
      await page
        .locator("[data-disabled-reason]")
        .filter({ has: page.getByRole("button", { name: "Change plan" }) })
        .focus();
      await page.getByRole("tooltip").waitFor();
    });
    const refused = yield* web.checkpoint("refused");
    expect(refused).toContain("Only organization owners and admins can change the billing plan.");
  }),
);
