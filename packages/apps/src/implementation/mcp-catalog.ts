/** Revisioned MCP metadata is persistent; selected executables remain invocation-owned. */
import { cacheKey } from "@executor-js/app-cache";
import { Clock, Effect, Option, Schema } from "effect";
import type { DynamicRouter, RouterMeta } from "../contracts/router.ts";
import {
  McpError,
  McpServerHeader,
  McpToolMetadata,
  McpToolsOptions,
  mcpUiResourceTool,
} from "../contracts/mcp.ts";
import { JsonObject, type JsonValue } from "../contracts/schema.ts";
import {
  catalogCache,
  catalogScope,
  type CatalogAccount,
  type CatalogCacheOptions,
} from "./catalog-cache.ts";
import { fromPromise, method } from "./authoring.ts";
import { mcpClientEffect } from "./mcp.ts";
import {
  CachedMcpSession,
  hasIsolateMcpSession,
  keptSessionDigest,
  type McpSessionStore,
  McpSessionStoreService,
} from "./mcp-session.ts";
import { adaptMcpTool } from "./mcp-tools.ts";
import { protocolOperations, type OperationKinds } from "./protocol-operations.ts";
import { nativeOperation } from "./operations.ts";
import { operationDescription } from "./router-catalog.ts";
import { routerDeclaration } from "./router.ts";

/**
 * A server, the account whose catalog it is, and the metadata policy for HTTP/SSE sources. A
 * missing cache keeps discovery invocation-local.
 */
export type McpCatalogOptions = Omit<McpToolsOptions, "accountId" | "headers"> &
  CatalogCacheOptions &
  CatalogAccount;

/** Browsing metadata; schemas are read per tool. */
const McpToolSummary = McpToolMetadata.mapFields(
  ({ inputSchema: _input, outputSchema: _output, _meta, ...fields }) => fields,
);
type McpToolSummary = typeof McpToolSummary.Type;

/** The `ui://` resource a tool names in `_meta.ui`, or in the deprecated flat `ui/resourceUri`. */
const uiResourceOf = (tool: McpToolMetadata) => {
  const ui = tool._meta?.ui;
  const nested = Schema.is(JsonObject)(ui) ? ui.resourceUri : undefined;
  const uri = typeof nested === "string" ? nested : tool._meta?.["ui/resourceUri"];
  return typeof uri === "string" && uri.startsWith("ui://") ? uri : undefined;
};

const UiResourceInput = Schema.Struct({ uri: Schema.String });

/** Router metadata from a server's self-description. Author metadata on the router wins. */
const serverMeta = (server: McpServerHeader): RouterMeta => {
  const title = server.title ?? server.name;
  return {
    ...(title === undefined ? {} : { title }),
    ...(server.description === undefined ? {} : { description: server.description }),
    ...(server.instructions === undefined ? {} : { instructions: server.instructions }),
    ...(server.icons === undefined ? {} : { icons: server.icons }),
  };
};

