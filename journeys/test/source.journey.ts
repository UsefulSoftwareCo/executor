import { expect } from "@effect/vitest";
import { Effect, FileSystem, Path, Schema } from "effect";
import {
  activeVersion,
  deployApp,
  readHistory,
  readSource,
  sourceFiles,
  writeSnapshot,
} from "../src/implementation/app-fixtures.ts";
import { journey } from "../src/implementation/harness.ts";
import {
  cliFiles,
  cliHistory,
  commit,
  largeBinary,
  out,
  staleCommit,
  webFiles,
  webHistory,
} from "../src/journeys/source.ts";

const Committed = Schema.Struct({
  revision: Schema.Struct({ commit: Schema.String }),
  removed: Schema.Struct({ count: Schema.Number, paths: Schema.Array(Schema.String) }),
});

const pixel = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x01,
]);

journey(cliFiles, ({ cli }) =>
  Effect.gen(function* () {
    const app = yield* deployApp(cli, "Greeter", { skill: true });
    const source = yield* readSource(cli, app.id);
    const expected = sourceFiles(app.version, { skill: true });
    expect(source.files.map((file) => file.path).toSorted()).toEqual(
      Object.keys(expected).toSorted(),
    );
    const byPath = new Map(Object.entries(expected));
    for (const file of source.files) expect(file.content).toBe(byPath.get(file.path));
  }),
);

journey(cliHistory, ({ cli }) =>
  Effect.gen(function* () {
    const app = yield* deployApp(cli, "Greeter");
    const source = yield* readSource(cli, app.id);
    const directory = yield* writeSnapshot(
      cli,
      "with-skill",
      sourceFiles(app.version, { skill: true }),
    );
    yield* cli.run([
      "apps",
      "commit",
      "--app",
      app.id,
      "--files",
      directory,
      "--expected",
      source.revision.commit,
      "--message",
      "Add the greeting skill",
    ]);
    const history = yield* readHistory(cli, app.id);
    expect(history.map((entry) => entry.message)).toEqual([
      "Add the greeting skill",
      "Deploy",
      "Create app",
    ]);
  }),
);

journey(commit, ({ cli }) =>
  Effect.gen(function* () {
    const app = yield* deployApp(cli, "Greeter", { skill: true });
    const before = yield* readSource(cli, app.id);
    const directory = yield* writeSnapshot(cli, "without-skill", sourceFiles(app.version));
    const committed = yield* cli.run([
      "apps",
      "commit",
      "--app",
      app.id,
      "--files",
      directory,
      "--expected",
      before.revision.commit,
      "--message",
      "Drop the greeting skill",
    ]);
    expect(committed.exitCode).toBe(0);
    const result = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Committed))(
      committed.rawStdout,
    );
    expect(result.removed).toEqual({
      count: 2,
      paths: ["skills/greeting/SKILL.md", "skills/greeting/examples.md"],
    });
    const after = yield* readSource(cli, app.id);
    expect(after.revision.commit).toBe(result.revision.commit);
    expect(after.files.map((file) => file.path).toSorted()).toEqual(["index.ts", "package.json"]);
    const [latest] = yield* readHistory(cli, app.id);
    expect(latest?.message).toBe("Drop the greeting skill");
    expect(yield* activeVersion(cli, app.id)).toBe(app.activeVersion);
    const skills = yield* cli.run(["skills", "--app", "greeter"]);
    expect(skills.stdout).toContain('"name": "greeting"');
  }),
);

journey(staleCommit, ({ cli }) =>
  Effect.gen(function* () {
    const app = yield* deployApp(cli, "Greeter");
    const first = yield* readSource(cli, app.id);
    const directory = yield* writeSnapshot(
      cli,
      "with-skill",
      sourceFiles(app.version, { skill: true }),
    );
    const saved = yield* cli.run([
      "apps",
      "commit",
      "--app",
      app.id,
      "--files",
      directory,
      "--expected",
      first.revision.commit,
      "--message",
      "Add the greeting skill",
    ]);
    expect(saved.exitCode).toBe(0);
    const stale = yield* cli.run([
      "apps",
      "commit",
      "--app",
      app.id,
      "--files",
      directory,
      "--expected",
      first.revision.commit,
      "--message",
      "Based on an older commit",
    ]);
    expect(stale.exitCode).toBe(1);
    expect(stale.stderr).toContain("The app's source changed since it was read.");
    const history = yield* readHistory(cli, app.id);
    expect(history.map((entry) => entry.message)).not.toContain("Based on an older commit");
    expect(history[0]?.message).toBe("Add the greeting skill");
  }),
);

