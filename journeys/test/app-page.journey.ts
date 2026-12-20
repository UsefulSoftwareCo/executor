import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { deployApp } from "../src/implementation/app-fixtures.ts";
import { addGreeter } from "../src/implementation/fixtures.ts";
import { journey } from "../src/implementation/harness.ts";
import { noVersion, overview, unknown } from "../src/journeys/app-page.ts";

journey(overview, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* deployApp(cli, "Greeter", { skill: true });
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("open Greeter", (page) =>
      page.getByRole("link", { name: "Open Greeter" }).click(),
    );
    yield* web.act("see its tools preview", (page) =>
      page
        .getByRole("region", { name: "App tools preview" })
        .getByRole("link", { name: /greet/ })
        .waitFor(),
    );
    const shown = yield* web.checkpoint("overview");
    expect(shown).toContain('region "App accounts"');
    expect(shown).toContain('region "App source"');
    yield* web.act("choose View all tools", (page) =>
      page
        .getByRole("region", { name: "App tools preview" })
        .getByRole("link", { name: "View all" })
        .click(),
    );
    yield* web.act("see the Tools tab", (page) =>
      page.getByRole("navigation", { name: "App tools" }).waitFor(),
    );
    yield* web.checkpoint("tools");
    yield* web.act("go back to the overview", (page) => page.goBack());
    yield* web.act("choose View files", (page) =>
      page
        .getByRole("region", { name: "App source" })
        .getByRole("link", { name: "View files" })
        .click(),
    );
    yield* web.act("see the Source tab", (page) =>
      page.getByRole("heading", { name: "Working source" }).waitFor(),
    );
    const source = yield* web.checkpoint("source");
    expect(source).toContain('button "index.ts"');
  }),
);

journey(noVersion, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addGreeter(cli, "Greeter");
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("open Greeter", (page) =>
      page.getByRole("link", { name: "Open Greeter" }).click(),
    );
    yield* web.act("see the overview", (page) =>
      page
        .getByRole("heading", { name: "No version yet" })
        .or(page.getByRole("region", { name: "App tools preview" }))
        .first()
        .waitFor(),
    );
    const shown = yield* web.checkpoint("no-version");
    expect(shown).not.toContain("App tools preview");
  }),
);

journey(unknown, ({ local, web }) =>
  Effect.gen(function* () {
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("see the Apps page", (page) =>
      page.getByRole("heading", { level: 1, name: /^Apps/ }).waitFor(),
    );
    yield* web.act("open an app id that does not exist", (page) =>
      page.goto(`${local.origin}/apps/app_00000000-0000-4000-8000-000000000000`),
    );
    yield* web.act("see the page settle on an answer", (page) =>
      page
        .getByRole("alert")
        .or(page.getByRole("region", { name: "App tools preview" }))
        .waitFor(),
    );
    const shown = yield* web.checkpoint("not-found");
    expect(shown).toContain("Executor could not find the requested app.");
    expect(shown).not.toContain("App tools preview");
  }),
);
