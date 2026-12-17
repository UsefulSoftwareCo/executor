import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import {
  archive,
  consent,
  frontPage,
  list,
  ownerOnly,
  tokenScope,
  unarchive,
} from "../src/journeys/fork-organization-archive.ts";
import { openSignedIn } from "./support/hosted.ts";
import { createOrganization, setOrganizationArchived } from "./support/people.ts";
import { openOrganizationSettings } from "./support/organization.ts";

const secondOrganization = (hosted: { readonly product: string; readonly unique: string }) =>
  hosted.product === "cloud"
    ? { name: `Second ${hosted.unique}`, slug: `second-${hosted.unique}` }
    : { name: "Second", slug: "second" };

const banner = (page: import("playwright").Page) =>
  page.getByRole("status").filter({ hasText: "is archived" });

for (const declaration of [archive.selfHost])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const second = secondOrganization(hosted);
      yield* createOrganization(hosted, second.name, second.slug);
      yield* openOrganizationSettings(web, hosted);
      yield* web.act("archive the organization and confirm", async (page) => {
        await page.getByRole("button", { name: "Archive organization" }).click();
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "Archive organization" })
          .click();
        await banner(page).waitFor();
        await page.getByRole("button", { name: "Unarchive organization" }).waitFor();
      });
      const archived = yield* web.checkpoint("archived");
      expect(archived).toContain("is archived");
      expect(archived).toContain('button "Unarchive organization"');

      yield* web.act("open the organization menu", async (page) => {
        await page.getByRole("button", { name: /^Organization: / }).click();
        await page.getByRole("menuitem", { name: "All organizations" }).waitFor();
      });
      const menu = yield* web.checkpoint("menu");
      expect(menu.split('menuitemradio "').length - 1).toBe(1);
      expect(menu).toMatch(/menuitemradio "Second( <unique>)?"/u);
      expect(menu).toContain('menuitem "All organizations"');
      yield* web.act("close the organization menu", (page) => page.keyboard.press("Escape"));

      yield* web.act("open the front page, which restores the last organization", async (page) => {
        await page.goto(`${hosted.url}/`);
        await page.getByRole("heading", { level: 1, name: "Home" }).waitFor();
      });
      const landed = yield* web.read("read the address", async (page) => new URL(page.url()));
      expect(landed.pathname).toBe(`/org/${second.slug}`);

      yield* web.act("open the command bar", async (page) => {
        await page.getByRole("button", { name: "Search" }).click();
        await page.getByRole("listbox").waitFor();
      });
      const commands = yield* web.read("read the command bar's entries", (page) =>
        page.getByRole("option").allTextContents(),
      );
      expect(commands.some((command) => command.startsWith("Switch to"))).toBe(false);
    }),
  );

for (const declaration of [unarchive.selfHost])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* setOrganizationArchived(hosted, true);
      yield* openOrganizationSettings(web, hosted);
      yield* web.act("see the archived banner", (page) => banner(page).waitFor());
      yield* web.act("unarchive the organization", async (page) => {
        await page.getByRole("button", { name: "Unarchive organization" }).click();
        await banner(page).waitFor({ state: "detached" });
        await page.getByRole("button", { name: "Archive organization" }).waitFor();
      });
      const unarchived = yield* web.checkpoint("unarchived");
      expect(unarchived).not.toContain("is archived");
      expect(unarchived).toContain('button "Archive organization"');
    }),
  );

for (const declaration of [ownerOnly.selfHost, ownerOnly.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
      yield* openOrganizationSettings(web, member);
      yield* web.act("move to the unavailable Archive organization", async (page) => {
        await page
          .locator("[data-disabled-reason]")
          .filter({ has: page.getByRole("button", { name: "Archive organization" }) })
          .focus();
        await page.getByRole("tooltip").waitFor();
      });
      const refused = yield* web.checkpoint("refused");
      expect(refused).toContain(
        "Only an organization owner can archive or unarchive the organization.",
      );
      expect(refused).not.toContain("is archived");
    }),
  );

