import { Effect, Schema } from "effect";
import type { McpDriver } from "@executor-js/lab";

const Link = Schema.Struct({
  execution: Schema.Struct({
    value: Schema.Array(Schema.Struct({ value: Schema.Struct({ url: Schema.String }) })),
  }),
});

export const agentConnectionLink = (mcp: McpDriver, app: string) =>
  mcp
    .call("call", {
      calls: [
        {
          path: "tools.executor.appAccounts.userConnect",
          input: { path: { app, requirement: "notebook" }, body: {} },
        },
      ],
    })
    .pipe(
      Effect.flatMap((made) => Schema.decodeUnknownEffect(Link)(made.raw)),
      Effect.map((decoded) => decoded.execution.value[0]?.value.url ?? ""),
    );
