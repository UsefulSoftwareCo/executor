import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import type { Page } from "@executor-js/lab";
import { writeFiles } from "../src/implementation/fixtures.ts";
import { journey } from "../src/implementation/harness.ts";
import { approval, fails, form, invalidJson, returnedTab } from "../src/journeys/run-tool.ts";
import { openAppTab } from "./support/dashboard.ts";
import { accountNamed, addDesk, connectDesk, linkElsewhere } from "./support/desk.ts";
import { addNotebook } from "./support/notebook.ts";
import { gate, showTab } from "./support/tabs.ts";

journey(form, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Notebook", "Tools");
    yield* web.act("enter 21", (page) =>
      page.getByRole("spinbutton", { name: "Value" }).fill("21"),
    );
    yield* web.act("run the tool", (page) =>
      page.getByRole("button", { name: "Run tool" }).click(),
    );
    yield* web.act("see the tool's answer", (page) =>
      page.getByRole("region", { name: "Tool result" }).or(page.getByRole("alert")).waitFor(),
    );
    yield* web.checkpoint("form-result");
    yield* web.act("switch the input to JSON", (page) =>
      page
        .getByRole("tablist", { name: "Input format" })
        .getByRole("tab", { name: "JSON" })
        .click(),
    );
    yield* web.act("enter JSON input", (page) =>
      page.getByRole("tabpanel", { name: "JSON" }).getByRole("textbox").fill('{ "value": 50 }'),
    );
    yield* web.act("run the tool", (page) =>
      page.getByRole("button", { name: "Run tool" }).click(),
    );
    yield* web.act("see the JSON result", (page) =>
      page.getByRole("region", { name: "Tool result" }).getByText('"value": 100').waitFor(),
    );
    yield* web.checkpoint("json-result");
  }),
);

journey(invalidJson, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Notebook", "Tools");
    yield* web.act("switch the input to JSON", (page) =>
      page
        .getByRole("tablist", { name: "Input format" })
        .getByRole("tab", { name: "JSON" })
        .click(),
    );
    yield* web.act("enter input that is not JSON", (page) =>
      page.getByRole("tabpanel", { name: "JSON" }).getByRole("textbox").fill("{ value: "),
    );
    yield* web.act("run the tool", (page) =>
      page.getByRole("button", { name: "Run tool" }).click(),
    );
    yield* web.act("see the answer to Run", (page) =>
      page
        .getByRole("alert")
        .or(page.getByRole("region", { name: "Tool result" }))
        .waitFor(),
    );
    const refused = yield* web.checkpoint("refused");
    expect(refused).toContain("Enter valid JSON.");
    expect(refused).not.toContain('region "Tool result"');
  }),
);

journey(approval, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Notebook", "Tools");
    yield* web.act("choose record", (page) =>
      page.getByRole("button", { name: "record", exact: true }).click(),
    );
    yield* web.act("write a note", (page) =>
      page.getByRole("textbox", { name: "Message" }).fill("Water the plants"),
    );
    yield* web.act("run the tool", (page) =>
      page.getByRole("button", { name: "Run tool" }).click(),
    );
    yield* web.act("see the approval request", (page) =>
      page.getByRole("heading", { level: 1, name: "Review tool request" }).waitFor(),
    );
    yield* web.act("decline", (page) => page.getByRole("button", { name: "Decline" }).click());
    yield* web.act("see the response saved", (page) =>
      page.getByRole("heading", { level: 1, name: "Response saved" }).waitFor(),
    );
    const declined = yield* web.checkpoint("declined");
    expect(declined).not.toContain('region "Tool result"');
    yield* web.act("run the tool again", (page) =>
      page.getByRole("button", { name: "Run tool" }).click(),
    );
    yield* web.act("approve", (page) => page.getByRole("button", { name: "Approve" }).click());
    yield* web.act("see the note saved", (page) =>
      page.getByText("Approved. The tool ran, and its result is below.").waitFor(),
    );
    const approved = yield* web.checkpoint("approved");
    expect(approved).toContain('"saved\\": \\"Water the plants\\"');
  }),
);

journey(fails, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Notebook", "Tools");
    yield* web.act("choose refuse", (page) =>
      page.getByRole("button", { name: "refuse", exact: true }).click(),
    );
    yield* web.act("run the tool", (page) =>
      page.getByRole("button", { name: "Run tool" }).click(),
    );
    yield* web.act("see the tool's answer", (page) =>
      page
        .getByRole("alert")
        .or(page.getByRole("region", { name: "Tool result" }))
        .waitFor(),
    );
    const tree = yield* web.checkpoint("failed");
    expect(tree).toContain("The notebook is closed today.");
  }),
);

