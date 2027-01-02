import { Cause, Data, Effect, Redacted, Schema } from "effect";
import { withRemoteSpan } from "@executor-js/telemetry";
import {
  WorkflowDuration,
  WorkflowFailure,
  WorkflowRpcResult,
  WorkflowRunId,
  WorkflowStepOptions,
  type WorkflowExecution,
} from "apps/contracts";
import {
  RuntimeFailure,
  RuntimeProtocolFailed,
  RuntimeProtocolUnsupported,
  runtimeFailures,
  type RuntimeBuildUnavailable,
} from "../contracts/runtime.ts";
import { BuildId } from "../contracts/shared.ts";
import {
  CachePrefetchEntry,
  CachePrefetchHint,
  type CachePrefetchEntry as CachePrefetchEntryType,
} from "../contracts/cache-prefetch.ts";
import { LoadedWorkerBuild } from "../contracts/worker-build.ts";
import { RunnerAccounts, WorkerInvocation } from "../contracts/workerd-host.ts";
import {
  classify,
  failedFrom,
  RunnerIngress,
  runnerIngress,
  type AppCapabilities,
  type AppInvocation,
  type AppRunner,
} from "./app-runner.ts";
import { invocationBuildLoader } from "./app-runtime.ts";
import { AnswerAdmission } from "./answer-admission.ts";
import { asciiJson, fitsInMessage, memoryBytes, smallestJson } from "./ascii-json.ts";
import { engineCallFailure } from "../contracts/workflow-errors.ts";
import { errorClassOf } from "./runtime-hop.ts";
import { answerBytes, ListingAdmission } from "./listing-room.ts";
import { parseJsonParts } from "./json-parts.ts";
import { gunzipText, gzipText, textParts } from "./packed-text.ts";

type Callback = (input: unknown) => Promise<unknown>;

export interface RemoteWorkflow {
  readonly runId: string;
  do(name: string, options: unknown, run: () => Promise<unknown>): Promise<unknown>;
  sleep(name: string, duration: unknown): Promise<unknown>;
  sleepUntil(name: string, timestamp: number): Promise<unknown>;
  context(): Promise<unknown>;
  invoke(input: unknown): Promise<unknown>;
}

export interface RemoteCapabilities {
  readonly skillChunk?: (text: string) => Promise<void>;
  readonly load?: () => Promise<string>;
  readonly elicit: Callback | null;
  readonly controls: Callback | null;
  readonly workflow: RemoteWorkflow | null;
  readonly prefetch?: unknown;
  readonly packs?: true | "parts";
  readonly room?: (bytes: number) => Promise<unknown>;
}

export const PackedAnswer = Schema.Struct({
  chars: Schema.Int,
  bytes: Schema.Int,
  body: Schema.Uint8Array,
});
export const AnswerInParts = Schema.Struct({
  chars: Schema.Int,
  bytes: Schema.Int,
  parts: Schema.mutable(Schema.Array(Schema.Uint8Array)),
});
export const RemoteAnswer = Schema.Union([Schema.String, PackedAnswer, AnswerInParts]);
export type RemoteAnswer = typeof RemoteAnswer.Type;

export type RemoteAppRunner<Answer, Declared = Answer> = {
  readonly invoke: (invocation: string, capabilities: RemoteCapabilities) => Answer;
  readonly declare: (bundle: string, headers: Readonly<Record<string, string>>) => Declared;
};
export type ServedAppRunner = RemoteAppRunner<Effect.Effect<RemoteAnswer>, Effect.Effect<string>>;

const isJsonValue = (value: unknown, seen?: Set<object>): value is Schema.Json => {
  if (value === null) return true;
  const kind = typeof value;
  if (kind === "string" || kind === "boolean") return true;
  if (kind === "number") return Number.isFinite(value);
  if (kind !== "object") return false;
  const target = value as object;
  const active = seen ?? new Set<object>();
  if (active.has(target)) return false;
  active.add(target);
  if (Array.isArray(target)) {
    for (let i = 0; i < target.length; i++) {
      if (!isJsonValue(target[i], active)) {
        active.delete(target);
        return false;
      }
    }
    active.delete(target);
    return true;
  }
  const proto = Object.getPrototypeOf(target);
  if (proto !== Object.prototype && proto !== null) {
    active.delete(target);
    return false;
  }
  for (const key in target) {
    if (
      Object.prototype.hasOwnProperty.call(target, key) &&
      !isJsonValue((target as Record<string, unknown>)[key], active)
    ) {
      active.delete(target);
      return false;
    }
  }
  active.delete(target);
  return true;
};

