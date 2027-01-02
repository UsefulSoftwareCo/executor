import type { ToolCallResult } from "@executor-js/sdk/core";
import { Effect, Schema } from "effect";
import type { NativeApp } from "../src/contracts/backend.ts";
import { notesSession, version } from "./notes-session.ts";

const Block = Schema.Record(Schema.String, Schema.Unknown);
const Answer = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.optional(Schema.Unknown),
    result: Schema.optional(
      Schema.Struct({
        content: Schema.optional(Schema.Array(Block)),
        messages: Schema.optional(
          Schema.Array(Schema.Struct({ role: Schema.String, content: Block })),
        ),
      }),
    ),
  }),
);
const Completed = Schema.fromJsonString(
  Schema.Struct({ execution: Schema.Struct({ value: Schema.Unknown }) }),
);
const Called = Schema.Struct({ ok: Schema.Literal(true), value: Schema.Json });

const answerOf = (text: string) =>
  Schema.decodeUnknownEffect(Answer)(
    text
      .trim()
      .split("\n")
      .at(-1)
      ?.replace(/^data: /u, ""),
  );

const completing = (value: Schema.Json) => () =>
  Effect.succeed<ToolCallResult>({ status: "completed", value });
const unused = Effect.die("not used by this test");

export const through = ["call", "execute", "router"] as const;

export const answerWith = (protocol: string, value: Schema.Json, route: (typeof through)[number]) =>
  Effect.gen(function* () {
    const { call } = yield* notesSession(
      { callTool: completing(value), resumeInvocation: () => unused },
      "model",
      {},
      "per-app",
      protocol,
    );
    const answered = yield* answerOf(
      yield* route === "router"
        ? call("notes", { operation: "read", input: {} })
        : route === "call"
          ? call("call", { calls: { path: "tools.notes.read", input: {} } })
          : call("execute", { code: "return await tools.notes.read({});" }),
    );
    if (answered.error !== undefined) return { error: answered.error };
    const content = answered.result?.content ?? [];
    const completed = yield* Schema.decodeUnknownEffect(Completed)(content[0]?.["text"]);
    const returned = completed.execution.value;
    return {
      value:
        route === "execute"
          ? returned
          : (yield* Schema.decodeUnknownEffect(Called)(returned)).value,
      blocks: content.slice(1),
    };
  }).pipe(Effect.scoped);

const shown: NativeApp = {
  app: "notes",
  slug: "notes",
  version,
  tools: [
    {
      name: "open",
      description: "Shows a note",
      inputSchema: { type: "object" },
      readOnly: true,
      ui: { resourceUri: "ui://open" },
    },
  ],
};

export const sentByApp = (protocol: string, block: Schema.Json) =>
  Effect.gen(function* () {
    const session = yield* notesSession(
      {
        callTool: completing({ value: { opened: true }, content: [block] }),
        resumeInvocation: () => unused,
        nativeApps: {
          declared: Effect.succeed([shown]),
          visible: Effect.succeed(new Set(["notes.open"])),
          served: Effect.succeed([shown]),
          resources: Effect.succeed([]),
          resourceTemplates: Effect.succeed([]),
          prompts: Effect.succeed([{ app: "notes", slug: "notes", items: [{ name: "summary" }] }]),
          readPage: () => unused,
          readResource: () => unused,
          getPrompt: () =>
            Effect.succeed({ result: { messages: [{ role: "user", content: block }] } }),
          complete: () => unused,
        },
      },
      "model",
      {},
      undefined,
      protocol,
    );
    yield* session.list;
    const tool = yield* answerOf(yield* session.call("notes.open", {}));
    const prompt = yield* answerOf(yield* session.prompt("notes.summary"));
    return {
      tool: tool.result?.content?.slice(1) ?? [],
      prompt: prompt.result?.messages?.map(({ content }) => content) ?? [],
    };
  }).pipe(Effect.scoped);
