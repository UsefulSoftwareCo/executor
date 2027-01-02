import { cloudArtifactsTokensLive } from "./artifacts-tokens.ts";
import { dispatchBackground } from "../implementation/background-dispatch.ts";
import { makeScheduleAlarm } from "../implementation/schedule-alarm.ts";
import { makeScheduleDispatch } from "../implementation/schedule-dispatch.ts";
import { cloudSentry } from "../implementation/error-reporting.ts";
import { cloudAnalytics, recordBackgroundUsage } from "../implementation/product-analytics.ts";
import { ScheduleObservation, type ScheduledWork } from "@executor-js/sdk/scheduling";
import { previewActivity } from "./preview-activity.ts";
import { previewLifetime } from "./test-stage-expiry.ts";
import { EventCleanup } from "./event-cleanup.ts";
import { WebhookSourceHost } from "@executor-js/sdk/core";
import {
  cloudRunLease,
  coordinatorCallMilliseconds,
  cloudScheduleConcurrency,
  repeatedHandOffMilliseconds,
  replacedWithinMilliseconds,
  runHolderAwakeMilliseconds,
} from "../contracts/schedules.ts";
import * as Cloudflare from "alchemy/Cloudflare";
import { RuntimeContext } from "alchemy";
import { makeExecutionMemo } from "alchemy/Runtime/ExecutionMemo";
import { Clock, Duration, Effect, Exit, Layer, Semaphore } from "effect";
import {
  HostedExecutor,
  OrganizationTombstones,
  ScheduledAuthority,
  ScheduleWakeup,
  suspendedOwners,
} from "@executor-js/hosted-server";
import { defaultScheduleWorkerOptions } from "@executor-js/sdk/scheduling";
import { cloudProduct } from "./product.ts";
import { lookupColo } from "./colo.ts";
import { appDataSupervisors } from "./app-data.ts";
import { cloudAuthDatabase } from "./auth-database.ts";
import { cloudBackgroundJobs } from "./background-jobs.ts";
import { cloudDirectDatabaseConnection } from "./database.ts";
import { cloudObjectDatabase, ObjectDatabase } from "./object-database.ts";

const coordinatorName = "coordinator";

const cloudRunner = "cloud";

const runHolderName = (work: ScheduledWork) => `run:${"run" in work ? work.run : work.schedule}`;

type WakeSource = "change" | "job";

const observeRuns = Effect.provideService(ScheduleObservation, {
  completed: (run) =>
    recordBackgroundUsage("schedule_run_completed", run.owner, {
      run_id: run.id,
      schedule_id: run.scheduleId,
      app_id: run.app,
      status: run.status,
      outcome:
        run.status === "succeeded"
          ? "success"
          : run.status === "cancelled"
            ? "cancelled"
            : "failure",
      ok: run.status === "succeeded",
      duration_ms:
        run.finishedAt === null
          ? 0
          : Math.max(0, run.finishedAt.getTime() - run.startedAt.getTime()),
    }),
});