const FastJson = Schema.declare(isJsonValue, { toJsonSchema: () => ({}) });

const RemoteRefusal = Schema.Struct({
  ok: Schema.Literal(false),
  reason: Schema.optionalKey(RuntimeFailure),
  message: Schema.optionalKey(Schema.String),
  notSent: Schema.optionalKey(Schema.Literal(true)),
  unsupported: Schema.optionalKey(RuntimeProtocolUnsupported),
});
const RemoteResult = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      ok: Schema.Literal(true),
      value: FastJson,
      hostApi: Schema.optionalKey(Schema.NonEmptyString),
      cacheHint: Schema.optionalKey(CachePrefetchHint),
    }),
    RemoteRefusal,
  ]),
);
const ReadRemoteResult = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Unknown,
    hostApi: Schema.optionalKey(Schema.NonEmptyString),
    cacheHint: Schema.optionalKey(CachePrefetchHint),
  }),
  RemoteRefusal,
]);
const ParsedRemoteResult = Schema.fromJsonString(ReadRemoteResult);
const encodedInvocation = Schema.fromJsonString(
  WorkerInvocation satisfies { readonly fields: Readonly<Record<keyof AppInvocation, unknown>> },
);
const encodedBuild = Schema.fromJsonString(LoadedWorkerBuild);
export const encodeLoadedBuild = (build: LoadedWorkerBuild) =>
  asciiJson(Schema.encodeSync(encodedBuild)(build));
const engine = () => new WorkflowFailure({ reason: "engine", retryable: true });

const release = (value: unknown) => {
  if (
    (typeof value === "function" || (typeof value === "object" && value !== null)) &&
    Symbol.dispose in value
  ) {
    const dispose = value[Symbol.dispose];
    if (typeof dispose === "function") dispose.call(value);
  }
};
const releaseCapabilities = (remote: RemoteCapabilities) => {
  release(remote.load);
  release(remote.skillChunk);
  release(remote.elicit);
  release(remote.controls);
  if (remote.workflow !== null)
    for (const callback of [
      remote.workflow.do,
      remote.workflow.sleep,
      remote.workflow.sleepUntil,
      remote.workflow.context,
      remote.workflow.invoke,
    ])
      release(callback);
};

const reply = <A>(effect: Effect.Effect<A, unknown>) =>
  effect.pipe(
    Effect.matchCause({
      onSuccess: (value) => ({ ok: true as const, value }),
      onFailure: (cause) => {
        const error = Cause.squash(cause);
        return { ok: false as const, error: Schema.is(WorkflowFailure)(error) ? error : engine() };
      },
    }),
    Effect.flatMap(Schema.encodeUnknownEffect(WorkflowRpcResult)),
  );

const settle = (call: () => Promise<unknown>) =>
  Effect.tryPromise({ try: async () => await call(), catch: engine }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(WorkflowRpcResult)),
    Effect.mapError((error) => (Schema.is(WorkflowFailure)(error) ? error : engine())),
    Effect.flatMap((result) =>
      result.ok ? Effect.succeed(result.value) : Effect.fail(result.error),
    ),
  );

const settleSleep = (call: () => Promise<unknown>) =>
  Effect.tryPromise({
    try: async () => await call(),
    catch: (error) => engineCallFailure("host", errorClassOf(error), "unanswered"),
  }).pipe(
    Effect.flatMap((reply) =>
      Schema.decodeUnknownEffect(WorkflowRpcResult)(reply).pipe(
        Effect.mapError(() => engineCallFailure("host", "other", "unreadable")),
      ),
    ),
    Effect.flatMap((result) =>
      result.ok ? Effect.succeed(result.value) : Effect.fail(result.error),
    ),
  );

