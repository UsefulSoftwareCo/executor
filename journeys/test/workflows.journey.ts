import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { invalidInput, none, start, terminate } from "../src/journeys/workflows.ts";
import { openAppTab } from "./support/dashboard.ts";
import { addBlank, addNotebook } from "./support/notebook.ts";

journey(invalidInput, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Notebook", "Workflows");
    yield* web.act("choose tally", (page) => page.getByRole("button", { name: "tally" }).click());
    yield* web.act("enter input that is not JSON", (page) =>
      page.getByRole("textbox", { name: "tally input" }).fill("{ count: "),
    );
    yield* web.act("start it", (page) =>
      page.getByRole("button", { name: "Start workflow" }).click(),
    );
    yield* web.act("see the answer to Start", (page) =>
      page.getByRole("alert").or(page.getByText("Workflow started.")).waitFor(),
    );
    const tree = yield* web.checkpoint("refused");
    expect(tree).toContain('heading "No runs yet"');
  }),
);

journey(none, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addBlank(cli, "Blank");
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Blank", "Workflows");
    yield* web.act("see there are no workflows", (page) =>
      page.getByRole("heading", { level: 2, name: "No workflows" }).waitFor(),
    );
    const tree = yield* web.checkpoint("none");
    expect(tree).not.toContain('button "Start workflow"');
  }),
);

journey(start, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Notebook", "Workflows");
    yield* web.act("choose tally", (page) => page.getByRole("button", { name: "tally" }).click());
    yield* web.act("enter its input", (page) =>
      page.getByRole("textbox", { name: "tally input" }).fill('{ "count": 3 }'),
    );
    yield* web.act("start it", (page) =>
      page.getByRole("button", { name: "Start workflow" }).click(),
    );
    yield* web.act("see the run finish", (page) =>
      page.getByRole("button", { name: /^View tally run: (?!Running)/ }).waitFor(),
    );
    const started = yield* web.checkpoint("started");
    expect(started).toContain("Workflow started.");
    yield* web.act("open the run", (page) =>
      page.getByRole("button", { name: /^View tally run: / }).click(),
    );
    yield* web.act("see its details", (page) =>
      page.getByRole("region", { name: "Workflow run details" }).waitFor(),
    );
    const details = yield* web.checkpoint("details");
    expect(details).toContain("tallied");
  }),
);

journey(terminate, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Notebook", "Workflows");
    yield* web.act("choose wait", (page) => page.getByRole("button", { name: "wait" }).click());
    yield* web.act("start it", (page) =>
      page.getByRole("button", { name: "Start workflow" }).click(),
    );
    yield* web.act("open the running run", (page) =>
      page.getByRole("button", { name: "View wait run: Running" }).click(),
    );
    yield* web.act("terminate it", (page) =>
      page
        .getByRole("button", { name: /Terminate/ })
        .first()
        .click(),
    );
    yield* web.act("see it terminated", (page) =>
      page
        .getByText(/Terminated/i)
        .first()
        .waitFor(),
    );
    yield* web.checkpoint("terminated");
  }),
);