type Route = Parameters<Parameters<Page["route"]>[1]>[0];
const overview = "**/dashboard/api/live/overview";

journey(returnedTab, ({ local, cli, web }) =>
  Effect.gen(function* () {
    const desk = yield* addDesk(cli);
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Desk", "Accounts");
    yield* connectDesk(web, "reader", "Attic");
    yield* connectDesk(web, "reader", "Kitchen");
    yield* connectDesk(web, "writer", "Garden");
    yield* web.act("open Desk's tools", (page) =>
      page
        .getByRole("navigation", { name: "App navigation" })
        .getByRole("link", { name: "Tools" })
        .click(),
    );
    const waitForAccounts = (step: string, go: (page: Page) => Promise<unknown>, named: string) =>
      web.actWhileLoading(step, "The fresh overview is held back here", async (page) => {
        const first = gate();
        const asked = page.waitForRequest(overview);
        const hold = async (route: Route) => {
          await first.opened;
          await route.fallback();
        };
        await page.route(overview, hold);
        await go(page);
        await asked;
        const run = page.getByRole("button", { name: "Run tool" });
        const disabled = await run.isDisabled();
        first.open();
        expect(disabled, "Run tool waits for the new overview").toBe(true);
        await page.getByText(named, { exact: true }).waitFor();
        await page.getByRole("button", { name: "Run tool", disabled: false }).waitFor();
        await page.unroute(overview, hold);
      });
    const runs = (step: string, reader: string, writer: string) =>
      web.act(step, async (page) => {
        await page.getByRole("button", { name: "Run tool" }).click();
        const result = page.getByRole("region", { name: "Tool result" });
        await result.getByText(`"writes": "${writer}"`).waitFor();
        expect(await result.textContent()).toContain(`"reads": "${reader}"`);
        expect(await result.textContent()).toContain("Water the plants");
      });
    yield* web.act("write a note", (page) =>
      page.getByRole("textbox", { name: "Note" }).fill("Water the plants"),
    );
    yield* web.act("select the already open tool", async (page) => {
      await page.getByRole("textbox", { name: "Search tools…" }).fill("who");
      await page.getByRole("button", { name: "whoami", exact: true }).click();
      await page.waitForURL(/tool=whoami/u);
      expect(await page.getByRole("textbox", { name: "Search tools…" }).inputValue()).toBe("who");
      expect(await page.getByRole("textbox", { name: "Note" }).inputValue()).toBe(
        "Water the plants",
      );
      await page.getByRole("textbox", { name: "Search tools…" }).clear();
    });
    yield* web.checkpoint("left");
    const noteKept = web.act("see the note kept", async (page) => {
      expect(await page.getByRole("textbox", { name: "Note" }).inputValue()).toBe(
        "Water the plants",
      );
    });

    yield* web.act("leave the tab in the background", (page) => showTab(page, "hidden"));
    yield* linkElsewhere(cli, local, { app: desk.id, use: "reader", name: "Garden" });
    yield* linkElsewhere(cli, local, { app: desk.id, use: "writer", name: "Kitchen" });
    yield* waitForAccounts(
      "return after the two accounts traded places",
      (page) => showTab(page, "visible"),
      "Garden (Desk service), Kitchen (Desk service)",
    );
    yield* noteKept;
    const ready = yield* web.checkpoint("ready");
    expect(ready).toContain('button "Run tool"');
    expect(ready).not.toContain('button "Run tool" [disabled]');
    yield* runs("run as the accounts named", "Garden", "Kitchen");

    yield* waitForAccounts(
      "hide and show in a single turn",
      (page) =>
        page.evaluate(() => {
          for (const state of ["hidden", "visible"]) {
            Object.defineProperty(document, "visibilityState", {
              configurable: true,
              get: () => state,
            });
            document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
          }
        }),
      "Garden (Desk service), Kitchen (Desk service)",
    );
    yield* noteKept;
    yield* web.act("leave the tab again", (page) => showTab(page, "hidden"));
    yield* linkElsewhere(cli, local, { app: desk.id, use: "writer", name: "Attic" });
    const removed = yield* HttpClient.execute(
      HttpClientRequest.delete(
        `${local.origin}/v1/accounts/${yield* accountNamed(local, "Kitchen")}`,
      ).pipe(HttpClientRequest.bearerToken(yield* local.apiKey)),
    );
    expect(removed.status).toBeLessThan(300);
    yield* waitForAccounts(
      "return after the account was replaced and deleted",
      (page) => showTab(page, "visible"),
      "Garden (Desk service), Attic (Desk service)",
    );
    yield* noteKept;
    yield* runs("run as the new account", "Garden", "Attic");
    const unlink = yield* HttpClient.execute(
      HttpClientRequest.delete(
        `${local.origin}/dashboard/api/apps/${desk.id}/accounts/user/writer/${yield* accountNamed(local, "Attic")}`,
      ).pipe(HttpClientRequest.bearerToken(yield* local.apiKey)),
    );
    expect(unlink.status).toBe(200);
    yield* web.act("see the form replaced while the writer is missing", (page) =>
      page
        .getByRole("button", { name: "Go to Accounts" })
        .or(page.getByRole("link", { name: "Go to Accounts" }))
        .waitFor(),
    );
    yield* linkElsewhere(cli, local, { app: desk.id, use: "writer", name: "Attic" });
    yield* noteKept;
    const request = "**/dashboard/api/apps/*/tools/run";
    const release = gate();
    const holdRun = async (route: Route) => {
      await release.opened;
      await route.fallback();
    };
    yield* web.actWhileLoading(
      "submit while the accounts still agree",
      "The run is held until both links change",
      async (page) => {
        await page.route(request, holdRun);
        const sent = page.waitForRequest(request);
        await page.getByRole("button", { name: "Run tool" }).click();
        await sent;
      },
    );
    yield* linkElsewhere(cli, local, { app: desk.id, use: "reader", name: "Attic" });
    yield* linkElsewhere(cli, local, { app: desk.id, use: "writer", name: "Garden" });
    const statuses: number[] = [];
    yield* web.actWhileLoading(
      "deliver the old request",
      "Release the submitted run",
      async (page) => {
        const answer = page.waitForResponse(request);
        release.open();
        statuses.push((await answer).status());
        await page.unroute(request, holdRun);
      },
    );
    expect(statuses).toEqual([409]);
    yield* web.act("see the refusal and the current accounts", async (page) => {
      await page.getByText("Check the accounts shown and run the tool again.").waitFor();
      await page
        .getByText("Attic (Desk service), Garden (Desk service)", { exact: true })
        .waitFor();
    });
    yield* noteKept;
    yield* runs("press again with the accounts now shown", "Attic", "Garden");
    yield* waitForAccounts(
      "load the page again",
      (page) => page.reload(),
      "Attic (Desk service), Garden (Desk service)",
    );

    yield* writeFiles(desk.directory, {
      "index.ts": `import { defineApp, defineProvider, object, query, router, secrets, string } from "apps";
const current = defineProvider({
  name: "New desk",
  auth: { desk: secrets({ label: "Desk", fields: object({ desk: string() }) }) },
});
const whoami = query({ input: object({}) }, async (ctx) => ctx.user.accounts.writer.map(a => a.fields.desk));
export default defineApp({ user: { accounts: { writer: current.many() } } }, { tools: router({ whoami }) });
`,
    });
    const deployed = yield* cli.run([
      "apps",
      "deploy",
      "--app",
      desk.id,
      "--files",
      desk.directory,
    ]);
    expect(deployed.exitCode, deployed.stderr).toBe(0);
    const linked = yield* HttpClient.execute(
      HttpClientRequest.post(
        `${local.origin}/dashboard/api/apps/${desk.id}/accounts/user/writer/connections`,
      ).pipe(
        HttpClientRequest.bearerToken(yield* local.apiKey),
        HttpClientRequest.bodyJsonUnsafe({
          method: "desk",
          fields: { desk: "Library" },
          label: "Library",
        }),
      ),
    );
    expect(linked.status).toBe(200);
    yield* web.act("run with only the writer that fits the new provider", async (page) => {
      await page.reload();
      await page.getByText("Library (New desk)", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Run tool" }).click();
      const result = page.getByRole("region", { name: "Tool result" });
      await result.getByText('"Library"').waitFor();
      expect(await result.textContent()).not.toContain("Garden");
    });
  }),
);
