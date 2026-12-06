import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey, type HostedPerson } from "../src/implementation/harness.ts";
import { invalidInput, none, start, terminate } from "../src/journeys/hosted-workflows.ts";
import { openAppTab } from "./support/hosted.ts";
import { createBlank, createNotebook } from "./support/hosted-apps.ts";

const notebook = (hosted: HostedPerson) =>
  createNotebook(hosted, { deploy: true, account: false }).pipe(
    Effect.map((app) => ({ id: app.id, name: "Notebook" })),
  );

for (const declaration of [invalidInput.selfHost, invalidInput.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openAppTab(web, hosted, yield* notebook(hosted), "Workflows");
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

for (const declaration of [none.selfHost, none.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const blank = yield* createBlank(hosted, "Blank");
      yield* openAppTab(web, hosted, { id: blank.id, name: "Blank" }, "Workflows");
      yield* web.act("see there are no workflows", (page) =>
        page.getByRole("heading", { level: 2, name: "No workflows" }).waitFor(),
      );
      const tree = yield* web.checkpoint("none");
      expect(tree).not.toContain('button "Start workflow"');
    }),
  );

for (const declaration of [start.selfHost, start.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openAppTab(web, hosted, yield* notebook(hosted), "Workflows");
      yield* web.act("choose tally", (page) => page.getByRole("button", { name: "tally" }).click());
      yield* web.act("enter its input", (page) =>
        page.getByRole("textbox", { name: "tally input" }).fill('{ "count": 3 }'),
      );
      yield* web.act("start it", (page) =>
        page.getByRole("button", { name: "Start workflow" }).click(),
      );
      yield* web.act("see the run finish", (page) =>
        page.getByRole("button", { name: /^View tally run: (?:Complete|Failed)$/u }).waitFor(),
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

for (const declaration of [terminate.selfHost, terminate.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openAppTab(web, hosted, yield* notebook(hosted), "Workflows");
      yield* web.act("choose wait", (page) => page.getByRole("button", { name: "wait" }).click());
      yield* web.act("start it", (page) =>
        page.getByRole("button", { name: "Start workflow" }).click(),
      );
      yield* web.act("open the running run", (page) =>
        page.getByRole("button", { name: /^View wait run: (?:Queued|Running|Waiting)$/u }).click(),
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
