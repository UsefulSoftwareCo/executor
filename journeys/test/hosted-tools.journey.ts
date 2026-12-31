import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import {
  approval,
  fails,
  form,
  invalidJson,
  list,
  none,
  perAccount,
} from "../src/journeys/hosted-tools.ts";
import { openAppTab } from "./support/hosted.ts";
import { connectPlot, createGarden } from "./support/garden.ts";
import { createBlank, createNotebook } from "./support/hosted-apps.ts";
import type { HostedPerson } from "../src/implementation/harness.ts";

const notebookTools = (hosted: HostedPerson) =>
  createNotebook(hosted, { deploy: true, account: false }).pipe(
    Effect.map((app) => ({ id: app.id, name: "Notebook" })),
  );

for (const declaration of [list.selfHost, list.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openAppTab(web, hosted, yield* notebookTools(hosted), "Tools");
      yield* web.act("see the first tool", (page) =>
        page.getByRole("heading", { level: 2, name: "Double", exact: true }).waitFor(),
      );
      const listed = yield* web.checkpoint("listed");
      for (const tool of ["double", "list", "record", "refuse"])
        expect(listed).toContain(`button "${tool}"`);
      expect(listed).toContain("Only reads data");
      yield* web.act("choose record", (page) =>
        page.getByRole("button", { name: "record", exact: true }).click(),
      );
      yield* web.act("see record's inputs", (page) =>
        page.getByRole("heading", { level: 2, name: "Record", exact: true }).waitFor(),
      );
      const inspected = yield* web.checkpoint("inspected");
      expect(inspected).toContain("Makes changes");
      expect(inspected).toContain("The note");
    }),
  );

for (const declaration of [none.selfHost, none.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const blank = yield* createBlank(hosted, "Blank");
      yield* openAppTab(web, hosted, { id: blank.id, name: "Blank" }, "Tools");
      yield* web.act("see that there are no tools", (page) =>
        page
          .getByText(/no tools/i)
          .first()
          .waitFor(),
      );
      const tree = yield* web.checkpoint("no-tools");
      expect(tree).not.toContain('button "Run tool"');
    }),
  );

for (const declaration of [form.selfHost, form.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openAppTab(web, hosted, yield* notebookTools(hosted), "Tools");
      yield* web.act("enter 21", (page) =>
        page.getByRole("spinbutton", { name: "Value" }).fill("21"),
      );
      yield* web.act("run the tool", (page) =>
        page.getByRole("button", { name: "Run tool" }).click(),
      );
      yield* web.act("see the tool's answer", (page) =>
        page.getByRole("region", { name: "Tool result" }).or(page.getByRole("alert")).waitFor(),
      );
      const formResult = yield* web.checkpoint("form-result");
      expect(formResult).toContain('\\"value\\": 42');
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
        page
          .getByRole("region", { name: "Tool result" })
          .getByText('"value": 100')
          .or(page.getByRole("alert"))
          .waitFor(),
      );
      yield* web.checkpoint("json-result");
    }),
  );

for (const declaration of [invalidJson.selfHost, invalidJson.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openAppTab(web, hosted, yield* notebookTools(hosted), "Tools");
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

for (const declaration of [approval.selfHost, approval.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openAppTab(web, hosted, yield* notebookTools(hosted), "Tools");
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
      yield* web.act("list the notes", async (page) => {
        await page.getByRole("button", { name: "list", exact: true }).click();
        await page.getByRole("button", { name: "Run tool" }).click();
        await page.getByRole("region", { name: "Tool result" }).waitFor();
      });
      const declined = yield* web.checkpoint("declined");
      expect(declined).toContain('code: "[]"');
      yield* web.act("write the note again", async (page) => {
        await page.getByRole("button", { name: "record", exact: true }).click();
        await page.getByRole("textbox", { name: "Message" }).fill("Water the plants");
      });
      yield* web.act("run the tool again", (page) =>
        page.getByRole("button", { name: "Run tool" }).click(),
      );
      yield* web.act("approve", (page) => page.getByRole("button", { name: "Approve" }).click());
      yield* web.act("see the note saved", (page) =>
        page
          .getByText("Approved. The tool ran, and its result is below.")
          .or(page.getByRole("alert"))
          .waitFor(),
      );
      const approved = yield* web.checkpoint("approved");
      expect(approved).toContain('"saved\\": \\"Water the plants\\"');
    }),
  );

for (const declaration of [fails.selfHost, fails.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openAppTab(web, hosted, yield* notebookTools(hosted), "Tools");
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
      expect(tree).not.toContain("made changes");
    }),
  );

for (const declaration of [perAccount.selfHost, perAccount.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const created = yield* createGarden(hosted);
      const garden = { id: created.id, name: "Garden" };
      yield* openAppTab(web, hosted, garden, "Accounts");
      yield* connectPlot(web, "herbs", "Herb plot");
      yield* openAppTab(web, hosted, garden, "Tools");
      yield* web.act("see the herb plot's tool", (page) =>
        page.getByRole("button", { name: "basil", exact: true }).waitFor(),
      );
      const herbs = yield* web.checkpoint("herbs");
      expect(herbs).toContain('button "basil"');
      expect(herbs).not.toContain('button "tomato"');
      yield* openAppTab(web, hosted, garden, "Accounts");
      yield* connectPlot(web, "vegetables", "Vegetable plot");
      yield* openAppTab(web, hosted, garden, "Tools");
      yield* web.act("see the tools Tools lists now", (page) =>
        page
          .getByRole("button", { name: "tomato", exact: true })
          .or(page.getByRole("button", { name: "basil", exact: true }))
          .first()
          .waitFor(),
      );
      const both = yield* web.checkpoint("both");
      expect(both).toContain('button "tomato"');
      expect(both).toContain('button "basil"');
    }),
  );
