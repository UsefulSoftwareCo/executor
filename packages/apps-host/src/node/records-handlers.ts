import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import type { AppNotFound, Executor } from "@executor-js/sdk/core";
import type { LogRecord, Result } from "../../../apps-next/src/contract.ts";
import {
  AppDatabaseFull,
  AppUnavailable,
  RecordsNotKept,
  type CallsQuery,
  HostedRecordsApi,
  LocalRecordsApi,
  QueryRejected,
  RecordsAccessDenied,
  RunCleanedUp,
  RunControlFailed,
  RunNotFound,
  type RunsQuery,
  type SqlRequest,
  TraceCleanedUp,
  TraceNotFound,
  type TraceQuery,
} from "../contracts/records-api.ts";
import type { RecordsHealth, RecordsRequest } from "../contracts/host-api.ts";
import type {
  CallsFilter,
  Invocation,
  InvocationKind,
  InvocationOutcome,
  RunRow,
  RunUsage,
  RunsFilter,
  StepSummary,
  TraceSpan,
  TraceView,
} from "../worker/records.ts";
import { RETENTION } from "../worker/records.ts";
import type { QueryResult } from "../../../apps-next/src/contract.ts";
import { appsHostPlane } from "./executor.ts";
import type { ControlPlane } from "./control-plane.ts";

export interface RecordsReader {
  readonly user: string | null;
  readonly manage: boolean;
}

export interface RecordsAccess<R = never> {
  readonly reader: (
    app: string,
  ) => Effect.Effect<RecordsReader, RecordsAccessDenied | AppNotFound, R>;
}

interface AppInput {
  readonly params: { readonly app: string };
}
interface RunInput {
  readonly params: { readonly app: string; readonly run: string };
}
interface JobInput {
  readonly params: { readonly app: string; readonly job: string };
}
interface TraceInput {
  readonly params: { readonly app: string; readonly trace: string };
}

const iso = (ms: number) => new Date(ms).toISOString();
const isoOrNull = (ms: number | null) => (ms === null ? null : iso(ms));
const nanosToMs = (nanos: string) => Number(BigInt(nanos) / 1_000_000n);

const AGE = /^(\d+)\s*(m|h|d)$/u;
const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

export const parseSince = (since: string | undefined, now: number): number | undefined => {
  if (since === undefined) return undefined;
  const age = AGE.exec(since.trim());
  if (age?.[1] !== undefined && age[2] !== undefined)
    return now - Number(age[1]) * UNIT_MS[age[2] as keyof typeof UNIT_MS];
  const parsed = Date.parse(since);
  return Number.isNaN(parsed) ? undefined : parsed;
};

const cursor = (before: string | undefined) => {
  if (before === undefined) return undefined;
  const value = Number(before);
  return Number.isFinite(value) ? value : undefined;
};

const callView = (call: Invocation, manage: boolean) => ({
  id: call.id,
  kind: call.kind,
  name: call.name,
  via: call.via,
  caller: call.callerUser,
  reference: call.reference,
  approval: call.approval ?? null,
  reasons: call.reasons ?? null,
  start: call.start ?? null,
  startMs: call.start === "cold" ? (call.startMs ?? null) : null,
  trace: call.traceId,
  version: call.version,
  startedAt: iso(call.startedAt),
  durationMs: call.durationMs,
  outcome: call.outcome,
  statusCode: call.statusCode,
  page: call.page ?? null,
  defect: manage ? (call.defect ?? null) : null,
  usage: measuredView(call.measured, call.cpuMs, call.wallMs),
  error:
    call.errorTag === null && call.errorMessage === null
      ? null
      : { tag: call.errorTag, message: call.errorMessage },
});

const NOT_MEASURED_HERE =
  "Not measured on this host: only Executor Cloud reports an app's CPU and wall time.";
const NOT_ARRIVED =
  "Not measured yet: the platform's figures follow a call by about a second, and a call that never reached the app has none.";

