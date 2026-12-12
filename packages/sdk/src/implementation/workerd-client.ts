import { RpcTarget, type RpcStub } from "capnweb";
import { Cause, Effect, Redacted, Schema, Stream } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  DeclaredRequirements,
  WorkflowFailure,
  WorkflowRpcResult,
  WorkflowRunId,
} from "apps/contracts";
import {
  WorkflowHost,
  WorkflowBackendState,
  type WorkflowRuntime,
} from "../contracts/workflow-runtime.ts";
import {
  CompileWorkerApp,
  CompileWorkerResult,
  WorkflowHostCommand,
  type AppHostCallbacks,
  type WorkerdAppApi,
  WorkerInvocation,
  PreparedWorkflow,
} from "../contracts/workerd-host.ts";
import { BlobStore, type BlobStorage } from "../contracts/blobs.ts";
import { BuildId } from "../contracts/shared.ts";
import {
  describeBuildCause,
  RuntimeBuildFailed,
  RuntimeProtocolFailed,
} from "../contracts/runtime.ts";
import { LoadedWorkerBuild } from "../contracts/worker-build.ts";
import type { Executor } from "../contracts/executor.ts";
import { runtimeAdapter } from "./runtime.ts";
import { userContentPath } from "./host-user-content.ts";
import { userContentRequest } from "./user-content-host.ts";
import { appRuntime, buildLoadSpan } from "./app-runtime.ts";
import { appWorker } from "./app-runner.ts";
import { encodeLoadedBuild, runnerResult } from "./remote-app-runner.ts";
import { invocationWorkflowControls } from "./worker-workflow-rpc.ts";
import { loadWorkerBuild, retainWorkerBuild, workerBuildAsset } from "./worker-build-storage.ts";
import { ownsDatabase } from "../contracts/apps.ts";
import type { EvaluatedCommand } from "@executor-js/app-data/evaluated";
import { evaluatedDeclarations } from "./evaluated-declarations.ts";

const engineFailure = () => new WorkflowFailure({ reason: "engine", retryable: true });
const protocolFailure = () => new RuntimeProtocolFailed();
export const TransportClosed = Symbol("executor/workerd-transport-closed");
const sessionFailure = (signal: AbortSignal) => (cause: unknown) =>
  signal.aborted && signal.reason === TransportClosed
    ? new RuntimeProtocolFailed({ reason: "disconnected" })
    : cause;
const json = Schema.decodeUnknownSync(Schema.Json);
type Callback = (input: unknown) => Promise<unknown>;

