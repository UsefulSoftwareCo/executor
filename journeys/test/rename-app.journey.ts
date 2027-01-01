import { expect } from "@effect/vitest";
import type { Page } from "@executor-js/lab";
import { Effect } from "effect";
import { addGreeter } from "../src/implementation/fixtures.ts";
import { journey } from "../src/implementation/harness.ts";
import { nameTaken, rename } from "../src/journeys/rename-app.ts";

const openSettings = (page: Page, origin: string, app: string) =>
  page.goto(`${origin}/apps/${app}?view=settings`);

journey(rename, ({ local, cli, web }) =>
  Effect.gen(function* () {
    const app = yield* addGreeter(cli, "Greeter");
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("see the Apps page", (page) =>
      page.getByRole("link", { name: "Open Greeter" }).waitFor(),
    );
    yield* web.act("open Greeter's settings", (page) => openSettings(page, local.origin, app.id));
    yield* web.act("choose Rename", (page) => page.getByRole("button", { name: "Rename" }).click());
    yield* web.act("type the new name", (page) =>
      page.getByRole("dialog").getByRole("textbox", { name: "App name" }).fill("Welcomer"),
    );
    yield* web.act("choose Save name", (page) =>
      page.getByRole("button", { name: "Save name" }).click(),
    );
    yield* web.act("see the dialog close", (page) =>
      page.getByRole("dialog").waitFor({ state: "detached" }),
    );
    const renamed = yield* web.checkpoint("renamed");
    expect(renamed).toContain('heading "Welcomer overview"');
    yield* web.act("open the Apps page", (page) => page.goto(`${local.origin}/apps`));
    yield* web.act("see the Apps page", (page) =>
      page.getByRole("link", { name: /^Open (Welcomer|Greeter)\b/ }).waitFor(),
    );
    const listed = yield* web.checkpoint("listed");
    expect(listed).toContain('link "Open Welcomer, not deployed yet"');
    expect(listed).not.toContain('link "Open Greeter');
  }),
);

journey(nameTaken, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addGreeter(cli, "Welcomer");
    const app = yield* addGreeter(cli, "Greeter");
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("see the Apps page", (page) =>
      page.getByRole("link", { name: "Open Greeter" }).waitFor(),
    );
    yield* web.act("open Greeter's settings", (page) => openSettings(page, local.origin, app.id));
    yield* web.act("choose Rename", (page) => page.getByRole("button", { name: "Rename" }).click());
    yield* web.act("type the other app's name", (page) =>
      page.getByRole("dialog").getByRole("textbox", { name: "App name" }).fill("Welcomer"),
    );
    yield* web.act("choose Save name", (page) =>
      page.getByRole("button", { name: "Save name" }).click(),
    );
    yield* web.act("see an answer", (page) =>
      page
        .getByRole("dialog")
        .getByRole("alert")
        .or(page.getByRole("dialog").getByText(/already|another name|taken/i))
        .or(page.getByRole("heading", { name: "Welcomer overview" }))
        .first()
        .waitFor(),
    );
    yield* web.checkpoint("refused");
    yield* web.act("reload the page", (page) => page.reload());
    yield* web.act("see the settings again", (page) =>
      page.getByRole("button", { name: "Rename" }).waitFor(),
    );
    const kept = yield* web.checkpoint("kept");
    expect(kept).toContain('heading "Greeter overview"');
  }),
);
