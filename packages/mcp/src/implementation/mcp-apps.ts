// MCP Apps, SEP-1865: https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx
import { Context, Effect, Layer, Option, Schema } from "effect";
import { McpSchema, McpServer } from "effect/ai";
import { HttpServerRequest } from "effect/http";
import { mcpUiResourceTool } from "apps/contracts";
import { resolveLinkedAccounts, ToolName } from "@executor-js/sdk/core";
import type { McpBackend } from "../contracts/backend.ts";
import { CallOutcome, type McpExecutionResult } from "../contracts/execute.ts";
import { MCP_APPS_EXTENSION, MCP_APP_MIME_TYPE } from "../contracts/mcp-apps.ts";
import { accountSummary, discoveryAccounts } from "./accounts.ts";
import { callTools, listedTools, type Entry } from "./execute.ts";
import type { makeExecutions } from "./executions.ts";
import { nativePageUri, pageOf } from "./native-apps.ts";
import { executeNative } from "./native-elicitation.ts";
import { builtinToolNames } from "./tool-surface.ts";

// external: the MCP TypeScript SDK gives up on a request after 60 s, and then never sees the error.
const uiListingMillis = 50_000;

// external: an MCP client keeps the list it gets for its whole session, so a short list must not look complete.
const unlisted = new McpSchema.InternalError({
  message: "Executor could not read every app's tools in time. Try again in a moment.",
});

const JsonRecord = Schema.Record(Schema.String, Schema.Json);
type JsonRecord = typeof JsonRecord.Type;
const isJsonRecord = Schema.is(JsonRecord);
const isRecord = (value: unknown): value is JsonRecord => isJsonRecord(value);

const uiOf = (meta: JsonRecord | undefined) => {
  if (meta === undefined) return undefined;
  const ui = isRecord(meta.ui) ? meta.ui : undefined;
  const flat = meta["ui/resourceUri"];
  if (ui === undefined && typeof flat !== "string") return undefined;
  const uri = typeof ui?.resourceUri === "string" ? ui.resourceUri : flat;
  return {
    ui: ui ?? {},
    resourceUri: typeof uri === "string" && uri.startsWith("ui://") ? uri : undefined,
  };
};

const binding = (entry: Entry) => {
  const schema = entry.tool.inputSchema;
  const slots: ReadonlyArray<ReadonlyArray<string>> = Object.values(
    discoveryAccounts(entry.target.linked)?.user ?? {},
  );
  const held = new Set(slots.flat());
  const branches = Array.isArray(schema.anyOf) ? schema.anyOf.filter(isRecord) : [];
  const accounts = branches.flatMap((branch) => {
    const properties = isRecord(branch.properties) ? branch.properties : undefined;
    const choice = isRecord(properties?.accountId) ? properties.accountId : undefined;
    const ids = [
      ...(typeof choice?.const === "string" ? [choice.const] : []),
      ...(Array.isArray(choice?.enum)
        ? choice.enum.filter((id: unknown): id is string => typeof id === "string")
        : []),
    ];
    return ids.filter((id) => held.has(id)).map((id) => ({ id, input: properties?.input }));
  });
  if (accounts.length === 0)
    return { accountIds: [], linkedIds: [], choosesAccount: false, inputSchema: schema };
  const [first] = accounts;
  if (branches.length > 1 || first === undefined || !isRecord(first.input)) return undefined;
  const input = Schema.decodeUnknownOption(Schema.fromJsonString(JsonRecord))(
    JSON.stringify(first.input).replaceAll('"#/anyOf/0/properties/input', '"#'),
  );
  if (Option.isNone(input)) return undefined;
  const shared = schema.$defs;
  const own = input.value.$defs;
  const accountIds = accounts.map(({ id }) => id);
  const properties = isRecord(input.value.properties) ? input.value.properties : {};
  const linkedIds = slots.filter((ids) => ids.some((id) => accountIds.includes(id))).flat();
  const choosesAccount = !Object.hasOwn(properties, accountChoice);
  if (linkedIds.length > 1 && !choosesAccount) return undefined;
  return {
    accountIds,
    linkedIds,
    choosesAccount,
    inputSchema: {
      type: "object",
      ...input.value,
      ...(linkedIds.length > 1
        ? {
            properties: {
              ...properties,
              [accountChoice]: {
                type: "string",
                enum: accountIds,
                description: `The linked account to use. Without it, the account last used with this app. Accounts: ${accountSummary(entry.target.linked)}`,
              },
            },
          }
        : {}),
      ...(isRecord(shared) ? { $defs: { ...shared, ...(isRecord(own) ? own : {}) } } : {}),
    },
  };
};

