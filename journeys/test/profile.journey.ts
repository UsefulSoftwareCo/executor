import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { organizationsCloud, rename } from "../src/journeys/profile.ts";
import { openSignedIn } from "./support/hosted.ts";

for (const declaration of [rename.selfHost, rename.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openSignedIn(web, hosted, "/account/profile");
      yield* web.act("save the name Ada Lovelace", async (page) => {
        await page.getByRole("textbox", { name: "Name" }).fill("Ada Lovelace");
        await page.getByRole("button", { name: "Save" }).click();
        await page.getByRole("status").filter({ hasText: "Saved" }).waitFor();
      });
      yield* web.checkpoint("saved");
      yield* web.act("reload", (page) => page.reload());
      yield* web.act("see the account menu", (page) =>
        page.getByRole("button", { name: /^Account: / }).waitFor(),
      );
      const reloaded = yield* web.checkpoint("reloaded");
      expect(reloaded).toContain('button "Account: Ada Lovelace"');
    }),
  );

journey(organizationsCloud, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* openSignedIn(web, hosted, "/account/profile");
    yield* web.act("see your organizations", (page) =>
      page.getByRole("list", { name: "Your organizations", exact: true }).waitFor(),
    );
    const listed = yield* web.checkpoint("listed");
    expect(listed).toContain("<team>");
    yield* web.act("open the team", (page) =>
      page
        .getByRole("list", { name: "Your organizations", exact: true })
        .getByRole("link", { name: /Open/u })
        .click(),
    );
    yield* web.act("see its Apps page", (page) =>
      page.getByRole("heading", { level: 1, name: /^Apps/u }).waitFor(),
    );
    const address = yield* web.read("read the address", async (page) => new URL(page.url()));
    yield* web.act("open the team's Groups, which lists nothing provisioned", async (page) => {
      await page.goto(`${hosted.url}/org/${hosted.organization?.slug ?? ""}/groups`);
      await page
        .getByRole("heading", { level: 1, name: "Groups" })
        .or(page.getByRole("heading", { name: "Organization unavailable" }))
        .first()
        .waitFor();
    });
    const opened = yield* web.checkpoint("opened");
    expect(opened).toContain('button "Organization: <team>"');
    expect(address.pathname).toBe(`/org/${hosted.organization?.slug ?? ""}/apps`);
  }),
);
