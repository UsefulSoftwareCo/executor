import { Context, Effect, Layer, Option, Schema } from "effect";
import { McpSchema, McpServer } from "effect/ai";
import { HttpServerRequest } from "effect/http";
import {
  nativePageNotFound,
  type NativeApp,
  type NativeApps,
  type NativePageMissing,
  type NativeTool,
} from "../contracts/backend.ts";
import type { McpExecutionResult } from "../contracts/execute.ts";
import { replyParts, type Beside } from "../contracts/large-replies.ts";
import { MCP_APP_MIME_TYPE } from "../contracts/mcp-apps.ts";
import { carriesLinks, linkAsText } from "../contracts/media.ts";
import { diagnosticSummary, failureReference, reportFailure } from "./diagnostics.ts";

export const NATIVE_RESULT_META = "io.executor/result";

export const nativeToolName = (slug: string, tool: string) => `${slug}.${tool}`;

export const nativePageUri = (slug: string, uri: string) =>
  `ui://${slug}/${encodeURIComponent(uri)}`;

const pageOf = (uri: string): { readonly slug: string; readonly uri: string } | undefined => {
  const match = /^ui:\/\/([^/]+)\/(.+)$/u.exec(uri);
  if (match === null) return undefined;
  const original = Option.getOrUndefined(Option.liftThrowable(decodeURIComponent)(match[2] ?? ""));
  return original === undefined || !original.startsWith("ui://")
    ? undefined
    : { slug: match[1] ?? "", uri: original };
};

const missingPage = (page: string, missing: NativePageMissing) =>
  new McpSchema.InternalError({
    message:
      missing === "not-found"
        ? `Resource '${page}' not found`
        : "The app could not provide its page",
    data: { page: missing },
  });

const isPageNotFound = Schema.is(
  Schema.Struct({ data: Schema.Struct({ page: Schema.Literal("not-found") }) }),
);

// external: Effect lets a resource fail only as an internal error; these are the codes it answers for a resource it does not know.
const pageNotFoundCode = McpServer.middleware((read, { requestContext }) =>
  Effect.catchIf(read, isPageNotFound, ({ message, data }) =>
    Effect.fail(
      new McpSchema.McpErrorBase({
        code: requestContext.protocolVersion < "2026-07-28" ? -32002 : -32602,
        message,
        data,
      }),
    ),
  ),
);

const JsonObject = Schema.Record(Schema.String, Schema.Unknown);
const isJsonObject = Schema.is(JsonObject);
const isJson = Schema.is(Schema.Json);
const decodeCallResult = Schema.decodeUnknownOption(McpSchema.CallToolResult);

const linkShownAsText = (block: Beside): Beside => {
  if (!isJsonObject(block) || block["type"] !== "resource_link") return block;
  const link = Option.getOrUndefined(decodeCallResult({ content: [block] }))?.content[0];
  return link === undefined ? block : { ...linkAsText(link) };
};

export const nativeResult = (
  result: McpExecutionResult,
  protocolVersion: string,
): McpSchema.CallToolResult => {
  const unfinished = () =>
    new McpSchema.CallToolResult({
      content: [{ type: "text", text: JSON.stringify(result) }],
      isError: true,
      _meta: { [NATIVE_RESULT_META]: result as unknown as Record<string, unknown> },
    });
  if (result.status !== "completed" || !result.execution.ok) return unfinished();
  const answered = result.execution.value as { readonly ok?: unknown; readonly value?: unknown };
  if (answered.ok === false) return unfinished();
  const value = answered.value;
  const wrapped =
    isJsonObject(value) &&
    Object.hasOwn(value, "value") &&
    (Object.hasOwn(value, "content") || Object.hasOwn(value, "_meta")) &&
    Object.keys(value).every((key) => key === "value" || key === "content" || key === "_meta");
  const inner = wrapped ? value["value"] : value;
  const content: ReadonlyArray<Beside> =
    wrapped && Array.isArray(value["content"]) ? value["content"] : [];
  const other = carriesLinks(protocolVersion) ? content : content.map(linkShownAsText);
  const meta = wrapped && isJsonObject(value["_meta"]) ? value["_meta"] : undefined;
  const beside = [{ _meta: meta }, ...other];
  const sent = replyParts(inner, beside);
  const [about, ...rest] = sent.beside;
  const decoded = decodeCallResult({
    content: [{ type: "text", text: typeof inner === "string" ? sent.value : sent.text }, ...rest],
    ...(isJsonObject(inner) ? { structuredContent: sent.value } : {}),
    ...(meta === undefined ? {} : about),
  });
  const shown = sent.beside === beside || Option.isSome(decodeCallResult({ content: other }));
  return shown && Option.isSome(decoded)
    ? decoded.value
    : new McpSchema.CallToolResult({
        content: [
          {
            type: "text",
            text: "The tool answered with a content block that is not MCP content, so its result cannot be shown.",
          },
        ],
        isError: true,
      });
};

