import { Effect, Option, Schema } from "effect";
import { McpSchema } from "effect/ai";
import { HttpServerRequest } from "effect/http";
import { CALL_HEADER } from "../contract.ts";
import { revisionOf } from "./catalog-store.ts";

const decodeCallRevision = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ revision: Schema.optional(Schema.String) })),
);

export const definitionRevision = (tool: McpSchema.Tool) =>
  revisionOf(
    JSON.stringify([
      tool.name,
      tool.inputSchema,
      tool.outputSchema ?? null,
      tool.annotations ?? null,
    ]),
  );

export const changedSinceListed = (name: string) =>
  McpSchema.CallToolResult.make({
    isError: true,
    content: [
      McpSchema.TextContent.make({
        type: "text",
        text: `The tool ${name} changed since it was listed`,
      }),
    ],
  });

export const calledRevision = Effect.map(
  Effect.serviceOption(HttpServerRequest.HttpServerRequest),
  (request) =>
    Option.isNone(request)
      ? undefined
      : Option.match(decodeCallRevision(request.value.headers[CALL_HEADER] ?? ""), {
          onNone: () => undefined,
          onSome: (call) => call.revision,
        }),
);
