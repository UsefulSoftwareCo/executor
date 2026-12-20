import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { iconSelfHost, rename, url } from "../src/journeys/organization-settings.ts";
import { openOrganizationSettings } from "./support/organization.ts";

for (const declaration of [rename.selfHost])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openOrganizationSettings(web, hosted);
      yield* web.act("rename the organization", async (page) => {
        await page.getByRole("textbox", { name: "Organization name" }).fill("Acme Research");
        await page.getByRole("button", { name: "Save" }).first().click();
      });
      yield* web.act("see it saved", (page) =>
        page.getByRole("status").filter({ hasText: "Saved" }).first().waitFor(),
      );
      const tree = yield* web.checkpoint("renamed");
      expect(tree).toContain('textbox "Organization name": Acme Research');
    }),
  );

for (const declaration of [url.selfHost])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openOrganizationSettings(web, hosted);
      const field = (page: Parameters<Parameters<typeof web.act>[1]>[0]) =>
        page.getByRole("textbox", { name: "Organization URL" });
      yield* web.act("enter a handle with capitals and spaces and save it", async (page) => {
        await field(page).fill("Acme Team");
        await page.getByRole("button", { name: "Save" }).last().click();
      });
      yield* web.act("see the handle still in the field", (page) => field(page).waitFor());
      const refused = yield* web.checkpoint("refused");
      expect(refused).not.toContain("status: Saved");
      const validity = yield* web.read("read whether the browser refused the handle", (page) =>
        field(page).evaluate((input) =>
          input instanceof HTMLInputElement ? input.validity.patternMismatch : false,
        ),
      );
      expect(validity).toBe(true);
      const address = yield* web.read(
        "read the address",
        async (page) => new URL(page.url()).pathname,
      );
      expect(address).not.toContain("acme");
      yield* web.act("enter a valid handle and save", async (page) => {
        await field(page).fill("acme-team");
        await page.getByRole("button", { name: "Save" }).last().click();
      });
      yield* web.act("see the new address", (page) => page.waitForURL(/\/org\/acme-team\//u));
      yield* web.act("see the page at its new address", (page) =>
        page.getByRole("textbox", { name: "Organization URL" }).waitFor(),
      );
      const changed = yield* web.checkpoint("changed");
      expect(changed).toContain('textbox "Organization URL": acme-team');
    }),
  );

const redSquare =
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGO4YGBAEmIY1TCqYfhqAAA+XjAQexaBIwAAAABJRU5ErkJggg==";

journey(iconSelfHost, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* openOrganizationSettings(web, hosted);
    const iconForm = (page: Parameters<Parameters<typeof web.act>[1]>[0]) =>
      page
        .locator("form")
        .filter({ has: page.getByRole("heading", { name: "Organization icon" }) });
    yield* web.act("choose an image and save it", async (page) => {
      await iconForm(page)
        .locator('input[type="file"]')
        .setInputFiles({
          name: "red.png",
          mimeType: "image/png",
          buffer: Buffer.from(redSquare, "base64"),
        });
      await iconForm(page).getByText("Icon selected").waitFor();
      await iconForm(page).getByRole("button", { name: "Save" }).click();
      await iconForm(page).getByRole("status").filter({ hasText: "Saved" }).waitFor();
    });
    yield* web.act("reload", (page) => page.reload());
    yield* web.act("see the organization menu", (page) =>
      page.getByRole("button", { name: /^Organization: / }).waitFor(),
    );
    const uploaded = yield* web.checkpoint("uploaded");
    expect(uploaded).toContain("Remove icon");
    yield* web.act("remove the icon and save", async (page) => {
      await iconForm(page).getByRole("button", { name: "Remove icon" }).focus();
      await page.keyboard.press("Enter");
      await iconForm(page).getByRole("button", { name: "Save" }).click();
      await iconForm(page).getByRole("status").filter({ hasText: "Saved" }).waitFor();
    });
    const removed = yield* web.checkpoint("removed");
    expect(removed).not.toContain("Remove icon");
  }),
);