const measuredView = (
  measured: boolean | undefined,
  cpuMs: number | null | undefined,
  wallMs: number | null | undefined,
) =>
  measured !== true
    ? { cpuMs: null, wallMs: null, note: NOT_MEASURED_HERE }
    : cpuMs === null || cpuMs === undefined
      ? { cpuMs: null, wallMs: null, note: NOT_ARRIVED }
      : { cpuMs, wallMs: wallMs ?? null, note: null };

const runUsageView = (usage: RunUsage | undefined) =>
  usage === undefined || !usage.measured
    ? { cpuMs: null, wallMs: null, wakes: usage?.wakes ?? 0, note: NOT_MEASURED_HERE }
    : usage.wakes === 0
      ? { cpuMs: null, wallMs: null, wakes: 0, note: NOT_ARRIVED }
      : { cpuMs: usage.cpuMs, wallMs: usage.wallMs, wakes: usage.wakes, note: null };

const todayView = (usage: RecordsHealth["usage"]) =>
  usage === undefined || !usage.measured
    ? {
        day: usage?.day ?? new Date().toISOString().slice(0, 10),
        measured: false,
        cpuMs: null,
        wallMs: null,
        calls: 0,
        note: NOT_MEASURED_HERE,
      }
    : { ...usage, note: null };

const runView = (run: RunRow, traces = true) => ({
  run: run.key,
  kind: run.kind,
  name: run.name,
  status: run.status,
  startedAt: iso(run.startedAt),
  updatedAt: iso(run.updatedAt),
  endedAt: isoOrNull(run.endedAt),
  wakeAt: isoOrNull(run.wakeAt),
  executions: run.executions,
  generation: run.generation,
  payload: run.payload,
  caller: run.callerUser,
  forUser: run.forUser,
  versionStarted: run.versionStarted,
  versionLast: run.versionLast,
  error: run.error,
  trace: traces ? run.traceId : null,
  cleanedUp:
    run.stateClearedAt === null
      ? null
      : {
          stateAt: iso(run.stateClearedAt),
          recordUntil: iso((run.endedAt ?? run.stateClearedAt) + RETENTION.runsMs),
        },
});

const stepView = (step: StepSummary, traces = true) => ({
  step: step.step,
  generation: step.generation,
  attempts: step.attempts,
  replays: step.replays,
  status: step.status,
  firstAt: iso(step.firstAt),
  lastAt: iso(step.lastAt),
  durationMs: step.durationMs,
  version: step.version,
  error: step.error,
  trace: traces ? step.trace : null,
});

const ACTIVE = new Set(["running", "sleeping", "waiting", "retrying"]);

export const runActions = (
  run: Pick<RunRow, "kind" | "status"> & { readonly stateClearedAt?: number | null },
): Array<"cancel" | "rerun"> => {
  if (run.status === "cancelling" || run.status === "parked") return [];
  const actions: Array<"cancel" | "rerun"> = [];
  if (ACTIVE.has(run.status) || run.status === "suspended") actions.push("cancel");
  if (
    (!ACTIVE.has(run.status) && (run.stateClearedAt ?? null) === null) ||
    run.kind === "scheduled"
  )
    actions.push("rerun");
  return actions;
};

const spanView = (span: TraceSpan) => ({
  span: span.spanId,
  parent: span.parentSpanId,
  name: span.name,
  kind: span.kind,
  startedAt: iso(nanosToMs(span.startTime)),
  durationMs: nanosToMs(span.endTime) - nanosToMs(span.startTime),
  status: span.status,
  replayed: span.replayed,
  folded: span.folded,
  attributes: { ...span.attributes },
});

const logView = (log: LogRecord) => ({
  time: iso(log.time),
  level: log.level,
  message: log.message
    .map((part) => (typeof part === "string" ? part : JSON.stringify(part)))
    .join(" "),
  span: log.spanId,
  annotations: { ...log.annotations },
});

const withoutAppsHost =
  "The records tools were given an Executor without the app host: wrap it with withAppsHost first.";

