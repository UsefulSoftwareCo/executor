import { expect } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { addGreeter } from "../src/implementation/fixtures.ts";
import { journey } from "../src/implementation/harness.ts";
import { cli, web } from "../src/journeys/browse-apps.ts";
import { initializeExecutorRepository } from "./support/api-apps.ts";

const Listed = Schema.Array(
  Schema.Struct({ id: Schema.String, slug: Schema.String, name: Schema.String }),
);

journey(web, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("see the Executor app", (page) =>
      page.getByRole("link", { name: "Open Executor" }).waitFor(),
    );
    yield* web.checkpoint("listed");
    yield* addGreeter(cli, "Greeter");
    yield* web.act("reload the Apps page", (page) => page.reload());
    yield* web.act("see the new app", (page) =>
      page.getByRole("link", { name: "Open Greeter" }).waitFor(),
    );
    yield* web.checkpoint("added");
    const search = (page: Parameters<Parameters<typeof web.act>[1]>[0]) =>
      page.getByRole("textbox", { name: "Search apps…" });
    yield* web.act("search for greet", (page) => search(page).fill("greet"));
    yield* web.act("see only Greeter", (page) =>
      page.getByRole("link", { name: "Open Executor" }).waitFor({ state: "detached" }),
    );
    const narrowed = yield* web.checkpoint("narrowed");
    expect(narrowed).toContain('link "Open Greeter, not deployed yet"');
    yield* web.act("search for something absent", (page) => search(page).fill("zzz"));
    yield* web.act("see no matches", (page) =>
      page.getByRole("heading", { name: "No matching apps" }).waitFor(),
    );
    yield* web.checkpoint("no-match");
    yield* web.act("clear the search", (page) =>
      page.getByRole("button", { name: "Clear search" }).click(),
    );
    yield* web.act("see both apps again", (page) =>
      page.getByRole("link", { name: "Open Executor" }).waitFor(),
    );
    const cleared = yield* web.checkpoint("cleared");
    expect(cleared).toContain('link "Open Greeter, not deployed yet"');
  }),
);

journey(cli, ({ local, cli }) =>
  Effect.gen(function* () {
    yield* initializeExecutorRepository(local.url, yield* local.apiKey);
    const listed = yield* cli.run(["apps", "list"], { unorderedBy: "slug" });
    expect(listed.exitCode).toBe(0);
    const apps = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Listed))(listed.rawStdout);
    const executor = apps.find((app) => app.slug === "executor");
    expect(executor?.name).toBe("Executor");
    const history = yield* cli.run(["apps", "history", "--app", executor?.id ?? "missing"]);
    expect(history.exitCode).toBe(0);
    yield* addGreeter(cli, "Greeter");
    const after = yield* cli.run(["apps", "list"], {
      unorderedBy: "slug",
      unsettled: "repository",
    });
    const names = (yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Listed))(
      after.rawStdout,
    )).map((app) => app.name);
    expect(names.toSorted()).toEqual(["Executor", "Greeter"]);
  }),
);
