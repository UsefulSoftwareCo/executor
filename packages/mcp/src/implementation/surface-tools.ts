import { Context, Effect, Layer, Predicate, Schema } from "effect";
import { McpSchema, McpServer, Toolkit, Tool as McpTool } from "effect/ai";
import { HttpServerRequest } from "effect/http";
import { ElicitationResponseInvalid } from "../contracts/interactions.ts";
import type { McpBackend } from "../contracts/backend.ts";
import { BrowserExecutionResult } from "../contracts/browser-tools.ts";
import { NativeElicitationFailed } from "../contracts/elicitation.ts";
import {
  CatalogUnavailable,
  ExecutionRejected,
  ExecutionResultMeta,
  McpExecutionResult,
  SearchToolResult,
} from "../contracts/execute.ts";
import { executionResultContent } from "../contracts/media.ts";
import { clientFamilyOfName, type ToolMode } from "../contracts/tool-mode.ts";
import {
  appDetails,
  builtinToolNames,
  directPage,
  directTool,
  exposes,
  indexDescription,
  instructionsFor,
  layoutOf,
  projectToolForProtocol,
  resolveDirect,
  resolveRouter,
  routerTool,
  surfaceApps,
  surfaceLimits,
  type DirectCursor,
  type Resolved,
} from "./tool-surface.ts";

export const internalSurfaceTool = "__executor_surface_call";

export interface SurfaceRequest {
  readonly toolMode: ToolMode;
  clientName: string | undefined;
  readonly calls: Map<string, Resolved>;
  readonly hiddenNames: Map<string | number, string>;
}

export const CurrentSurfaceRequest = Context.Reference<SurfaceRequest | undefined>(
  "@executor-js/mcp/CurrentSurfaceRequest",
  { defaultValue: () => undefined },
);

export const surfaceProbe = McpServer.visibility((request) =>
  Effect.map(CurrentSurfaceRequest, (state) => {
    const name = request.requestContext.clientInfo?.name;
    if (state !== undefined && name !== undefined) state.clientName = name;
    return true;
  }),
);

const familyOf = (state: SurfaceRequest) => clientFamilyOfName(state.clientName ?? "");

const callKeyOf = (payload: unknown): string | undefined => {
  if (!Predicate.isReadonlyObject(payload)) return undefined;
  const args = payload["arguments"];
  if (!Predicate.isReadonlyObject(args)) return undefined;
  return typeof args["call"] === "string" ? args["call"] : undefined;
};

const surfaceGate = McpServer.visibility((request) =>
  Effect.map(CurrentSurfaceRequest, (state) => {
    if (
      state === undefined ||
      request.method !== "tools/call" ||
      request.target !== internalSurfaceTool
    )
      return false;
    const key = callKeyOf(request.payload);
    const resolved = key === undefined ? undefined : state.calls.get(key);
    if (resolved === undefined) return false;
    const name = request.requestContext.clientInfo?.name;
    if (name !== undefined) state.clientName = name;
    return exposes(layoutOf(state.toolMode, familyOf(state), resolved.count), resolved);
  }),
);

export const SurfaceInput = Schema.Record(Schema.String, Schema.Json);
export const SurfaceEnvelope = Schema.Struct({
  call: Schema.String,
  input: SurfaceInput,
});
export const SurfaceResult = Schema.Union([
  BrowserExecutionResult,
  McpExecutionResult,
  SearchToolResult,
]);
export const SurfaceFailure = Schema.Union([
  ExecutionRejected,
  CatalogUnavailable,
  NativeElicitationFailed,
  ElicitationResponseInvalid,
]);

export type SurfaceDispatch = (
  resolved: Resolved,
  input: typeof SurfaceInput.Type,
) => Effect.Effect<
  typeof SurfaceResult.Type,
  typeof SurfaceFailure.Type,
  HttpServerRequest.HttpServerRequest | McpSchema.McpRequestContext
>;

const SurfaceToolkit = Toolkit.make(
  McpTool.make(internalSurfaceTool, {
    description: "Internal surface tool dispatcher.",
    dependencies: [HttpServerRequest.HttpServerRequest, McpSchema.McpRequestContext],
    parameters: SurfaceEnvelope,
    success: SurfaceResult,
    failure: SurfaceFailure,
  })
    .annotate(McpTool.Meta, ExecutionResultMeta)
    .annotate(McpServer.ResultContent, executionResultContent),
);