const makePlacedScheduleCoordinator = Effect.gen(function* () {
  const analytics = yield* cloudAnalytics;
  const report = yield* cloudSentry;
  const resources = yield* cloudProduct(yield* appDataSupervisors, yield* cloudArtifactsTokensLive);
  const objectDatabase = yield* cloudObjectDatabase(
    cloudDirectDatabaseConnection,
    "executor schedules",
  );
  const holders = yield* ScheduleCoordinator;
  const activity = yield* previewActivity;
  const environment = yield* Cloudflare.WorkerEnvironment;
  return Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;
    const lifetime = yield* previewLifetime;
    const database = yield* objectDatabase(() => 0, Duration.zero);
    const lifecycle = yield* Semaphore.make(1);
    const dispatch = yield* makeScheduleDispatch;
    const alarm = yield* makeScheduleAlarm(state.storage, dispatch);
    const colo =
      environment.COLO_LOOKUP === false
        ? Effect.succeed("development")
        : yield* Effect.cached(lookupColo);
    const handOff = (work: ScheduledWork) =>
      Effect.suspend(() => holders.getByName(runHolderName(work)).hold(work)).pipe(
        Effect.timeout(coordinatorCallMilliseconds),
        Effect.catch(() => Effect.logError("Scheduled run was not handed off")),
        Effect.provide(RuntimeContext.phantom),
      );
    let initialized = false;
    let recoverAgainAt: number | undefined;
    const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(Effect.provide(resources), Effect.provideService(ObjectDatabase, database));
    const next = Effect.gen(function* () {
      const executor = yield* Effect.flatten(HostedExecutor);
      const [schedule, delivery] = yield* Effect.all(
        [executor.scheduler.nextWake, executor.events.nextWake],
        { concurrency: "unbounded" },
      );
      if (schedule === null || delivery === null) return schedule ?? delivery;
      return schedule < delivery ? schedule : delivery;
    });
    const overdue = Effect.gen(function* () {
      const executor = yield* Effect.flatten(HostedExecutor);
      const suspended = suspendedOwners(yield* OrganizationTombstones);
      const waits = yield* Effect.all(
        [executor[WebhookSourceHost].due(suspended), executor.events.lapsed],
        { concurrency: "unbounded" },
      );
      return waits.some(Boolean);
    });
    const run = Effect.scoped(
      analytics.wrap(
        provide(
          Effect.gen(function* () {
            const executor = yield* Effect.flatten(HostedExecutor);
            const authorize = yield* ScheduledAuthority;
            yield* Effect.annotateCurrentSpan("executor.schedule.runner", cloudRunner);
            yield* Effect.all(
              [
                colo.pipe(
                  Effect.flatMap((code) => Effect.annotateCurrentSpan("cloudflare.colo", code)),
                ),
                lifecycle.withPermits(1)(
                  Effect.gen(function* () {
                    const now = yield* Clock.currentTimeMillis;
                    if (!initialized) {
                      yield* executor.scheduler.recover(cloudRunner, cloudRunLease);
                      initialized = true;
                      recoverAgainAt = now + replacedWithinMilliseconds;
                      return;
                    }
                    const again = recoverAgainAt !== undefined && now >= recoverAgainAt;
                    const ended = yield* (
                      again
                        ? executor.scheduler.recover(cloudRunner, cloudRunLease)
                        : executor.scheduler.endExpired(cloudRunner)
                    ).pipe(Effect.timeout(coordinatorCallMilliseconds), Effect.exit);
                    if (Exit.isFailure(ended))
                      return yield* Effect.logError("Stopped scheduled runs were not checked");
                    if (again) recoverAgainAt = now + replacedWithinMilliseconds;
                  }),
                ),
              ],
              { concurrency: "unbounded", discard: true },
            );
            yield* dispatch.run(
              executor[WebhookSourceHost].tick(
                defaultScheduleWorkerOptions.concurrency,
                suspendedOwners(yield* OrganizationTombstones),
              ),
              executor.scheduler.tick({
                runner: cloudRunner,
                maxCandidates: cloudScheduleConcurrency,
                maxRunning: cloudScheduleConcurrency,
                authorize,
                execute: (_operation, work) => handOff(work),
              }),
            );
            yield* executor.events.deliver({ maxDeliveries: 64 }).pipe(
              Effect.withSpan("events.dispatch"),
              Effect.catch(() => Effect.logError("Cloud event delivery failed")),
            );
            yield* alarm.plan(next);
          }),
        ).pipe(observeRuns),
      ),
    ).pipe(
      lifetime.background,
      report,
      Effect.scoped,
      Effect.withSpan("schedule.dispatch"),
      Effect.catch(() => Effect.logError("Cloud scheduled dispatch failed")),
    );
    return {
      wake: (source: WakeSource = "change") =>
        Effect.gen(function* () {
          if (yield* lifetime.isBackgroundStopped) return yield* alarm.stop;
          return yield* source === "job"
            ? Effect.scoped(provide(alarm.look(next, overdue)))
            : alarm.change;
        }),
      alarm: () =>
        Effect.gen(function* () {
          if (yield* lifetime.isBackgroundStopped) return yield* alarm.stop;
          if (yield* activity.isIdle) return yield* alarm.stop;
          yield* alarm.begin;
          yield* dispatchBackground(run, state.waitUntil);
          yield* Effect.scoped(provide(alarm.plan(next))).pipe(
            lifetime.background,
            report,
            Effect.scoped,
            Effect.withSpan("schedule.plan"),
            Effect.catch(() => Effect.logError("Schedule alarm planning failed")),
          );
        }),
    };
  });
}).pipe(Effect.provide(cloudAuthDatabase), Effect.orDie);

