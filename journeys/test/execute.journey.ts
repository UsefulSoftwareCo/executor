import { expect } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { journey } from "../src/implementation/harness.ts";
import {
  chainedCli,
  chainedMcp,
  errorCli,
  errorMcp,
  limitsCli,
  limitsMcp,
  pauseCli,
  pauseMcp,
} from "../src/journeys/execute.ts";
import { addNotebook, addTally } from "./support/notebook.ts";

const Completed = Schema.Struct({
  status: Schema.Literal("completed"),
  execution: Schema.Struct({
    ok: Schema.Boolean,
    value: Schema.optionalKey(Schema.Unknown),
    error: Schema.optionalKey(Schema.Struct({ message: Schema.String })),
    toolCalls: Schema.Array(Schema.Struct({ name: Schema.String, outcome: Schema.String })),
  }),
});
const Paused = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});

const chained =
  "const first = await tools.notebook.double({ value: 3 }); const second = await tools.notebook.double({ value: first.value }); return second.value;";
const throwing = "await tools.tally.add({}); throw new Error('The tally ran out of paper.');";
const pausing =
  "await tools.tally.add({}); const confirmed = await tools.tally.confirm({}); return confirmed;";
const Counted = Schema.Struct({
  execution: Schema.Struct({
    value: Schema.Union([
      Schema.Struct({ value: Schema.Struct({ total: Schema.Number }) }),
      Schema.Tuple([Schema.Struct({ value: Schema.Struct({ total: Schema.Number }) })]),
    ]),
  }),
});
const totalOf = (raw: unknown) => {
  const value = Schema.decodeUnknownSync(Counted)(raw).execution.value;
  return "value" in value ? value.value.total : value[0].value.total;
};

journey(chainedMcp, ({ cli, mcp }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const ran = Schema.decodeUnknownSync(Completed)(
      (yield* mcp.call("execute", { code: chained })).raw,
    );
    expect(ran.execution.value).toBe(12);
    expect(ran.execution.toolCalls.map((call) => call.outcome)).toEqual(["success", "success"]);
  }),
);

journey(chainedCli, ({ cli }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const ran = Schema.decodeUnknownSync(Schema.fromJsonString(Completed))(
      (yield* cli.run(["execute", "--code", chained])).rawStdout,
    );
    expect(ran.execution.value).toBe(12);
    expect(ran.execution.toolCalls.length).toBe(2);
  }),
);

journey(errorMcp, ({ cli, mcp }) =>
  Effect.gen(function* () {
    yield* addTally(cli);
    const ran = Schema.decodeUnknownSync(Completed)(
      (yield* mcp.call("execute", { code: throwing })).raw,
    );
    expect(ran.execution.ok).toBe(false);
    expect(ran.execution.error?.message).toContain("The tally ran out of paper.");
    expect(ran.execution.error?.message).toContain("tally.add had finished.");
    const counted = yield* mcp.call("call", { calls: [{ path: "tools.tally.count", input: {} }] });
    expect(totalOf(counted.raw)).toBe(1);

    for (const [code, line, column] of [
      ["const left = 1; const right = 2; return left + missingName;", 1, 48],
      ["const left = 1;\nconst right = 2;\nreturn left + missingName;", 3, 15],
      ["const left: number = 1; return left + missingName;", 1, 39],
    ] as const) {
      const result = yield* mcp.call("execute", { code });
      expect(result.raw).toMatchObject({
        execution: {
          ok: false,
          error: {
            kind: "ExecutionFailure",
            message: `Unknown identifier 'missingName'. (line ${line}, col ${column})`,
            location: { line, column },
          },
        },
      });
    }
  }),
);

journey(errorCli, ({ cli }) =>
  Effect.gen(function* () {
    yield* addTally(cli);
    const ran = Schema.decodeUnknownSync(Schema.fromJsonString(Completed))(
      (yield* cli.run(["execute", "--code", throwing])).rawStdout,
    );
    expect(ran.execution.ok).toBe(false);
    expect(ran.execution.error?.message).toContain("The tally ran out of paper.");
    expect(ran.execution.error?.message).toContain("tally.add had finished.");
    const counted = yield* cli.run(["call", "tools.tally.count"]);
    expect(totalOf(yield* cli.json(counted))).toBe(1);
  }),
);

journey(pauseMcp, ({ cli, mcp }) =>
  Effect.gen(function* () {
    yield* addTally(cli);
    const paused = Schema.decodeUnknownSync(Paused)(
      (yield* mcp.call("execute", { code: pausing })).raw,
    );
    const resumed = Schema.decodeUnknownSync(Completed)(
      (yield* mcp.call("resume", {
        requestId: paused.requestId,
        response: { action: "accept", content: {} },
      })).raw,
    );
    expect(resumed.execution.value).toEqual({ confirmed: 1 });
  }),
);

journey(pauseCli, ({ cli }) =>
  Effect.gen(function* () {
    yield* addTally(cli);
    const paused = Schema.decodeUnknownSync(Schema.fromJsonString(Paused))(
      (yield* cli.run(["execute", "--code", pausing])).rawStdout,
    );
    const resumed = Schema.decodeUnknownSync(Schema.fromJsonString(Completed))(
      (yield* cli.run(["resume", paused.requestId, "--action", "accept"])).rawStdout,
    );
    expect(resumed.execution.value).toEqual({ confirmed: 1 });
  }),
);

const tooManyCalls =
  "let value = 1; for (let call = 0; call < 5; call += 1) value = (await tools.notebook.double({ value })).value; return value;";
const neverEnds = "await new Promise(() => {}); return 'never';";
const Stopped = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(false),
    error: Schema.Struct({ kind: Schema.String, message: Schema.String }),
    toolCalls: Schema.Array(Schema.Unknown),
  }),
});

journey(limitsCli, ({ cli }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const counted = Schema.decodeUnknownSync(Stopped)(
      yield* cli.json(yield* cli.run(["execute", "--code", tooManyCalls])),
    );
    expect(counted.execution.error.kind).toBe("ToolCallLimitExceeded");
    expect(counted.execution.toolCalls).toHaveLength(3);
    const timed = Schema.decodeUnknownSync(Stopped)(
      yield* cli.json(yield* cli.run(["execute", "--code", neverEnds])),
    );
    expect(timed.execution.error.kind).toBe("TimeoutExceeded");
  }),
);

journey(limitsMcp, ({ cli, mcp }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const counted = Schema.decodeUnknownSync(Stopped)(
      (yield* mcp.call("execute", { code: tooManyCalls })).raw,
    );
    expect(counted.execution.error.kind).toBe("ToolCallLimitExceeded");
    expect(counted.execution.toolCalls).toHaveLength(3);
    const timed = Schema.decodeUnknownSync(Stopped)(
      (yield* mcp.call("execute", { code: neverEnds })).raw,
    );
    expect(timed.execution.error.kind).toBe("TimeoutExceeded");
  }),
);