const accountChoice = "executorAccount";
const lastAccounts = new Map<string, string>();
const lastAccountsLimit = 10_000;

/** Never replaces an account that was named, or that a view was opened with, by another one. */
const chooseAccount = (caller: string, tool: UiTool, requested: unknown) => {
  const [first] = tool.accountIds;
  if (first === undefined) return { accountId: undefined };
  const key = JSON.stringify([caller, tool.entry.target.id]);
  const remembered = lastAccounts.get(key);
  const wanted =
    requested ??
    (remembered !== undefined && tool.linkedIds.includes(remembered) ? remembered : first);
  if (typeof wanted !== "string" || !tool.accountIds.includes(wanted)) return undefined;
  if (tool.linkedIds.length > 1) {
    lastAccounts.delete(key);
    if (lastAccounts.size >= lastAccountsLimit) {
      const [oldest] = lastAccounts.keys();
      if (oldest !== undefined) lastAccounts.delete(oldest);
    }
    lastAccounts.set(key, wanted);
  }
  return { accountId: wanted };
};

const accountUnavailable = (tool: UiTool) =>
  `The account for this call cannot use '${tool.name}' now. To use another account, call it with ${accountChoice} set to one of: ${tool.accountIds.join(", ")}.`;

interface UiTool {
  readonly entry: Entry;
  readonly name: string;
  /** The linked accounts whose listing has this tool. */
  readonly accountIds: ReadonlyArray<string>;
  /** Every linked account the choice is made from, including any whose listing failed. */
  readonly linkedIds: ReadonlyArray<string>;
  /** `executorAccount` is Executor's argument here, not one of the tool's own. */
  readonly choosesAccount: boolean;
  readonly resourceUri?: string;
  readonly listed: boolean;
  readonly descriptor: McpSchema.Tool;
}

const leftOut = (reason: string, name: string) =>
  Effect.logWarning("Left an MCP Apps tool out of the tool list").pipe(
    Effect.annotateLogs({ reason, tool: name }),
  );

const upstreamName = (entry: Entry) => {
  const router = entry.tool.router;
  return router === undefined ? entry.tool.name : entry.tool.name.slice(router.length + 1);
};

const project = (entry: Entry) =>
  Effect.gen(function* () {
    const meta = uiOf(entry.tool._meta) ?? { ui: undefined, resourceUri: undefined };
    const name = upstreamName(entry);
    const bound = binding(entry);
    if (bound === undefined) {
      yield* leftOut("several-accounts", name);
      return undefined;
    }
    const resourceUri =
      meta.resourceUri === undefined
        ? undefined
        : nativePageUri(entry.target.slug, meta.resourceUri);
    const {
      "ui/resourceUri": flat,
      "openai/outputTemplate": template,
      ...rest
    } = entry.tool._meta ?? {};
    const descriptor = Schema.decodeUnknownOption(McpSchema.Tool)({
      name,
      ...(entry.tool.title === undefined ? {} : { title: entry.tool.title }),
      description: entry.tool.description,
      inputSchema: bound.inputSchema,
      ...(entry.tool.annotations === undefined ? {} : { annotations: entry.tool.annotations }),
      _meta: {
        ...rest,
        ...(flat === undefined || resourceUri === undefined
          ? {}
          : { "ui/resourceUri": resourceUri }),
        ...(template === undefined
          ? {}
          : {
              "openai/outputTemplate":
                resourceUri !== undefined && template === meta.resourceUri ? resourceUri : template,
            }),
        ...(meta.ui === undefined
          ? {}
          : { ui: { ...meta.ui, ...(resourceUri === undefined ? {} : { resourceUri }) } }),
      },
    });
    if (Option.isNone(descriptor)) {
      yield* leftOut("invalid-descriptor", name);
      return undefined;
    }
    return {
      entry,
      name,
      accountIds: bound.accountIds,
      linkedIds: bound.linkedIds,
      choosesAccount: bound.choosesAccount,
      ...(meta.resourceUri === undefined ? {} : { resourceUri: meta.resourceUri }),
      listed: meta.ui !== undefined,
      descriptor: descriptor.value,
    } satisfies UiTool;
  });

