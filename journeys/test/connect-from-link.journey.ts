import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { agentConnectionLink } from "./support/agent-link.ts";
import { cancel, connect, connectMcp } from "../src/journeys/connect-from-link.ts";
import { connectionLink } from "./support/accounts.ts";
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