export const remoteCapabilities = (capabilities: AppCapabilities, signal: AbortSignal) =>
  Effect.gen(function* () {
    const services = yield* Effect.context<never>();
    const run = <A>(effect: Effect.Effect<A, unknown>) =>
      Effect.runPromiseWith(services)(reply(effect), { signal });
    const execution = capabilities.workflow;
    const workflow: RemoteWorkflow | null =
      execution === undefined
        ? null
        : {
            runId: execution.runId,
            do: (name, options, body) =>
              run(
                Schema.decodeUnknownEffect(WorkflowStepOptions)(options).pipe(
                  Effect.flatMap((options) =>
                    execution.driver.do(name, options, () => settle(body)),
                  ),
                  Effect.ensuring(Effect.sync(() => release(body))),
                ),
              ),
            sleep: (name, duration) =>
              run(
                Schema.decodeUnknownEffect(WorkflowDuration)(duration).pipe(
                  Effect.flatMap((duration) => execution.driver.sleep(name, duration)),
                  Effect.as(null),
                ),
              ),
            sleepUntil: (name, timestamp) =>
              run(execution.driver.sleepUntil(name, timestamp).pipe(Effect.as(null))),
            context: () =>
              run(
                execution.resolve().pipe(Effect.map((context) => Redacted.value(context.accounts))),
              ),
            invoke: (input) =>
              run(
                Schema.decodeUnknownEffect(
                  Schema.Struct({
                    kind: Schema.Literals(["query", "mutation"]),
                    name: Schema.String,
                    input: Schema.Json,
                    stepId: Schema.String,
                    timeout: Schema.Number,
                  }),
                )(input).pipe(Effect.flatMap(execution.invoke)),
              ),
          };
    return {
      load: async () => encodeLoadedBuild(await capabilities.load()),
      ...(capabilities.skillChunk === undefined ? {} : { skillChunk: capabilities.skillChunk }),
      elicit: capabilities.elicit,
      controls: capabilities.controls,
      workflow,
      ...(capabilities.prefetch === undefined
        ? {}
        : { prefetch: Schema.encodeSync(CachePrefetchEntry)(capabilities.prefetch) }),
    } satisfies RemoteCapabilities;
  });

const localCapabilities = (
  remote: RemoteCapabilities,
  load: () => Promise<LoadedWorkerBuild>,
  onCacheAcquireHint?: (hint: CachePrefetchHint) => void,
) =>
  Effect.gen(function* () {
    const services = yield* Effect.context<never>();
    const workflow = remote.workflow;
    const execution: WorkflowExecution | undefined =
      workflow === null
        ? undefined
        : {
            runId: yield* Schema.decodeUnknownEffect(WorkflowRunId)(workflow.runId),
            driver: {
              do: (name, options, run) =>
                settle(() =>
                  workflow.do(name, Schema.encodeSync(WorkflowStepOptions)(options), () =>
                    Effect.runPromiseWith(services)(reply(run())),
                  ),
                ),
              sleep: (name, duration) =>
                settleSleep(() =>
                  workflow.sleep(name, Schema.encodeSync(WorkflowDuration)(duration)),
                ).pipe(Effect.asVoid),
              sleepUntil: (name, timestamp) =>
                settleSleep(() => workflow.sleepUntil(name, timestamp)).pipe(Effect.asVoid),
            },
            resolve: () =>
              settle(() => workflow.context()).pipe(
                Effect.flatMap((accounts) =>
                  Schema.decodeUnknownEffect(RunnerAccounts)(accounts).pipe(
                    Effect.mapError(engine),
                  ),
                ),
                Effect.map((accounts) => ({ accounts: Redacted.make(accounts) })),
              ),
            invoke: (input) => settle(() => workflow.invoke(input)),
          };
    const prefetch: CachePrefetchEntryType | undefined =
      remote.prefetch === undefined || remote.prefetch === null
        ? undefined
        : Schema.decodeUnknownOption(CachePrefetchEntry)(remote.prefetch).pipe((decoded) =>
            decoded._tag === "Some" ? decoded.value : undefined,
          );
    return {
      load,
      ...(remote.skillChunk === undefined ? {} : { skillChunk: remote.skillChunk }),
      elicit: remote.elicit,
      controls: remote.controls,
      ...(execution === undefined ? {} : { workflow: execution }),
      ...(prefetch === undefined ? {} : { prefetch }),
      ...(onCacheAcquireHint === undefined ? {} : { onCacheAcquireHint }),
    } satisfies AppCapabilities;
  });

const refused = (error: unknown) =>
  Schema.is(RuntimeProtocolUnsupported)(error)
    ? { ok: false as const, unsupported: error }
    : Schema.is(RuntimeProtocolFailed)(error)
      ? {
          ok: false as const,
          ...(error.reason === undefined ? {} : { reason: error.reason }),
          ...(error.message ? { message: error.message } : {}),
          ...(error.notSent === undefined ? {} : { notSent: error.notSent }),
        }
      : { ok: false as const, reason: classify(error) };
