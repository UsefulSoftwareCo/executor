import * as Cloudflare from "alchemy/Cloudflare";
import { Cause, Context, Effect, Option, Schema } from "effect";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import {
  SessionAuthentication,
  HostedExecutor,
  OrganizationAppData,
  OrganizationBilling,
  OrganizationEmails,
  OrganizationIcons,
  OrganizationPackages,
  OrganizationId,
  OrganizationRemovalFailed,
  OrganizationRemovals,
  OrganizationRemovalUnavailable,
  decodeOrganizationRemovalInput,
  cancelBillingAgain,
  eraseDueHolds,
  eraseHoldsWithoutOwner,
  holdOrganizationDurably,
  removeOrganizationDurably,
  restartableRemoval,
  type OrganizationRemovalRecord,
  type OrganizationRemovalStepRunner,
} from "@executor-js/hosted-server";
import { PackageRegistryHost } from "@executor-js/app-atproto";
import { OwnerServices } from "@executor-js/sdk/core";
import { Billing } from "../contracts/billing.ts";
import { cloudSentry } from "../implementation/error-reporting.ts";
import { reportCancelledAgain } from "../implementation/billing-cancelled-again.ts";
import { reportLateErases, reportMissingOwners } from "../implementation/organization-reports.ts";
import { OrganizationEraseMode } from "../contracts/organization-erase.ts";
import { type EraseBrake, usualErasesPerHour } from "../implementation/erase-brake.ts";
import { organizationAppData } from "../implementation/organization-app-data.ts";
import { erasureStores } from "./app-erasure-workflow.ts";
import { createOnce } from "./create-once.ts";
import { EventCleanup, sqlCancellation } from "./event-cleanup.ts";
import {
  organizationNames,
  OrganizationEmailsWorkflow,
  startOrganizationEmails,
} from "./organization-emails-workflow.ts";
import type { OrganizationRemovalRecovery } from "./organization-removal-recovery.ts";

class RemovalAttemptFailed extends Schema.TaggedError<RemovalAttemptFailed>()(
  "RemovalAttemptFailed",
  {},
) {}

const runner =
  (
    organization: OrganizationId,
    held: string | undefined,
  ): OrganizationRemovalStepRunner<Cloudflare.Workflows.WorkflowStep> =>
  <A>(
    name: Parameters<OrganizationRemovalStepRunner>[0],
    retries: Parameters<OrganizationRemovalStepRunner>[1],
    work: Effect.Effect<A, unknown>,
  ) =>
    Cloudflare.Workflows.task(
      name,
      work.pipe(
        Effect.withSpan("organization.removal.step", {
          attributes: {
            "executor.organization.id": organization,
            "executor.removal.step": name,
            ...(held === undefined ? {} : { "executor.removal.held": held }),
          },
        }),
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : Effect.logError("Organization removal step failed", cause).pipe(
                Effect.andThen(Effect.fail(new RemovalAttemptFailed())),
              ),
        ),
      ),
      { retries },
    ).pipe(Effect.mapError(() => new OrganizationRemovalFailed({ organization, step: name })));

// external: a Stripe checkout ends at most 24 hours after it was opened.
const checkoutsEnded = "25 hours";

export class OrganizationRemoval extends Cloudflare.Workflow<OrganizationRemoval>()(
  "OrganizationRemoval",
  Effect.gen(function* () {
    const reportErrors = yield* cloudSentry;
    const services = yield* Effect.context<
      | HostedExecutor
      | OrganizationIcons
      | OrganizationRemovals
      | SessionAuthentication
      | Billing
      | PackageRegistryHost
      | GroupDatabase
    >().pipe(
      Effect.map(
        Context.pick(
          HostedExecutor,
          OrganizationIcons,
          OrganizationRemovals,
          SessionAuthentication,
          Billing,
          PackageRegistryHost,
          GroupDatabase,
        ),
      ),
    );
    const billing = Context.get(services, Billing);
    const cancellation = OrganizationBilling.of({
      cancel: billing.cancel,
    });
    const emails = startOrganizationEmails(
      yield* OrganizationEmailsWorkflow,
      yield* organizationNames,
    );
    const appData = organizationAppData({
      mode: yield* OrganizationEraseMode,
      database: Context.get(services, GroupDatabase),
      removals: Context.get(services, OrganizationRemovals),
      executor: Context.get(services, HostedExecutor),
      stores: yield* erasureStores,
    });
    const registry = Context.get(services, PackageRegistryHost);
    const packages = OrganizationPackages.of({
      remove: (owner) => Effect.flatMap(registry, (opened) => opened.removeOwner(owner)),
    });
    return (input: unknown) =>
      Effect.gen(function* () {
        const {
          organization,
          services: outside,
          held,
        } = yield* decodeOrganizationRemovalInput(input);
        const step = runner(organization, held);
        const notices = OrganizationEmails.of({
          start: (removed, instance) =>
            emails(removed, instance).pipe(Effect.provide(services), Effect.scoped),
        });
        const wait = Cloudflare.Workflows.sleep("outlast-checkouts", checkoutsEnded);
        if (held !== undefined)
          return yield* holdOrganizationDurably(organization, held, {
            wait,
            step,
            cancelAgain: (options) =>
              billing
                .cancel(organization, options)
                .pipe(Effect.tap(reportCancelledAgain(organization))),
          }).pipe(
            Effect.provide(services),
            Effect.provideService(OrganizationBilling, cancellation),
            Effect.provideService(OrganizationEmails, notices),
          );
        return yield* removeOrganizationDurably(organization, step).pipe(
          appData.tellingOutcome(organization),
          Effect.andThen(
            cancelBillingAgain(organization, {
              wait,
              step,
              cancel: billing
                .cancel(organization)
                .pipe(Effect.tap(reportCancelledAgain(organization))),
            }),
          ),
          Effect.provideService(OwnerServices, outside ?? "end-sign-ins"),
          Effect.provide(services),
          Effect.provideService(OrganizationBilling, cancellation),
          Effect.provideService(OrganizationPackages, packages),
          Effect.provideService(OrganizationAppData, appData),
          Effect.provideService(OrganizationEmails, notices),
        );
      }).pipe(reportErrors, Effect.orDie);
  }),
) {}