for (const declaration of [list.selfHost, list.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const second = secondOrganization(hosted);
      yield* createOrganization(hosted, second.name, second.slug);
      yield* setOrganizationArchived(hosted, true);
      yield* openSignedIn(web, hosted, `/org/${second.slug}/settings`);
      yield* web.act("choose All organizations in the organization menu", async (page) => {
        await page.getByRole("button", { name: /^Organization: / }).click();
        await page.getByRole("menuitem", { name: "All organizations" }).click();
        await page.getByRole("heading", { level: 1, name: "Organizations" }).waitFor();
      });
      const listed = yield* web.checkpoint("listed");
      expect(listed).toContain('region "Active"');
      expect(listed).toContain('region "Archived"');
      yield* web.act("open the archived organization from the list", async (page) => {
        await page
          .getByRole("region", { name: "Archived" })
          .getByRole("link", { name: /^Open / })
          .click();
        await banner(page).waitFor();
      });
      const address = yield* web.read("read the address", async (page) => new URL(page.url()));
      expect(address.pathname).toBe(`/org/${hosted.organization?.slug ?? ""}`);
    }),
  );

const pathOf = (url: string) => {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
};

const archiveAfterRemembered = (
  web: Parameters<typeof openSignedIn>[0],
  hosted: Parameters<typeof openSignedIn>[1],
) =>
  Effect.gen(function* () {
    yield* openSignedIn(web, hosted, `/org/${hosted.organization?.slug ?? ""}`);
    yield* web.act("see the organization's home", (page) =>
      page.getByRole("heading", { level: 1, name: "Home" }).waitFor(),
    );
    yield* setOrganizationArchived(hosted, true);
  });

for (const declaration of [consent.selfHost, consent.cloud])
  journey(declaration, ({ client, hosted, web }) =>
    Effect.gen(function* () {
      const second = secondOrganization(hosted);
      yield* createOrganization(hosted, second.name, second.slug);
      yield* setOrganizationArchived(hosted, true);
      yield* openSignedIn(web, hosted, pathOf(yield* client.authorizationUrl()));
      yield* web.act("see the client's sign-in", (page) =>
        page.getByRole("heading", { level: 1, name: "Connect to Executor" }).waitFor(),
      );
      const shown = yield* web.checkpoint("consent");
      expect(shown).toContain(second.name === "Second" ? "Second" : "Second <unique>");
      expect(shown).not.toMatch(/\bLab\b|<team>/u);
      expect(shown).not.toContain('combobox "Organization"');
    }),
  );

for (const declaration of [tokenScope.selfHost, tokenScope.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const second = secondOrganization(hosted);
      yield* createOrganization(hosted, second.name, second.slug);
      yield* archiveAfterRemembered(web, hosted);
      yield* openSignedIn(web, hosted, "/account/tokens");
      yield* web.act("open the scope choices of a new token", async (page) => {
        await page.getByRole("button", { name: "Create token" }).first().click();
        await page.getByRole("dialog", { name: "Create token" }).waitFor();
        await page.getByRole("combobox", { name: "Scope" }).click();
        await page.getByRole("listbox").waitFor();
      });
      const scopes = yield* web.checkpoint("scopes");
      expect(scopes).toContain('option "Full account"');
      expect(scopes).toMatch(/option "Second( <unique>)?"/u);
      expect(scopes).not.toMatch(/option "(Lab|<team>)"/u);
    }),
  );

for (const declaration of [frontPage.selfHost, frontPage.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const second = secondOrganization(hosted);
      yield* createOrganization(hosted, second.name, second.slug);
      yield* archiveAfterRemembered(web, hosted);
      yield* openSignedIn(web, hosted, "/account/tokens");
      yield* web.act("follow the brand link to the front page", async (page) => {
        await page.getByRole("link", { name: "executor", exact: true }).first().click();
        await page.getByRole("heading", { level: 1, name: "Home" }).waitFor();
      });
      const opened = yield* web.checkpoint("opened");
      expect(opened).not.toContain("is archived");
      const address = yield* web.read("read the address", async (page) => new URL(page.url()));
      expect(address.pathname).toBe(`/org/${second.slug}`);
    }),
  );
