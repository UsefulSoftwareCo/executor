import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { activate, overtaken, copy, nameTaken, prompt } from "../src/journeys/hosted-manage-app.ts";
import { appsPath, openAppTab, openSignedIn } from "./support/hosted.ts";
import { commitToAppNamed, createGreeter, greeter } from "./support/hosted-apps.ts";

for (const declaration of [nameTaken.selfHost, nameTaken.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* createGreeter(hosted, "Welcomer");
      const app = yield* createGreeter(hosted);
      yield* openAppTab(web, hosted, { id: app.id, name: "Greeter" }, "Settings");
      yield* web.act("choose Rename", (page) =>
        page.getByRole("button", { name: "Rename" }).click(),
      );
      yield* web.act("type the other app's name", (page) =>
        page.getByRole("dialog").getByRole("textbox", { name: "App name" }).fill("Welcomer"),
      );
      yield* web.act("choose Save name", (page) =>
        page.getByRole("button", { name: "Save name" }).click(),
      );
      yield* web.act("see an answer", (page) =>
        page
          .getByRole("dialog")
          .getByRole("alert")
          .or(page.getByRole("heading", { name: "Welcomer overview" }))
          .first()
          .waitFor(),
      );
      yield* web.checkpoint("refused");
      yield* web.act("reload the page", (page) => page.reload());
      yield* web.act("see the settings again", (page) =>
        page.getByRole("button", { name: "Rename" }).waitFor(),
      );
      const kept = yield* web.checkpoint("kept");
      expect(kept).toContain('heading "Greeter overview"');
    }),
  );

for (const declaration of [copy.selfHost, copy.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* createGreeter(hosted);
      yield* app.deploy;
      yield* openAppTab(web, hosted, { id: app.id, name: "Greeter" }, "Settings");
      yield* web.act("choose Make a copy", (page) =>
        page.getByRole("button", { name: "Make a copy" }).click(),
      );
      yield* web.act("name the copy", (page) =>
        page.getByRole("dialog").getByRole("textbox").first().fill("Greeter copy"),
      );
      yield* web.act("confirm the copy", (page) =>
        page.getByRole("dialog").getByRole("button", { name: /copy/i }).last().click(),
      );
      yield* web.act("see the copy", (page) =>
        page
          .getByRole("heading", { name: "Greeter copy overview" })
          .or(page.getByRole("dialog").getByRole("alert"))
          .waitFor(),
      );
      const copied = yield* web.checkpoint("copied");
      expect(copied).toContain('button "index.ts"');
      yield* web.act("open the copy's settings", (page) =>
        page
          .getByRole("navigation", { name: "App navigation" })
          .getByRole("link", { name: "Settings" })
          .click(),
      );
      yield* web.act("see the settings", (page) =>
        page.getByRole("region", { name: "App name" }).waitFor(),
      );
      const settings = yield* web.checkpoint("settings");
      expect(settings).toContain("Greeter");
      yield* commitToAppNamed(hosted, "Greeter copy", "Teach the copy to say hi", (version) => ({
        "index.ts": greeter("Hi"),
        "package.json": JSON.stringify({
          name: "greeter",
          type: "module",
          dependencies: { apps: version },
        }),
      }));
      yield* openSignedIn(web, hosted, `${appsPath(hosted)}/${app.id}?view=history`);
      yield* web.act("see the original's history", (page) =>
        page
          .getByRole("region", { name: "Source history" })
          .getByRole("listitem")
          .first()
          .waitFor(),
      );
      const original = yield* web.checkpoint("original");
      expect(original).not.toContain("Teach the copy to say hi");
    }),
  );

for (const declaration of [prompt.selfHost, prompt.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openSignedIn(web, hosted);
      yield* web.act("open Add app", (page) =>
        page.getByRole("button", { name: "Add app" }).click(),
      );
      yield* web.act("choose From scratch", (page) =>
        page.getByRole("menuitem", { name: /From scratch/ }).click(),
      );
      const description = "Every morning, post the weather in Lisbon to my notes.";
      yield* web.act("describe the app", (page) =>
        page
          .getByRole("dialog")
          .getByRole("textbox", { name: "What should it do?" })
          .fill(description),
      );
      yield* web.act("see the prompt include the description", (page) =>
        page.getByRole("dialog").getByText(description, { exact: false }).last().waitFor(),
      );
      const tree = yield* web.checkpoint("prompt");
      expect(tree).toContain("Send this to your agent");
    }),
  );

for (const declaration of [activate.selfHost, activate.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* createGreeter(hosted);
      yield* app.deploy;
      yield* app.commit("Bonjour", "Greet in French");
      yield* app.deploy;
      yield* openAppTab(web, hosted, { id: app.id, name: "Greeter" }, "Versions");
      yield* web.act("see both versions", (page) =>
        page.getByRole("button", { name: /^Version 2 Active/ }).waitFor(),
      );
      yield* web.checkpoint("versions");
      yield* web.act("choose version 1", (page) =>
        page.getByRole("button", { name: /^Version 1/ }).click(),
      );
      yield* web.act("choose Activate version", (page) =>
        page.getByRole("button", { name: "Activate version" }).click(),
      );
      yield* web.act("confirm in the dialog", (page) =>
        page
          .getByRole("dialog", { name: "Activate this version?" })
          .getByRole("button", { name: "Activate version" })
          .click(),
      );
      yield* web.act("see the dialog close", (page) =>
        page.getByRole("dialog").waitFor({ state: "detached" }),
      );
      const activated = yield* web.checkpoint("activated");
      expect(activated).toMatch(/button "Version 1 Active/u);
    }),
  );

for (const declaration of [overtaken.selfHost, overtaken.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* createGreeter(hosted);
      yield* app.deploy;
      yield* app.commit("Bonjour", "Greet in French");
      yield* app.deploy;
      yield* openAppTab(web, hosted, { id: app.id, name: "Greeter" }, "Versions");
      yield* web.act("choose version 1", (page) =>
        page.getByRole("button", { name: /^Version 1/ }).click(),
      );
      yield* web.act("choose Activate version", (page) =>
        page.getByRole("button", { name: "Activate version" }).click(),
      );
      yield* web.act("see the dialog", (page) =>
        page.getByRole("dialog", { name: "Activate this version?" }).waitFor(),
      );
      yield* app.commit("Hola", "Greet in Spanish");
      yield* app.deploy;
      yield* web.act("confirm in the dialog", (page) =>
        page.getByRole("dialog").getByRole("button", { name: "Activate version" }).click(),
      );
      yield* web.act("see the refusal", (page) =>
        page.getByRole("dialog").getByRole("alert").waitFor(),
      );
      const refused = yield* web.checkpoint("refused");
      expect(refused).toContain("This app changed while you were editing.");
      yield* web.act("choose Cancel", (page) =>
        page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click(),
      );
      yield* web.act("see the dialog close", (page) =>
        page.getByRole("dialog").waitFor({ state: "detached" }),
      );
      const current = yield* web.checkpoint("current");
      expect(current).toMatch(/button "Version 3 Active/u);
    }),
  );
