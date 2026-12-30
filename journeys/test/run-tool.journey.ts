import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { approval, fails, form, invalidJson } from "../src/journeys/run-tool.ts";
import { openAppTab } from "./support/dashboard.ts";
import { addNotebook } from "./support/notebook.ts";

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
