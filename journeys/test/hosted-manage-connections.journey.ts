import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { create, revoke, undeployed } from "../src/journeys/hosted-manage-connections.ts";
import { chooseTools } from "./support/connections.ts";
import { openSignedIn } from "./support/hosted.ts";
import { addNotebook } from "./support/hosted-notebook.ts";

const newConnection = (path: string) => `${path}/connect/new`;

for (const declaration of [create.selfHost])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* addNotebook(hosted, { name: "Notebook", deploy: false, accounts: "user" });
      yield* openSignedIn(web, hosted, newConnection(`/org/${hosted.organization?.slug ?? ""}`));
      yield* web.act("name it and turn on Notebook", async (page) => {
        await page.getByRole("textbox", { name: "Name" }).fill("Notes agent");
        await page.getByRole("checkbox", { name: /^Notebook/u }).check();
      });
      yield* web.act("create the connection", async (page) => {
        await page.getByRole("button", { name: "Create connection" }).click();
        await page.getByRole("heading", { level: 1, name: "Notes agent" }).waitFor();
      });
      const created = yield* web.checkpoint("created");
      expect(created).toContain("Notebook");
      yield* web.act("open Connect", (page) =>
        page.getByRole("button", { name: "Connect" }).click(),
      );
      yield* web.act("see Muse's connection steps", async (page) => {
        const dialog = page.getByRole("dialog");
        await dialog.waitFor();
        await dialog.getByRole("button", { name: "Muse", exact: true }).click();
        await dialog.getByRole("article", { name: "Muse setup" }).waitFor();
      });
      const muse = yield* web.read("read Muse's steps for this connection", (page) =>
        page.getByRole("article", { name: "Muse setup" }).textContent(),
      );
      expect(muse).toContain(
        "Create a Custom Connector named Executor for this remote MCP server:",
      );
      expect(muse).toMatch(/mcp\?connection=[0-9a-f-]+/u);
      expect(muse).toContain(
        "Click Connect in Muse and sign in to Executor. Choose your team. Under Access, choose this connection, then approve.",
      );
      expect(muse).not.toContain("Executor, then approve.");
    }),
  );

for (const declaration of [revoke.selfHost])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* addNotebook(hosted, { name: "Notebook", deploy: false, accounts: "user" });
      yield* openSignedIn(web, hosted, newConnection(`/org/${hosted.organization?.slug ?? ""}`));
      yield* web.act("create a connection to Notebook", async (page) => {
        await page.getByRole("textbox", { name: "Name" }).fill("Notes agent");
        await page.getByRole("checkbox", { name: /^Notebook/u }).check();
        await page.getByRole("button", { name: "Create connection" }).click();
        await page.getByRole("heading", { level: 1, name: "Notes agent" }).waitFor();
      });
      yield* web.act("revoke it", async (page) => {
        await page.getByRole("button", { name: "More actions" }).click();
        await page.getByRole("menuitem", { name: "Revoke connection" }).click();
        await page
          .getByRole("dialog", { name: "Revoke Notes agent?" })
          .getByRole("button", { name: "Revoke connection" })
          .click();
        await page.getByRole("heading", { level: 1, name: "Connections" }).waitFor();
      });
      const revoked = yield* web.checkpoint("revoked");
      expect(revoked).not.toContain("Notes agent");
    }),
  );

for (const declaration of [undeployed.selfHost])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* addNotebook(hosted, { name: "Draft", deploy: false, accounts: "user" });
      yield* openSignedIn(web, hosted, newConnection(`/org/${hosted.organization?.slug ?? ""}`));
      yield* web.act("turn on Draft", (page) =>
        page.getByRole("checkbox", { name: /^Draft/u }).check(),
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
