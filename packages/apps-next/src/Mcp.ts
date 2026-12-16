import { Effect, Layer } from "effect";
import { McpClient, McpClientError, McpSchema } from "effect/ai";
import { calledRevision, changedSinceListed, definitionRevision } from "./internal/mcp-revision.ts";
import * as McpServer from "./McpServer.ts";
import * as Parts from "./Parts.ts";
import { NoSession } from "./Session.ts";

export interface Options<
  R = never,
  E = McpClientError.McpClientError,
> extends Parts.PartOptions<R> {
  readonly prefix: string;
  readonly client: Layer.Layer<McpClient.McpClient, E, R>;
}

const failure = (error: unknown) => {
  const reason = McpClientError.isMcpClientError(error) ? error.reason : undefined;
  if (reason?._tag === "ProtocolError" || reason?._tag === "HttpError") {
    if (reason.code === McpSchema.INVALID_PARAMS_ERROR_CODE)
      return new McpSchema.InvalidParams({
        message: reason.message,
        data: reason.data,
      });
    return new McpSchema.InternalError({ message: reason.message, data: reason.data });
  }
  return new McpSchema.InternalError({
    message:
      error instanceof NoSession
        ? error.message
        : (reason?.message ?? "Could not connect to the MCP server"),
  });
};

/**
 * Serve an Effect MCP client's tools as `<prefix>.<name>`. Each listing or call
 * owns its client layer, including any stdio process. A call discovers the tool
 * on that same connection so the transport sees its original schema.
 */
export const proxy = <R, E>(options: Options<R, E>) => {
  const { prefix, client, operations, approval, provided, description } = options;
  if (!/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u.test(prefix))
    throw new Error(`Mcp.proxy: "${prefix}" must start with a letter or _ and hold no dot`);

  const claimed = Effect.gen(function* () {
    const catalogs = yield* McpServer.ToolCatalogs;
    if (catalogs.prefixes.includes(prefix))
      return yield* Effect.die(new Error(`Mcp.proxy: two parts have the prefix "${prefix}"`));
    catalogs.prefixes.push(prefix);
    if (description !== undefined)
      catalogs.instructions.push({
        prefix,
        read: Effect.succeed({ title: undefined, text: description }),
      });
  });

  const resolve = (name: string) => {
    if (!name.startsWith(`${prefix}.`)) return undefined;
    const own = name.slice(prefix.length + 1);
    return Parts.serves(operations, own) ? own : undefined;
  };
  const list = Effect.flatMap(McpClient.McpClient, (connected) => connected.listTools());
  const catalog = McpServer.toolCatalog<R>({
    name: prefix,
    list: list.pipe(
      Effect.provide(client, { local: true }),
      Effect.mapError(
        (error) =>
          new McpSchema.McpErrorBase({
            code: McpSchema.INTERNAL_ERROR_CODE,
            message: failure(error).message,
            data: { prefix, kind: "failed" },
          }),
      ),
      Effect.flatMap((tools) =>
        Effect.forEach(
          tools.filter((tool) => Parts.serves(operations, tool.name)),
          (tool) =>
            Effect.map(definitionRevision(tool), (revision) => {
              const metadata = Object.entries(tool._meta ?? {}).filter(
                ([key]) => !key.startsWith("io.executor/"),
              );
              const listed = new McpSchema.Tool({
                ...tool,
                name: `${prefix}.${tool.name}`,
                description: tool.description ?? tool.title ?? tool.name,
                _meta: { ...Object.fromEntries(metadata), [Parts.REVISION_META]: revision },
              });
              return Parts.markedForApproval(approval, Parts.withoutProvided(provided, listed));
            }),
        ),
      ),
    ),
    approval: (name, args) => {
      const own = resolve(name);
      return own === undefined
        ? Effect.succeed(undefined)
        : Parts.approvalOf(approval, own, Parts.withoutProvidedValues(provided, args));
    },
    call: (name, args) => {
      const own = resolve(name);
      if (own === undefined) return Effect.succeed(undefined);
      return Effect.gen(function* () {
        const connected = yield* McpClient.McpClient;
        const tool = (yield* connected.listTools()).find((candidate) => candidate.name === own);
        if (tool === undefined) return undefined;
        const revision = yield* calledRevision;
        if (revision !== undefined && revision !== (yield* definitionRevision(tool)))
          return changedSinceListed(name);
        const sent = yield* Parts.withProvided(provided, args);
        return yield* connected.callTool({ tool, arguments: sent });
      }).pipe(Effect.provide(client, { local: true }), Effect.mapError(failure));
    },
  });
  return Layer.unwrap(Effect.as(claimed, catalog));
};