const uiTools = (backend: McpBackend<Error>) =>
  listedTools(backend, "all").pipe(
    Effect.map((entries) => {
      const withUi = new Set(
        entries.flatMap((entry) => (uiOf(entry.tool._meta) === undefined ? [] : [entry.target.id])),
      );
      return entries.filter((entry) => withUi.has(entry.target.id));
    }),
    Effect.flatMap((entries) => Effect.forEach(entries, project)),
    Effect.flatMap((projected) =>
      Effect.gen(function* () {
        const byName = new Map<string, Array<UiTool>>();
        for (const tool of projected) {
          if (tool === undefined) continue;
          byName.set(tool.name, [...(byName.get(tool.name) ?? []), tool]);
        }
        const tools = new Map<string, UiTool>();
        for (const [name, all] of [...byName].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
          const listed = all.filter((tool) => tool.listed);
          const [only] = all;
          if (builtinToolNames.includes(name)) {
            if (listed.length > 0) yield* leftOut("executor-tool-name", name);
          } else if (name.includes(".")) {
            if (listed.length > 0) yield* leftOut("dotted-name", name);
          } else if (all.length > 1 || only === undefined) {
            if (listed.length > 0) yield* leftOut("shared-name", name);
          } else tools.set(name, only);
        }
        return tools;
      }),
    ),
    Effect.timeoutOrElse({
      duration: uiListingMillis,
      orElse: () =>
        Effect.logWarning("The MCP Apps tools could not be listed: the apps took too long").pipe(
          Effect.andThen(Effect.fail(unlisted)),
        ),
    }),
    Effect.catchTag("CatalogUnavailable", () => Effect.fail(unlisted)),
  );

// external: Claude Code and Codex render MCP Apps without declaring the extension, so a client can opt in with this header.
const mcpAppsHeader = "x-executor-mcp-apps";

const negotiated = Effect.gen(function* () {
  const { clientCapabilities } = yield* McpSchema.McpRequestContext;
  const ui = clientCapabilities.extensions?.[MCP_APPS_EXTENSION];
  if (isRecord(ui) && Array.isArray(ui.mimeTypes) && ui.mimeTypes.includes(MCP_APP_MIME_TYPE))
    return true;
  const request = yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest);
  return Option.exists(request, ({ headers }) =>
    ["1", "true"].includes(headers[mcpAppsHeader]?.trim().toLowerCase() ?? ""),
  );
});

const failed = (text: string) =>
  McpSchema.CallToolResult.make({
    isError: true,
    content: [McpSchema.TextContent.make({ type: "text", text })],
  });

const unanswerable =
  "This call needs the user's approval or input, and this MCP client cannot show the request. Ask the agent to run it with the call tool.";

const callResult = (result: McpExecutionResult) =>
  Effect.gen(function* () {
    if (result.status !== "completed")
      return failed(`The call did not complete (${result.status}).`);
    const { execution } = result;
    if (!execution.ok) return failed(execution.error.message);
    const outcome = yield* Schema.decodeUnknownEffect(CallOutcome)(execution.value);
    if (!outcome.ok) return failed(outcome.error.message);
    const called = yield* Schema.decodeUnknownEffect(McpSchema.CallToolResult)(outcome.value);
    return called.content.length > 0 || called.structuredContent === undefined
      ? called
      : McpSchema.CallToolResult.make({
          ...called,
          content: [
            McpSchema.TextContent.make({
              type: "text",
              text: JSON.stringify(called.structuredContent),
            }),
          ],
        });
  }).pipe(
    Effect.catchTag("SchemaError", () =>
      Effect.succeed(failed("The tool returned a result that is not an MCP tool result.")),
    ),
  );

