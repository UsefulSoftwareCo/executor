import { BlobHandle } from "apps/contracts";
import { Cause, Context, Effect, Layer, Result, Schema } from "effect";
import { McpSchema, McpServer } from "effect/ai";
import type { McpBackend } from "../contracts/backend.ts";
import { fileResourceScheme, fileResourceUri } from "../contracts/file-uri.ts";
import { taskContextLayer } from "./task.ts";

const linkProtocols: ReadonlySet<string> = new Set(["2025-06-18", "2025-11-25", "2026-07-28"]);

const linkingTools: ReadonlySet<string> = new Set(["call", "execute", "resume"]);

const scanLimits = { depth: 8, nodes: 2_000, links: 20 } as const;

export const maxLinkBytes = 16_000;

export const fileResourceTemplate = "executor-file://{org}/{id}";
const scheme = fileResourceScheme;
export { fileResourceUri };

export const parseFileResourceUri = (
  uri: string,
): { readonly organization: string; readonly id: string } | undefined => {
  if (!uri.startsWith(scheme)) return undefined;
  const segments = uri.slice(scheme.length).split("/");
  if (segments.length !== 2) return undefined;
  try {
    const [organization, id] = segments.map((segment) => decodeURIComponent(segment));
    return organization === undefined ||
      id === undefined ||
      organization === "" ||
      id === "" ||
      id === ".." ||
      id === "." ||
      organization === ".." ||
      organization === "."
      ? undefined
      : { organization, id };
  } catch {
    return undefined;
  }
};

const isHandle = Schema.is(BlobHandle);

export const collectFileHandles = (
  value: unknown,
  limits: Partial<typeof scanLimits> = {},
): ReadonlyArray<BlobHandle> => {
  const { depth: maxDepth, nodes: maxNodes, links: maxLinks } = { ...scanLimits, ...limits };
  const found = new Map<string, BlobHandle>();
  let visited = 0;

  const queue: Array<readonly [unknown, number]> = [[value, 0]];
  for (let head = 0; head < queue.length; head++) {
    const [node, depth] = queue[head]!;

    if (++visited > maxNodes || found.size >= maxLinks) break;
    if (typeof node !== "object" || node === null) continue;
    if (isHandle(node)) {
      if (!found.has(node.id)) found.set(node.id, node);
      continue;
    }
    if (depth >= maxDepth) continue;
    for (const child of Array.isArray(node) ? node : Object.values(node)) {
      if (queue.length >= maxNodes) break;
      queue.push([child, depth + 1]);
    }
  }
  return [...found.values()];
};

const returnedValue = (structured: unknown): unknown => {
  if (typeof structured !== "object" || structured === null) return undefined;
  const execution = (structured as { readonly execution?: unknown }).execution;
  if (typeof execution !== "object" || execution === null) return undefined;
  const { ok, value } = execution as { readonly ok?: unknown; readonly value?: unknown };
  return ok === true ? value : undefined;
};

const withFileLinks = (backend: McpBackend<Error>) =>
  Layer.effect(
    McpServer.McpServer,
    Effect.gen(function* () {
      const base = yield* McpServer.McpServer;
      const addTool: (typeof base)["addTool"] = (options) => {
        if (!linkingTools.has(options.tool.name)) return base.addTool(options);
        return base.addTool({
          ...options,
          handle: (payload) =>
            options
              .handle(payload)
              .pipe(
                Effect.flatMap((result) =>
                  result instanceof McpSchema.CallToolResult && result.isError !== true
                    ? Effect.flatMap(McpSchema.McpRequestContext, (context) =>
                        linkProtocols.has(context.protocolVersion)
                          ? linked(backend, result)
                          : Effect.succeed(result),
                      )
                    : Effect.succeed(result),
                ),
              ),
        });
      };

      return Object.defineProperties(
        {},
        {
          ...Object.getOwnPropertyDescriptors(base),
          addTool: { value: addTool, enumerable: true },
        },
      ) as typeof base;
    }),
  );

export const toolkitWithFileLinks =
  (backend: McpBackend<Error>): typeof McpServer.toolkit =>
  (toolkit, options) =>
    Layer.effectDiscard(McpServer.registerToolkit(toolkit, options)).pipe(
      Layer.provide(withFileLinks(backend)),
      Layer.provide(taskContextLayer),
      Layer.provide(McpServer.McpServer.layer),
    );

const mayHoldHandle = (value: unknown): boolean => {
  if (value === undefined) return false;
  try {
    return JSON.stringify(value)?.includes("sha256") ?? false;
  } catch {
    return true;
  }
};

const recoverLogged =
  <A>(fallback: A) =>
  (cause: Cause.Cause<unknown>): Effect.Effect<A> => {
    if (Cause.hasInterrupts(cause)) return Effect.failCause(cause as Cause.Cause<never>);
    const failure = Cause.findFail(cause);
    const tag: unknown = Result.isSuccess(failure)
      ? (failure.success.error as { readonly _tag?: unknown } | undefined)?._tag
      : undefined;
    const expected = !Cause.hasDies(cause) && (tag === "FileNotFound" || tag === "FileForbidden");
    return expected
      ? Effect.succeed(fallback)
      : Effect.logWarning("MCP file link skipped", cause).pipe(Effect.as(fallback));
  };