export type StartedRemoval = Pick<
  OrganizationRemovalRecord,
  "organization" | "instance" | "status"
>;

export class OrganizationRemovalStart extends Context.Service<
  OrganizationRemovalStart,
  (record: StartedRemoval) => Effect.Effect<void, OrganizationRemovalUnavailable>
>()("executor/cloud/OrganizationRemovalStart") {}

export const startOrganizationRemoval =
  (workflow: Pick<Effect.Success<typeof OrganizationRemoval>, "create" | "get">) =>
  ({ organization, instance, status }: StartedRemoval) =>
    createOnce(workflow, {
      id: instance,
      params: status === "held" ? { organization, held: instance } : { organization },
    }).pipe(
      Effect.mapError(() => new OrganizationRemovalUnavailable()),
      Effect.withSpan("organization.removal.start", {
        attributes: {
          "executor.organization.id": organization,
          ...(status === "held" ? { "executor.removal.held": instance } : {}),
        },
      }),
    );

export class OrganizationEraseBrake extends Context.Service<OrganizationEraseBrake, EraseBrake>()(
  "executor/cloud/OrganizationEraseBrake",
) {}

export const dispatchAcceptedRemoval = (
  start: OrganizationRemovalStart["Service"],
  recover: OrganizationRemovalRecovery["Service"],
  record: StartedRemoval,
) =>
  Effect.flatMap(EventCleanup, (cleanup) =>
    Effect.addFinalizer(() =>
      Effect.gen(function* () {
        const { organization } = record;
        const deadline = yield* cleanup.deadline;
        const started = yield* deadline.within(
          start(record).pipe(
            Effect.tapError(() => Effect.sleep("500 millis")),
            Effect.eventually,
          ),
          { max: "10 seconds", reserve: sqlCancellation },
        );
        if (Option.isSome(started)) return;
        yield* Effect.logWarning("Organization removal start pending", { organization });
        const armed = yield* deadline
          .within(recover(organization), { max: "3 seconds" })
          .pipe(Effect.catchCause(() => Effect.succeedNone));
        if (Option.isNone(armed))
          yield* Effect.logError("Organization removal recovery unavailable", { organization });
      }),
    ),
  );

const Unfinished = Schema.Tuple([
  Schema.Struct({
    waiting: Schema.Int,
    erasing: Schema.Int,
    added: Schema.Int,
    known: Schema.Int,
    held: Schema.Int,
  }),
]);

const reportUnfinishedRemovals = Effect.gen(function* () {
  const sql = yield* Effect.flatten(GroupDatabase);
  // external: the removals that began before this date and are still unfinished are being handled.
  const [unfinished] = yield* sql`select
      count(*) filter (where status = 'held')::int as waiting,
      count(*) filter (where status = 'erasing')::int as erasing,
      count(*) filter (where late and status = 'held')::int as held,
      count(*) filter (where late and (status = 'erasing' or status = 'running' and started_at >= '2026-12-29T00:00:00Z'))::int as added,
      count(*) filter (where late and status = 'running' and started_at < '2026-12-29T00:00:00Z')::int as known
    from (select status, started_at,
        case status when 'running' then started_at else erase_at end < now() - interval '1 hour' as late
      from hosted_organization_removal
      where status in ('held', 'erasing', 'running')) removal`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Unfinished)),
  );
  yield* Effect.annotateCurrentSpan({
    "executor.removal.waiting_held": unfinished.waiting,
    "executor.removal.waiting_erasing": unfinished.erasing,
    "executor.removal.overdue_new": unfinished.added,
    "executor.removal.overdue_known": unfinished.known,
    "executor.removal.overdue_held": unfinished.held,
  });
}).pipe(
  Effect.timeout("2 seconds"),
  Effect.catchCause((cause) =>
    Cause.hasInterrupts(cause)
      ? Effect.interrupt
      : Effect.logWarning("Overdue organization removals not counted", cause),
  ),
);

