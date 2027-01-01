import { expect } from "@effect/vitest";
import { Effect, Schema } from "effect";
import {
  activeVersion,
  brokenIndex,
  deployApp,
  readHistory,
  readSource,
  sourceFiles,
  writeSnapshot,
} from "../src/implementation/app-fixtures.ts";
import { journey } from "../src/implementation/harness.ts";
import { cliFailed, cliFiles, cliLatest, webLatest } from "../src/journeys/deploy.ts";

const Deployed = Schema.Struct({
  app: Schema.Struct({
    format: Schema.Struct({ summary: Schema.String }),
    activeVersion: Schema.String,
  }),
  version: Schema.Struct({ id: Schema.String, sourceCommit: Schema.String }),
});
const Failure = Schema.Struct({
  error: Schema.Struct({
    code: Schema.String,
    details: Schema.Struct({
      stage: Schema.String,
      location: Schema.optional(Schema.Struct({ file: Schema.String, line: Schema.Number })),
    }),
  }),
});

journey(cliFiles, ({ cli }) =>
  Effect.gen(function* () {
    const app = yield* deployApp(cli, "Greeter");
    const directory = yield* writeSnapshot(
      cli,
      "with-skill",
      sourceFiles(app.version, { skill: true }),
    );
    const deployed = yield* cli.run([
      "apps",
      "deploy",
      "--app",
      app.id,
      "--files",
      directory,
      "--message",
      "Ship the greeting skill",
    ]);
    expect(deployed.exitCode).toBe(0);
    const result = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Deployed))(
      deployed.rawStdout,
    );
    const [latest] = yield* readHistory(cli, app.id);
    expect(latest?.message).toBe("Ship the greeting skill");
    expect(result.version.sourceCommit).toBe(latest?.commit);
    expect(result.app.activeVersion).toBe(result.version.id);
    expect(yield* activeVersion(cli, app.id)).toBe(result.version.id);
    expect(result.app.format.summary).toBe("This app's format is v1 (apps 0.0.1).");
  }),
);

journey(cliLatest, ({ cli }) =>
  Effect.gen(function* () {
    const app = yield* deployApp(cli, "Greeter");
    const source = yield* readSource(cli, app.id);
    const directory = yield* writeSnapshot(
      cli,
      "with-skill",
      sourceFiles(app.version, { skill: true }),
    );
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
      "Add the greeting skill",
    ]);
    expect(committed.exitCode).toBe(0);
    const [latest] = yield* readHistory(cli, app.id);
    expect(yield* activeVersion(cli, app.id)).toBe(app.activeVersion);
    const deployed = yield* cli.run([
      "apps",
      "deploy",
      "--app",
      app.id,
      "--commit",
      latest?.commit ?? "",
    ]);
    expect(deployed.exitCode).toBe(0);
    const result = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Deployed))(
      deployed.rawStdout,
    );
    expect(result.version.sourceCommit).toBe(latest?.commit);
    expect(yield* activeVersion(cli, app.id)).toBe(result.version.id);
    expect(result.version.id).not.toBe(app.activeVersion);
  }),
);

journey(cliFailed, ({ cli }) =>
  Effect.gen(function* () {
    const app = yield* deployApp(cli, "Greeter");
    const directory = yield* writeSnapshot(
      cli,
      "broken",
      sourceFiles(app.version, { index: brokenIndex }),
    );
    const failed = yield* cli.run([
      "apps",
      "deploy",
      "--app",
      app.id,
      "--files",
      directory,
      "--message",
      "Break the build",
    ]);
    expect(failed.exitCode).toBe(1);
    const failure = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Failure))(
      failed.rawStdout,
    );
    expect(failure.error.code).toBe("VersionBuildFailed");
    expect(failure.error.details.location).toEqual({ file: "index.ts", line: 3 });
    expect(failed.stderr).toContain("index.ts:3");
    expect(yield* activeVersion(cli, app.id)).toBe(app.activeVersion);
    const called = yield* cli.run([
      "call",
      "greeter.greet",
      "--input",
      JSON.stringify({ name: "Ada" }),
    ]);
    expect(called.exitCode).toBe(0);
    expect(called.rawStdout).toContain("Hello, Ada!");
  }),
);

journey(webLatest, ({ local, cli, web }) =>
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
    yield* web.act("open Greeter's source", (page) =>
      page.goto(`${local.origin}/apps/${app.id}?view=source`),
    );
    yield* web.act("see the working source", (page) =>
      page.getByRole("heading", { name: "Working source" }).waitFor(),
    );
    const marked = yield* web.checkpoint("not-deployed");
    expect(marked).toContain("1 newer commit not deployed");
    yield* web.act("choose Deploy latest", (page) =>
      page.getByRole("button", { name: "Deploy latest" }).click(),
    );
    yield* web.act("see the deploy finish", (page) =>
      page
        .getByRole("status")
        .filter({ hasText: "up to date" })
        .or(page.getByRole("main").getByRole("alert"))
        .first()
        .waitFor(),
    );
    const deployed = yield* web.checkpoint("deployed");
    expect(deployed).not.toContain("not deployed");
    yield* web.act("open Versions", (page) =>
      page
        .getByRole("navigation", { name: "App navigation" })
        .getByRole("link", { name: "Versions" })
        .click(),
    );
    yield* web.act("see the versions", (page) =>
      page.getByRole("navigation", { name: "Version history" }).waitFor(),
    );
    const versions = yield* web.checkpoint("versions");
    expect(versions).toContain('button "Version 2 Active');
  }),
);