export const makeNativeApps = <E extends Error>(options: {
  readonly native: NativeApps<E>;
  readonly call: (
    path: string,
    input: Schema.Json,
  ) => Effect.Effect<
    McpExecutionResult,
    Error,
    HttpServerRequest.HttpServerRequest | McpSchema.McpRequestContext
  >;
}) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const registered = new Map<string, string>();
    const pages = new Map<string, Set<string>>();
    const seen = new WeakMap<object, Effect.Effect<ReadonlySet<string>>>();
    const visibleTo = (context: McpServer.MiddlewareOptions["requestContext"]) =>
      Effect.suspend(() => {
        const known = seen.get(context);
        if (known !== undefined) return known;
        return Effect.flatMap(
          Effect.cached(
            options.native.visible.pipe(
              Effect.orElseSucceed((): ReadonlySet<string> => new Set<string>()),
            ),
          ),
          (cached) => {
            seen.set(context, cached);
            return cached;
          },
        );
      });
    const check: McpServer.visibility.Check<never, never> = (request) =>
      Effect.gen(function* () {
        if (request.method === "resources/list" || request.method === "resources/templates/list")
          return false;
        const visible = yield* visibleTo(request.requestContext);
        if (request.method === "resources/read") {
          const names = pages.get(request.target);
          return names !== undefined && [...names].some((name) => visible.has(name));
        }
        return visible.has(request.target);
      });
    const gated = yield* Layer.build(
      McpServer.visibility(Effect.succeed(check)).combine(pageNotFoundCode).layer,
    );
    const registerTool = (app: NativeApp, tool: NativeTool) =>
      Effect.gen(function* () {
        const name = nativeToolName(app.slug, tool.name);
        if (registered.get(name) === app.version) return;
        const page = nativePageUri(app.slug, tool.ui.resourceUri);
        yield* server.addTool({
          tool: new McpSchema.Tool({
            name,
            ...(tool.title === undefined ? {} : { title: tool.title }),
            description: tool.description,
            inputSchema: tool.inputSchema as McpSchema.Tool["inputSchema"],
            ...(tool.outputSchema === undefined
              ? {}
              : { outputSchema: tool.outputSchema as McpSchema.Tool["inputSchema"] }),
            annotations: { readOnlyHint: tool.readOnly, destructiveHint: !tool.readOnly },
            _meta: {
              ui: {
                resourceUri: page,
                ...(tool.ui.visibility === undefined ? {} : { visibility: tool.ui.visibility }),
              },
            },
          }),
          annotations: Context.empty(),
          services: gated as Context.Context<never>,
          handle: (payload: unknown) =>
            Effect.flatMap(Effect.serviceOption(HttpServerRequest.HttpServerRequest), (request) =>
              Option.isNone(request)
                ? Effect.fail(new McpSchema.InternalError({ message: "No request to call as" }))
                : options
                    .call(
                      `tools[${JSON.stringify(app.slug)}].${tool.name}`,
                      isJsonObject(payload) && isJson(payload) ? payload : {},
                    )
                    .pipe(
                      Effect.provideService(HttpServerRequest.HttpServerRequest, request.value),
                      Effect.flatMap((result) =>
                        McpSchema.McpRequestContext.useSync(({ protocolVersion }) =>
                          nativeResult(result, protocolVersion),
                        ),
                      ),
                      Effect.catch((error) =>
                        Effect.succeed(
                          new McpSchema.CallToolResult({
                            content: [{ type: "text", text: error.message }],
                            isError: true,
                          }),
                        ),
                      ),
                    ),
            ),
        });
        const named = pages.get(page) ?? new Set<string>();
        named.add(name);
        if (!pages.has(page)) {
          pages.set(page, named);
          yield* server.addResource({
            resource: new McpSchema.Resource({
              uri: page,
              name: `${app.slug} page`,
              mimeType: MCP_APP_MIME_TYPE,
            }),
            annotations: Context.empty(),
            services: gated as Context.Context<never>,
            handle: readPage(page),
          });
        }
        registered.set(name, app.version);
      });
    const readPage = (page: string) =>
      Effect.gen(function* () {
        const found = pageOf(page);
        const read =
          found === undefined
            ? nativePageNotFound
            : yield* options.native.readPage(found).pipe(
                Effect.catch((error) =>
                  Effect.gen(function* () {
                    yield* reportFailure(error);
                    const reference = yield* failureReference;
                    return yield* new McpSchema.InternalError({
                      message: diagnosticSummary(error, { operation: "discover", reference }),
                    });
                  }),
                ),
              );
        if ("missing" in read) {
          yield* Effect.annotateCurrentSpan("executor.app.page.missing", read.missing);
          return yield* missingPage(page, read.missing);
        }
        const result: McpSchema.ReadResourceResult = {
          contents: read.contents.map((content) => ({
            ...content,
            uri: page,
          })) as McpSchema.ReadResourceResult["contents"],
        };
        return result;
      });
    const register = options.native.declared.pipe(
      Effect.flatMap((apps) =>
        Effect.uninterruptible(
          Effect.forEach(
            apps.flatMap((app) => app.tools.map((tool) => [app, tool] as const)),
            ([app, tool]) => registerTool(app, tool),
            { discard: true },
          ),
        ),
      ),
      Effect.orElseSucceed(() => undefined),
    );
    const known = {
      tool: (name: string) => registered.has(name),
      page: (uri: string) => pages.has(uri),
    };
    return { register, known };
  });
