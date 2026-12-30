import { expect } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { addGreeter } from "../src/implementation/fixtures.ts";
import { journey } from "../src/implementation/harness.ts";
import { managedKept, remove } from "../src/journeys/delete-app.ts";

const Listed = Schema.Array(Schema.Struct({ id: Schema.String, slug: Schema.String }));

journey(remove, ({ local, cli, web }) =>
  Effect.gen(function* () {
    const app = yield* addGreeter(cli, "Greeter");
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("see the Apps page", (page) =>
      page.getByRole("link", { name: "Open Greeter" }).waitFor(),
    );
    yield* web.act("open Delete app for Greeter", (page) =>
      page.goto(`${local.origin}/apps/${app.id}/delete`),
    );
    yield* web.act("see the confirmation", (page) =>
      page.getByRole("heading", { name: "Delete app?" }).waitFor(),
    );
    yield* web.checkpoint("confirm");
    yield* web.act("confirm Delete app", (page) =>
      page.getByRole("button", { name: "Delete app" }).click(),
    );
    yield* web.act("see the Apps page, or an error", (page) =>
      page
        .getByRole("heading", { level: 1, name: /^Apps/ })
        .or(page.getByRole("main").getByRole("alert"))
        .first()
        .waitFor(),
    );
    const gone = yield* web.checkpoint("gone");
    expect(gone).not.toContain('link "Open Greeter"');
    expect(gone).toContain('link "Open Executor"');
    yield* web.act("open the Accounts page", (page) =>
      page
        .getByRole("navigation", { name: "Main navigation" })
        .getByRole("link", { name: /^Accounts/ })
        .click(),
    );
    yield* web.act("see the Accounts page", (page) =>
      page.getByRole("heading", { level: 1, name: /^Accounts/ }).waitFor(),
    );
    const accounts = yield* web.checkpoint("accounts");
    expect(accounts).toContain("Local Executor");
    const listed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Listed))(
      (yield* cli.run(["apps", "list"], { unorderedBy: "slug" })).rawStdout,
    );
    expect(listed.map((entry) => entry.slug)).toEqual(["executor"]);
  }),
);

journey(managedKept, ({ cli, local, web }) =>
  Effect.gen(function* () {
    yield* addGreeter(cli, "Greeter");
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("open Executor's Settings", async (page) => {
      await page.getByRole("link", { name: "Open Executor" }).click();
      await page
        .getByRole("navigation", { name: "App navigation" })
        .getByRole("link", { name: "Settings" })
        .click();
      await page
        .getByText("This app is managed by Executor", { exact: false })
        .or(page.getByRole("button", { name: /Delete/u }))
        .or(page.getByRole("alert"))
        .first()
        .waitFor();
    });
    const managed = yield* web.checkpoint("managed");
    expect(managed).not.toContain('button "Delete app"');
    yield* web.act("go back to Apps", async (page) => {
      await page.getByRole("link", { name: "Back to apps" }).click();
      await page.getByRole("link", { name: "Open Greeter" }).waitFor();
    });
    const listed = yield* web.checkpoint("still-listed");
    expect(listed).toContain('link "Open Executor"');
  }),
);
