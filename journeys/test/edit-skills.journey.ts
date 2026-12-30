import { expect } from "@effect/vitest";
import type { Page } from "@executor-js/lab";
import { Effect } from "effect";
import {
  brokenIndex,
  deployApp,
  readSource,
  sourceFiles,
  writeSnapshot,
} from "../src/implementation/app-fixtures.ts";
import { journey } from "../src/implementation/harness.ts";
import {
  deployFails,
  discard,
  firstSkill,
  readOnly,
  saveAndDeploy,
} from "../src/journeys/edit-skills.ts";

const description = (page: Page) => page.getByRole("textbox", { name: "Description" });
const edited = "Greet someone warmly with the Greeter app.";

const openSkills = (page: Page, origin: string, app: string) =>
  page.goto(`${origin}/apps/${app}?view=skills`);

journey(firstSkill, ({ local, cli, web }) =>
  Effect.gen(function* () {
    const app = yield* deployApp(cli, "Greeter");
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("see the Apps page", (page) =>
      page.getByRole("link", { name: "Open Greeter" }).waitFor(),
    );
    yield* web.act("open Greeter's skills", (page) => openSkills(page, local.origin, app.id));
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
    yield* web.act("see the new skill deployed", (page) =>
      page
        .getByRole("status")
        .filter({ hasText: "Saved and deployed." })
        .or(page.getByRole("button", { name: "Not deployed" }))
        .first()
        .waitFor({ state: "attached" }),
    );
    const created = yield* web.checkpoint("created");
    expect(created).toContain('group "greeting"');
    const source = yield* readSource(cli, app.id);
    expect(source.files.map((file) => file.path)).toContain("skills/greeting/SKILL.md");
    const skills = yield* cli.run(["skills", "--app", "greeter"]);
    expect(skills.stdout).toContain('"name": "greeting"');
  }),
);

journey(saveAndDeploy, ({ local, cli, web }) =>
  Effect.gen(function* () {
    const app = yield* deployApp(cli, "Greeter", { skill: true });
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("see the Apps page", (page) =>
      page.getByRole("link", { name: "Open Greeter" }).waitFor(),
    );
    yield* web.act("open Greeter's skills", (page) => openSkills(page, local.origin, app.id));
    yield* web.act("see the skill", (page) => description(page).waitFor());
    yield* web.act("edit the description", (page) => description(page).fill(edited));
    yield* web.act("choose Save", (page) => page.getByRole("button", { name: "Save" }).click());
    yield* web.act("see the save finish", (page) =>
      page
        .getByRole("status")
        .filter({ hasText: "Saved and deployed." })
        .or(page.getByRole("button", { name: "Not deployed" }))
        .first()
        .waitFor({ state: "attached" }),
    );
    const saved = yield* web.checkpoint("saved");
    expect(saved).toContain("Saved and deployed.");
    const skills = yield* cli.run(["skills", "--app", "greeter"]);
    expect(skills.stdout).toContain(edited);
  }),
);

journey(discard, ({ local, cli, web }) =>
  Effect.gen(function* () {
    const app = yield* deployApp(cli, "Greeter", { skill: true });
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("see the Apps page", (page) =>
      page.getByRole("link", { name: "Open Greeter" }).waitFor(),
    );
    yield* web.act("open Greeter's skills", (page) => openSkills(page, local.origin, app.id));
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

journey(deployFails, ({ local, cli, web }) =>
  Effect.gen(function* () {
    const app = yield* deployApp(cli, "Greeter", { skill: true });
    const source = yield* readSource(cli, app.id);
    const directory = yield* writeSnapshot(
      cli,
      "broken",
      sourceFiles(app.version, { skill: true, index: brokenIndex }),
    );
    yield* cli.run([
      "apps",
      "commit",
      "--app",
      app.id,
      "--files",
      directory,
      "--expected",
      source.revision.commit,
      "--message",
      "Break the build",
    ]);
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("see the Apps page", (page) =>
      page.getByRole("link", { name: "Open Greeter" }).waitFor(),
    );
    yield* web.act("open Greeter's skills", (page) => openSkills(page, local.origin, app.id));
    yield* web.act("see the skill", (page) => description(page).waitFor());
    yield* web.act("edit the description", (page) => description(page).fill(edited));
    yield* web.act("choose Save", (page) => page.getByRole("button", { name: "Save" }).click());
    yield* web.act("see the save finish", (page) =>
      page
        .getByRole("dialog", { name: "Deploy failed" })
        .or(page.getByRole("status").filter({ hasText: "Saved and deployed." }))
        .first()
        .waitFor(),
    );
    const failed = yield* web.checkpoint("not-deployed");
    expect(failed).toContain('button "Retry deploy"');
    const skills = yield* cli.run(["skills", "--app", "greeter"]);
    expect(skills.stdout).toContain("How to greet someone with the Greeter app.");
    expect(skills.stdout).not.toContain(edited);
  }),
);

journey(readOnly, ({ local, web }) =>
  Effect.gen(function* () {
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("open Executor's Skills", async (page) => {
      await page.getByRole("link", { name: "Open Executor" }).click();
      await page
        .getByRole("navigation", { name: "App navigation" })
        .getByRole("link", { name: "Skills" })
        .click();
      await page
        .getByRole("navigation", { name: "Skill files" })
        .or(page.getByRole("alert"))
        .first()
        .waitFor();
    });
    yield* web.act("open the executor skill's instructions", async (page) => {
      const button = page
        .getByRole("group", { name: "executor", exact: true })
        .getByRole("button", { name: "Instructions", exact: true });
      await button.click();
      await button.and(page.locator('[aria-current="page"]')).waitFor();
    });
    const shown = yield* web.checkpoint("read-only");
    expect(shown).toContain("This skill is read-only. Ask your agent to update it.");
    expect(shown).not.toMatch(/button "Save/u);
  }),
);
