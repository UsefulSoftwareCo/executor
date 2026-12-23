import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { agentConnectionLink } from "./support/agent-link.ts";
import { browserProfile, cancel, connect, connectMcp } from "../src/journeys/connect-from-link.ts";
import { browserProfileLink, connectionLink } from "./support/accounts.ts";
import { addWebsite, openedProfile } from "./support/browser-profile.ts";
import { addNotebook } from "./support/notebook.ts";

journey(connect, ({ local, cli, web }) =>
  Effect.gen(function* () {
    const app = yield* addNotebook(cli, { name: "Ledger", deploy: true, account: true });
    const link = yield* connectionLink(cli, app.id);
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("open the link from the agent", (page) => page.goto(link));
    yield* web.act("see the account form", (page) =>
      page.getByRole("textbox", { name: /^Token/ }).waitFor(),
    );
    const form = yield* web.checkpoint("form");
    expect(form).toContain("Ledger");
    yield* web.act("enter a working token and save", async (page) => {
      await page.getByRole("textbox", { name: /^Token/ }).fill("good-token");
      await page.getByRole("button", { name: "Connect account" }).click();
    });
    yield* web.act("see the account connected", (page) =>
      page.getByRole("heading", { level: 1, name: "Account connected" }).waitFor(),
    );
    yield* web.checkpoint("connected");
    const tools = yield* cli.run(["call", "tools.ledger.double", "--input", '{"value":2}']);
    expect(tools.rawStdout).toContain('"value": 4');
  }),
);

journey(browserProfile, ({ local, cli, web }) =>
  Effect.gen(function* () {
    const app = yield* addWebsite(cli, "Website");
    const link = yield* browserProfileLink(cli, app.id);
    const finished = (url: string) =>
      cli.run([
        "call",
        "tools.executor.accountConnections.get",
        "--input",
        JSON.stringify({ path: { connection: new URL(url).pathname.split("/").at(-1) } }),
      ]);
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("open the link from the agent", (page) => page.goto(link));
    yield* web.act("see the connection", (page) =>
      page.getByRole("heading", { level: 1, name: "Connect Browser profile" }).waitFor(),
    );
    const form = yield* web.checkpoint("profile-form");
    expect(form).toContain("Sign in at https://example.com/");
    expect(form).toContain("api.example.com");
    expect(form).not.toMatch(/token/iu);
    let profile = "";
    yield* web.act("name the profile and open its browser", async (page) => {
      await page.getByRole("textbox", { name: "Profile name" }).fill("Work");
      await page.getByRole("button", { name: "Create profile and sign in" }).click();
      profile = await openedProfile(page, app.id);
    });
    const completed = yield* finished(link);
    expect(completed.rawStdout).toContain('"status": "completed"');
    expect(completed.rawStdout).toContain('"label": "Work"');

    const again = yield* browserProfileLink(cli, app.id, profile);
    yield* web.act("open a reconnect link", (page) => page.goto(again));
    yield* web.act("see the saved profile", (page) =>
      page.getByRole("button", { name: "Open browser and sign in" }).waitFor(),
    );
    yield* web.checkpoint("reconnect-form");
    let reopened = "";
    yield* web.act("open the saved profile", async (page) => {
      await page.getByRole("button", { name: "Open browser and sign in" }).click();
      reopened = await openedProfile(page, app.id);
    });
    expect(reopened).toBe(profile);
    expect((yield* finished(again)).rawStdout).toContain('"status": "completed"');
    const profiles = yield* cli.run(["call", "tools.website.profiles", "--input", "{}"]);
    expect(profiles.rawStdout.split(profile)).toHaveLength(2);
  }),
);

journey(cancel, ({ local, cli, web }) =>
  Effect.gen(function* () {
    const app = yield* addNotebook(cli, { name: "Ledger", deploy: true, account: true });
    const link = yield* connectionLink(cli, app.id);
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("open the link from the agent", (page) => page.goto(link));
    yield* web.act("see the account form", (page) =>
      page.getByRole("textbox", { name: /^Token/ }).waitFor(),
    );
    yield* web.act("cancel", (page) => page.getByRole("button", { name: "Cancel" }).click());
    yield* web.act("see nothing saved", (page) =>
      page.getByRole("heading", { level: 1, name: "Connection cancelled" }).waitFor(),
    );
    const tree = yield* web.checkpoint("cancelled");
    expect(tree).toContain("No credentials were saved.");
  }),
);

journey(connectMcp, ({ cli, local, mcp, web }) =>
  Effect.gen(function* () {
    const app = yield* addNotebook(cli, { name: "Ledger", deploy: true, account: true });
    const before = yield* mcp.call("call", {
      calls: [{ path: "tools.ledger.double", input: { value: 2 } }],
    });
    expect(JSON.stringify(before.raw)).not.toContain('"value":4');
    const link = yield* agentConnectionLink(mcp, app.id);
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("open the link the agent received and save a working token", async (page) => {
      await page.goto(link);
      await page.getByRole("textbox", { name: /^Token/u }).fill("good-token");
      await page.getByRole("button", { name: "Connect account" }).click();
      await page.getByRole("heading", { level: 1, name: "Account connected" }).waitFor();
    });
    const after = yield* mcp.call("call", {
      calls: [{ path: "tools.ledger.double", input: { value: 2 } }],
    });
    expect(JSON.stringify(after.raw)).toContain('"value":4');
  }),
);
