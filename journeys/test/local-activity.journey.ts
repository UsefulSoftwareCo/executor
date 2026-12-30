import { expect } from "@effect/vitest";
import type { LocalInstance, McpDriver } from "@executor-js/lab";
import { Effect } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { journey } from "../src/implementation/harness.ts";
import { empty, filter, loadMore, statuses } from "../src/journeys/local-activity.ts";
import { answer, askToRecord, openLink } from "./support/approvals.ts";
import {
  callRow as row,
  chooseKind,
  toolCalls as calls,
  unknownTool,
} from "./support/hosted-pages.ts";
import { addNotebook, addTally } from "./support/notebook.ts";

type Person = Parameters<typeof openLink>[0];

const goToActivity = (web: Person) =>
  Effect.gen(function* () {
    yield* web.act("open Activity from the sidebar", (page) =>
      page.getByRole("navigation").getByRole("link", { name: "Activity" }).click(),
    );
    yield* web.act("see Activity", (page) =>
      page.getByRole("heading", { level: 1, name: "Activity" }).waitFor(),
    );
  });

const openActivity = (web: Person, local: LocalInstance) =>
  Effect.gen(function* () {
    yield* web.signIn(yield* local.signInLink);
    yield* goToActivity(web);
  });

const call = (mcp: McpDriver, path: string, input: object) =>
  mcp.call("call", { calls: [{ path, input }] });

const callUnknownTool = (local: LocalInstance, app: string) =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const answered = yield* http.execute(
      HttpClientRequest.post(new URL("/v1/tools/call", local.url).href).pipe(
        HttpClientRequest.bearerToken(yield* local.apiKey),
        HttpClientRequest.bodyJsonUnsafe({ app, tool: "missing", input: {} }),
      ),
    );
    expect(answered.status).toBe(404);
  });

journey(empty, ({ local, cli, mcp, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* openActivity(web, local);
    yield* web.act("see that there are no calls yet", (page) =>
      page
        .getByRole("main")
        .getByRole("link", { name: "Connect an agent" })
        .or(calls(page))
        .waitFor(),
    );
    const none = yield* web.checkpoint("empty");
    expect(none).toContain('link "Connect an agent"');
    yield* call(mcp, "tools.notebook.double", { value: 21 });
    yield* web.act("reload Activity", (page) => page.reload());
    yield* web.act("see the agent's call", (page) => row(page, "double").waitFor());
    const listed = yield* web.checkpoint("listed");
    expect(listed).toContain("Succeeded");
    expect(listed).not.toContain("No tool calls yet");
  }),
);

journey(statuses, ({ local, cli, mcp, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* call(mcp, "tools.notebook.refuse", {});
    const asked = yield* askToRecord(mcp, "Water the plants");
    yield* openLink(web, local, asked.approvalUrl);
    yield* answer(web, "Decline");
    const resumed = yield* mcp.call("resume", { requestId: asked.requestId });
    expect(JSON.stringify(resumed.raw)).toContain("ApprovalDenied");
    yield* web.act("open Activity", (page) => page.goto(new URL("/activity", page.url()).href));
    yield* web.act("see Activity", (page) =>
      page.getByRole("heading", { level: 1, name: "Activity" }).waitFor(),
    );
    yield* web.act("see both calls", async (page) => {
      await row(page, "refuse").waitFor();
      await row(page, "record").waitFor();
    });
    const tree = yield* web.checkpoint("statuses");
    expect(tree).toMatch(/button "refuse [^"]*Failed/u);
    expect(tree).toMatch(/button "record [^"]*Denied/u);
  }),
);

