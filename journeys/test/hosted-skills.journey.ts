import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { brokenIndex, sourceFiles } from "../src/implementation/app-fixtures.ts";
import { journey, type HostedPerson } from "../src/implementation/harness.ts";
import {
  deployFails,
  discard,
  first,
  memberNoVersion,
  read,
  readOnly,
  save,
} from "../src/journeys/hosted-skills.ts";
import { openAppTab } from "./support/hosted.ts";
import { shareApp } from "./support/hosted-notebook.ts";
import { createAlmanac } from "./support/almanac.ts";
import { createSource } from "./support/hosted-apps.ts";
import {
  skillDescription as description,
  skillSaveFinished as saveFinished,
} from "./support/hosted-pages.ts";

const edited = "Greet someone warmly with the Greeter app.";

const greeter = (hosted: HostedPerson, skill: boolean) =>
  createSource(hosted, {
    name: "Greeter",
    files: (version) => sourceFiles(version, { skill }),
    deploy: true,
  });

for (const declaration of [read.selfHost, read.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* greeter(hosted, true);
      yield* openAppTab(web, hosted, { id: app.id, name: "Greeter" }, "Skills");
      yield* web.act("see the skill list", (page) =>
        page
          .getByRole("navigation", { name: "Skill files" })
          .getByRole("group")
          .or(page.getByRole("alert"))
          .first()
          .waitFor(),
      );
      const listed = yield* web.checkpoint("listed");
      expect(listed).toContain('group "greeting"');
      expect(listed).toContain("Call the greet tool with the person's name.");
      yield* web.act("choose examples.md", (page) =>
        page
          .getByRole("navigation", { name: "Skill files" })
          .getByRole("button", { name: "examples.md" })
          .click(),
      );
      yield* web.act("see examples.md", (page) =>
        page.getByRole("textbox", { name: "Edit examples.md" }).waitFor(),
      );
      const file = yield* web.checkpoint("file");
      expect(file).toContain('greet({ name: \\"Ada\\" })');
    }),
  );

for (const declaration of [first.selfHost, first.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* greeter(hosted, false);
      yield* openAppTab(web, hosted, { id: app.id, name: "Greeter" }, "Skills");
      yield* web.act("see the empty Skills tab", (page) =>
        page.getByRole("heading", { name: "Give your app its first skill" }).waitFor(),
      );
      yield* web.checkpoint("offered");
      yield* web.act("choose New skill", (page) =>
        page.getByRole("main").getByRole("button", { name: "New skill" }).last().click(),
      );
      yield* web.act("name the skill", (page) =>
        page.getByRole("dialog").getByRole("textbox", { name: "Name" }).fill("Greeting"),
      );
      yield* web.act("describe the skill", (page) =>
        page
          .getByRole("dialog")
          .getByRole("textbox", { name: "Description" })
          .fill("How to greet someone."),
      );
      yield* web.act("see the identifier", (page) =>
        page.getByRole("dialog").getByText("greeting").first().waitFor(),
      );
      yield* web.checkpoint("naming");
      yield* web.act("choose Create skill", (page) =>
        page.getByRole("button", { name: "Create skill" }).click(),
      );
      yield* web.act("see the new skill deployed", saveFinished);
      const created = yield* web.checkpoint("created");
      expect(created).toContain('group "greeting"');
      expect(Object.keys(yield* app.files)).toContain("skills/greeting/SKILL.md");
    }),
  );

for (const declaration of [save.selfHost, save.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* greeter(hosted, true);
      yield* openAppTab(web, hosted, { id: app.id, name: "Greeter" }, "Skills");
      yield* web.act("see the skill", (page) => description(page).waitFor());
      yield* web.act("edit the description", (page) => description(page).fill(edited));
      yield* web.act("choose Save", (page) => page.getByRole("button", { name: "Save" }).click());
      yield* web.act("see the save finish", saveFinished);
      const saved = yield* web.checkpoint("saved");
      expect(saved).toContain("Saved and deployed.");
      expect((yield* app.files)["skills/greeting/SKILL.md"]).toContain(edited);
    }),
  );

for (const declaration of [discard.selfHost, discard.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* greeter(hosted, true);
      yield* openAppTab(web, hosted, { id: app.id, name: "Greeter" }, "Skills");
      yield* web.act("see the skill", (page) => description(page).waitFor());
      yield* web.act("edit the description", (page) => description(page).fill(edited));
      yield* web.act("see Discard", (page) =>
        page.getByRole("button", { name: "Discard" }).waitFor(),
      );
      yield* web.checkpoint("edited");
      yield* web.act("choose Discard and confirm", (page) => {
        page.once("dialog", (dialog) => void dialog.accept());
        return page.getByRole("button", { name: "Discard" }).click();
      });
      yield* web.act("see the description again", (page) => description(page).waitFor());
      const discarded = yield* web.checkpoint("discarded");
      expect(discarded).toContain("How to greet someone with the Greeter app.");
      expect(discarded).not.toContain(edited);
    }),
  );

for (const declaration of [deployFails.selfHost, deployFails.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* greeter(hosted, true);
      yield* app.commit(
        sourceFiles(app.version, { skill: true, index: brokenIndex }),
        "Break the build",
      );
      yield* openAppTab(web, hosted, { id: app.id, name: "Greeter" }, "Skills");
      yield* web.act("see the skill", (page) => description(page).waitFor());
      yield* web.act("edit the description", (page) => description(page).fill(edited));
      yield* web.act("choose Save", (page) => page.getByRole("button", { name: "Save" }).click());
      yield* web.act("see the save finish", saveFinished);
      const failed = yield* web.checkpoint("not-deployed");
      expect(failed).toContain('button "Retry deploy"');
    }),
  );

for (const declaration of [memberNoVersion.selfHost, memberNoVersion.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* createSource(hosted, {
        name: "Greeter",
        files: (version) => sourceFiles(version, { skill: true }),
        deploy: false,
      });
      yield* shareApp(hosted, app.id, { kind: "everyone" });
      const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
      yield* openAppTab(web, member, { id: app.id, name: "Greeter" }, "Skills");
      yield* web.act("see the Skills tab", (page) =>
        page
          .getByRole("heading", { level: 2, name: "No version yet" })
          .or(page.getByRole("navigation", { name: "Skill files" }))
          .first()
          .waitFor(),
      );
      const seen = yield* web.checkpoint("member");
      expect(seen).toContain(
        "The app owner needs to deploy this app before its skills are available.",
      );
      expect(seen).not.toContain("greeting");
    }),
  );

for (const declaration of [readOnly.selfHost, readOnly.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* createAlmanac(hosted);
      yield* openAppTab(web, hosted, { id: app.id, name: "Almanac" }, "Skills");
      yield* web.act("see the generated skill", (page) =>
        page
          .getByRole("navigation", { name: "Skill files" })
          .getByRole("group", { name: "seasons", exact: true })
          .or(page.getByRole("alert"))
          .first()
          .waitFor(),
      );
      yield* web.act("open the seasons skill's instructions", async (page) => {
        const button = page
          .getByRole("group", { name: "seasons", exact: true })
          .getByRole("button", { name: "Instructions", exact: true });
        await button.click();
        await button.and(page.locator('[aria-current="page"]')).waitFor();
      });
      const shown = yield* web.checkpoint("read-only");
      expect(shown).toContain("This skill is read-only. Ask your agent to update it.");
      expect(shown).not.toMatch(/button "Save/u);
    }),
  );