export const surfaceLayer = (dispatch: SurfaceDispatch) =>
  McpServer.toolkit(SurfaceToolkit).pipe(
    Layer.provide(
      SurfaceToolkit.toLayer({
        [internalSurfaceTool]: ({ call, input }) =>
          Effect.flatMap(CurrentSurfaceRequest, (state) => {
            const resolved = state?.calls.get(call);
            return resolved === undefined
              ? Effect.fail(new ExecutionRejected({ message: "This tool is not available here." }))
              : dispatch(resolved, input);
          }),
      }),
    ),
    Layer.provide(surfaceGate.layer),
  );

export const resolveSurfaceCall = <E extends Error>(
  backend: McpBackend<E>,
  name: unknown,
  toolMode: ToolMode,
): Effect.Effect<Resolved | undefined> =>
  Effect.gen(function* () {
    if (
      typeof name !== "string" ||
      toolMode === "legacy" ||
      name === internalSurfaceTool ||
      builtinToolNames.includes(name) ||
      name.includes(".")
    )
      return undefined;
    const apps = yield* surfaceApps(backend);
    return toolMode === "all-tools"
      ? yield* resolveDirect(backend, apps, name)
      : resolveRouter(apps, name);
  }).pipe(Effect.orElseSucceed(() => undefined));

export const surfaceInstructions = <E extends Error>(
  backend: McpBackend<E>,
  state: SurfaceRequest,
): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    if (state.toolMode === "legacy") return undefined;
    const apps = yield* surfaceApps(backend);
    const layout = layoutOf(state.toolMode, familyOf(state), apps.length);
    if (layout.kind === "legacy") return undefined;
    const details = yield* appDetails(
      backend,
      apps.slice(0, surfaceLimits.instructionDetails),
      () => 0,
    );
    return instructionsFor(layout, apps, details);
  }).pipe(Effect.orElseSucceed(() => undefined));

type ListedTool = Readonly<Record<string, unknown>>;
type ListResult = Readonly<Record<string, unknown>>;

export const surfaceListing = <E extends Error>(
  backend: McpBackend<E>,
  state: SurfaceRequest,
  legacy2025: boolean,
  cursor: DirectCursor | undefined,
): Effect.Effect<((result: ListResult) => ListResult) | undefined> =>
  Effect.gen(function* () {
    if (state.toolMode === "legacy") return undefined;
    const apps = yield* surfaceApps(backend);
    const layout = layoutOf(state.toolMode, familyOf(state), apps.length);
    if (layout.kind === "legacy") return undefined;
    const page =
      layout.kind === "routers"
        ? yield* Effect.gen(function* () {
            const routed = apps.slice(0, layout.routed);
            const details = yield* appDetails(backend, routed, () => surfaceLimits.enumOperations);
            return { added: routed.map((app) => routerTool(app, details.get(app.id))), next: "" };
          })
        : yield* Effect.map(directPage(backend, apps, cursor), (direct) => ({
            added: direct.shown.map(directTool),
            next: direct.next ?? "",
          }));
    const added: ReadonlyArray<ListedTool> = page.added.map((tool) =>
      projectToolForProtocol(tool, legacy2025),
    );
    const generic = (tools: ReadonlyArray<unknown>) =>
      tools.map((tool) =>
        Predicate.isReadonlyObject(tool) &&
        (tool["name"] === "search" || tool["name"] === "call") &&
        typeof tool["description"] === "string"
          ? { ...tool, description: indexDescription(tool["description"], layout, apps) }
          : tool,
      );
    return (result: ListResult) => {
      const { nextCursor: _, ...rest } = result;
      const tools = Array.isArray(result["tools"]) ? result["tools"] : [];
      return {
        ...rest,
        tools: cursor === undefined ? [...added, ...generic(tools)] : added,
        ...(page.next === "" ? {} : { nextCursor: page.next }),
      };
    };
  }).pipe(Effect.orElseSucceed(() => undefined));
