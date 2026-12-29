import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey, type HostedPerson } from "../src/implementation/harness.ts";
import { empty, filter, loadMore, statuses } from "../src/journeys/hosted-activity.ts";
import { appsPath, openAppTab, openSignedIn } from "./support/hosted.ts";
import {
  callRow as row,
  chooseKind,
  toolCalls as calls,
  unknownTool,
} from "./support/hosted-pages.ts";
import { agentRuns, createGreeter, createNotebook } from "./support/hosted-apps.ts";

const activityPath = (hosted: HostedPerson) => appsPath(hosted).replace(/\/apps$/u, "/activity");

const notebook = (hosted: HostedPerson) =>
  createNotebook(hosted, { deploy: true, account: false }).pipe(
    Effect.map((app) => ({ id: app.id, name: "Notebook" })),
  );

const openActivity = (web: Parameters<typeof openSignedIn>[0], hosted: HostedPerson) =>
  Effect.gen(function* () {
    yield* openSignedIn(web, hosted, activityPath(hosted));
    yield* web.act("see Activity", (page) =>
      page.getByRole("heading", { level: 1, name: "Activity" }).waitFor(),
    );
  });

for (const declaration of [empty.selfHost, empty.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* notebook(hosted);
      yield* openActivity(web, hosted);
      yield* web.act("see that there are no calls yet", (page) =>
        page
          .getByRole("main")
          .getByRole("link", { name: "Connect an agent" })
          .or(calls(page))
          .waitFor(),
      );
      const none = yield* web.checkpoint("empty");
      expect(none).toContain('link "Connect an agent"');
      yield* agentRuns(hosted, "return await tools.notebook.double({ value: 21 });");
      yield* hosted.callsRecorded(app, ["succeeded"]);
      yield* web.act("reload Activity", (page) => page.reload());
      yield* web.act("see the agent's call", (page) => row(page, "double").waitFor());
      const listed = yield* web.checkpoint("listed");
      expect(listed).toContain("Succeeded");
      expect(listed).not.toContain("No tool calls yet");
    }),
  );

for (const declaration of [statuses.selfHost, statuses.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* notebook(hosted);
      yield* openAppTab(web, hosted, app, "Tools");
      yield* web.act("run refuse", async (page) => {
        await page.getByRole("button", { name: "refuse", exact: true }).click();
        await page.getByRole("button", { name: "Run tool" }).click();
        await page.getByRole("alert").waitFor();
      });
      yield* web.act("run record and decline it", async (page) => {
        await page.getByRole("button", { name: "record", exact: true }).click();
        await page.getByRole("textbox", { name: "Message" }).fill("Water the plants");
        await page.getByRole("button", { name: "Run tool" }).click();
        await page.getByRole("button", { name: "Decline" }).click();
        await page.getByRole("heading", { level: 1, name: "Response saved" }).waitFor();
      });
      yield* hosted.callsRecorded(app, ["failed", "denied"]);
      yield* openActivity(web, hosted);
      yield* web.act("see both calls", async (page) => {
        await row(page, "refuse").waitFor();
        await row(page, "record").waitFor();
      });
      const tree = yield* web.checkpoint("statuses");
      expect(tree).toMatch(/button "refuse [^"]*Failed/u);
      expect(tree).toMatch(/button "record [^"]*Denied/u);
    }),
  );

for (const declaration of [filter.selfHost, filter.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* notebook(hosted);
      const greeter = yield* createGreeter(hosted);
      yield* greeter.deploy;
      yield* agentRuns(
        hosted,
        'await tools.notebook.double({ value: 1 }); return await tools.greeter.hello({ name: "Ada" });',
      );
      yield* hosted.callsRecorded(app, ["succeeded"]);
      yield* hosted.callsRecorded({ id: greeter.id, name: "Greeter" }, ["succeeded"]);
      yield* openActivity(web, hosted);
      yield* web.act("see both apps' calls", async (page) => {
        await row(page, "double").waitFor();
        await row(page, "hello").waitFor();
      });
      yield* web.act("filter by the Greeter app", async (page) => {
        await page.getByRole("button", { name: "Filter" }).click();
        await page.getByRole("menuitem", { name: /^App/u }).click();
        await page.getByRole("menuitemradio", { name: "Greeter" }).click();
      });
      yield* web.act("see the filter applied", (page) =>
        page.getByRole("button", { name: /^Remove filter /u }).waitFor(),
      );
      const filtered = yield* web.checkpoint("filtered");
      expect(filtered).toContain("hello Greeter");
      expect(filtered).not.toContain("double Notebook");
      yield* web.act("clear the filters", async (page) => {
        await page
          .getByRole("button", { name: /^Filter/u })
          .first()
          .click();
        await page.getByRole("menuitem", { name: "Clear filters" }).click();
      });
      yield* web.act("see every call again", (page) => row(page, "double").waitFor());
      const cleared = yield* web.checkpoint("cleared");
      expect(cleared).toContain("hello Greeter");
      yield* agentRuns(hosted, 'return await tools.notebook.record({ message: "Water" });');
      yield* agentRuns(hosted, "return await tools.notebook.missing({});");
      yield* hosted.callsRecorded(app, ["succeeded", "succeeded", "failed"]);
      yield* web.act("reload Activity", (page) => page.reload());
      yield* web.act("see the new calls", async (page) => {
        await row(page, "record").waitFor();
        await row(page, unknownTool).waitFor();
      });
      yield* web.act("filter by calls that can make changes", (page) =>
        chooseKind(page, "Can make changes"),
      );
      yield* web.act("see only the write", async (page) => {
        await row(page, "record").waitFor();
        await row(page, "double").waitFor({ state: "detached" });
      });
      const writes = yield* web.checkpoint("by-kind");
      expect(writes).toContain('button "record ');
      expect(writes).not.toContain('button "double ');
      expect(writes).not.toContain('button "hello ');
      expect(writes).not.toContain(unknownTool);
      yield* web.act("filter by calls that only read", (page) => chooseKind(page, "Reads only"));
      yield* web.act("see only the reads", async (page) => {
        await row(page, "double").waitFor();
        await row(page, "record").waitFor({ state: "detached" });
      });
      const reads = yield* web.checkpoint("reads-only");
      expect(reads).toContain('button "double ');
      expect(reads).toContain('button "hello ');
      expect(reads).not.toContain('button "record ');
      expect(reads).not.toContain(unknownTool);
      yield* web.act("filter by calls without a kind", (page) => chooseKind(page, "Not recorded"));
      yield* web.act("see only the call without a kind", async (page) => {
        await row(page, unknownTool).waitFor();
        await row(page, "double").waitFor({ state: "detached" });
      });
      const unrecorded = yield* web.checkpoint("not-recorded");
      expect(unrecorded).toContain(unknownTool);
      expect(unrecorded).not.toContain('button "record ');
      expect(unrecorded).not.toContain('button "double ');
      expect(unrecorded).not.toContain('button "hello ');
    }),
  );

for (const declaration of [loadMore.selfHost, loadMore.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* notebook(hosted);
      yield* agentRuns(
        hosted,
        "for (let value = 1; value <= 55; value++) await tools.notebook.double({ value }); return 55;",
      );
      yield* hosted.callsRecorded(
        app,
        Array.from({ length: 55 }, () => "succeeded" as const),
      );
      yield* openActivity(web, hosted);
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
