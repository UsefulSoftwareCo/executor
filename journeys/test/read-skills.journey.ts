import { expect } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { deployApp } from "../src/implementation/app-fixtures.ts";
import { cli, mcp, web } from "../src/journeys/read-skills.ts";

const Read = Schema.Struct({
  version: Schema.String,
  revision: Schema.String,
  content: Schema.String,
  files: Schema.Array(Schema.String),
});

journey(mcp, ({ mcp }) =>
  Effect.gen(function* () {
    expect(yield* mcp.tools).toContain("skills");
    const all = yield* mcp.call("skills", {});
    expect(all.isError).toBe(false);
    const executor = yield* mcp.call("skills", { app: "executor" });
    expect(executor.isError).toBe(false);
    expect(JSON.stringify(executor.result)).toContain('"name":"code-mode"');
    const read = yield* mcp.call("skills", { app: "executor", name: "executor" });
    expect(read.isError).toBe(false);
    const first = Schema.decodeUnknownSync(Read)(read.raw);
    expect(first.files).toContain("feedback.md");
    expect(mcp.instructions).toBe(first.content.replace(/^---\n[\s\S]*?\n---\n/u, "").trim());
    const instructions = mcp.instructions?.replace(/\s+/gu, " ");
    for (const direction of [
      "On Local the user does, in Apps → Add app → Browse app catalog.",
      "On Cloud and Self-host only, use `organization.catalog",
      "`apps.importCustom` for a remote MCP server without a key.",
      "always on Local, add a remote MCP server yourself as a small app; if it needs a key, give the user its connection link.",
      "On Local only, add an MCP server that starts with a command, such as `npx`, with `localCommands.add`.",
    ])
      expect(instructions).toContain(direction);
    const reference = {
      app: "executor",
      name: "executor",
      file: "feedback.md",
      version: first.version,
      revision: first.revision,
    };
    const once = yield* mcp.call("skills", reference);
    const twice = yield* mcp.call("skills", reference);
    expect(once.isError).toBe(false);
    expect(twice.raw).toEqual(once.raw);
    const unknown = yield* mcp.call("skills", { app: "executor", name: "no-such-skill" });
    expect(unknown.isError).toBe(true);
    expect(JSON.stringify(unknown.raw)).not.toContain(first.content.slice(0, 40));
    const unknownFile = yield* mcp.call("skills", { ...reference, file: "no-such-file.md" });
    expect(unknownFile.isError).toBe(true);
    const unknownApp = yield* mcp.call("skills", { app: "no-such-app" });
    expect(unknownApp.isError).toBe(true);
  }),
);

journey(cli, ({ cli }) =>
  Effect.gen(function* () {
    const all = yield* cli.run(["skills"]);
    expect(all.exitCode).toBe(0);
    const executor = yield* cli.run(["skills", "--app", "executor"]);
    expect(executor.stdout).toContain('"name": "code-mode"');
    const read = yield* cli.run(["skills", "--app", "executor", "--name", "executor"]);
    expect(read.exitCode).toBe(0);
    const first = Schema.decodeUnknownSync(Schema.fromJsonString(Read))(read.rawStdout);
    const reference = [
      "skills",
      "--app",
      "executor",
      "--name",
      "executor",
      "--file",
      "feedback.md",
      "--version",
      first.version,
      "--revision",
      first.revision,
    ];
    const once = yield* cli.run(reference);
    const twice = yield* cli.run(reference);
    expect(once.exitCode).toBe(0);
    expect(twice.rawStdout).toBe(once.rawStdout);
    const unknownFile = yield* cli.run([...reference.slice(0, 5), "--file", "no-such-file.md"]);
    expect(unknownFile.exitCode).toBe(1);
    const unknown = yield* cli.run(["skills", "--app", "executor", "--name", "no-such-skill"]);
    expect(unknown.exitCode).toBe(1);
    expect(unknown.stdout).not.toContain(first.content.slice(0, 40));
  }),
);

journey(web, ({ local, cli, web }) =>
  Effect.gen(function* () {
    const app = yield* deployApp(cli, "Greeter", { skill: true });
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("see the Apps page", (page) =>
      page.getByRole("link", { name: "Open Greeter" }).waitFor(),
    );
    yield* web.act("open Greeter's skills", (page) =>
      page.goto(`${local.origin}/apps/${app.id}?view=skills`),
    );
    yield* web.act("see the skill list", (page) =>
      page
        .getByRole("navigation", { name: "Skill files" })
        .or(page.getByRole("alert"))
        .first()
        .waitFor(),
    );
    const listed = yield* web.checkpoint("listed");
    expect(listed).toContain('group "greeting"');
    expect(listed).toContain("Call the greet tool with the person's name.");
    yield* web.act("choose examples.md", (page) =>
      page
        .getByRole("navigation", { name: "Skill files" })
        .getByRole("button", { name: "examples.md" })
        .click(),
    );
    yield* web.act("see examples.md", (page) =>
      page.getByRole("textbox", { name: "Edit examples.md" }).waitFor(),
    );
    const file = yield* web.checkpoint("file");
    expect(file).toContain('greet({ name: \\"Ada\\" })');
  }),
);
