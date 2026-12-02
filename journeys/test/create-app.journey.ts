import { expect } from "@effect/vitest";
import { Effect, Path } from "effect";
import { addGreeter, appFiles, writeFiles } from "../src/implementation/fixtures.ts";
import { journey } from "../src/implementation/harness.ts";
import { cli, web } from "../src/journeys/create-app.ts";

journey(cli, ({ cli }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const broken = path.join(cli.directory, "broken");
    yield* writeFiles(broken, { "README.md": "# Not an app\n" });
    const refused = yield* cli.run(["apps", "create", "--name", "Broken", "--files", broken]);
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("expected a root index.ts");
    const unchanged = yield* cli.json(
      yield* cli.run(["apps", "list"], { unorderedBy: "slug", unsettled: "repository" }),
    );
    expect(unchanged).not.toContainEqual(expect.objectContaining({ name: "Broken" }));

    const app = yield* addGreeter(cli, "Greeter");
    expect(app.slug).toBe("greeter");
    const source = yield* cli.run(["apps", "source", "--app", app.id]);
    expect(source.exitCode).toBe(0);
    for (const content of Object.values(appFiles(app.version)))
      expect(source.rawStdout).toContain(JSON.stringify(content).slice(1, 40));
    const deployed = yield* cli.run(["apps", "deploy", "--app", app.id, "--files", app.directory]);
    expect(deployed.exitCode).toBe(0);
  }),
);

journey(web, ({ local, web }) =>
  Effect.gen(function* () {
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("open Add app", (page) => page.getByRole("button", { name: "Add app" }).click());
    yield* web.act("choose From scratch", (page) =>
      page.getByRole("menuitem", { name: /From scratch/ }).click(),
    );
    const description = "Every morning, post the weather in Lisbon to my notes.";
    yield* web.act("describe the app", (page) =>
      page
        .getByRole("dialog")
        .getByRole("textbox", { name: "What should it do?" })
        .fill(description),
    );
    yield* web.act("see the prompt include the description", (page) =>
      page.getByRole("dialog").getByText(description, { exact: false }).last().waitFor(),
    );
    const tree = yield* web.checkpoint("prompt");
    expect(tree).toContain("Send this to your agent");
  }),
);