journey(out, ({ cli }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const app = yield* deployApp(cli, "Greeter", { skill: true });
    const source = yield* readSource(cli, app.id);
    const directory = yield* writeSnapshot(
      cli,
      "with-image",
      sourceFiles(app.version, { skill: true }),
    );
    yield* fs.makeDirectory(path.join(directory, "ui", "public"), { recursive: true });
    yield* fs.writeFile(path.join(directory, "ui", "public", "pixel.png"), pixel);
    const committed = yield* cli.run([
      "apps",
      "commit",
      "--app",
      app.id,
      "--files",
      directory,
      "--expected",
      source.revision.commit,
      "--message",
      "Add an image",
    ]);
    expect(committed.exitCode).toBe(0);
    const target = path.join(cli.directory, "written");
    const written = yield* cli.run(["apps", "source", "--app", app.id, "--out", target]);
    expect(written.exitCode).toBe(0);
    const expected = { ...sourceFiles(app.version, { skill: true }) };
    for (const [name, content] of Object.entries(expected))
      expect(yield* fs.readFileString(path.join(target, name))).toBe(content);
    expect([...(yield* fs.readFile(path.join(target, "ui", "public", "pixel.png")))]).toEqual([
      ...pixel,
    ]);
    const again = yield* cli.run(["apps", "source", "--app", app.id, "--out", target]);
    expect(again.exitCode).toBe(1);
    const refused = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))(
      again.rawStdout,
    );
    expect(refused).toMatchObject({
      error: {
        code: "SourceRejected",
        message: `${target} is not empty.`,
        details: { reason: "invalid", paths: [] },
      },
    });
    expect(again.stderr).toContain("is not empty.\nCode: SourceRejected");
    expect([...(yield* fs.readFile(path.join(target, "ui", "public", "pixel.png")))]).toEqual([
      ...pixel,
    ]);
  }),
);

journey(largeBinary, ({ cli }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const app = yield* deployApp(cli, "Greeter");
    const clip = new Uint8Array(8 * 1024 * 1024).map((_, index) => 255 - (index % 251));
    const other = clip.toReversed();
    const kept = (name: string, bytes: Uint8Array) =>
      Effect.gen(function* () {
        const target = path.join(cli.directory, name);
        const written = yield* cli.run(["apps", "source", "--app", app.id, "--out", target]);
        expect(written.exitCode).toBe(0);
        const saved = yield* fs.readFile(path.join(target, "ui", "public", "clip.bin"));
        return Buffer.compare(saved, bytes) === 0;
      });
    const files = sourceFiles(app.version);
    const directory = yield* writeSnapshot(cli, "with-clip", files);
    yield* fs.makeDirectory(path.join(directory, "ui", "public"), { recursive: true });
    yield* fs.writeFile(path.join(directory, "ui", "public", "clip.bin"), clip);
    const first = yield* readSource(cli, app.id);
    const saved = yield* cli.run([
      "apps",
      "commit",
      "--app",
      app.id,
      "--files",
      directory,
      "--expected",
      first.revision.commit,
      "--message",
      "Add a clip",
    ]);
    expect(saved.exitCode).toBe(0);
    expect(yield* kept("from-folder", clip)).toBe(true);
    const json = path.join(cli.directory, "with-clip.json");
    yield* fs.writeFileString(
      json,
      JSON.stringify([
        ...Object.entries(files).map(([name, content]) => ({
          path: name,
          content: `${content}\n`,
        })),
        {
          path: "ui/public/clip.bin",
          content: Buffer.from(other).toString("base64"),
          encoding: "base64",
        },
      ]),
    );
    const deployed = yield* cli.run(["apps", "deploy", "--app", app.id, "--files", json]);
    expect(deployed.exitCode).toBe(0);
    expect(yield* kept("from-json", other)).toBe(true);
  }),
);

journey(webFiles, ({ local, cli, web }) =>
  Effect.gen(function* () {
    const app = yield* deployApp(cli, "Greeter", { skill: true });
    const source = yield* readSource(cli, app.id);
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("see the Apps page", (page) =>
      page.getByRole("link", { name: "Open Greeter" }).waitFor(),
    );
    yield* web.act("open Greeter's source", (page) =>
      page.goto(`${local.origin}/apps/${app.id}?view=source`),
    );
    yield* web.act("see the source files", (page) =>
      page
        .getByRole("navigation", { name: "Source files" })
        .getByRole("button", { name: "index.ts" })
        .waitFor(),
    );
    const files = yield* web.checkpoint("files");
    for (const file of source.files) expect(files).toContain(file.path.split("/").at(-1) ?? "");
    yield* web.act("choose package.json", (page) =>
      page
        .getByRole("navigation", { name: "Source files" })
        .getByRole("button", { name: "package.json" })
        .click(),
    );
    yield* web.act("see package.json", (page) =>
      page.getByRole("button", { name: "package.json", pressed: true }).waitFor(),
    );
    const shown = yield* web.checkpoint("file");
    expect(shown).toContain(`\\"apps\\": \\"${app.version}\\"`);
  }),
);

journey(webHistory, ({ local, cli, web }) =>
  Effect.gen(function* () {
    const app = yield* deployApp(cli, "Greeter");
    const source = yield* readSource(cli, app.id);
    const directory = yield* writeSnapshot(
      cli,
      "with-skill",
      sourceFiles(app.version, { skill: true }),
    );
    yield* cli.run([
      "apps",
      "commit",
      "--app",
      app.id,
      "--files",
      directory,
      "--expected",
      source.revision.commit,
      "--message",
      "Add the greeting skill",
    ]);
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("see the Apps page", (page) =>
      page.getByRole("link", { name: "Open Greeter" }).waitFor(),
    );
    yield* web.act("open Greeter's history", (page) =>
      page.goto(`${local.origin}/apps/${app.id}?view=history`),
    );
    yield* web.act("see the history", (page) =>
      page.getByRole("region", { name: "Source history" }).getByRole("listitem").first().waitFor(),
    );
    const history = yield* web.checkpoint("history");
    expect(history.indexOf("Add the greeting skill")).toBeLessThan(history.indexOf("Create app"));
    expect(history).toContain("Add the greeting skill");
  }),
);
