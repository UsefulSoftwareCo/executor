import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { accountMenu } from "../src/journeys/fork-account-menu.ts";
import { openSignedIn } from "./support/hosted.ts";

const occurrences = (text: string, needle: string) => text.split(needle).length - 1;

for (const declaration of [accountMenu.selfHost, accountMenu.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openSignedIn(web, hosted);
      yield* web.act("open the account menu", async (page) => {
        await page.getByRole("button", { name: /^Account: / }).click();
        await page.getByRole("menuitem", { name: "Sign out" }).waitFor();
      });
      const opened = yield* web.checkpoint("opened");
      expect(occurrences(opened, 'menuitem "Account settings"')).toBe(1);
      expect(opened).toContain('group "Theme"');
      expect(opened).toContain('menuitem "Sign out"');
      yield* web.act("choose Account settings", async (page) => {
        await page.getByRole("menuitem", { name: "Account settings" }).click();
        await page.getByRole("textbox", { name: "Name" }).waitFor();
      });
      const settings = yield* web.checkpoint("settings");
      expect(settings).toContain('textbox "Name"');
    }),
  );
