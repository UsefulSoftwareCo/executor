import {
  migrateOrganizationRemovals,
  migrateOrganizationRemovalStates,
} from "@executor-js/hosted-server";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import { emptyDatabase } from "@executor-js/lab";
import { Effect, Exit, Tracer } from "effect";
import { SqlClient } from "effect/sql";
import { migrateOrganizationRemovalStarts } from "../src/implementation/migrations.ts";
import {
  dispatchOrganizationRemovals,
  OrganizationRemovalStart,
} from "../src/infrastructure/organization-removal-workflow.ts";
import { withBrake } from "./erase-brake.ts";

export interface CountedRemoval {
  readonly status: "held" | "erasing" | "running" | "done";
  readonly age: "known" | "overdue" | "recent" | "early";
}

const erasable = ({ status }: CountedRemoval) => status === "erasing" || status === "held";

export const removalCounts = (saved: ReadonlyArray<CountedRemoval>, countable: boolean) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`create table member ("organizationId" text not null, role text not null)`;
    yield* migrateOrganizationRemovals;
    yield* migrateOrganizationRemovalStates;
    yield* migrateOrganizationRemovalStarts;
    const startedAt = {
      known: sql`'2026-12-03T08:00:00Z'::timestamptz`,
      overdue: sql`now() - interval '2 hours'`,
      recent: sql`now() - interval '30 minutes'`,
      early: sql`now() + interval '1 day'`,
    };
    for (const [index, removal] of saved.entries())
      yield* sql`insert into hosted_organization_removal
        (organization_id, instance_id, status, started_at, erase_at, finished_at)
        values (${`org_${index}`}, ${`run_${index}`}, ${removal.status},
          ${erasable(removal) ? sql`now() - interval '13 days'` : startedAt[removal.age]},
          ${erasable(removal) ? startedAt[removal.age] : null},
          ${removal.status === "done" ? sql`now()` : null})`;
    yield* sql`insert into member ("organizationId", role)
      select organization_id, 'owner' from hosted_organization_removal`;
    if (!countable) yield* sql`alter table hosted_organization_removal drop column started_at`;
    const spans: Array<Tracer.Span> = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    });
    const started: Array<string> = [];
    const job = yield* Effect.exit(
      dispatchOrganizationRemovals.pipe(
        Effect.provideService(GroupDatabase, Effect.succeed(sql)),
        Effect.provideService(OrganizationRemovalStart, ({ organization }) =>
          Effect.sync(() => void started.push(organization)),
        ),
        withBrake,
        Effect.withTracer(tracer),
      ),
    );
    const span = spans.find(({ name }) => name === "job.organization-removal.dispatch");
    return {
      succeeded: Exit.isSuccess(job),
      started: started.toSorted(),
      added: span?.attributes.get("executor.removal.overdue_new"),
      known: span?.attributes.get("executor.removal.overdue_known"),
      held: span?.attributes.get("executor.removal.overdue_held"),
      waiting: {
        held: span?.attributes.get("executor.removal.waiting_held"),
        erasing: span?.attributes.get("executor.removal.waiting_erasing"),
      },
    };
  }).pipe(Effect.provide(emptyDatabase()));
