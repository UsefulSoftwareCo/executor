import { Clock, Cron, DateTime, Effect, Option, Result, Schema, SchemaAST } from "effect";
import type { HostCrypto } from "./host-crypto.ts";
import { ScheduleTiming } from "apps/contracts";
import { CurrentActor, type Executor, type ResourceLifecycle } from "../contracts/executor.ts";
import { AccountRequired, type AppAccounts } from "../contracts/apps.ts";
import type { CatalogReadOptions } from "../contracts/declarations.ts";
import {
  Cursor,
  CredentialsError,
  StorageError,
  RequestInvalid,
  type AccountId,
  type AppId,
  type OwnerId,
} from "../contracts/shared.ts";
import { OAuthReconnectRequired } from "../contracts/oauth.ts";
import {
  AppSchedule,
  ScheduleInputs,
  ScheduleSettings,
  ScheduleId,
  scheduledRunPageDefault,
  ScheduledRun,
  ScheduledRunId,
  StoredScheduledRun,
  ScheduleNotFound,
  ScheduleConflict,
  ScheduleInvalid,
  type ListedScheduledRun,
} from "../contracts/schedules.ts";
import { CallFailureSources, InvocationRun, type CallFailureSource } from "../contracts/runtime.ts";
import { ScheduleObservation } from "../contracts/scheduler.ts";
import type { RunLease, ScheduleDispatcher, ScheduledRunOptions } from "../contracts/scheduler.ts";
import type { Credentials } from "../contracts/storage.ts";
import type { ExecutorDatabase } from "./storage.ts";
import { database, query, transaction } from "./database.ts";
import { lockApp } from "./stored-apps.ts";
import { backgroundAccounts } from "./background-accounts.ts";
import { makeToolApprovals } from "./tool-approvals.ts";
import type { makeTools } from "./tools.ts";

type Waiting = { readonly reconnectAccount: AccountId } | { readonly accountRequired: string };
export const unfinishedRunStatuses: ReadonlyArray<ScheduledRun["status"]> = [
  "running",
  "ready",
  "awaiting-approval",
];
const terminal = (status: ScheduledRun["status"]) => !unfinishedRunStatuses.includes(status);
const revisionBeforeToolCall = (id: ScheduledRunId) => `unstarted:${id}`;
const stoppedBeforeStart = "RunnerStoppedBeforeStart";
const diagnostic = (error: unknown) =>
  Schema.is(CredentialsError)(error) && error.unavailable !== undefined
    ? "CredentialSourceUnavailable"
    : error instanceof Error && Schema.isSchema(error.constructor)
      ? (SchemaAST.resolveIdentifier(error.constructor.ast) ?? "ExecutionFailed")
      : "ExecutionFailed";
const failureSource = (error: unknown): CallFailureSource =>
  Schema.is(StorageError)(error) ||
  (Schema.is(CredentialsError)(error) && error.unavailable === undefined)
    ? "storage"
    : "other";
const observedSources = () => {
  let observed: CallFailureSource | undefined;
  return {
    observe: (source: CallFailureSource) => {
      observed = source;
    },
    source: (error: unknown) => observed ?? failureSource(error),
  };
};
const RunPosition = Schema.Struct({
  startedAt: Schema.DateTimeUtcFromString,
  id: ScheduledRunId,
});
const cursorAt = (run: ScheduledRun) => Cursor.make(`${run.startedAt.toISOString()}~${run.id}`);
const runPosition = (cursor: Cursor) => {
  const split = cursor.indexOf("~");
  return Schema.decodeUnknownEffect(RunPosition)({
    startedAt: cursor.slice(0, Math.max(split, 0)),
    id: cursor.slice(split + 1),
  }).pipe(
    Effect.map(({ startedAt, id }) => ({ startedAt: DateTime.toDateUtc(startedAt), id })),
    Effect.mapError(() => new RequestInvalid({ part: "query" })),
  );
};
const sameTiming = Schema.toEquivalence(ScheduleTiming);
const nextOccurrence = (timing: ScheduleTiming, after: Date) =>
  Effect.try({
    try: () => {
      if (timing.kind === "interval") {
        const next = new Date(after.getTime() + timing.milliseconds);
        if (!Number.isFinite(next.getTime())) throw new Error("Invalid future date");
        return next;
      }
      const cron = Cron.parse(timing.calendar.expression, timing.calendar.timezone);
      if (Result.isFailure(cron)) throw cron.failure;
      return Cron.next(cron.success, after);
    },
    catch: () => new ScheduleInvalid(),
  });