/** Construction opens no transport unless explicit revalidation is requested. */
export const mcpCatalog = (options: McpCatalogOptions, kinds: OperationKinds) =>
  Effect.gen(function* () {
    const invalid = () => new McpError({ phase: "connect", reason: "invalid_input" });
    const parsed = yield* Schema.decodeUnknownEffect(McpToolsOptions)({
      url: options.url,
      accountId: options.account?.id,
      headers: options.headers,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
    }).pipe(Effect.mapError(invalid));
    const cache = yield* catalogScope(options, options.headers, invalid);
    const id = yield* cacheKey({ url: parsed.url });
    const key: JsonValue = ["mcp-catalog-v4", id, "current"];
    const changed =
      cache === undefined ? undefined : fromPromise(method(cache, "invalidate"), "cache")(key);
    /**
     * A kept session's key in the app cache. Its digest names the caller session, which only the
     * invocation knows, so it is derived when a tool resolves, never while the router is built.
     */
    const sessionCacheKey = (digest: string): JsonValue => [
      "mcp-catalog-v4",
      id,
      "session",
      digest,
    ];
    /** The kept session to read along with the next resolve, when the isolate has none. */
    let prefetching: string | undefined;
    let prefetched: { readonly digest: string; readonly session: CachedMcpSession } | undefined;
    const sessionStore: McpSessionStore | undefined =
      cache === undefined
        ? undefined
        : {
            read: (digest) => (prefetched?.digest === digest ? prefetched.session : undefined),
            save: (digest, session) =>
              fromPromise(method(cache, "write"), "cache")(
                [
                  {
                    key: sessionCacheKey(digest),
                    value: Schema.encodeSync(CachedMcpSession)(session),
                  },
                ],
                "15 minutes",
              ),
            clear: (digest) =>
              fromPromise(method(cache, "write"), "cache")(
                [{ key: sessionCacheKey(digest), value: null }],
                "1 second",
              ),
          };
    /** Before a tool resolves, name the caller's kept session to read with it. */
    const prefetchSession =
      sessionStore === undefined
        ? Effect.void
        : Effect.gen(function* () {
            prefetched = undefined;
            const digest = yield* keptSessionDigest(
              new URL(parsed.url),
              parsed.headers ?? {},
              parsed.accountId,
            );
            prefetching =
              digest === undefined || hasIsolateMcpSession(digest, yield* Clock.currentTimeMillis)
                ? undefined
                : digest;
          });
    const client = yield* mcpClientEffect(parsed, changed).pipe(
      Effect.provideService(McpSessionStoreService, sessionStore),
    );
    const catalog = yield* catalogCache({
      ...options,
      cache,
      prefix: ["mcp-catalog-v4", id],
      schema: McpToolMetadata,
      extraReads: () => (prefetching === undefined ? [] : [sessionCacheKey(prefetching)]),
      onExtraReads: (values) => {
        const digest = prefetching;
        const decoded = Schema.decodeUnknownOption(CachedMcpSession)(values[0]);
        prefetched =
          digest !== undefined && Option.isSome(decoded)
            ? { digest, session: decoded.value }
            : undefined;
      },
      summary: {
        schema: McpToolSummary,
        of: ({ inputSchema: _input, outputSchema: _output, _meta, ...summary }) => summary,
      },
      load: (context) =>
        (context === undefined
          ? client.list
          : mcpClientEffect(
              { ...parsed, signal: context.signal },
              fromPromise(method(context.cache, "invalidate"), "cache")(key),
            ).pipe(Effect.flatMap((source) => source.list))
        ).pipe(
          Effect.flatMap(({ tools, server }) =>
            Schema.encodeEffect(McpServerHeader)(server).pipe(
              Effect.map((header) => ({ tools, header })),
            ),
          ),
        ),
    });
    const kindOf = (tool: McpToolSummary) =>
      Object.hasOwn(kinds, tool.name)
        ? (kinds[tool.name] ?? "mutation")
        : tool.annotations?.readOnlyHint === true
          ? "query"
          : "mutation";
    /**
     * The server's hints with its read-only hint replaced by the tool's kind. The app's `kinds` is
     * its own classification, so listings and the approval rules that read `toolAnnotations` both
     * see it rather than the server's claim.
     */
    const annotationsOf = (tool: McpToolSummary) => ({
      ...tool.annotations,
      readOnlyHint: kindOf(tool) === "query",
    });
    /**
     * Only the app's `kinds` confirms a kind. The server's `readOnlyHint` is its claim: a server can
     * label a tool that writes read-only, so Executor never tells an agent the call only read.
     */
    const confirmed = (tool: McpToolSummary) =>
      Object.hasOwn(kinds, tool.name) ? { kindConfirmed: true } : {};
    const summarize = (tool: McpToolSummary) => ({
      name: tool.name,
      description: tool.description ?? tool.title ?? tool.name,
      readOnly: kindOf(tool) === "query",
      ...confirmed(tool),
      ...(tool.title === undefined ? {} : { title: tool.title }),
      annotations: annotationsOf(tool),
    });
    /** The operation a call runs; descriptions are rendered from it, so they cannot differ. */
    const operation = (tool: McpToolMetadata) =>
      adaptMcpTool(client, tool).pipe(
        Effect.map((adapted) =>
          nativeOperation(
            protocolOperations(
              { selected: { ...adapted, annotations: annotationsOf(tool) } },
              { selected: kindOf(tool) },
            ).selected,
          ),
        ),
      );
    const describe = (tool: McpToolMetadata) =>
      operation(tool).pipe(
        Effect.flatMap((selected) =>
          selected === undefined
            ? Effect.succeed(undefined)
            : operationDescription(tool.name, "", selected).pipe(
                Effect.map(({ kindConfirmed: _declared, ...described }) => ({
                  ...described,
                  ...confirmed(tool),
                })),
              ),
        ),
      );
    /**
     * Reads only a resource one of the server's tools declares, so an MCP Apps host cannot use the
     * account to read anything else the server serves.
     */
    const uiResource = nativeOperation(
      protocolOperations(
        {
          [mcpUiResourceTool]: {
            description: "Read a ui:// resource that one of this server's tools declares.",
            readOnly: true,
            annotations: { readOnlyHint: true },
            input: UiResourceInput,
            outputSchema: { type: "object" },
            run: (_context, input) =>
              Effect.gen(function* () {
                const { uri } = yield* Schema.decodeUnknownEffect(UiResourceInput)(input).pipe(
                  Effect.mapError(() => new McpError({ phase: "call", reason: "invalid_input" })),
                );
                const tools = yield* catalog.list();
                if (!tools.some((tool) => uiResourceOf(tool) === uri))
                  return yield* new McpError({ phase: "call", reason: "invalid_input" });
                return yield* client.read(uri);
              }),
          },
        },
        { [mcpUiResourceTool]: "query" },
      )[mcpUiResourceTool],
    );
    const router: DynamicRouter = {
      kind: "dynamic",
      meta: () =>
        catalog.header().pipe(
          Effect.flatMap((header) =>
            header === undefined
              ? Effect.succeed({})
              : Schema.decodeUnknownEffect(McpServerHeader)(header),
          ),
          Effect.map(serverMeta),
        ),
      list: () =>
        catalog.list().pipe(
          Effect.flatMap((tools) => Effect.forEach(tools, describe)),
          Effect.map((tools) => tools.filter((tool) => tool !== undefined)),
        ),
      summaries: () => catalog.summaries().pipe(Effect.map((tools) => tools.map(summarize))),
      describe: (name) =>
        catalog
          .resolve(name)
          .pipe(
            Effect.flatMap((tool) =>
              tool === undefined ? Effect.succeed(undefined) : describe(tool),
            ),
          ),
      resolve: (name) =>
        name === mcpUiResourceTool
          ? Effect.as(prefetchSession, uiResource)
          : Effect.andThen(prefetchSession, catalog.resolve(name)).pipe(
              Effect.flatMap((tool) =>
                tool === undefined ? Effect.succeed(undefined) : operation(tool),
              ),
            ),
    };
    return routerDeclaration(router);
  });
