import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import {
  noAccess,
  noOrganizationSelfHost,
  switchCloud,
} from "../src/journeys/switch-organization.ts";
import { openSignedIn, signInWithPassword } from "./support/hosted.ts";
import { createOrganization, removeFromOrganization } from "./support/people.ts";

for (const declaration of [noAccess.selfHost, noAccess.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openSignedIn(web, hosted, "/org/no-such-organization/groups");
      yield* web.act("see the answer", (page) =>
        page.getByRole("heading", { name: "Organization unavailable" }).waitFor(),
      );
      const tree = yield* web.checkpoint("refused");
      expect(tree).not.toContain('heading "Groups"');
      const narrow = yield* web.read("fold the side bar", async (page) => {
        await page.setViewportSize({ width: 900, height: 700 });
        await page.getByRole("button", { name: "Expand sidebar" }).waitFor();
        const retry = page.getByRole("button", { name: "Retry organization" });
        await retry.waitFor();
        const words = (await retry.innerText()).trim();
        return retry.evaluate(
          (button, words) => ({
            cutOff: button.scrollWidth > button.clientWidth,
            pictures: [...button.querySelectorAll("svg")].filter((icon) => icon.checkVisibility())
              .length,
            words,
          }),
          words,
        );
      });
      expect(narrow).toEqual({ cutOff: false, pictures: 1, words: "" });
    }),
  );

journey(switchCloud, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* createOrganization(hosted, `Second ${hosted.unique}`, `second-${hosted.unique}`);
    yield* openSignedIn(web, hosted, `/org/${hosted.organization?.slug ?? ""}/groups`);
    yield* web.act("choose the second organization in the switcher", async (page) => {
      await page.getByRole("button", { name: /^Organization: /u }).click();
      await page.getByRole("menuitemradio", { name: `Second ${hosted.unique}` }).click();
      await page.getByRole("heading", { level: 1, name: /^Apps/u }).waitFor();
    });
    const address = yield* web.read("read the address", async (page) => new URL(page.url()));
    yield* web.act(
      "open the chosen organization's Groups, which lists nothing provisioned",
      async (page) => {
        await page.goto(`${hosted.url}${address.pathname.replace(/\/apps$/u, "/groups")}`);
        await page.getByRole("heading", { level: 1, name: "Groups" }).waitFor();
      },
    );
    const switched = yield* web.checkpoint("switched");
    expect(switched).toContain('button "Organization: Second <unique>"');
    expect(address.pathname).toBe(`/org/second-${hosted.unique}/apps`);
  }),
);

journey(noOrganizationSelfHost, ({ web, hosted }) =>
  Effect.gen(function* () {
    const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
    yield* removeFromOrganization(hosted, member.email);
    yield* signInWithPassword(web, member);
    yield* web.act("see the answer", (page) =>
      page
        .getByRole("alert")
        .or(page.getByRole("navigation", { name: "Main navigation" }))
        .first()
        .waitFor(),
    );
    const refused = yield* web.checkpoint("no-access");
    expect(refused).not.toContain("Main navigation");
    expect(refused).toContain(
      "Access was denied. Check your invitation or contact an administrator.",
    );
  }),
);