const encodeResult = Schema.encodeUnknownEffect(RemoteResult);

export const runnerReply = (
  effect: Effect.Effect<
    {
      readonly value: unknown;
      readonly hostApi?: string;
      readonly cacheHint?: CachePrefetchHint;
    },
    unknown
  >,
) =>
  effect.pipe(
    Effect.map((result) => ({ ok: true as const, ...result })),
    Effect.catchCause((cause) => Effect.succeed(refused(Cause.squash(cause)))),
    Effect.flatMap((result) =>
      encodeResult(result).pipe(
        Effect.catch(() => encodeResult({ ok: false, reason: "invalid-reply" })),
      ),
    ),
    Effect.orDie,
  );

const compactReply = (effect: Parameters<typeof runnerReply>[0]) =>
  runnerReply(effect).pipe(Effect.map(smallestJson));

const largeAnswerChars = 1_000_000;
const isLarge = (answer: string) =>
  answer.length * 2 >= largeAnswerChars && memoryBytes(answer) >= largeAnswerChars;
const recordLargeAnswer = (
  { app, headers }: Pick<AppInvocation, "app" | "headers">,
  answer: string,
) =>
  answer.length < largeAnswerChars
    ? Effect.void
    : Effect.annotateCurrentSpan({
        "executor.app.id": app,
        "executor.answer.chars": answer.length,
        "executor.answer.bytes": memoryBytes(answer),
      }).pipe(
        withRemoteSpan(
          new Request("https://app-runner.internal", { headers }),
          "runtime.app.answer.large",
        ),
      );

type Unpacked = { readonly text: string } | { readonly value: unknown };

const pack = (answer: string): Effect.Effect<RemoteAnswer> =>
  gzipText(answer).pipe(
    Effect.map((body) => ({ chars: answer.length, bytes: memoryBytes(answer), body })),
    Effect.orElseSucceed(() => answer),
  );

const partsBytes = (parts: ReadonlyArray<Uint8Array>) =>
  parts.reduce((total, part) => total + part.byteLength, 0);
const envelopeBytes = 4_096;

// external: random characters beyond ASCII grow when gzipped, and a message that fits as text could exceed what Workers RPC carries.
const packInParts = (answer: string): Effect.Effect<RemoteAnswer> =>
  Effect.forEach(textParts(answer), gzipText).pipe(
    Effect.map((parts) => {
      const bytes = memoryBytes(answer);
      return partsBytes(parts) + envelopeBytes < bytes
        ? { chars: answer.length, bytes, parts }
        : answer;
    }),
    Effect.orElseSucceed(() => answer),
  );

const mostKeptBytes = 48_000_000;

// external: an RPC message fills its receiver's memory before any code there runs. An app server is shared, so it keeps only so much for receivers without room.
export const answersKept = () => {
  let keptBytes = 0;
  return (room: (bytes: number) => Promise<unknown>) => (answer: RemoteAnswer) =>
    Effect.suspend((): Effect.Effect<RemoteAnswer> => {
      if (typeof answer === "string" || !("parts" in answer)) return Effect.succeed(answer);
      const size = partsBytes(answer.parts);
      if (keptBytes > 0 && keptBytes + size > mostKeptBytes) return Effect.succeed(answer);
      keptBytes += size;
      return Effect.tryPromise(() => room(answer.bytes)).pipe(
        Effect.ignore,
        Effect.ensuring(
          Effect.sync(() => {
            keptBytes -= size;
          }),
        ),
        Effect.as(answer),
      );
    });
};

const inPartsChars = 8_000_000;
const invalidReply = () => new RuntimeProtocolFailed({ reason: "invalid-reply" });
const readInParts = (parts: Array<Uint8Array>) =>
  Effect.tryPromise({
    try: () =>
      parseJsonParts(async () => {
        const part = parts.shift();
        return part === undefined ? undefined : await Effect.runPromise(gunzipText(part));
      }),
    catch: invalidReply,
  });