journey(filter, ({ local, cli, mcp, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const tally = yield* addTally(cli);
    yield* call(mcp, "tools.notebook.double", { value: 1 });
    yield* call(mcp, "tools.tally.count", {});
    yield* openActivity(web, local);
    yield* web.act("see both apps' calls", async (page) => {
      await row(page, "double").waitFor();
      await row(page, "count").waitFor();
    });
    yield* web.act("see no Member filter", async (page) => {
      await page.getByRole("button", { name: "Filter" }).click();
      await page.getByRole("menuitem", { name: /^App/u }).waitFor();
    });
    yield* web.act("filter by the Tally app", async (page) => {
      await page.getByRole("menuitem", { name: /^App/u }).click();
      await page.getByRole("menuitemradio", { name: "Tally" }).click();
    });
    yield* web.act("see the filter applied", (page) =>
      page.getByRole("button", { name: /^Remove filter /u }).waitFor(),
    );
    const filtered = yield* web.checkpoint("filtered");
    expect(filtered).toContain("count Tally");
    expect(filtered).not.toContain("double Notebook");
    expect(filtered).not.toContain("Member");
    yield* web.act("clear the filters", async (page) => {
      await page
        .getByRole("button", { name: /^Filter/u })
        .first()
        .click();
      await page.getByRole("menuitem", { name: "Clear filters" }).click();
    });
    yield* web.act("see every call again", (page) => row(page, "double").waitFor());
    const cleared = yield* web.checkpoint("cleared");
    expect(cleared).toContain("count Tally");
    yield* call(mcp, "tools.tally.add", {});
    yield* callUnknownTool(local, tally.id);
    yield* web.act("reload Activity", (page) => page.reload());
    yield* web.act("see the new calls", async (page) => {
      await row(page, "add").waitFor();
      await row(page, unknownTool).waitFor();
    });
    yield* web.act("filter by calls that can make changes", (page) =>
      chooseKind(page, "Can make changes"),
    );
    yield* web.act("see only the write", async (page) => {
      await row(page, "add").waitFor();
      await row(page, "double").waitFor({ state: "detached" });
    });
    const writes = yield* web.checkpoint("by-kind");
    expect(writes).toContain('button "add ');
    expect(writes).not.toContain('button "double ');
    expect(writes).not.toContain('button "count ');
    expect(writes).not.toContain(unknownTool);
    yield* web.act("filter by calls that only read", (page) => chooseKind(page, "Reads only"));
    yield* web.act("see only the reads", async (page) => {
      await row(page, "double").waitFor();
      await row(page, "add").waitFor({ state: "detached" });
    });
    const reads = yield* web.checkpoint("reads-only");
    expect(reads).toContain('button "double ');
    expect(reads).toContain('button "count ');
    expect(reads).not.toContain('button "add ');
    expect(reads).not.toContain(unknownTool);
    yield* web.act("filter by calls without a kind", (page) => chooseKind(page, "Not recorded"));
    yield* web.act("see only the call without a kind", async (page) => {
      await row(page, unknownTool).waitFor();
      await row(page, "double").waitFor({ state: "detached" });
    });
    const unrecorded = yield* web.checkpoint("not-recorded");
    expect(unrecorded).toContain(unknownTool);
    expect(unrecorded).not.toContain('button "add ');
    expect(unrecorded).not.toContain('button "double ');
    expect(unrecorded).not.toContain('button "count ');
  }),
);

journey(loadMore, ({ local, cli, mcp, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* mcp.call("execute", {
      code: "for (let value = 1; value <= 55; value++) await tools.notebook.double({ value }); return 55;",
    });
    yield* openActivity(web, local);
    yield* web.act("see the calls", (page) =>
      page
        .getByRole("button", { name: "Load more tool calls" })
        .or(row(page, "double").first())
        .first()
        .waitFor(),
    );
    const first = yield* web.checkpoint("first-page");
    expect(first.match(/button "double /gu)?.length).toBe(50);
    yield* web.act("choose Load more", (page) =>
      page.getByRole("button", { name: "Load more tool calls" }).click(),
    );
    yield* web.act("see the older calls", (page) =>
      page.getByRole("button", { name: "Load more tool calls" }).waitFor({ state: "detached" }),
    );
    const all = yield* web.checkpoint("all");
    expect(all.match(/button "double /gu)?.length).toBe(55);
  }),
);