const encodedJson = Schema.fromJsonString(Schema.Json);
class HostCallbacks extends RpcTarget implements AppHostCallbacks {
  readonly #elicit: Callback | null;
  readonly #control: Callback | null;
  readonly #blobs: Callback | null;
  readonly #load: () => Promise<string>;
  readonly #skillChunk: ((text: string) => Promise<void>) | undefined;
  constructor(
    elicit: Callback | null,
    control: Callback | null,
    blobs: Callback | null,
    load: () => Promise<string>,
    skillChunk?: (text: string) => Promise<void>,
  ) {
    super();
    this.#elicit = elicit;
    this.#control = control;
    this.#blobs = blobs;
    this.#load = load;
    this.#skillChunk = skillChunk;
  }
  async skillChunk(text: string) {
    if (this.#skillChunk === undefined) throw new Error("This invocation cannot return skills");
    await this.#skillChunk(text);
  }
  async elicit(input: string) {
    if (this.#elicit === null) throw new Error("This invocation cannot ask for input");
    return JSON.stringify(json(await this.#elicit(Schema.decodeUnknownSync(encodedJson)(input))));
  }
  async control(input: string) {
    if (this.#control === null) throw new Error("This invocation cannot manage workflows");
    return JSON.stringify(json(await this.#control(Schema.decodeUnknownSync(encodedJson)(input))));
  }
  async blobs(input: string) {
    if (this.#blobs === null) throw new Error("This invocation cannot keep files");
    return JSON.stringify(json(await this.#blobs(Schema.decodeUnknownSync(encodedJson)(input))));
  }
  load() {
    return this.#load();
  }
}

export const workerdHostHandler = (options: {
  readonly executor: Effect.Effect<Executor>;
  readonly blobs: BlobStorage;

  readonly userContent?: BlobStorage;
}) =>
  Effect.gen(function* () {
    const services = yield* Effect.context<never>();
    const provideBlobs = Effect.provideService(BlobStore, options.blobs);
    const hostOperation = (command: WorkflowHostCommand) =>
      Effect.gen(function* () {
        const executor = yield* options.executor,
          host = executor[WorkflowHost];
        switch (command.operation) {
          case "prepare": {
            const current = yield* host.get(command.run);
            if (current.status === "complete") return { state: "complete", output: current.output };
            const seed = yield* host.seed(command.run),
              context = yield* host.context(command.run);
            return yield* Schema.encodeEffect(PreparedWorkflow)({
              state: "execute",
              seed,
              accounts: Redacted.value(context.accounts),
            });
          }
          case "load": {
            const seed = yield* host.seed(command.run),
              context = yield* host.context(command.run);
            const worker = yield* appWorker({
              app: seed.app,
              build: seed.build,
              ...(seed.hostApi === undefined ? {} : { hostApi: seed.hostApi }),
              database: false,
              command: { operation: "workflow-run", name: seed.name, input: seed.input },
              accounts: Redacted.value(context.accounts),
            });
            const bundle = yield* loadWorkerBuild(seed.build).pipe(
              provideBlobs,
              Effect.withSpan(buildLoadSpan, {
                attributes: {
                  "executor.app.id": seed.app,
                  "executor.build.id": seed.build,
                  "executor.runtime.mode": worker.mode,
                  "executor.worker.identity": worker.name,
                },
              }),
            );
            return yield* Schema.encodeEffect(LoadedWorkerBuild)({
              mainModule: bundle.mainModule,
              modules: bundle.modules,
              protocol: bundle.protocol,
            });
          }
          case "context": {
            const context = yield* host.context(command.run);
            return Redacted.value(context.accounts);
          }
          case "invoke":
            return yield* host.invoke(command.run, command).pipe(Effect.timeout(command.timeout));
          case "finish": {
            if (command.result.ok) yield* host.finish(command.run, command.result);
            else
              yield* host.finish(command.run, {
                ok: false,
                error: yield* Schema.decodeUnknownEffect(WorkflowFailure.fields.reason)(
                  command.result.error,
                ),
                ...(command.result.detail === undefined ? {} : { detail: command.result.detail }),
              });
            return null;
          }
          case "control": {
            const context = yield* host.context(command.run);
            if (context.workflowControls === undefined)
              return yield* new WorkflowFailure({ reason: "unavailable", retryable: false });
            const control = yield* invocationWorkflowControls(
              context.workflowControls,
              new AbortController().signal,
            );
            return yield* Effect.tryPromise({
              try: () => control(command.command),
              catch: engineFailure,
            });
          }
        }
      });
    const workflowCommand = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const command = yield* request.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(WorkflowHostCommand)),
      );
      return yield* hostOperation(command).pipe(Effect.provideContext(services));
    }).pipe(
      Effect.matchCause({
        onSuccess: (value) => ({ ok: true as const, value }),
        onFailure: (cause) => ({
          ok: false as const,
          error: Schema.is(WorkflowFailure)(Cause.squash(cause))
            ? Cause.squash(cause)
            : engineFailure(),
        }),
      }),
      Effect.flatMap(Schema.encodeUnknownEffect(WorkflowRpcResult)),
      Effect.flatMap(HttpServerResponse.json),
    );
    return Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;

      if (new URL(request.url, "https://host.internal").pathname.startsWith(userContentPath))
        return options.userContent === undefined
          ? HttpServerResponse.empty({ status: 404 })
          : yield* userContentRequest(options.userContent);
      return yield* workflowCommand;
    });
  });

export type RegistryRead = (
  path: `/${string}`,
) => Effect.Effect<{ readonly status: number; readonly body: string }, RuntimeProtocolFailed>;

export interface WorkerdTransport {
  readonly rpc: <A, E>(
    work: (api: RpcStub<WorkerdAppApi>, signal: AbortSignal) => Effect.Effect<A, E>,
  ) => Effect.Effect<A, E | RuntimeProtocolFailed>;
  readonly changes: (app: string) => Stream.Stream<number, RuntimeProtocolFailed>;
  readonly evaluated: (
    app: string,
    command: EvaluatedCommand,
  ) => Effect.Effect<unknown, RuntimeProtocolFailed>;
  readonly backend: (
    operation: "start" | "status" | "terminate",
    run: WorkflowRunId,
  ) => Effect.Effect<typeof WorkflowBackendState.Type, WorkflowFailure>;
}

export const connectedWorkerdApps = (blobs: BlobStorage, transport: WorkerdTransport) =>
  Effect.gen(function* () {
    const provideBlobs = Effect.provideService(BlobStore, blobs);
    const rpc = transport.rpc;
    const runtime = yield* appRuntime({
      name: "runtime.workerd",
      loadBuild: (build) =>
        loadWorkerBuild(build).pipe(
          provideBlobs,
          Effect.map(({ mainModule, modules, protocol }) => ({ mainModule, modules, protocol })),
        ),
      invoke: (invocation, capabilities) =>
        Effect.gen(function* () {
          if (capabilities.workflow !== undefined) return yield* protocolFailure();
          const encoded = yield* Schema.encodeEffect(Schema.fromJsonString(WorkerInvocation))({
            ...invocation,
            elicitation: capabilities.elicit !== null,
            workflowControls: capabilities.controls !== null,
            blobs: capabilities.blobs != null,
          }).pipe(Effect.mapError(protocolFailure));
          const callbacks = new HostCallbacks(
            capabilities.elicit,
            capabilities.controls,
            capabilities.blobs ?? null,
            async () => encodeLoadedBuild(await capabilities.load()),
            capabilities.skillChunk,
          );
          return yield* rpc((api, signal) =>
            runnerResult(
              Effect.tryPromise({
                try: () => api.invoke(encoded, callbacks),
                catch: sessionFailure(signal),
              }),
            ),
          );
        }),
      build: ({ files, public: publicPaths, retain = true }) =>
        Effect.gen(function* () {
          const encoded = yield* Schema.encodeEffect(Schema.fromJsonString(CompileWorkerApp))({
            files,
            ...(publicPaths === undefined ? {} : { public: publicPaths }),
          }).pipe(
            Effect.mapError(
              (cause) =>
                new RuntimeBuildFailed({ stage: "source", message: describeBuildCause(cause) }),
            ),
          );
          const result = yield* rpc((api, signal) =>
            Effect.tryPromise({
              try: () => api.compile(encoded),
              catch: sessionFailure(signal),
            }),
          ).pipe(
            Effect.mapError(
              (cause) =>
                new RuntimeBuildFailed({
                  stage: "compile",
                  message: describeBuildCause(cause),
                  unanswered: true,
                }),
            ),
            Effect.flatMap((reply) =>
              Schema.decodeUnknownEffect(Schema.fromJsonString(CompileWorkerResult))(reply).pipe(
                Effect.mapError(
                  (cause) =>
                    new RuntimeBuildFailed({
                      stage: "compile",
                      message: describeBuildCause(cause),
                    }),
                ),
              ),
            ),
          );
          if (!result.ok) return yield* Effect.fail(result.error);
          const compiled = result.value;
          const requirements = yield* Schema.decodeUnknownEffect(DeclaredRequirements)(
            compiled.requirements,
          ).pipe(
            Effect.mapError(
              (cause) =>
                new RuntimeBuildFailed({
                  stage: "declaration",
                  message: describeBuildCause(cause),
                }),
            ),
          );
          const build = BuildId.make(`bld_${crypto.randomUUID()}`);
          if (!retain) return { build, requirements };
          const { record } = yield* retainWorkerBuild(
            build,
            {
              ...compiled.bundle,
              database: ownsDatabase(requirements),
              protocol: compiled.protocol,
            },
            compiled.framework,
            compiled.ui,
          ).pipe(provideBlobs);
          return { build, requirements, ...(record.ui === undefined ? {} : { ui: record.ui }) };
        }),
      asset: ({ build, path }) => workerBuildAsset(build, path).pipe(provideBlobs),
      changes: transport.changes,
    });
    return {
      runtime: runtimeAdapter(runtime),
      workflows: {
        start: (run: WorkflowRunId) => transport.backend("start", run).pipe(Effect.asVoid),
        status: (run: WorkflowRunId) => transport.backend("status", run),
        terminate: (run: WorkflowRunId) => transport.backend("terminate", run).pipe(Effect.asVoid),
      } satisfies WorkflowRuntime,
      declarations: evaluatedDeclarations(transport.evaluated),
      readRegistry: ((path) =>
        rpc((api) =>
          Effect.tryPromise({ try: () => api.readRegistry(path), catch: protocolFailure }),
        )) satisfies RegistryRead,
    };
  });
