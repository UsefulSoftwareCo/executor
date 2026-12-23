import { Schema } from "effect";

export const isRootsChanged = Schema.is(
  Schema.Struct({
    jsonrpc: Schema.Literal("2.0"),
    method: Schema.Literal("notifications/roots/list_changed"),
    id: Schema.optional(Schema.Never),
    params: Schema.optional(
      Schema.Struct({
        _meta: Schema.optional(
          Schema.Struct({
            "io.modelcontextprotocol/protocolVersion": Schema.optional(Schema.Never),
          }),
        ),
      }),
    ),
  }),
);