const unpacked = (answer: RemoteAnswer): Effect.Effect<Unpacked, RuntimeProtocolFailed> =>
  Effect.gen(function* () {
    const admit = yield* ListingAdmission;
    const arrived = yield* AnswerAdmission;
    if (typeof answer !== "string") {
      if (admit !== undefined) yield* admit({ bytes: answerBytes(answer) });
      else if (arrived !== undefined) yield* arrived(answer.bytes);
      if (!("parts" in answer))
        return { text: yield* gunzipText(answer.body).pipe(Effect.mapError(invalidReply)) };
      if (answer.chars >= inPartsChars) return { value: yield* readInParts(answer.parts) };
      const texts = yield* Effect.forEach(answer.parts, gunzipText).pipe(
        Effect.mapError(invalidReply),
      );
      return { text: texts.join("") };
    }
    if (admit !== undefined && answer.length >= largeAnswerChars)
      yield* admit({ bytes: answerBytes({ chars: answer.length, bytes: memoryBytes(answer) }) });
    else if (arrived !== undefined && isLarge(answer)) yield* arrived(memoryBytes(answer));
    return { text: answer };
  });

export const serveAppRunner = (
  runner: AppRunner,
  read: (build: BuildId) => Effect.Effect<LoadedWorkerBuild, RuntimeBuildUnavailable>,
  keptUntil = answersKept(),
): ServedAppRunner => ({
  invoke: (invocation, capabilities) =>
    Effect.suspend(() => {
      let served: Pick<AppInvocation, "app" | "headers"> | undefined;
      let called = false;
      return compactReply(
        Effect.scoped(
          Effect.gen(function* () {
            const ingress = yield* runnerIngress;
            const {
              elicitation: _elicitation,
              workflowControls: _controls,
              ...decoded
            } = yield* Schema.decodeUnknownEffect(encodedInvocation)(invocation);
            served = { app: decoded.app, headers: decoded.headers };
            called = decoded.command.operation === "call";
            const build = yield* Schema.decodeUnknownEffect(BuildId)(decoded.build);
            return yield* Effect.gen(function* () {
              const loader = yield* invocationBuildLoader(decoded, read(build));
              let cacheHint: CachePrefetchHint | undefined;
              const value = yield* loader.refused(
                runner.invoke(
                  decoded,
                  yield* localCapabilities(capabilities, loader.load, (hint) => {
                    cacheHint = hint;
                  }),
                ),
              );
              return {
                value,
                ...(decoded.hostApi === undefined ? {} : { hostApi: decoded.hostApi.revision }),
                ...(cacheHint === undefined ? {} : { cacheHint }),
              };
            }).pipe(
              Effect.provideService(RunnerIngress, ingress),
              withRemoteSpan(
                new Request("https://app-runner.internal", { headers: decoded.headers }),
                "runtime.app.serve",
              ),
            );
          }),
        ).pipe(Effect.ensuring(Effect.sync(() => releaseCapabilities(capabilities)))),
      ).pipe(
        Effect.tap((answer) =>
          served === undefined ? Effect.void : recordLargeAnswer(served, answer),
        ),
        Effect.flatMap((answer) => {
          const { packs, room } = capabilities;
          if (called)
            return room === undefined || !isLarge(answer) || !fitsInMessage(answer)
              ? Effect.succeed(answer)
              : packInParts(answer).pipe(Effect.flatMap(keptUntil(room)));
          return packs === undefined || answer.length < largeAnswerChars
            ? Effect.succeed(answer)
            : packs === "parts"
              ? packInParts(answer)
              : pack(answer);
        }),
        Effect.ensuring(Effect.sync(() => release(capabilities.room))),
      );
    }),
  declare: (bundle, headers) =>
    compactReply(
      Schema.decodeUnknownEffect(encodedBuild)(bundle).pipe(
        Effect.flatMap((bundle) => runner.declare(bundle, headers)),
        Effect.map((value) => ({ value })),
      ),
    ),
});

const replyResult =
  (hostApi?: string, onCacheHint?: (hint: CachePrefetchHint) => void) =>
  (reply: Unpacked): Effect.Effect<unknown, RuntimeProtocolFailed | RuntimeProtocolUnsupported> =>
    ("text" in reply
      ? Schema.decodeUnknownEffect(ParsedRemoteResult)(reply.text)
      : Schema.decodeUnknownEffect(ReadRemoteResult)(reply.value)
    ).pipe(
      Effect.mapError(invalidReply),
      Effect.flatMap(
        (reply): Effect.Effect<unknown, RuntimeProtocolFailed | RuntimeProtocolUnsupported> => {
          if (!reply.ok)
            return reply.unsupported !== undefined
              ? Effect.fail(reply.unsupported)
              : Effect.fail(
                  new RuntimeProtocolFailed({
                    ...(reply.reason === undefined ? {} : { reason: reply.reason }),
                    ...(reply.message === undefined ? {} : { message: reply.message }),
                    ...(reply.notSent === undefined ? {} : { notSent: reply.notSent }),
                  }),
                );
          if (hostApi !== undefined && reply.hostApi !== hostApi)
            return Effect.fail(new RuntimeProtocolFailed({ reason: "unsupported" }));
          if (reply.cacheHint !== undefined) onCacheHint?.(reply.cacheHint);
          return Effect.succeed(reply.value);
        },
      ),
    );