const linked = (backend: McpBackend<Error>, result: McpSchema.CallToolResult) =>
  Effect.gen(function* () {
    const value = returnedValue(result.structuredContent);
    if (!mayHoldHandle(value)) return result;
    const candidates = collectFileHandles(value);
    if (candidates.length === 0) return result;
    const organization = yield* backend.files.organization;

    const owned = yield* Effect.forEach(
      candidates,
      (candidate) =>
        backend.files.stat({ id: candidate.id }).pipe(
          Effect.map(({ handle }) => handle),
          Effect.catchCause(recoverLogged(undefined)),
        ),
      { concurrency: 4 },
    );
    const built = owned.flatMap((handle) =>
      handle === undefined
        ? []
        : [
            {
              type: "resource_link" as const,
              uri: fileResourceUri(organization, handle.id),
              name: handle.id,
              mimeType: handle.contentType,
              size: handle.size,
              annotations: { audience: ["assistant" as const] },
              _meta: { sha256: handle.sha256, expiresAt: handle.expiresAt },
            },
          ],
    );

    let budget = maxLinkBytes;
    const links = built.filter((link) => {
      budget -= JSON.stringify(link).length;
      return budget >= 0;
    });
    return links.length === 0
      ? result
      : new McpSchema.CallToolResult({ ...result, content: [...result.content, ...links] });
  }).pipe(Effect.catchCause(recoverLogged(result)));

const resourceNotFoundCode = -32002;
const notFound = (uri: string) =>
  new McpSchema.McpErrorBase({
    code: resourceNotFoundCode,
    message: "Resource not found",
    data: { uri },
  });

const invalid = (message: string, data?: unknown) =>
  new McpSchema.InvalidParams({ message, ...(data === undefined ? {} : { data }) });

type FileReadError = McpSchema.McpErrorBase | McpSchema.InvalidParams | McpSchema.InternalError;

const readFile = (
  backend: McpBackend<Error>,
  uri: string,
): Effect.Effect<McpSchema.ReadResourceResult, FileReadError> =>
  Effect.gen(function* () {
    const parsed = parseFileResourceUri(uri);
    if (parsed === undefined) return yield* Effect.fail(notFound(uri));
    const { handle, contents } = yield* backend.files.read(parsed);
    const meta = { sha256: handle.sha256, size: handle.size, expiresAt: handle.expiresAt };
    return {
      contents: [
        contents._tag === "text"
          ? { uri, mimeType: handle.contentType, text: contents.text, _meta: meta }
          : { uri, mimeType: handle.contentType, blob: contents.bytes, _meta: meta },
      ],
    } satisfies McpSchema.ReadResourceResult;
  }).pipe(
    Effect.catchCause((cause): Effect.Effect<never, FileReadError> => {
      const failure = Cause.findFail(cause);
      const error: unknown = Result.isSuccess(failure) ? failure.success.error : undefined;
      if (error instanceof McpSchema.McpErrorBase) return Effect.fail(error);
      switch ((error as { readonly _tag?: string } | undefined)?._tag) {
        case "InvalidParams":
          return Effect.fail(error as McpSchema.InvalidParams);
        case "FileNotFound":
          return Effect.fail(notFound(uri));
        case "FileForbidden":
          return Effect.fail(
            invalid("This connection is not permitted to read files", { _tag: "FileForbidden" }),
          );
        case "FilesUnavailable":
          return Effect.fail(
            new McpSchema.InternalError({ message: "This server cannot read files right now" }),
          );
        case "FileTooLargeForResource": {
          const { id, size, maximum, sha256, url, expiresAt } = error as {
            readonly id: string;
            readonly size: number;
            readonly maximum: number;
            readonly sha256: string;
            readonly url?: string;
            readonly expiresAt?: string;
          };
          const cli = `executor files get ${id}`;
          return Effect.fail(
            invalid(
              `File ${id} is ${size} bytes, over this server's resource read limit of ${maximum} bytes. ${
                url === undefined
                  ? `Download it with: ${cli}`
                  : `Download it from ${url} (valid until ${expiresAt ?? "it expires"}) or run: ${cli}`
              }`,
              {
                _tag: "FileTooLarge",
                id,
                size,
                maxResourceReadBytes: maximum,
                sha256,
                ...(url === undefined ? {} : { url }),
                ...(expiresAt === undefined ? {} : { expiresAt }),
                cli,
              },
            ),
          );
        }
        default:
          return Effect.logError(cause).pipe(
            Effect.andThen(Effect.fail(new McpSchema.InternalError({ message: "Internal error" }))),
          );
      }
    }),
  );

export const fileResource = (backend: McpBackend<Error>) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const registry = yield* McpServer.McpServer;

      yield* registry.addResourceTemplate({
        template: new McpSchema.ResourceTemplate({
          uriTemplate: fileResourceTemplate,
          name: "Executor file",
          description:
            "A file an app tool returned by handle, named by a resource_link in the tool's result. Reads return at most the server's resource limit; a larger file fails with a signed download link. File bytes never appear in tool results.",
        }),
        annotations: Context.empty(),
        routerPath: "executor-file:://:0/:1",
        completions: {},

        handle: (uri) =>
          readFile(backend, uri) as Effect.Effect<
            McpSchema.ReadResourceResult,
            McpSchema.InvalidParams | McpSchema.InternalError
          >,
      });
    }),
  );
