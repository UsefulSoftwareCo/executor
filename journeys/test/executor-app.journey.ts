import { expect } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { agentConnectionLink } from "./support/agent-link.ts";
import { addNotebook } from "./support/notebook.ts";
import { connectionLinkMcp, feedbackOff, manage } from "../src/journeys/executor-app.ts";
import { appFiles } from "../src/implementation/fixtures.ts";

const One = Schema.Struct({
  execution: Schema.Struct({
    value: Schema.Tuple([
      Schema.Struct({ ok: Schema.Boolean, value: Schema.optionalKey(Schema.Unknown) }),
    ]),
  }),
});
const Release = Schema.Struct({ version: Schema.String });
const Created = Schema.Struct({ id: Schema.String, activeVersion: Schema.NullOr(Schema.String) });
const Listed = Schema.Array(Schema.Struct({ name: Schema.String }));

const repositoryLater =
  "a new app's repository is assigned some time after the call that created it returns";

journey(manage, ({ cli, mcp }) =>
  Effect.gen(function* () {
    const call = (path: string, input: Record<string, unknown>, settledLater = false) =>
      mcp
        .call(
          "call",
          { calls: [{ path, input }] },
          settledLater ? { unsettled: { field: "repository", because: repositoryLater } } : {},
        )
        .pipe(Effect.map((made) => Schema.decodeUnknownSync(One)(made.raw).execution.value[0]));
    const release = yield* call("tools.executor.framework.release", {});
    const { version } = Schema.decodeUnknownSync(Release)(release.value);
    const files = Object.entries(appFiles(version)).map(([path, content]) => ({ path, content }));
    const created = yield* call(
      "tools.executor.appManagement.create",
      { body: { name: "Greeter", files } },
      true,
    );
    expect(created.ok).toBe(true);
    const app = Schema.decodeUnknownSync(Created)(created.value);
    expect(app.activeVersion ?? null).toBeNull();
    const deployed = yield* call(
      "tools.executor.apps.deploy",
      { body: { owner: "local", app: app.id, files } },
      true,
    );
    expect(deployed.ok).toBe(true);
    const listed = yield* mcp.call("execute", {
      code: "const apps = await tools.executor.appManagement.list({}); return apps.map((app) => app.name).sort();",
    });
    expect(JSON.stringify(listed.raw)).toContain('"value":["Executor","Greeter"]');
    const greeted = yield* mcp.call("call", {
      calls: [{ path: "tools.greeter.greet", input: { name: "Ada" } }],
    });
    expect(JSON.stringify(greeted.raw)).toContain("Hello, Ada!");
    const apps = Schema.decodeUnknownSync(Schema.fromJsonString(Listed))(
      (yield* cli.run(["apps", "list"], { unorderedBy: "slug", unsettled: "repository" }))
        .rawStdout,
    );
    expect(apps.map((item) => item.name).toSorted()).toEqual(["Executor", "Greeter"]);
  }),
);

journey(feedbackOff, ({ mcp }) =>
  Effect.gen(function* () {
    const sent = yield* mcp.call("call", {
      calls: [{ path: "tools.executor.feedback.submit", input: { body: { message: "Thanks!" } } }],
    });
    const result = Schema.decodeUnknownSync(One)(sent.raw).execution.value[0];
    expect(result.ok).toBe(false);
    expect(JSON.stringify(sent.raw)).toContain("Feedback is disabled on this instance.");
  }),
);

journey(connectionLinkMcp, ({ cli, local, mcp, web }) =>
  Effect.gen(function* () {
    const app = yield* addNotebook(cli, { name: "Ledger", deploy: true, account: true });
    const link = yield* agentConnectionLink(mcp, app.id);
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("open the link the agent received", async (page) => {
      await page.goto(link);
      await page.getByRole("textbox", { name: /^Token/u }).waitFor();
    });
    yield* web.settled;
    const shown = yield* web.read("read the page the link opened", (page) =>
      page.getByRole("main").innerText(),
    );
    expect(shown).toContain("Connect Notebook service");
    expect(shown).toContain("Ledger");
  }),
);