export const makeSchedules = (
  storage: ExecutorDatabase,
  apps: Pick<Executor["apps"], "get">,
  tools: Pick<Executor["tools"], "call" | "resume"> &
    Pick<ReturnType<typeof makeTools>, "scheduled" | "accountNeedingReconnect">,
  credentials: Credentials,
  crypto: HostCrypto,
  lifecycle: ResourceLifecycle | undefined,
) => {
  const db = database(storage);
  const approvals = makeToolApprovals(db, credentials, crypto, storage.reactivity.inTransaction);
  const now = Effect.map(Clock.currentTimeMillis, (value) => new Date(value));
  const uuid = crypto.random.uuidV4();
  const parse = <A>(schema: Schema.Decoder<A>, value: unknown) =>
    Schema.decodeUnknownEffect(schema)(value).pipe(Effect.mapError(() => new StorageError()));
  const readSettings = (id: ScheduleId, owner?: OwnerId) =>
    Effect.gen(function* () {
      const row = yield* query(() =>
        db.findFirst("schedules", {
          where: (b) =>
            b.and(b("id", "=", id), owner === undefined ? true : b("owner", "=", owner)),
        }),
      );
      if (row === null) return yield* new ScheduleNotFound();
      return yield* parse(ScheduleSettings, row);
    });
  const readRun = (id: ScheduledRunId, owner?: OwnerId) =>
    Effect.gen(function* () {
      const row = yield* query(() =>
        db.findFirst("scheduledRuns", {
          where: (b) =>
            b.and(b("id", "=", id), owner === undefined ? true : b("owner", "=", owner)),
        }),
      );
      if (row === null) return yield* new ScheduleNotFound();
      return yield* parse(StoredScheduledRun, row);
    });
  const publicRun = (run: StoredScheduledRun) => ScheduledRun.make(run);
  const accountsFor = (setting: Pick<ScheduleSettings, "app" | "actor">) =>
    backgroundAccounts(db, lifecycle, {
      app: setting.app,
      actor: setting.actor ?? undefined,
    }).pipe(Effect.provideService(CurrentActor, setting.actor ?? undefined));
  const waitingOn = (setting: ScheduleSettings) =>
    accountsFor(setting).pipe(
      Effect.flatMap((accounts) => tools.accountNeedingReconnect({ app: setting.app, accounts })),
      Effect.map((account): Waiting | undefined =>
        account === undefined ? undefined : { reconnectAccount: account },
      ),
      Effect.catchIf(Schema.is(AccountRequired), (error) =>
        Effect.succeed<Waiting | undefined>({ accountRequired: error.slot }),
      ),
      Effect.catch((error) =>
        Schema.is(StorageError)(error) ? Effect.fail(error) : Effect.succeed(undefined),
      ),
      Effect.provideService(CurrentActor, setting.actor ?? undefined),
    );
  const savedFor = (app: AppId) =>
    query(() => db.findMany("schedules", { where: (b) => b("app", "=", app) })).pipe(
      Effect.flatMap((rows) => parse(Schema.Array(ScheduleSettings), rows)),
    );
  const definitions = (
    input: typeof ScheduleInputs.definitions.Type,
    options?: CatalogReadOptions,
  ) =>
    Effect.gen(function* () {
      yield* apps.get(input);
      const settings = yield* savedFor(input.app);
      const declared = yield* tools.scheduled(
        { app: input.app, accounts: input.accounts },
        options,
      );
      const results: AppSchedule[] = declared.items.map((schedule) => ({
        ...schedule,
        app: input.app,
        settings:
          settings.find(
            (setting) =>
              setting.name === schedule.name &&
              (schedule.scope === "app"
                ? setting.actor === null
                : setting.actor !== null && setting.actor === input.actor),
          ) ?? null,
      }));
      return results.sort((left, right) => left.name.localeCompare(right.name));
    });
  const definition = (
    input: { readonly app: AppId; readonly name: string; readonly actor: string | null },
    selected?: AppAccounts,
  ) =>
    Effect.gen(function* () {
      const accounts = selected ?? (yield* accountsFor(input));
      const declared = yield* tools
        .scheduled({ app: input.app, accounts })
        .pipe(Effect.provideService(CurrentActor, input.actor ?? undefined));
      const found = declared.items.find(
        (item) => item.name === input.name && (item.scope === "app") === (input.actor === null),
      );
      if (found === undefined) return yield* new ScheduleNotFound();
      return found;
    });
  const findOwn = (input: {
    readonly app: AppId;
    readonly name: string;
    readonly actor: string | null;
  }) =>
    query(() =>
      db.findFirst("schedules", {
        where: (b) =>
          b.and(
            b("app", "=", input.app),
            b("name", "=", input.name),
            input.actor === null ? b("actor", "is", null) : b("actor", "=", input.actor),
          ),
      }),
    ).pipe(
      Effect.flatMap((row) => (row === null ? Effect.succeed(null) : parse(ScheduleSettings, row))),
    );
  const readCopy = (input: {
    readonly app: AppId;
    readonly name: string;
    readonly copy: ScheduleId;
  }) =>
    Effect.gen(function* () {
      const row = yield* query(() =>
        db.findFirst("schedules", {
          where: (b) =>
            b.and(b("id", "=", input.copy), b("app", "=", input.app), b("name", "=", input.name)),
        }),
      );
      if (row === null) return yield* new ScheduleNotFound();
      return yield* parse(ScheduleSettings, row);
    });
  const finish = (
    run: StoredScheduledRun,
    status: ScheduledRun["status"],
    failure: string | null = null,
    source: CallFailureSource | null = null,
    {
      heldRevisions = run.revision === revisionBeforeToolCall(run.id)
        ? [run.revision, run.id]
        : [run.revision],
      sameOccurrenceDueAgain = false,
      unlessRenewed = false,
    }: {
      readonly heldRevisions?: ReadonlyArray<string>;
      readonly sameOccurrenceDueAgain?: boolean;
      readonly unlessRenewed?: boolean;
    } = {},
  ) =>
    transaction(db, () =>
      Effect.gen(function* () {
        const finishedAt = yield* now;
        yield* query(() =>
          db.updateMany("scheduledRuns", {
            where: (b) =>
              b.and(
                b("id", "=", run.id),
                b("status", "=", run.status),
                b("revision", "in", heldRevisions),
                !unlessRenewed
                  ? true
                  : run.expiresAt === null
                    ? b("expiresAt", "is", null)
                    : b("expiresAt", "=", run.expiresAt),
              ),
            set: {
              status,
              finishedAt,
              failure,
              expiresAt: unlessRenewed ? null : run.expiresAt,
            },
          }),
        );
        if (terminal(status)) {
          const current = yield* readRun(run.id);
          if (!heldRevisions.includes(current.revision) || current.status !== status) return;
          const completed = {
            id: run.id,
            scheduleId: run.scheduleId,
            app: run.app,
            owner: run.owner,
            status,
            startedAt: run.startedAt,
            finishedAt,
          };
          const saved = yield* query(() =>
            db.findFirst("schedules", { where: (b) => b("id", "=", run.scheduleId) }),
          );
          if (saved === null) {
            yield* query(() =>
              db.deleteMany("scheduledRuns", {
                where: (b) => b.and(b("id", "=", run.id), b("revision", "in", heldRevisions)),
              }),
            );
            return completed;
          }
          const settings = yield* parse(ScheduleSettings, saved);
          const nextAt =
            sameOccurrenceDueAgain && settings.enabled && settings.revision === run.id
              ? run.scheduledAt
              : settings.nextAt !== null && settings.nextAt <= finishedAt && settings.enabled
                ? yield* nextOccurrence(settings.timing, finishedAt).pipe(
                    Effect.mapError(() => new StorageError()),
                  )
                : settings.nextAt;
          yield* query(() =>
            db.updateMany("schedules", {
              where: (b) =>
                b.and(
                  b("id", "=", run.scheduleId),
                  b("activeRun", "=", run.id),
                  b("revision", "=", settings.revision),
                ),
              set: { nextAt },
            }),
          );
          yield* query(() =>
            db.updateMany("schedules", {
              where: (b) => b.and(b("id", "=", run.scheduleId), b("activeRun", "=", run.id)),
              set: { activeRun: null },
            }),
          );
          return completed;
        }
      }),
    ).pipe(
      Effect.flatMap((completed) =>
        completed === undefined
          ? Effect.succeed(false)
          : Effect.annotateCurrentSpan({
              "executor.run.id": run.id,
              "executor.schedule.id": run.scheduleId,
              "executor.app.id": run.app,
              "executor.outcome":
                status === "succeeded"
                  ? "completed"
                  : status === "cancelled"
                    ? "cancelled"
                    : "failed",
              ...(failure === null ? {} : { "error.type": failure }),
              ...(source === null ? {} : { "executor.failure.source": source }),
            }).pipe(
              Effect.andThen(
                Effect.flatMap(ScheduleObservation, (observer) => observer.completed(completed)),
              ),
              Effect.as(true),
            ),
      ),
      Effect.catchTag("ScheduleNotFound", () => Effect.succeed(false)),
    );
  const claimToolCall = (run: StoredScheduledRun) =>
    transaction(db, () =>
      Effect.gen(function* () {
        yield* query(() =>
          db.updateMany("scheduledRuns", {
            where: (b) =>
              b.and(
                b("id", "=", run.id),
                b("status", "=", "running"),
                b("revision", "=", revisionBeforeToolCall(run.id)),
              ),
            set: { revision: run.id },
          }),
        );
        const current = yield* readRun(run.id);
        return current.status === "running" && current.revision === run.id;
      }),
    );
  const leaseEnd = (lease: RunLease) =>
    Effect.map(now, (time) => new Date(time.getTime() + lease.milliseconds));
  const beforeLease = <A, E, R>(lease: RunLease | undefined, effect: Effect.Effect<A, E, R>) =>
    lease === undefined
      ? effect
      : effect.pipe(
          Effect.timeoutOrElse({
            duration: lease.milliseconds,
            orElse: () => Effect.fail(new StorageError()),
          }),
        );
  const roomToRun = (runner: string, maxRunning: number) =>
    query(() =>
      db.findMany("scheduledRuns", {
        select: ["id"],
        limit: maxRunning,
        where: (b) => b.and(b("runner", "=", runner), b("status", "=", "running")),
        orderBy: ["expiresAt", "asc"],
      }),
    ).pipe(Effect.map((running) => maxRunning - running.length));
  const holdingLease = <A, E, R>(
    run: StoredScheduledRun,
    lease: RunLease | undefined,
    work: Effect.Effect<A, E, R>,
  ) => {
    if (lease === undefined) return work;
    const renew = Effect.gen(function* () {
      const expiresAt = yield* leaseEnd(lease);
      yield* query(() =>
        db.updateMany("scheduledRuns", {
          where: (b) => b.and(b("id", "=", run.id), b("status", "=", "running")),
          set: { expiresAt },
        }),
      );
    }).pipe(
      Effect.timeout(lease.renewMilliseconds),
      Effect.catch(() => Effect.logWarning("Scheduled run lease not renewed")),
    );
    return Effect.raceFirst(
      work,
      renew.pipe(Effect.delay(lease.renewMilliseconds), Effect.forever),
    );
  };
  const endStoppedRun = (
    run: StoredScheduledRun,
    failure: string,
    { unlessRenewed }: { readonly unlessRenewed: boolean },
  ) =>
    Effect.gen(function* () {
      if (run.revision === revisionBeforeToolCall(run.id)) {
        const alreadyRetried = yield* query(() =>
          db.findFirst("scheduledRuns", {
            select: ["id"],
            where: (b) =>
              b.and(
                b("app", "=", run.app),
                b("startedAt", ">=", run.scheduledAt),
                b("scheduleId", "=", run.scheduleId),
                b("scheduledAt", "=", run.scheduledAt),
                b("failure", "=", stoppedBeforeStart),
              ),
          }),
        );
        const ended = yield* finish(run, "interrupted", stoppedBeforeStart, "runtime", {
          heldRevisions: [run.revision],
          sameOccurrenceDueAgain: alreadyRetried === null,
          unlessRenewed,
        });
        if (ended) return;
      }
      yield* finish(run, "interrupted", failure, "runtime", { unlessRenewed });
    });
  const deleteCopy = (id: ScheduleId) =>
    Effect.gen(function* () {
      const runs = yield* query(() =>
        db.findMany("scheduledRuns", {
          where: (b) => b.and(b("scheduleId", "=", id), b("status", "!=", "running")),
        }),
      ).pipe(Effect.flatMap((rows) => parse(Schema.Array(StoredScheduledRun), rows)));
      for (const run of runs)
        if (run.requestId !== null && !terminal(run.status)) {
          const requestId = run.requestId;
          yield* query(() =>
            db.deleteMany("toolApprovals", {
              where: (b) => b.and(b("id", "=", requestId), b("status", "=", "pending")),
            }),
          );
        }
      yield* query(() =>
        db.deleteMany("scheduledRuns", {
          where: (b) => b.and(b("scheduleId", "=", id), b("status", "!=", "running")),
        }),
      );
      yield* query(() => db.deleteMany("schedules", { where: (b) => b("id", "=", id) }));
    });
  const reconcile = (app: AppId) =>
    Effect.gen(function* () {
      const unlessEvaluated = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.map(Option.some),
          Effect.catch((error) =>
            Schema.is(StorageError)(error) ? Effect.fail(error) : Effect.succeed(Option.none<A>()),
          ),
        );
      const evaluations = new Map<
        string,
        Option.Option<Effect.Success<ReturnType<typeof tools.scheduled>>>
      >();
      const checked = yield* Effect.forEach(yield* savedFor(app), (setting) =>
        Effect.gen(function* () {
          const accounts = yield* unlessEvaluated(accountsFor(setting));
          if (Option.isNone(accounts)) return undefined;
          const key = JSON.stringify([
            setting.actor,
            Object.entries(accounts.value).toSorted(([left], [right]) => left.localeCompare(right)),
          ]);
          const declared =
            evaluations.get(key) ??
            (yield* unlessEvaluated(
              tools
                .scheduled({ app, accounts: accounts.value })
                .pipe(Effect.provideService(CurrentActor, setting.actor ?? undefined)),
            ));
          evaluations.set(key, declared);
          if (Option.isNone(declared)) return undefined;
          const found = declared.value.items.find(
            (schedule) =>
              schedule.name === setting.name &&
              (schedule.scope === "app") === (setting.actor === null),
          );
          if (found !== undefined && sameTiming(found.timing, setting.timing)) return undefined;
          return { setting, version: declared.value.version, timing: found?.timing };
        }),
      );
      const changed = checked.filter((item) => item !== undefined);
      if (changed.length === 0) return;
      yield* transaction(db, () =>
        Effect.gen(function* () {
          const locked = yield* lockApp(db, { app });
          for (const { setting, version, timing } of changed) {
            if (locked.activeVersion !== version) continue;
            const current = yield* query(() =>
              db.findFirst("schedules", {
                where: (b) => b.and(b("id", "=", setting.id), b("revision", "=", setting.revision)),
              }),
            );
            if (current === null) continue;
            if (timing !== undefined) {
              const nextAt = setting.enabled
                ? Option.getOrElse(
                    yield* nextOccurrence(timing, yield* now).pipe(Effect.option),
                    () => setting.nextAt,
                  )
                : setting.nextAt;
              const revision = setting.activeRun === null ? yield* uuid : setting.revision;
              yield* query(() =>
                db.updateMany("schedules", {
                  where: (b) =>
                    b.and(b("id", "=", setting.id), b("revision", "=", setting.revision)),
                  set: { timing, nextAt, revision },
                }),
              );
              continue;
            }
            yield* deleteCopy(setting.id);
          }
        }),
      );
    }).pipe(Effect.withSpan("sdk.schedules.reconcile", { attributes: { "executor.app.id": app } }));
  const getApproval = (input: typeof ScheduleInputs.approval.Type) =>
    Effect.gen(function* () {
      const run = yield* readRun(input.run, input.owner);
      yield* apps.get({ app: run.app, owner: input.owner });
      if (run.status !== "awaiting-approval" || run.requestId === null)
        return yield* new ScheduleNotFound();
      const { invocation, expiresAt } = yield* approvals
        .get(run.requestId, run.owner)
        .pipe(Effect.catchTag("ToolApprovalNotFound", () => new ScheduleNotFound()));
      return { run: publicRun(run), invocation, expiresAt };
    });
  const save = (
    previous: ScheduleSettings,
    next: {
      readonly enabled: boolean;
      readonly approvalMode?: ScheduleSettings["approvalMode"] | undefined;
      readonly timing: ScheduleSettings["timing"];
      readonly nextAt: Date | null;
      readonly revision: string;
    },
  ) =>
    Effect.gen(function* () {
      yield* query(() =>
        db.updateMany("schedules", {
          where: (b) => b.and(b("id", "=", previous.id), b("revision", "=", previous.revision)),
          set: {
            timing: next.timing,
            enabled: next.enabled,
            approvalMode: next.approvalMode ?? previous.approvalMode,
            nextAt:
              next.enabled && previous.enabled && sameTiming(next.timing, previous.timing)
                ? previous.nextAt
                : next.nextAt,
            revision: next.revision,
          },
        }),
      );
      const current = yield* readSettings(previous.id);
      if (current.revision !== next.revision) return yield* new ScheduleConflict();
      return current;
    });
  const operations = {
    definitions,
    list: (input: typeof ScheduleInputs.list.Type) =>
      Effect.gen(function* () {
        yield* apps.get(input);
        const settings = yield* savedFor(input.app);
        return yield* Effect.forEach(
          settings,
          (setting) =>
            setting.enabled
              ? waitingOn(setting).pipe(
                  Effect.map((waiting) =>
                    waiting === undefined ? setting : { ...setting, ...waiting },
                  ),
                )
              : Effect.succeed(setting),
          { concurrency: 4 },
        );
      }),
    configure: (input: typeof ScheduleInputs.configure.Type) =>
      Effect.gen(function* () {
        const parsed = yield* Schema.decodeUnknownEffect(ScheduleInputs.configure)(input).pipe(
          Effect.mapError(() => new RequestInvalid()),
        );
        const app = yield* apps.get(parsed);
        const target = { app: app.id, name: parsed.name, actor: parsed.actor ?? null };
        const saved = yield* findOwn(target);
        const timing =
          !parsed.enabled && saved !== null ? saved.timing : (yield* definition(target)).timing;
        const nextAt = parsed.enabled ? yield* nextOccurrence(timing, yield* now) : null;
        const revision = yield* uuid;
        return yield* transaction(db, () =>
          Effect.gen(function* () {
            yield* lockApp(db, { app: app.id });
            const previous = yield* findOwn(target);
            if (previous === null) {
              const created = ScheduleSettings.make({
                id: ScheduleId.make(`sch_${revision}`),
                app: app.id,
                owner: app.owner,
                name: parsed.name,
                actor: target.actor,
                timing,
                enabled: parsed.enabled,
                approvalMode: parsed.approvalMode ?? "automatic",
                nextAt,
                activeRun: null,
                revision,
              });
              yield* query(() => db.create("schedules", created));
              return created;
            }
            return yield* save(previous, { ...parsed, timing, nextAt, revision });
          }),
        );
      }),
    copy: (input: typeof ScheduleInputs.copy.Type) =>
      Effect.gen(function* () {
        const app = yield* apps.get(input);
        const found = yield* findOwn({
          app: app.id,
          name: input.name,
          actor: input.actor ?? null,
        });
        if (found === null) return yield* new ScheduleNotFound();
        return found;
      }),
    update: (input: typeof ScheduleInputs.update.Type) =>
      Effect.gen(function* () {
        const parsed = yield* Schema.decodeUnknownEffect(ScheduleInputs.update)(input).pipe(
          Effect.mapError(() => new RequestInvalid()),
        );
        yield* apps.get(parsed);
        const saved = yield* readCopy(parsed);
        const timing = parsed.enabled ? (yield* definition(saved)).timing : saved.timing;
        const nextAt = parsed.enabled ? yield* nextOccurrence(timing, yield* now) : null;
        const revision = yield* uuid;
        return yield* transaction(db, () =>
          Effect.gen(function* () {
            yield* lockApp(db, { app: saved.app });
            return yield* save(yield* readCopy(parsed), { ...parsed, timing, nextAt, revision });
          }),
        );
      }),
    runNow: (input: typeof ScheduleInputs.runNow.Type) =>
      Effect.gen(function* () {
        yield* apps.get(input);
        const settings = yield* readCopy(input);
        yield* definition(settings);
        if (!settings.enabled || settings.activeRun !== null) return yield* new ScheduleConflict();
        const { id, revision: expectedRevision } = settings;
        const nextAt = yield* now;
        const revision = yield* uuid;
        return yield* transaction(db, () =>
          Effect.gen(function* () {
            yield* query(() =>
              db.updateMany("schedules", {
                where: (b) =>
                  b.and(
                    b("id", "=", id),
                    b("activeRun", "is", null),
                    b("enabled", "=", true),
                    b("revision", "=", expectedRevision),
                  ),
                set: { nextAt, revision },
              }),
            );
            const current = yield* readSettings(id, input.owner);
            if (current.revision !== revision) return yield* new ScheduleConflict();
            return current;
          }),
        );
      }),
    remove: (input: typeof ScheduleInputs.remove.Type) =>
      Effect.gen(function* () {
        yield* apps.get(input);
        return yield* transaction(db, () =>
          Effect.gen(function* () {
            yield* lockApp(db, { app: input.app });
            const saved = yield* readCopy(input);
            yield* deleteCopy(saved.id);
            return saved;
          }),
        );
      }),
    runs: (input: typeof ScheduleInputs.runs.Type = {}) =>
      Effect.gen(function* () {
        const { owner, app, apps, cursor } = input;
        const pending = input.pending === true;
        if (pending && (input.limit !== undefined || cursor !== undefined))
          return yield* new RequestInvalid({ part: "query" });
        const after = cursor === undefined ? undefined : yield* runPosition(cursor);
        if (apps?.length === 0) return [];
        const limit = input.limit ?? scheduledRunPageDefault;
        const rows = yield* query(() =>
          db.findMany("scheduledRuns", {
            where: (b) =>
              b.and(
                owner === undefined ? true : b("owner", "=", owner),
                app === undefined ? true : b("app", "=", app),
                apps === undefined ? true : b("app", "in", [...apps]),
                pending ? b("status", "=", "awaiting-approval") : true,
                after === undefined
                  ? true
                  : b.and(
                      b("startedAt", "<=", after.startedAt),
                      b.or(b("startedAt", "<", after.startedAt), b("id", "<", after.id)),
                    ),
              ),
            orderBy: [
              ["startedAt", "desc"],
              ["id", "desc"],
            ],
            ...(pending ? {} : { limit: limit + 1 }),
          }),
        );
        const runs = (yield* parse(Schema.Array(ScheduledRun), rows)).map((run) =>
          run.status === "running" || run.requestId === null ? { ...run, expiresAt: null } : run,
        );
        if (pending || runs.length <= limit) return runs;
        return runs
          .slice(0, limit)
          .map((run, index): ListedScheduledRun =>
            index === limit - 1 ? { ...run, older: cursorAt(run) } : run,
          );
      }),
    approval: getApproval,
    answer: (input: typeof ScheduleInputs.answer.Type) =>
      Effect.gen(function* () {
        const pending = yield* getApproval(input);
        yield* query(() =>
          db.updateMany("scheduledRuns", {
            where: (b) => b.and(b("id", "=", input.run), b("status", "=", "awaiting-approval")),
            set: { status: "ready", answer: input.action },
          }),
        );
        const current = yield* readRun(pending.run.id, input.owner);
        if (current.status !== "ready" || current.answer !== input.action)
          return yield* new ScheduleConflict();
        return publicRun(current);
      }),
  };
  const complete = (
    run: StoredScheduledRun,
    result: Awaited<Effect.Success<ReturnType<typeof tools.resume>>>,
    source: (error: unknown) => CallFailureSource,
  ) => {
    switch (result.status) {
      case "completed":
        return result.toolError === true
          ? finish(run, "failed", "McpToolError", "upstream")
          : finish(run, "succeeded");
      case "denied":
        return finish(run, "denied", null, "approval");
      case "cancelled":
        return finish(run, "cancelled");
      case "already-consumed":
        return finish(run, "interrupted", "AlreadyConsumed", "approval");
      case "failed":
        return result.reason === "execution-failed"
          ? finish(run, "failed", diagnostic(result.error), source(result.error))
          : result.reason === "expired"
            ? finish(run, "expired", result.reason, "approval")
            : finish(run, "failed", result.reason, "other");
    }
  };
  const retireMissingTarget = (setting: ScheduleSettings) =>
    query(() =>
      db.updateMany("schedules", {
        where: (b) =>
          b.and(
            b("id", "=", setting.id),
            b("revision", "=", setting.revision),
            b("activeRun", "is", null),
          ),
        set: { enabled: false, nextAt: null },
      }),
    ).pipe(Effect.as(null));
  const resumeRun = (
    { runner, authorize, lease, suspended = () => Effect.succeed(false) }: ScheduledRunOptions,
    pending: StoredScheduledRun,
    time: Date,
  ) =>
    Effect.gen(function* () {
      if (pending.expiresAt !== null && pending.expiresAt <= time) {
        yield* finish(pending, "expired", "ApprovalExpired", "approval");
        return;
      }
      if (pending.requestId === null || pending.answer === null) return;
      const requestId = pending.requestId;
      const answer = pending.answer;
      const revision = yield* uuid;
      const leased = lease === undefined ? {} : { expiresAt: yield* leaseEnd(lease) };
      const claim = yield* transaction(db, () =>
        Effect.gen(function* () {
          if (yield* suspended(pending.owner)) return "suspended" as const;
          yield* query(() =>
            db.updateMany("scheduledRuns", {
              where: (b) => b.and(b("id", "=", pending.id), b("status", "=", "ready")),
              set: { status: "running", runner, revision, ...leased },
            }),
          );
          const current = yield* readRun(pending.id);
          return current.status === "running" && current.revision === revision
            ? { ...current, expiresAt: pending.expiresAt }
            : null;
        }),
      );
      if (claim === "suspended") {
        yield* finish(pending, "cancelled", "OwnerSuspended", "approval");
        return;
      }
      if (claim === null) return;
      const sources = observedSources();
      const work = Effect.gen(function* () {
        const settings = yield* readSettings(claim.scheduleId);
        yield* authorize({ ...settings, phase: "resume" });
        const response = yield* tools
          .resume({
            requestId,
            owner: pending.owner,
            response: { action: answer },
          })
          .pipe(Effect.provideService(CurrentActor, settings.actor ?? undefined));
        yield* complete(claim, response, sources.source);
      }).pipe(
        Effect.withErrorReporting,
        Effect.catch((error) => finish(claim, "failed", diagnostic(error), sources.source(error))),
        Effect.onInterrupt(() => finish(claim, "interrupted", "Interrupted", "runtime")),
        Effect.provideService(CallFailureSources, sources.observe),
        Effect.provideService(InvocationRun, claim.id),
        Effect.withSpan("schedule.run", {
          attributes: {
            "executor.run.id": claim.id,
            "executor.schedule.id": claim.scheduleId,
            "executor.app.id": claim.app,
            "executor.attempt.id": globalThis.crypto.randomUUID(),
            "executor.schedule.lateness_ms": Math.max(
              0,
              time.getTime() - claim.scheduledAt.getTime(),
            ),
          },
        }),
      );
      yield* holdingLease(claim, lease, work);
    }).pipe(Effect.catchTag("ScheduleNotFound", () => Effect.void));
  const skipOccurrence = (
    setting: ScheduleSettings,
    time: Date,
    attributes: Readonly<Record<string, string>>,
  ) =>
    Effect.gen(function* () {
      const following = yield* nextOccurrence(setting.timing, time).pipe(Effect.option);
      if (Option.isNone(following)) return false;
      const revision = yield* uuid;
      yield* query(() =>
        db.updateMany("schedules", {
          where: (b) =>
            b.and(
              b("id", "=", setting.id),
              b("revision", "=", setting.revision),
              b("activeRun", "is", null),
              b("enabled", "=", true),
            ),
          set: { nextAt: following.value, revision },
        }),
      ).pipe(
        Effect.withSpan("schedule.skip", {
          attributes: {
            "executor.schedule.id": setting.id,
            "executor.app.id": setting.app,
            ...attributes,
          },
        }),
      );
      return true;
    });
  const startRun = (
    { runner, authorize, lease, suspended = () => Effect.succeed(false) }: ScheduledRunOptions,
    setting: ScheduleSettings,
    time: Date,
  ) =>
    Effect.gen(function* () {
      if (setting.nextAt === null) return yield* new StorageError();
      const scheduledAt = setting.nextAt;
      const whileSuspended = skipOccurrence(setting, time, {
        "executor.outcome": "owner_suspended",
      }).pipe(Effect.asVoid);
      if (yield* beforeLease(lease, suspended(setting.owner))) return yield* whileSuspended;
      const waiting = yield* beforeLease(lease, waitingOn(setting));
      if (
        waiting !== undefined &&
        (yield* skipOccurrence(
          setting,
          time,
          "reconnectAccount" in waiting
            ? {
                "executor.account.id": waiting.reconnectAccount,
                "executor.outcome": "waiting_for_reconnect",
              }
            : {
                "executor.account.requirement": waiting.accountRequired,
                "executor.outcome": "waiting_for_account",
              },
        ))
      )
        return;
      const id = ScheduledRunId.make(`run_${yield* uuid}`);
      const claim = yield* transaction(db, () =>
        Effect.gen(function* () {
          yield* lockApp(db, { app: setting.app });
          if (yield* suspended(setting.owner)) return "suspended" as const;
          yield* query(() =>
            db.updateMany("schedules", {
              where: (b) =>
                b.and(
                  b("id", "=", setting.id),
                  b("revision", "=", setting.revision),
                  b("activeRun", "is", null),
                  b("enabled", "=", true),
                ),
              set: { activeRun: id, revision: id },
            }),
          );
          const current = yield* readSettings(setting.id);
          if (current.activeRun !== id) return null;
          const run = StoredScheduledRun.make({
            id,
            scheduleId: setting.id,
            app: setting.app,
            owner: setting.owner,
            name: setting.name,
            status: "running",
            scheduledAt,
            startedAt: time,
            finishedAt: null,
            requestId: null,
            expiresAt: lease === undefined ? null : yield* leaseEnd(lease),
            failure: null,
            runner,
            revision: revisionBeforeToolCall(id),
            answer: null,
          });
          yield* query(() => db.create("scheduledRuns", run));
          return { ...run, expiresAt: null };
        }),
      ).pipe(Effect.catchTags({ AppNotFound: () => retireMissingTarget(setting) }));
      if (claim === "suspended") return yield* whileSuspended;
      if (claim === null) return;
      const sources = observedSources();
      const work = Effect.gen(function* () {
        const nextKnownAt = yield* nextOccurrence(setting.timing, yield* now);
        yield* query(() =>
          db.updateMany("schedules", {
            where: (b) =>
              b.and(
                b("id", "=", setting.id),
                b("activeRun", "=", claim.id),
                b("revision", "=", claim.id),
              ),
            set: { nextAt: nextKnownAt },
          }),
        );
        yield* authorize({ ...setting, phase: "start" });
        const accounts = yield* accountsFor(setting);
        const declared = yield* definition(setting, accounts);
        const nextAt = yield* nextOccurrence(declared.timing, yield* now);
        yield* query(() =>
          db.updateMany("schedules", {
            where: (b) =>
              b.and(
                b("id", "=", setting.id),
                b("activeRun", "=", claim.id),
                b("revision", "=", claim.id),
              ),
            set: { nextAt, timing: declared.timing },
          }),
        );
        if (!(yield* claimToolCall(claim))) return;
        const response = yield* tools.call({
          app: setting.app,
          accounts,
          tool: declared.tool,
          kind: "mutation",
          input: declared.input,
        });
        if (response.status === "completed") {
          yield* response.toolError === true
            ? finish(claim, "failed", "McpToolError", "upstream")
            : finish(claim, "succeeded");
          return;
        }
        if (setting.approvalMode === "automatic") {
          yield* authorize({ ...setting, phase: "resume" });
          yield* complete(
            claim,
            yield* tools.resume({
              requestId: response.requestId,
              owner: setting.owner,
              response: { action: "accept" },
            }),
            sources.source,
          );
        } else {
          const waiting = yield* transaction(db, () =>
            Effect.gen(function* () {
              yield* lockApp(db, { app: setting.app });
              const saved = yield* query(() =>
                db.findFirst("schedules", {
                  select: ["id"],
                  where: (b) => b.and(b("id", "=", setting.id), b("activeRun", "=", claim.id)),
                }),
              );
              if (saved === null) return false;
              yield* query(() =>
                db.updateMany("scheduledRuns", {
                  where: (b) => b.and(b("id", "=", claim.id), b("status", "=", "running")),
                  set: {
                    status: "awaiting-approval",
                    requestId: response.requestId,
                    expiresAt: new Date(response.expiresAt),
                  },
                }),
              );
              return true;
            }),
          );
          if (!waiting)
            yield* complete(
              claim,
              yield* tools.resume({
                requestId: response.requestId,
                owner: setting.owner,
                response: { action: "decline" },
              }),
              sources.source,
            );
        }
      }).pipe(
        Effect.catchIf(Schema.is(OAuthReconnectRequired), () =>
          Effect.annotateCurrentSpan("executor.schedule.skip_reason", "account_reconnect").pipe(
            Effect.andThen(finish(claim, "failed", "OAuthReconnectRequired", "other")),
          ),
        ),
        Effect.withErrorReporting,
        Effect.catch((error) =>
          Effect.gen(function* () {
            yield* query(() =>
              db.updateMany("schedules", {
                where: (b) =>
                  b.and(
                    b("id", "=", setting.id),
                    b("activeRun", "=", claim.id),
                    b("revision", "=", claim.id),
                    Schema.is(ScheduleNotFound)(error) || Schema.is(ScheduleInvalid)(error)
                      ? true
                      : b("nextAt", "<=", time),
                  ),
                set: { enabled: false, nextAt: null },
              }),
            );
            yield* finish(claim, "failed", diagnostic(error), sources.source(error));
          }),
        ),
        Effect.onInterrupt(() => endStoppedRun(claim, "Interrupted", { unlessRenewed: false })),
        Effect.provideService(CurrentActor, setting.actor ?? undefined),
        Effect.provideService(CallFailureSources, sources.observe),
        Effect.provideService(InvocationRun, claim.id),
        Effect.withSpan("schedule.run", {
          attributes: {
            "executor.run.id": claim.id,
            "executor.schedule.id": claim.scheduleId,
            "executor.app.id": claim.app,
            "executor.attempt.id": globalThis.crypto.randomUUID(),
            "executor.schedule.lateness_ms": Math.max(
              0,
              time.getTime() - claim.scheduledAt.getTime(),
            ),
          },
        }),
      );
      yield* holdingLease(claim, lease, work);
    }).pipe(Effect.catchTag("ScheduleNotFound", () => Effect.void));
  const endAbandoned = (runs: ReadonlyArray<StoredScheduledRun>) =>
    Effect.forEach(
      runs,
      (run) =>
        endStoppedRun(run, "RunnerStopped", { unlessRenewed: true }).pipe(
          Effect.catch(() =>
            Effect.logError("Stopped scheduled run was not ended").pipe(
              Effect.annotateLogs("executor.run.id", run.id),
            ),
          ),
        ),
      { discard: true },
    );
  const dispatcher: ScheduleDispatcher = {
    recover: (runner, lease) =>
      Effect.gen(function* () {
        const time = yield* now;
        const rows = yield* query(() =>
          db.findMany("scheduledRuns", {
            where: (b) =>
              b.and(
                b("runner", "=", runner),
                b("status", "=", "running"),
                lease === undefined
                  ? true
                  : b.or(
                      b("expiresAt", "is", null),
                      b("expiresAt", "<=", time),
                      b("expiresAt", ">", new Date(time.getTime() + 2 * lease.milliseconds)),
                    ),
              ),
          }),
        );
        const runs = yield* parse(Schema.Array(StoredScheduledRun), rows);
        yield* lease === undefined
          ? Effect.forEach(
              runs,
              (run) => endStoppedRun(run, "RunnerStopped", { unlessRenewed: false }),
              { discard: true },
            )
          : endAbandoned(runs);
      }),
    endExpired: (runner) =>
      Effect.gen(function* () {
        const time = yield* now;
        const rows = yield* query(() =>
          db.findMany("scheduledRuns", {
            where: (b) =>
              b.and(
                b("runner", "=", runner),
                b("status", "=", "running"),
                b("expiresAt", "<=", time),
              ),
          }),
        );
        const runs = yield* parse(Schema.Array(StoredScheduledRun), rows);
        yield* endAbandoned(runs);
      }),
    nextWake: Effect.gen(function* () {
      const settings = yield* query(() =>
        db.findFirst("schedules", {
          where: (b) =>
            b.and(b("enabled", "=", true), b("activeRun", "is", null), b("nextAt", "is not", null)),
          orderBy: ["nextAt", "asc"],
        }),
      );
      const pending = yield* query(() =>
        db.findFirst("scheduledRuns", {
          where: (b) => b("status", "=", "awaiting-approval"),
          orderBy: ["expiresAt", "asc"],
        }),
      );
      // external: unordered, a plan Postgres reuses guesses a quarter of all runs match and scans them all.
      const ready = yield* query(() =>
        db.findFirst("scheduledRuns", {
          where: (b) => b("status", "=", "ready"),
          orderBy: ["expiresAt", "asc"],
        }),
      );
      if (ready !== null) return yield* now;
      const leased = yield* query(() =>
        db.findFirst("scheduledRuns", {
          where: (b) => b.and(b("status", "=", "running"), b("expiresAt", "is not", null)),
          orderBy: ["expiresAt", "asc"],
        }),
      );
      const dates = [settings?.nextAt, pending?.expiresAt, leased?.expiresAt].filter(
        (date): date is Date => date instanceof Date,
      );
      return dates.length === 0 ? null : new Date(Math.min(...dates.map((date) => date.getTime())));
    }),
    run: ({ work, maxRunning, ...options }) =>
      Effect.gen(function* () {
        const time = yield* now;
        const full =
          maxRunning !== undefined && (yield* roomToRun(options.runner, maxRunning)) <= 0;
        if ("run" in work) {
          const row = yield* query(() =>
            db.findFirst("scheduledRuns", {
              where: (b) =>
                b.and(
                  b("id", "=", work.run),
                  b.or(
                    b("status", "=", "ready"),
                    b.and(b("status", "=", "awaiting-approval"), b("expiresAt", "<=", time)),
                  ),
                ),
            }),
          );
          if (row === null || (full && row.status === "ready")) return;
          yield* resumeRun(options, yield* parse(StoredScheduledRun, row), time);
          return;
        }
        if (full) return;
        const row = yield* query(() =>
          db.findFirst("schedules", {
            where: (b) =>
              b.and(
                b("id", "=", work.schedule),
                b("enabled", "=", true),
                b("activeRun", "is", null),
                b("nextAt", "<=", time),
              ),
          }),
        );
        if (row !== null) yield* startRun(options, yield* parse(ScheduleSettings, row), time);
      }),
    tick: ({ execute, maxCandidates, maxRunning, ...options }) =>
      Effect.gen(function* () {
        const time = yield* now;
        const waiting = yield* query(() =>
          db.findMany("scheduledRuns", {
            limit: maxCandidates,
            orderBy: ["startedAt", "asc"],
            where: (b) =>
              b.or(
                b("status", "=", "ready"),
                b.and(b("status", "=", "awaiting-approval"), b("expiresAt", "<=", time)),
              ),
          }),
        ).pipe(Effect.flatMap((rows) => parse(Schema.Array(StoredScheduledRun), rows)));
        const room =
          maxRunning === undefined
            ? maxCandidates
            : Math.min(maxCandidates, yield* roomToRun(options.runner, maxRunning));
        const expired = waiting.filter((run) => run.status !== "ready");
        const ready = waiting.filter((run) => run.status === "ready");
        const resumable = maxRunning === undefined ? [] : ready.slice(0, room);
        yield* Effect.forEach(
          maxRunning === undefined ? waiting : [...expired, ...resumable],
          (pending) => execute(resumeRun(options, pending, time), { run: pending.id }),
          { concurrency: "unbounded" },
        );
        if (room <= resumable.length) return;
        const due = yield* query(() =>
          db.findMany("schedules", {
            limit: room - resumable.length,
            where: (b) =>
              b.and(b("enabled", "=", true), b("activeRun", "is", null), b("nextAt", "<=", time)),
            orderBy: ["nextAt", "asc"],
          }),
        ).pipe(Effect.flatMap((rows) => parse(Schema.Array(ScheduleSettings), rows)));
        const oldest = due.at(0)?.nextAt;
        yield* Effect.annotateCurrentSpan({
          "executor.schedule.due": due.length,
          ...(oldest instanceof Date
            ? { "executor.schedule.oldest_due_ms": Math.max(0, time.getTime() - oldest.getTime()) }
            : {}),
        });
        yield* Effect.forEach(
          due,
          (setting) => execute(startRun(options, setting, time), { schedule: setting.id }),
          { concurrency: "unbounded" },
        );
      }),
  };
  return { operations, dispatcher, activated: reconcile };
};