const startPage = 50;

const PendingStarts = Schema.Array(
  Schema.Struct({
    organization_id: OrganizationId,
    instance_id: Schema.NonEmptyString,
    status: Schema.Literals(["held", "erasing", "running"]),
  }),
);

export const dispatchOrganizationRemovals = Effect.gen(function* () {
  const start = yield* OrganizationRemovalStart;
  const sql = yield* Effect.flatten(GroupDatabase);
  const mode = yield* OrganizationEraseMode;
  const brake = yield* OrganizationEraseBrake;
  const { braked, usual } =
    mode === "held" || mode === "all"
      ? yield* brake.check(sql).pipe(
          Effect.map(({ stopped, usual }) => ({ braked: stopped ? "on" : "off", usual })),
          Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause)
              ? Effect.interrupt
              : Effect.as(Effect.logWarning("Whether erasing has stopped is not known", cause), {
                  braked: "unknown",
                  usual: 0,
                }),
          ),
        )
      : { braked: "off", usual: usualErasesPerHour };
  yield* Effect.annotateCurrentSpan("executor.removal.brake", braked);
  const paused = mode === "paused" || braked !== "off";
  for (const erase of paused ? [] : [eraseHoldsWithoutOwner(sql), eraseDueHolds(sql, usual)])
    yield* erase.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("Held organizations not checked", cause),
      ),
    );
  let after = "";
  let pending = 0;
  let checked = 0;
  while (true) {
    const page = yield* sql`select r.organization_id, r.instance_id, r.status
      from hosted_organization_removal r
      where r.status in ('held', 'erasing', 'running') and r.organization_id > ${after}
        and not exists (select 1 from cloud_organization_removal_start s
          where s.organization_id = r.organization_id and s.instance_id = r.instance_id)
      order by r.organization_id limit ${startPage}`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(PendingStarts)),
    );
    const started = yield* Effect.forEach(
      page,
      (record) =>
        start({
          organization: record.organization_id,
          instance: record.instance_id,
          status: record.status,
        }).pipe(
          Effect.andThen(
            sql`insert into cloud_organization_removal_start (organization_id, instance_id)
              values (${record.organization_id}, ${record.instance_id})
              on conflict (organization_id) do update
                set instance_id = excluded.instance_id, started_at = now()`,
          ),
          Effect.as(true),
          Effect.catch(() =>
            Effect.logWarning("Organization removal start remains pending", {
              organization: record.organization_id,
            }).pipe(Effect.as(false)),
          ),
        ),
      { concurrency: 2 },
    );
    checked += page.length;
    pending += started.filter((ok) => !ok).length;
    const last = page.at(-1);
    if (page.length < startPage || last === undefined) break;
    after = last.organization_id;
  }
  yield* Effect.annotateCurrentSpan({
    "executor.removal.starts.checked": checked,
    "executor.removal.starts.pending": pending,
  });
  yield* reportUnfinishedRemovals;
  if (pending > 0) return yield* new OrganizationRemovalUnavailable();
}).pipe(Effect.withSpan("job.organization-removal.dispatch"));

export const restartFailedOrganizationRemovals = (
  workflow: Pick<Effect.Success<typeof OrganizationRemoval>, "get">,
) =>
  Effect.gen(function* () {
    yield* reportLateErases;
    yield* reportMissingOwners;
    const sql = yield* Effect.flatten(GroupDatabase);
    const late = yield* sql`select r.organization_id, r.instance_id, r.status
      from hosted_organization_removal r
      where (r.status in ('held', 'running') and r.started_at < now() - interval '1 hour')
        or (r.status = 'erasing' and r.erase_at < now() - interval '1 hour')
      order by r.started_at`.pipe(Effect.flatMap(Schema.decodeUnknownEffect(PendingStarts)));
    const overdue = late.filter((record) => record.status !== "held");
    const restartable = late.filter(
      (record) =>
        record.status === "held" ||
        record.instance_id === restartableRemoval(record.organization_id),
    );
    const restarted = yield* Effect.forEach(
      restartable,
      (record) =>
        Effect.gen(function* () {
          const run = yield* workflow.get(record.instance_id);
          const { status } = yield* run.status();
          if (status !== "errored") return false;
          yield* run.restart();
          yield* Effect.logWarning("Failed organization removal restarted", {
            organization: record.organization_id,
          });
          return true;
        }).pipe(
          Effect.timeout("10 seconds"),
          Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause)
              ? Effect.interrupt
              : Effect.logWarning("Organization removal could not be restarted", cause, {
                  organization: record.organization_id,
                }).pipe(Effect.as(false)),
          ),
        ),
      { concurrency: 2 },
    );
    yield* Effect.annotateCurrentSpan({
      "executor.removal.overdue": overdue.length,
      "executor.removal.restartable": restartable.length,
      "executor.removal.restarted": restarted.filter(Boolean).length,
    });
  }).pipe(Effect.withSpan("job.organization-removal.restart"));
