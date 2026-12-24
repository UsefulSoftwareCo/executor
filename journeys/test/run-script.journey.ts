import { expect } from "@effect/vitest";
import type { CliDriver, McpDriver } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { frameworkVersion, writeFiles } from "../src/implementation/fixtures.ts";
import { journey } from "../src/implementation/harness.ts";
import { changed, run } from "../src/journeys/run-script.ts";
import { addSource, addTally } from "./support/notebook.ts";

const Read = Schema.Struct({ revision: Schema.String, files: Schema.Array(Schema.String) });
const Paused = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});

const file = "scripts/tally.js";
const skill = `---
name: tallying
description: Add marks to the tally and confirm them.
---

Run ${file} with { marks }, the number of marks to add.
`;
const script = `for (let mark = 0; mark < input.marks; mark += 1) await tools.tally.add({});
const { confirmed } = await tools.tally.confirm({});
return { asked: input.marks, confirmed };
`;

const addShortcuts = (cli: CliDriver) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(cli);
    return yield* addSource(cli, {
      name: "Shortcuts",
      deploy: true,
      files: {
        "index.ts": `import { defineApp, router } from "apps";\n\nexport default defineApp({}, { tools: router({}) });\n`,
        "package.json": `${JSON.stringify({ name: "shortcuts", private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
        "skills/tallying/SKILL.md": skill,
        [`skills/tallying/${file}`]: script,
      },
    });
  });

const readScript = (mcp: McpDriver) =>
  Effect.gen(function* () {
    const read = Schema.decodeUnknownSync(Read)(
      (yield* mcp.call("skills", { app: "shortcuts", name: "tallying" })).raw,
    );
    expect(read.files).toContain(file);
    return { app: "shortcuts", skill: "tallying", file, revision: read.revision };
  });

const countMarks = (mcp: McpDriver) =>
  Effect.map(
    mcp.call("execute", { code: "return (await tools.tally.count({})).total;" }),
    ({ raw }) => raw,
  );

journey(run, ({ cli, mcp }) =>
  Effect.gen(function* () {
    yield* addTally(cli);
    yield* addShortcuts(cli);
    const saved = yield* readScript(mcp);
    const paused = Schema.decodeUnknownSync(Paused)(
      (yield* mcp.call("execute", { script: saved, input: { marks: 2 } })).raw,
    );
    const finished = yield* mcp.call("resume", {
      requestId: paused.requestId,
      response: { action: "accept", content: {} },
    });
    expect(finished.raw).toMatchObject({
      status: "completed",
      execution: { ok: true, value: { asked: 2, confirmed: 2 } },
    });

    const both = yield* mcp.call("execute", { script: saved, code: "return 1;" });
    expect(both.isError).toBe(true);
    const missing = yield* mcp.call("execute", {
      script: { ...saved, file: "scripts/missing.js" },
    });
    expect(missing.isError).toBe(true);
    const unread = yield* mcp.call("execute", { script: { ...saved, revision: "unread" } });
    expect(unread.isError).toBe(true);
  }),
);

journey(changed, ({ cli, mcp }) =>
  Effect.gen(function* () {
    yield* addTally(cli);
    const app = yield* addShortcuts(cli);
    const saved = yield* readScript(mcp);
    yield* writeFiles(`${app.directory}/skills/tallying/scripts`, {
      "tally.js": script.replace("input.marks;", "input.marks * 10;"),
    });
    const deployed = yield* cli.run(["apps", "deploy", "--app", app.id, "--files", app.directory]);
    expect(deployed.exitCode).toBe(0);
    const refused = yield* mcp.call("execute", { script: saved, input: { marks: 1 } });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.raw)).toContain("changed since the revision you gave");
    expect(yield* countMarks(mcp)).toMatchObject({ execution: { ok: true, value: 0 } });
  }),
);