const annotateFailure = ({ reason = "unrecognized" }: RuntimeProtocolFailed) =>
  Effect.annotateCurrentSpan({
    "executor.runtime.failure": reason,
    "executor.runtime.cause": runtimeFailures[reason],
  });

export const runnerResult = <E>(
  effect: Effect.Effect<RemoteAnswer, E>,
  hostApi?: string,
  onCacheHint?: (hint: CachePrefetchHint) => void,
) =>
  effect.pipe(
    Effect.catch((cause) =>
      Schema.is(RuntimeProtocolFailed)(cause) && cause.notSent === true
        ? annotateFailure(cause).pipe(Effect.andThen(Effect.fail(cause)))
        : failedFrom(false, "runner")(cause),
    ),
    Effect.flatMap(unpacked),
    Effect.flatMap(replyResult(hostApi, onCacheHint)),
  );

export class RunnerUnanswered extends Data.TaggedError("RunnerUnanswered")<{
  readonly failure: RuntimeProtocolFailed;
}> {}

export const remoteAppRunner = <E>(
  remote: RemoteAppRunner<Effect.Effect<RemoteAnswer, E>, Effect.Effect<string, E>>,
) => ({
  invoke: (invocation: AppInvocation, capabilities: AppCapabilities) =>
    Effect.scoped(
      Effect.gen(function* () {
        const lifetime = yield* Effect.acquireRelease(
          Effect.sync(() => new AbortController()),
          (controller) => Effect.sync(() => controller.abort()),
        );
        const encoded = yield* Schema.encodeEffect(encodedInvocation)({
          ...invocation,
          elicitation: capabilities.elicit !== null,
          workflowControls: capabilities.controls !== null,
        }).pipe(Effect.mapError(() => new RuntimeProtocolFailed()));
        const callbacks = yield* remoteCapabilities(capabilities, lifetime.signal);
        const { operation } = invocation.command;
        const admit = operation === "call" ? yield* AnswerAdmission : undefined;
        const packs = operation === "inspect" && (yield* ListingAdmission) !== undefined;
        const services = yield* Effect.context<never>();
        let asked = false;
        const askedFor = (bytes: number) => {
          asked = true;
          return Effect.runPromiseWith(services)(admit?.(bytes) ?? Effect.void, {
            signal: lifetime.signal,
          });
        };
        return yield* runnerResult(
          remote.invoke(encoded, {
            ...callbacks,
            ...(packs ? { packs: "parts" as const } : {}),
            ...(admit === undefined ? {} : { room: askedFor }),
          }),
          invocation.hostApi?.revision,
          capabilities.onCacheAcquireHint,
        ).pipe(
          Effect.provideService(
            AnswerAdmission,
            admit === undefined
              ? undefined
              : (bytes: number) => Effect.suspend(() => (asked ? Effect.void : admit(bytes))),
          ),
        );
      }),
    ).pipe(
      Effect.withSpan("runtime.app.remote.invoke", {
        attributes: { "executor.app.id": invocation.app },
      }),
    ),
  declare: (bundle: LoadedWorkerBuild, headers: Readonly<Record<string, string>>) =>
    Effect.try({
      try: () => encodeLoadedBuild(bundle),
      catch: () => new RuntimeProtocolFailed(),
    }).pipe(
      Effect.flatMap((encoded) =>
        remote.declare(encoded, headers).pipe(
          Effect.catch((cause) =>
            failedFrom(
              false,
              "runner",
            )(cause).pipe(Effect.mapError((failure) => new RunnerUnanswered({ failure }))),
          ),
          Effect.map((text) => ({ text })),
          Effect.flatMap(replyResult()),
        ),
      ),
      Effect.withSpan("runtime.app.remote.declare"),
    ),
});
