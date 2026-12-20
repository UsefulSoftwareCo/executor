import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { everyone, groups, noGroups } from "../src/journeys/hosted-app-access.ts";
import { chooseAccess, openAppTab, openSignedIn, saveAccess, seeApp } from "./support/hosted.ts";
import { appPath, createGreeter, groupWithMember } from "./support/hosted-apps.ts";

for (const declaration of [noGroups.selfHost, noGroups.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* createGreeter(hosted);
      yield* openAppTab(web, hosted, { id: app.id, name: "Greeter" }, "Settings");
      yield* web.act("choose Selected groups", async (page) => {
        await page.getByRole("combobox", { name: "Who can use this app?" }).click();
        await page.getByRole("option", { name: "Selected groups" }).click();
      });
      yield* web.act("see the groups offered", (page) =>
        page
          .getByRole("heading", { level: 2, name: "No groups available" })
          .or(page.getByRole("checkbox").first())
          .first()
          .waitFor(),
      );
      const none = yield* web.checkpoint("no-groups");
      expect(none).toContain('link "Open Groups"');
      yield* web.act("choose Save access", (page) =>
        page.getByRole("button", { name: "Save access" }).click(),
      );
      yield* web.act("see the answer", (page) =>
        page
          .getByRole("main")
          .getByRole("alert")
          .or(page.getByRole("combobox", { name: "Who can use this app?" }).getByText("Only me"))
          .first()
          .waitFor(),
      );
      const refused = yield* web.checkpoint("refused");
      expect(refused).toContain("Choose at least one group.");
      yield* web.act("reload the page", (page) => page.reload());
      yield* web.act("see the access again", (page) =>
        page.getByRole("combobox", { name: "Who can use this app?" }).waitFor(),
      );
      const kept = yield* web.checkpoint("kept");
      expect(kept).toContain('combobox "Who can use this app?": Only me');
    }),
  );

for (const declaration of [everyone.selfHost, everyone.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* createGreeter(hosted);
      const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
      yield* openAppTab(web, hosted, { id: app.id, name: "Greeter" }, "Settings");
      yield* chooseAccess(web, "Everyone in the organization");
      yield* saveAccess(web);
      const shared = yield* web.checkpoint("shared");
      expect(shared).toContain('combobox "Who can use this app?": Everyone in the organization');
      yield* openSignedIn(web, member, appPath(hosted, app.id));
      yield* seeApp(web);
      const sees = yield* web.checkpoint("member-sees");
      expect(sees).toContain('heading "Greeter overview"');
      yield* openAppTab(web, hosted, { id: app.id, name: "Greeter" }, "Settings");
      yield* chooseAccess(web, "Only me");
      yield* saveAccess(web);
      yield* openSignedIn(web, member, appPath(hosted, app.id));
      yield* seeApp(web);
      const refused = yield* web.checkpoint("member-refused");
      expect(refused).not.toContain('heading "Greeter overview"');
    }),
  );

for (const declaration of [groups.selfHost, groups.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* createGreeter(hosted);
      const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
      yield* groupWithMember(hosted, "Kitchen", hosted.inviteeEmail);
      yield* openAppTab(web, hosted, { id: app.id, name: "Greeter" }, "Settings");
      yield* chooseAccess(web, "Selected groups");
      yield* web.act("choose the Kitchen group", (page) =>
        page.getByRole("checkbox", { name: /Kitchen/u }).click(),
      );
      yield* saveAccess(web);
      const shared = yield* web.checkpoint("shared");
      expect(shared).toContain("Kitchen");
      yield* openSignedIn(web, member, appPath(hosted, app.id));
      yield* seeApp(web);
      const sees = yield* web.checkpoint("member-sees");
      expect(sees).toContain('heading "Greeter overview"');
    }),
  );
