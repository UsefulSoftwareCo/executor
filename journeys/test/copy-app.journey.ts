import { expect } from "@effect/vitest";
import { Effect, Path, Schema } from "effect";
import { deployApp, sourceFiles, writeTree } from "../src/implementation/app-fixtures.ts";
import { journey } from "../src/implementation/harness.ts";
import { cli as copyCli, web, webHistory } from "../src/journeys/copy-app.ts";

const Copied = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  copiedFrom: Schema.Struct({ name: Schema.String, commit: Schema.String }),
});
const Source = Schema.Struct({
  revision: Schema.Struct({ commit: Schema.String }),
  files: Schema.Array(Schema.Struct({ path: Schema.String })),
});
const History = Schema.Array(Schema.Struct({ commit: Schema.String, message: Schema.String }));

journey(web, ({ local, cli, web }) =>
  Effect.gen(function* () {
    const app = yield* deployApp(cli, "Greeter");
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("see the Apps page", (page) =>
      page.getByRole("link", { name: "Open Greeter" }).waitFor(),
    );
    yield* web.act("open Greeter's settings", (page) =>
      page.goto(`${local.origin}/apps/${app.id}?view=settings`),
    );
    yield* web.act("choose Make a copy", (page) =>
      page.getByRole("button", { name: "Make a copy" }).click(),
    );
    yield* web.act("name the copy", (page) =>
      page.getByRole("dialog").getByRole("textbox").first().fill("Greeter copy"),
    );
    yield* web.act("confirm the copy", (page) =>
      page.getByRole("dialog").getByRole("button", { name: /copy/i }).last().click(),
    );
    yield* web.act("see the copy's source", (page) =>
      page.getByRole("heading", { name: "Greeter copy overview" }).waitFor(),
    );
    const copied = yield* web.checkpoint("copied");
    expect(copied).toContain('button "index.ts"');
    yield* web.act("open the copy's settings", (page) =>
      page
        .getByRole("navigation", { name: "App navigation" })
        .getByRole("link", { name: "Settings" })
        .click(),
    );
    yield* web.act("see the settings", (page) =>
      page.getByRole("region", { name: "App name" }).waitFor(),
    );
    const settings = yield* web.checkpoint("settings");
    expect(settings).toContain("Greeter");
  }),
);

journey(webHistory, ({ local, cli, web }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const app = yield* deployApp(cli, "Greeter");
    const copy = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Copied))(
      (yield* cli.run(["apps", "copy", "--app", app.id, "--name", "Greeter copy"])).rawStdout,
    );
    const source = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Source))(
      (yield* cli.run(["apps", "source", "--app", copy.id])).rawStdout,
    );
    const changed = path.join(cli.directory, "changed");
    yield* writeTree(changed, sourceFiles(app.version, { skill: true }));
    const committed = yield* cli.run([
      "apps",
      "commit",
      "--app",
      copy.id,
      "--files",
      changed,
      "--expected",
      source.revision.commit,
      "--message",
      "Teach the copy to greet",
    ]);
    expect(committed.exitCode).toBe(0);
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("see the Apps page", (page) =>
      page.getByRole("link", { name: "Open Greeter" }).first().waitFor(),
    );
    yield* web.act("open the original's history", (page) =>
      page.goto(`${local.origin}/apps/${app.id}?view=history`),
    );
    yield* web.act("see the history", (page) =>
      page.getByRole("region", { name: "Source history" }).getByRole("listitem").first().waitFor(),
    );
    const original = yield* web.checkpoint("original");
    expect(original).not.toContain("Teach the copy to greet");
  }),
);

journey(copyCli, ({ cli }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const app = yield* deployApp(cli, "Greeter");
    const copied = yield* cli.run(["apps", "copy", "--app", app.id, "--name", "Greeter copy"]);
    expect(copied.exitCode).toBe(0);
    const copy = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Copied))(copied.rawStdout);
    expect(copy.copiedFrom.name).toBe("Greeter");
    const read = (id: string) =>
      cli
        .run(["apps", "source", "--app", id])
        .pipe(
          Effect.flatMap((result) =>
            Schema.decodeUnknownEffect(Schema.fromJsonString(Source))(result.rawStdout),
          ),
        );
    const original = yield* read(app.id);
    const duplicate = yield* read(copy.id);
    expect(duplicate.files.map((file) => file.path)).toEqual(
      original.files.map((file) => file.path),
    );
    const changed = path.join(cli.directory, "changed");
    yield* writeTree(changed, sourceFiles(app.version, { skill: true }));
    const committed = yield* cli.run([
      "apps",
      "commit",
      "--app",
      copy.id,
      "--files",
      changed,
      "--expected",
      duplicate.revision.commit,
      "--message",
      "Teach the copy to greet",
    ]);
    expect(committed.exitCode).toBe(0);
    const history = (id: string) =>
      cli
        .run(["apps", "history", "--app", id])
        .pipe(
          Effect.flatMap((result) =>
            Schema.decodeUnknownEffect(Schema.fromJsonString(History))(result.rawStdout),
          ),
        );
    expect((yield* history(copy.id)).map((entry) => entry.message)).toContain(
      "Teach the copy to greet",
    );
    expect((yield* history(app.id)).map((entry) => entry.message)).not.toContain(
      "Teach the copy to greet",
    );
    expect((yield* read(app.id)).revision.commit).toBe(original.revision.commit);
  }),
);