export const appRecordsHandlers = <R = never, RE = never>(
  executor: Executor | Effect.Effect<Executor, unknown, RE>,
  access: RecordsAccess<R>,
) => {
  const planeOf: Effect.Effect<ControlPlane, AppUnavailable, RE> = Effect.isEffect(executor)
    ? executor.pipe(
        Effect.mapError(() => new AppUnavailable({ message: "The app host is not running." })),
        Effect.flatMap((each) => {
          const plane = appsHostPlane(each);
          return plane === undefined
            ? Effect.die(new Error(withoutAppsHost))
            : Effect.succeed(plane);
        }),
      )
    : (() => {
        const plane = appsHostPlane(executor);
        if (plane === undefined) throw new Error(withoutAppsHost);
        return Effect.succeed(plane);
      })();

  const ask = <A>(
    app: string,
    request: RecordsRequest,
  ): Effect.Effect<Result<A>, AppUnavailable | RecordsNotKept, RE> =>
    Effect.gen(function* () {
      const plane = yield* planeOf;
      const active = yield* plane.active(app).pipe(
        Effect.mapError(
          (error) =>
            new AppUnavailable({
              message: `The app host could not be asked about this app: ${error.message}`,
            }),
        ),
      );
      if (active === undefined)
        return yield* new RecordsNotKept({
          app,
          message:
            "Executor keeps runs and records only for an app built with apps 2 or later that has a running version. This app has none: it is in today's app format, or no version built with apps 2 or later is running. Asking again will not change this.",
        });
      const running = yield* plane.host.pipe(
        Effect.mapError(() => new AppUnavailable({ message: "The app host is not running." })),
      );
      const result = yield* running
        .records(app, request)
        .pipe(Effect.mapError((error) => new AppUnavailable({ message: error.message })));
      return result as Result<A>;
    });

  const reader = (app: string) => access.reader(app);
  const health = (app: string, manage: boolean) =>
    Effect.map(ask<RecordsHealth>(app, { op: "health", recheck: manage }), (result) => {
      const value: RecordsHealth = result.ok
        ? result.value
        : {
            startFailure: null,
            databaseFull: null,
            parked: 0,
            failedRecordWrites: 0,
            lastRecordWriteError: result.error.message,
            lastRecordWriteErrorAt: null,
          };
      const trimmed = value.trimmed ?? {
        bytes: 0,
        capBytes: 0,
        calls: 0,
        traces: 0,
        runs: 0,
        lastAt: null,
        oldestCall: null,
        oldestTrace: null,
        oldestRun: null,
        nothingLeftToTrim: false,
      };
      return {
        startFailure:
          value.startFailure === null
            ? null
            : { ...value.startFailure, at: iso(value.startFailure.at) },
        databaseFull:
          value.databaseFull === undefined || value.databaseFull === null
            ? null
            : { ...value.databaseFull, at: iso(value.databaseFull.at) },
        unknownMigrations:
          value.unknownMigrations === undefined || value.unknownMigrations === null
            ? null
            : {
                migrations: value.unknownMigrations.migrations.map(
                  ([id, name]) => `${String(id).padStart(4, "0")}_${name}`,
                ),
                message: value.unknownMigrations.message,
                at: iso(value.unknownMigrations.at),
              },
        parkedRuns: value.parked,
        failedRecordWrites: value.failedRecordWrites,
        lastRecordWriteError: value.lastRecordWriteError,
        lastRecordWriteErrorAt: isoOrNull(value.lastRecordWriteErrorAt),
        usage: todayView(value.usage),
        trimmed: {
          bytes: trimmed.bytes,
          capBytes: trimmed.capBytes,
          calls: trimmed.calls,
          traces: trimmed.traces,
          lastAt: isoOrNull(trimmed.lastAt),
          oldestCall: isoOrNull(trimmed.oldestCall),
          oldestTrace: isoOrNull(trimmed.oldestTrace),
          runs: trimmed.runs,
          oldestRun: isoOrNull(trimmed.oldestRun),
          nothingLeftToTrim: trimmed.nothingLeftToTrim,
        },
      };
    });
  const managing = (app: string) =>
    Effect.flatMap(reader(app), (who) =>
      who.manage
        ? Effect.succeed(who)
        : Effect.fail(
            new RecordsAccessDenied({ message: "This needs permission to manage the app." }),
          ),
    );

  const readable = (
    who: { readonly manage: boolean; readonly user?: string | null },
    run: RunRow,
  ) =>
    who.manage ||
    (who.user !== undefined &&
      who.user !== null &&
      (run.callerUser === who.user || run.forUser === who.user));
  const ownTraces = (
    who: { readonly manage: boolean; readonly user?: string | null },
    run: RunRow,
  ) => who.manage || (who.user !== undefined && who.user !== null && run.callerUser === who.user);
  const runsList = ({ params, query }: AppInput & { readonly query: typeof RunsQuery.Type }) =>
    Effect.gen(function* () {
      const who = yield* reader(params.app);
      const filter: RunsFilter = {
        kind: query.kind,
        name: query.name,
        status: query.status,
        since: parseSince(query.since, Date.now()),
        callerUser: query.caller,
        forUser: query.forUser,
        readableBy: who.manage ? undefined : (who.user ?? "\u0000"),
        limit: query.limit,
        before: cursor(query.before),
      };
      const result = yield* ask<ReadonlyArray<RunRow>>(params.app, { op: "runs", filter });
      if (!result.ok) return yield* new AppUnavailable({ message: result.error.message });
      const runs = result.value.map((run) => runView(run, ownTraces(who, run)));
      const last = result.value.at(-1);
      const limit = query.limit ?? 100;
      return {
        health: yield* health(params.app, who.manage),
        runs,
        next: last !== undefined && result.value.length >= limit ? String(last.updatedAt) : null,
      };
    });
  const runsGet = ({ params }: RunInput) =>
    Effect.gen(function* () {
      const who = yield* reader(params.app);
      const result = yield* ask<{
        readonly run: RunRow;
        readonly steps: ReadonlyArray<StepSummary>;
        readonly usage?: RunUsage;
      }>(params.app, {
        op: "run",
        run: params.run,
      });
      if (!result.ok) return yield* missingRun(params.run, result.error, who.manage);
      if (!readable(who, result.value.run))
        return yield* new RunNotFound({
          run: params.run,
          message: `No run ${params.run} is recorded.`,
        });
      const own = ownTraces(who, result.value.run);
      return {
        ...runView(result.value.run, own),
        steps: result.value.steps.map((step) => stepView(step, own)),
        usage: runUsageView(result.value.usage),
        actions: own ? runActions(result.value.run) : [],
      };
    });
  const missingRun = (
    run: string,
    error: { readonly reason: string; readonly message: string },
    manage: boolean,
  ) =>
    error.reason === "RunsCleanedUp" || (manage && error.reason === "RunCleanedUp")
      ? Effect.fail(new RunCleanedUp({ run, message: error.message }))
      : Effect.fail(new RunNotFound({ run, message: `No run ${run} is recorded.` }));
  const recorded = (app: string, run: string) =>
    Effect.gen(function* () {
      const found = yield* ask<{ readonly run: RunRow }>(app, { op: "run", run });
      if (!found.ok) return yield* missingRun(run, found.error, true);
      return found.value.run;
    });
  const runsCancel = ({ params }: RunInput) =>
    Effect.gen(function* () {
      yield* managing(params.app);
      yield* recorded(params.app, params.run);
      const result = yield* ask<{ readonly run: unknown; readonly action: string }>(params.app, {
        op: "cancel",
        run: params.run,
      });
      if (!result.ok)
        return yield* new RunControlFailed({
          run: params.run,
          reason: result.error.reason,
          message: result.error.message,
        });
      const scheduled = params.run.startsWith("scheduled:");
      const forgotten = scheduled && result.value.action === "cancelled";
      return {
        run: params.run,
        status: forgotten ? ("cancelled" as const) : ("cancelling" as const),
        note: forgotten
          ? "Cancelled: the slot is forgotten, and the job's later slots run."
          : scheduled
            ? "Cancel sent to the slot's running attempt, and the job's later slots run. The run ends cancelled once the attempt has stopped (or completed, if it finished first). What it already did stays done. Follow it with appRuns.get."
            : "Cancel sent. The run ends cancelled once the engine has stopped it (or completed or failed, if it ended first). What it already did stays done. Follow it with appRuns.get.",
      };
    });
  const runsRerun = ({ params }: RunInput) =>
    Effect.gen(function* () {
      yield* managing(params.app);
      const known = yield* recorded(params.app, params.run);
      if (known.kind === "workflow" && known.stateClearedAt !== null)
        return yield* new RunControlFailed({
          run: params.run,
          reason: "StateCleanedUp",
          message: `The app cleaned up this run's state from its database on ${iso(known.stateClearedAt)}, so it can no longer be run again. Its record here is kept until ${iso((known.endedAt ?? known.stateClearedAt) + RETENTION.runsMs)}.`,
        });
      const result = yield* ask<{
        readonly run: { readonly kind: string; readonly job?: string; readonly slot?: string };
        readonly action: string;
      }>(params.app, { op: "rerun", run: params.run });
      if (!result.ok && result.error.reason === "DatabaseFull")
        return yield* new AppDatabaseFull({ message: result.error.message });
      if (!result.ok)
        return yield* new RunControlFailed({
          run: params.run,
          reason: result.error.reason,
          message: result.error.message,
        });
      const ran = result.value.run;
      const run = ran.kind === "scheduled" ? `scheduled:${ran.job}:${ran.slot}` : params.run;
      return {
        run,
        status: "running" as const,
        note:
          ran.kind === "scheduled"
            ? "The job runs once now; its schedule is unchanged. Follow it with appRuns.get."
            : "Started over from the beginning with the payload it was first started with. Follow it with appRuns.get.",
      };
    });
  const runsRunJob = ({ params }: JobInput) =>
    Effect.gen(function* () {
      yield* managing(params.app);
      const result = yield* ask<{
        readonly run: { readonly kind: string; readonly job?: string; readonly slot?: string };
      }>(params.app, { op: "runJob", job: params.job });
      if (!result.ok && result.error.reason === "DatabaseFull")
        return yield* new AppDatabaseFull({ message: result.error.message });
      if (!result.ok)
        return yield* new RunControlFailed({
          run: params.job,
          reason: result.error.reason,
          message: result.error.message,
        });
      const ran = result.value.run;
      return {
        run: `scheduled:${ran.job ?? params.job}:${ran.slot ?? ""}`,
        status: "running" as const,
        note: "The job runs once now; its schedule is unchanged. Follow it with appRuns.get.",
      };
    });
  const recordsCalls = ({ params, query }: AppInput & { readonly query: typeof CallsQuery.Type }) =>
    Effect.gen(function* () {
      const who = yield* reader(params.app);
      const filter: CallsFilter = {
        since: parseSince(query.since, Date.now()),
        kind: query.kind as InvocationKind | undefined,
        outcome: query.outcome as InvocationOutcome | "failed" | undefined,
        name: query.name,
        callerUser: who.manage ? query.caller : (who.user ?? "\u0000"),
        approval: query.approval,
        reference: query.reference,
        start: query.start,
        limit: query.limit,
        before: cursor(query.before),
      };
      const result = yield* ask<ReadonlyArray<Invocation>>(params.app, { op: "calls", filter });
      if (!result.ok) return yield* new AppUnavailable({ message: result.error.message });
      const last = result.value.at(-1);
      const limit = query.limit ?? 100;
      return {
        health: yield* health(params.app, who.manage),
        calls: result.value.map((call) => callView(call, who.manage)),
        next: last !== undefined && result.value.length >= limit ? String(last.startedAt) : null,
      };
    });
  const recordsTrace = ({
    params,
    query,
  }: TraceInput & { readonly query: typeof TraceQuery.Type }) =>
    Effect.gen(function* () {
      const who = yield* reader(params.app);
      const result = yield* ask<TraceView>(params.app, {
        op: "trace",
        trace: params.trace,
        span: query.span,
        full: query.full === "true",
      });
      if (!result.ok && who.manage && result.error.reason === "TraceCleanedUp")
        return yield* new TraceCleanedUp({ trace: params.trace, message: result.error.message });
      if (!result.ok || (!who.manage && result.value.invocation?.callerUser !== who.user))
        return yield* new TraceNotFound({
          trace: params.trace,
          message: `No trace ${params.trace} is recorded.`,
        });
      const view = result.value;
      return {
        trace: view.traceId,
        call: view.invocation === null ? null : callView(view.invocation, who.manage),
        spans: view.spans.map(spanView),
        logs: view.logs.map(logView),
        focused: view.focused,
        folded: view.folded,
      };
    });
  const recordsQuery = ({
    params,
    payload,
  }: AppInput & { readonly payload: typeof SqlRequest.Type }) =>
    Effect.gen(function* () {
      yield* managing(params.app);
      const result = yield* ask<QueryResult>(params.app, {
        op: "query",
        sql: payload.sql,
        params: payload.params ?? [],
      });
      if (!result.ok)
        return yield* new QueryRejected({
          reason: result.error.reason === "QueryRefused" ? "QueryRefused" : "QueryFailed",
          message: result.error.message,
        });
      return result.value;
    });
  const recordsDatabase = ({
    params,
    payload,
  }: AppInput & { readonly payload: typeof SqlRequest.Type }) =>
    Effect.gen(function* () {
      yield* managing(params.app);
      const result = yield* ask<QueryResult>(params.app, {
        op: "database",
        sql: payload.sql,
        params: payload.params ?? [],
      });
      if (!result.ok) {
        if (result.error.reason === "QueryRefused" || result.error.reason === "QueryFailed")
          return yield* new QueryRejected({
            reason: result.error.reason,
            message: result.error.message,
          });
        return yield* new AppUnavailable({ message: result.error.message });
      }
      return result.value;
    });

  const runsGroupLocal = HttpApiBuilder.group(LocalRecordsApi, "appRuns", (handlers) =>
    handlers
      .handle("list", runsList)
      .handle("get", runsGet)
      .handle("cancel", runsCancel)
      .handle("rerun", runsRerun)
      .handle("runJob", runsRunJob),
  );
  const recordsGroupLocal = HttpApiBuilder.group(LocalRecordsApi, "appRecords", (handlers) =>
    handlers
      .handle("calls", recordsCalls)
      .handle("trace", recordsTrace)
      .handle("query", recordsQuery)
      .handle("database", recordsDatabase),
  );
  const runsGroupHosted = HttpApiBuilder.group(HostedRecordsApi, "appRuns", (handlers) =>
    handlers
      .handle("list", runsList)
      .handle("get", runsGet)
      .handle("cancel", runsCancel)
      .handle("rerun", runsRerun)
      .handle("runJob", runsRunJob),
  );
  const recordsGroupHosted = HttpApiBuilder.group(HostedRecordsApi, "appRecords", (handlers) =>
    handlers
      .handle("calls", recordsCalls)
      .handle("trace", recordsTrace)
      .handle("query", recordsQuery)
      .handle("database", recordsDatabase),
  );

  return {
    local: Layer.mergeAll(runsGroupLocal, recordsGroupLocal),
    hosted: Layer.mergeAll(runsGroupHosted, recordsGroupHosted),
  };
};

export const localRecordsAccess: RecordsAccess = {
  reader: () => Effect.succeed({ user: "local", manage: true }),
};
