import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { create, notDeployed, revoke, sharedAccount } from "../src/journeys/manage-connections.ts";
import { chooseTools, openNewConnection } from "./support/connections.ts";
import { addNotebook } from "./support/notebook.ts";
import { addPantry, linkForEveryone } from "./support/pantry.ts";

journey(create, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* web.signIn(yield* local.signInLink);
    yield* openNewConnection(web);
    yield* web.act("name it", (page) =>
      page.getByRole("textbox", { name: "Name" }).fill("Notes agent"),
    );
    yield* web.act("turn on Notebook", (page) =>
      page.getByRole("checkbox", { name: /^Notebook/ }).check(),
    );
    yield* chooseTools(web, "Notebook", "Specific tools");
    yield* web.act("pick double", (page) =>
      page.getByRole("checkbox", { name: /^double/ }).check(),
    );
    yield* web.act("see one tool picked", (page) => page.getByText("1 of 4 selected").waitFor());
    yield* web.checkpoint("chosen");
    yield* web.act("create the connection", (page) =>
      page.getByRole("button", { name: "Create connection" }).click(),
    );
    yield* web.act("see the connection", (page) =>
      page.getByRole("heading", { level: 1, name: "Notes agent" }).waitFor(),
    );
    const created = yield* web.checkpoint("created");
    expect(created).toContain('button "1 selected · Edit"');
    yield* web.act("open Connect", (page) => page.getByRole("button", { name: "Connect" }).click());
    yield* web.act("see it reaches only Notebook", (page) =>
      page.getByText("This URL only reaches Notebook.").waitFor(),
    );
    yield* web.act("choose Muse", (page) => page.getByRole("button", { name: "Muse" }).click());
    yield* web.act("see Muse's steps", (page) =>
      page.getByRole("article", { name: "Muse setup" }).waitFor(),
    );
    const muse = yield* web.read("read Muse's steps for this connection", (page) =>
      page.getByRole("article", { name: "Muse setup" }).textContent(),
    );
    expect(muse).toContain("Create a Custom Connector named Executor for this remote MCP server:");
    expect(muse).toMatch(/mcp\?connection=[0-9a-f-]+/u);
    expect(muse).toContain("Click Connect in Muse and sign in to Executor, then approve.");
    expect(muse).not.toContain("Choose your team");
    expect(muse).not.toContain("Under Access");
  }),
);

journey(revoke, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* web.signIn(yield* local.signInLink);
    yield* openNewConnection(web);
    yield* web.act("name it", (page) =>
      page.getByRole("textbox", { name: "Name" }).fill("Notes agent"),
    );
    yield* web.act("turn on Notebook", (page) =>
      page.getByRole("checkbox", { name: /^Notebook/ }).check(),
    );
    yield* web.act("create the connection", (page) =>
      page.getByRole("button", { name: "Create connection" }).click(),
    );
    yield* web.act("see the connection", (page) =>
      page.getByRole("heading", { level: 1, name: "Notes agent" }).waitFor(),
    );
    yield* web.act("revoke it", async (page) => {
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Revoke connection" }).click();
    });
    yield* web.act("confirm", (page) =>
      page
        .getByRole("dialog", { name: "Revoke Notes agent?" })
        .getByRole("button", { name: "Revoke connection" })
        .click(),
    );
    yield* web.act("see the Connections page", (page) =>
      page.getByRole("heading", { level: 1, name: "Connections" }).waitFor(),
    );
    const tree = yield* web.checkpoint("revoked");
    expect(tree).not.toContain("Notes agent");
  }),
);

journey(notDeployed, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Draft", deploy: false, account: false });
    yield* web.signIn(yield* local.signInLink);
    yield* openNewConnection(web);
    yield* web.act("turn on Draft", (page) =>
      page.getByRole("checkbox", { name: /^Draft/ }).check(),
    );
    yield* chooseTools(web, "Draft", "Specific tools");
    yield* web.act("see deploy first", (page) =>
      page.getByRole("button", { name: "1 app needs setup before saving" }).waitFor(),
    );
    const tree = yield* web.checkpoint("deploy-first");
    expect(tree).toContain('button "Create connection" [disabled]');
    expect(tree).toContain("Deploy this app to choose individual tools.");
  }),
);

journey(sharedAccount, ({ local, cli, web }) =>
  Effect.gen(function* () {
    const app = yield* addPantry(cli);
    yield* web.signIn(yield* local.signInLink);
    yield* linkForEveryone(cli, web, app.id);
    yield* openNewConnection(web);
    yield* web.act("name it", (page) =>
      page.getByRole("textbox", { name: "Name" }).fill("Pantry agent"),
    );
    yield* web.act("turn on Pantry", (page) =>
      page.getByRole("checkbox", { name: /^Pantry/ }).check(),
    );
    expect(yield* web.checkpoint("chosen")).toContain('checkbox "Pantry Shared account" [checked]');
    yield* web.act("create the connection", (page) =>
      page.getByRole("button", { name: "Create connection" }).click(),
    );
    yield* web.act("see the connection", (page) =>
      page.getByRole("heading", { level: 1, name: "Pantry agent" }).waitFor(),
    );
  }),
);