export const importedUi = (
  backend: McpBackend<Error>,
  executions: Effect.Success<ReturnType<typeof makeExecutions>>,
  caller: Effect.Effect<string>,
  unlistedApps: ReadonlyArray<string> = [],
) => {
  const listed: McpBackend<Error> = {
    ...backend,
    listApps: (options) =>
      Effect.map(backend.listApps(options), (apps) =>
        apps.filter((app) => !unlistedApps.includes(app.slug)),
      ),
  };
  const list = Effect.gen(function* () {
    if (!(yield* negotiated)) return [];
    return [...(yield* uiTools(listed)).values()]
      .filter((tool) => tool.listed)
      .map((tool) => tool.descriptor);
  });
  const call = (name: string, args: unknown) =>
    Effect.gen(function* () {
      if (!(yield* negotiated)) return undefined;
      const tools = yield* Effect.option(uiTools(listed));
      if (Option.isNone(tools)) return failed(unlisted.message);
      const tool = tools.value.get(name);
      if (tool === undefined) return undefined;
      if (!isRecord(args)) return failed("Tool arguments must be a JSON object.");
      const { [accountChoice]: requested, ...upstream } = args;
      const input = tool.choosesAccount ? upstream : args;
      const id = yield* caller;
      const account = chooseAccount(id, tool, tool.choosesAccount ? requested : undefined);
      if (account === undefined) return failed(accountUnavailable(tool));
      const { accountId } = account;
      const program = callTools({
        calls: {
          path: tool.entry.path,
          input: accountId === undefined ? input : { accountId, input },
        },
      });
      const { clientCapabilities } = yield* McpSchema.McpRequestContext;
      const forms =
        clientCapabilities.elicitation !== undefined &&
        (clientCapabilities.elicitation.form !== undefined ||
          clientCapabilities.elicitation.url === undefined) &&
        Option.isSome(yield* Effect.serviceOption(McpSchema.McpServerClient));
      if (forms)
        return yield* executeNative(executions, id, backend, program, "ask", "app").pipe(
          Effect.flatMap(callResult),
          Effect.catch((error) => Effect.succeed(failed(error.message))),
        );
      return yield* executions.execute(id, backend, program, "prompt", "ask", "call", "app").pipe(
        Effect.flatMap((result) =>
          result.status === "approval-required" || result.status === "input-required"
            ? executions.discard(id, result.requestId).pipe(Effect.as(failed(unanswerable)))
            : callResult(result),
        ),
        Effect.catch((error) => Effect.succeed(failed(error.message))),
      );
    });
  const read = (uri: string) =>
    Effect.gen(function* () {
      const missing = new McpSchema.InternalError({ message: `Resource '${uri}' not found` });
      const page = pageOf(uri);
      if (page === undefined) return yield* missing;
      const entries = yield* listedTools(backend, [page.slug]);
      const owners = yield* Effect.forEach(
        entries.filter((entry) => entry.target.slug === page.slug),
        project,
      );
      const owner = owners.find((tool) => tool?.resourceUri === page.uri);
      if (owner === undefined) return yield* missing;
      const account = chooseAccount(yield* caller, owner, undefined);
      if (account === undefined)
        return yield* new McpSchema.InternalError({ message: accountUnavailable(owner) });
      const { accountId } = account;
      const { entry } = owner;
      const accounts = yield* resolveLinkedAccounts({
        app: entry.target.id,
        version: entry.target.version,
        appLinks: {},
        userLinks: entry.target.linked,
      });
      const router = entry.tool.router;
      const input = { uri: page.uri };
      const result = yield* backend.callTool({
        app: entry.target.id,
        accounts,
        tool: ToolName.make(
          router === undefined ? mcpUiResourceTool : `${router}.${mcpUiResourceTool}`,
        ),
        kind: "query",
        input: accountId === undefined ? input : { accountId, input },
      });
      if (result.status !== "completed")
        return yield* new McpSchema.InternalError({
          message: "Reading this resource needs approval, which an MCP Apps host cannot give.",
        });
      const read = yield* Schema.decodeUnknownEffect(JsonRecord)(result.value);
      const contents = Array.isArray(read.contents) ? read.contents : [];
      return yield* Schema.decodeUnknownEffect(McpSchema.ReadResourceResult)({
        ...read,
        contents: contents.map((content) =>
          isRecord(content) && content.uri === page.uri ? { ...content, uri } : content,
        ),
      });
    }).pipe(
      Effect.catch((error) =>
        Schema.is(McpSchema.InternalError)(error)
          ? Effect.fail(error)
          : Effect.fail(
              new McpSchema.InternalError({
                message: `The app's server could not be read: ${error.message}`,
              }),
            ),
      ),
    );
  const pages = Layer.effectDiscard(
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const check: McpServer.visibility.Check<never, never> = (request) =>
        request.method === "resources/read"
          ? negotiated.pipe(
              Effect.provideService(McpSchema.McpRequestContext, request.requestContext),
            )
          : Effect.succeed(false);
      const gated = yield* Layer.build(McpServer.visibility(Effect.succeed(check)).layer);
      yield* server.addResourceTemplate({
        template: new McpSchema.ResourceTemplate({
          uriTemplate: "ui://{slug}/{+uri}",
          name: "App pages",
        }),
        routerPath: "ui:://*",
        completions: {},
        annotations: Context.empty(),
        services: gated as Context.Context<never>,
        handle: (uri) => read(uri),
      });
    }),
  );
  return { list, call, pages };
};

export type ImportedUi = ReturnType<typeof importedUi>;