// external: Each scheduled run has an object of this class, and its class name can't change. Until
// October 2026 one of them was the coordinator. It may still have an alarm, and during a deploy the
// version before still calls `retire`.
const makeScheduledRunHolder = Effect.gen(function* () {
  const jobs = yield* cloudBackgroundJobs;
  return Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;
    let heldSince: number | undefined;
    return {
      hold: (work: ScheduledWork) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          if (heldSince !== undefined && now - heldSince < repeatedHandOffMilliseconds) return;
          heldSince = now;
          yield* state.waitUntil(
            jobs.requestScheduledRun(work).pipe(
              Effect.catch((error) =>
                Effect.logError("Scheduled run request failed", { status: error.status }),
              ),
              Effect.ensuring(
                Effect.sync(() => {
                  if (heldSince === now) heldSince = undefined;
                }),
              ),
            ),
          );
        }),
      stayAwake: () => Effect.void,
      retire: () => Effect.void,
      alarm: () => Effect.void,
    };
  });
});

export class ScheduleCoordinator extends Cloudflare.DurableObject<
  ScheduleCoordinator,
  Effect.Success<Effect.Success<typeof makeScheduledRunHolder>>
>()("ScheduleCoordinator") {}

export const ScheduleCoordinatorLive = ScheduleCoordinator.make(makeScheduledRunHolder);

class PlacedScheduleCoordinator extends Cloudflare.DurableObject<
  PlacedScheduleCoordinator,
  Effect.Success<Effect.Success<typeof makePlacedScheduleCoordinator>>
>()("PlacedScheduleCoordinator") {}

export const PlacedScheduleCoordinatorLive = PlacedScheduleCoordinator.make(
  makePlacedScheduleCoordinator,
);

export const cloudSchedules = Effect.gen(function* () {
  const coordinator = yield* PlacedScheduleCoordinator;
  const holders = yield* ScheduleCoordinator;
  const report = yield* cloudSentry;
  const lifetime = yield* previewLifetime;
  const cleanup = yield* EventCleanup;
  const wake = (source: WakeSource) =>
    Effect.scoped(
      report(Effect.suspend(() => coordinator.getByName(coordinatorName).wake(source))),
    ).pipe(
      Effect.flatMap((alarm) =>
        alarm === undefined
          ? Effect.void
          : Effect.annotateCurrentSpan({
              "executor.schedule.wake.at": alarm.at,
              "executor.schedule.wake.armed": alarm.armed,
              ...(alarm.pending === null
                ? {}
                : { "executor.schedule.wake.pending": alarm.pending }),
            }),
      ),
      Effect.withSpan("schedule.wake", { attributes: { "executor.schedule.wake": source } }),
      Effect.provide(RuntimeContext.phantom),
    );
  const keepHolderAwake = (work: ScheduledWork) =>
    Effect.suspend(() => holders.getByName(runHolderName(work)).stayAwake()).pipe(
      Effect.timeout(coordinatorCallMilliseconds),
      Effect.catch(() => Effect.logWarning("Scheduled run holder was not reached")),
      Effect.provide(RuntimeContext.phantom),
      Effect.delay(runHolderAwakeMilliseconds),
      Effect.forever,
    );
  const change = wake("change").pipe(
    Effect.catch(() => Effect.logError("Schedule coordinator wake failed")),
  );
  const afterResponse = yield* makeExecutionMemo(
    Effect.gen(function* () {
      const deadline = yield* cleanup.deadline;
      yield* Effect.addFinalizer(() =>
        deadline.within(change, { max: "5 seconds" }).pipe(Effect.asVoid),
      );
    }),
  );
  return {
    layer: Layer.succeed(ScheduleWakeup, afterResponse),
    immediateLayer: Layer.succeed(ScheduleWakeup, change),
    run: (work: ScheduledWork) =>
      Effect.gen(function* () {
        const executor = yield* Effect.flatten(HostedExecutor);
        const authorize = yield* ScheduledAuthority;
        yield* Effect.raceFirst(
          executor.scheduler.run({
            runner: cloudRunner,
            authorize,
            suspended: suspendedOwners(yield* OrganizationTombstones),
            lease: cloudRunLease,
            maxRunning: cloudScheduleConcurrency,
            work,
          }),
          keepHolderAwake(work),
        ).pipe(Effect.ensuring(change));
      }).pipe(observeRuns, report, Effect.scoped, lifetime.background),
    wake: wake("job").pipe(lifetime.background),
  };
});
