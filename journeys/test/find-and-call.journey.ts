import { expect } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { journey } from "../src/implementation/harness.ts";
import {
  approvalCli,
  approvalMcp,
  callCli,
  callMcp,
  describeCli,
  describeMcp,
  searchCli,
  searchMcp,
  unavailableMcp,
} from "../src/journeys/find-and-call.ts";
import { addBroken, addNotebook } from "./support/notebook.ts";

const Page = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String })),
  next: Schema.NullOr(Schema.Struct({ offset: Schema.Number })),
});
const Paused = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});
const notebookTools = [
  "tools.notebook.double",
  "tools.notebook.list",
  "tools.notebook.record",
  "tools.notebook.refuse",
];

journey(searchMcp, ({ cli, mcp }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const byWords = yield* mcp.call("search", { query: "double a number" });
    expect(byWords.isError).toBe(false);
    expect(Schema.decodeUnknownSync(Page)(byWords.raw).items[0]?.path).toBe(
      "tools.notebook.double",
    );
    const first = Schema.decodeUnknownSync(Page)(
      (yield* mcp.call("search", { namespace: "notebook", limit: 3 })).raw,
    );
    expect(first.next).not.toBeNull();
    const second = Schema.decodeUnknownSync(Page)(
      (yield* mcp.call("search", { namespace: "notebook", limit: 3, offset: first.next?.offset }))
        .raw,
    );
    expect(second.next).toBeNull();
    const paths = [...first.items, ...second.items].map((item) => item.path);
    expect(paths.toSorted()).toEqual(notebookTools);
  }),
);

journey(searchCli, ({ cli }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const byWords = yield* cli.run(["search", "double a number"]);
    expect(byWords.exitCode).toBe(0);
    expect(
      Schema.decodeUnknownSync(Schema.fromJsonString(Page))(byWords.rawStdout).items[0]?.path,
    ).toBe("tools.notebook.double");
    const first = Schema.decodeUnknownSync(Schema.fromJsonString(Page))(
      (yield* cli.run(["search", "--namespace", "notebook", "--limit", "3"])).rawStdout,
    );
    expect(first.next).not.toBeNull();
    const second = Schema.decodeUnknownSync(Schema.fromJsonString(Page))(
      (yield* cli.run([
        "search",
        "--namespace",
        "notebook",
        "--limit",
        "3",
        "--offset",
        String(first.next?.offset),
      ])).rawStdout,
    );
    expect(second.next).toBeNull();
    const paths = [...first.items, ...second.items].map((item) => item.path);
    expect(paths.toSorted()).toEqual(notebookTools);
  }),
);

journey(describeMcp, ({ cli, mcp }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const described = yield* mcp.call("describe", {
      paths: ["tools.notebook.record", "tools.notebook.recrd"],
    });
    expect(described.isError).toBe(false);
    const text = JSON.stringify(described.raw);
    expect(text).toContain("message: string");
    expect(text).toContain('"missing":[{"path":"tools.notebook.recrd"');
    expect(text).toContain('"matches":["tools.notebook.record"');
  }),
);

journey(describeCli, ({ cli }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const described = yield* cli.run(["describe", "tools.notebook.record", "tools.notebook.recrd"]);
    expect(described.exitCode).toBe(0);
    expect(described.rawStdout).toContain("message: string");
    expect(described.rawStdout).toContain('"path": "tools.notebook.recrd"');
    expect(described.rawStdout).not.toContain("recrd(input");
  }),
);

journey(approvalMcp, ({ cli, mcp }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const paused = yield* mcp.call("call", {
      calls: [{ path: "tools.notebook.record", input: { message: "Water the plants" } }],
    });
    expect(Schema.decodeUnknownSync(Paused)(paused.raw).status).toBe("approval-required");
    const notes = yield* cli.run(["call", "tools.notebook.list"]);
    expect(notes.rawStdout).toContain('"value": []');
  }),
);

journey(approvalCli, ({ cli }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const paused = yield* cli.run([
      "call",
      "tools.notebook.record",
      "--input",
      '{"message":"Water the plants"}',
    ]);
    expect(Schema.decodeUnknownSync(Schema.fromJsonString(Paused))(paused.rawStdout).status).toBe(
      "approval-required",
    );
  }),
);

journey(unavailableMcp, ({ cli, mcp }) =>
  Effect.gen(function* () {
    yield* addBroken(cli, "Archive");
    const found = yield* mcp.call("search", { query: "archive" });
    expect(found.isError).toBe(false);
    expect(JSON.stringify(found.raw)).toContain("The archive is being rebuilt.");
    expect(Schema.decodeUnknownSync(Page)(found.raw).items).toEqual([]);
  }),
);

const Calls = Schema.Struct({
  execution: Schema.Struct({
    value: Schema.Array(
      Schema.Struct({
        path: Schema.String,
        ok: Schema.Boolean,
        value: Schema.optionalKey(Schema.Unknown),
        error: Schema.optionalKey(Schema.Struct({ message: Schema.String })),
      }),
    ),
  }),
});
const both = [
  { path: "tools.notebook.double", input: { value: 4 } },
  { path: "tools.notebook.refuse", input: {} },
];

journey(callMcp, ({ cli, mcp }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const called = Schema.decodeUnknownSync(Calls)((yield* mcp.call("call", { calls: both })).raw);
    const [doubled, refused] = called.execution.value;
    expect(doubled).toEqual({ path: "tools.notebook.double", ok: true, value: { value: 8 } });
    expect(refused?.ok).toBe(false);
    expect(refused?.error?.message).toContain("The notebook is closed today.");
  }),
);

journey(callCli, ({ cli }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const one = yield* cli.json(
      yield* cli.run(["call", "tools.notebook.double", "--input", '{"value":4}']),
    );
    expect(JSON.stringify(one)).toContain('"value":{"value":8}');
    const several = yield* cli.json(yield* cli.run(["call", "--input", JSON.stringify(both)]));
    const [doubled, refused] = Schema.decodeUnknownSync(Calls)(several).execution.value;
    expect(doubled?.value).toEqual({ value: 8 });
    expect(refused?.error?.message).toContain("The notebook is closed today.");
  }),
);
