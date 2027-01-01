import {
  makeOrganizationRemovals,
  migrateOrganizationRemovals,
  migrateOrganizationRemovalStates,
  OrganizationId,
} from "@executor-js/hosted-server";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import { emptyDatabase } from "@executor-js/lab";
import { Effect, Exit } from "effect";
import { SqlClient } from "effect/sql";
import { migrateOrganizationRemovalStarts } from "../src/implementation/migrations.ts";
import {
  dispatchOrganizationRemovals,
  OrganizationRemovalStart,
  startOrganizationRemoval,
} from "../src/infrastructure/organization-removal-workflow.ts";
import { withBrake } from "./erase-brake.ts";

export type RemovalState = "held" | "ownerless" | "erasing" | "running" | "done";

export const removalStates = (states: ReadonlyArray<RemovalState>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const organization = (index: number) => OrganizationId.make(`org_${index}`);
    const save = (index: number, status: RemovalState) =>
      sql`insert into hosted_organization_removal (organization_id, instance_id, status, finished_at)
        values (${organization(index)}, ${`run_${index}`}, ${status}, ${status === "done" ? new Date(0) : null})`;
    const records = sql`select organization_id, instance_id, status
      from hosted_organization_removal order by organization_id`;
    yield* sql`create table member ("organizationId" text not null, role text not null)`;
    yield* migrateOrganizationRemovals;
    yield* migrateOrganizationRemovalStarts;
    for (const [index, status] of states.entries())
      if (status === "running" || status === "done") yield* save(index, status);
    const earlier = yield* records;
    yield* migrateOrganizationRemovalStates;
    const migrated = yield* records;
    for (const [index, status] of states.entries())
      if (status === "held" || status === "ownerless" || status === "erasing") {
        yield* sql`insert into member values (${organization(index)}, ${status === "held" ? "owner" : "admin"})`;
        yield* sql`insert into hosted_organization_removal
          (organization_id, instance_id, status, erase_at)
          values (${organization(index)}, ${`run_${index}`}, ${status === "ownerless" ? "held" : status}, now() - interval '1 day')`;
      }
    const { tombstones, removals } = makeOrganizationRemovals(Effect.succeed(sql));
    const saved = yield* records;
    for (const [index, status] of states.entries())
      if (status === "held")
        yield* sql`insert into cloud_organization_removal_start (organization_id, instance_id)
          values (${organization(index)}, 'an earlier removal')`;
    const started: Array<{ readonly id: string; readonly params: unknown }> = [];
    const workflow = {
      create: (run: { readonly id: string; readonly params: unknown }) =>
        Effect.sync(() => void started.push(run)),
    } as unknown as Parameters<typeof startOrganizationRemoval>[0];
    const job = dispatchOrganizationRemovals.pipe(
      withBrake,
      Effect.provideService(GroupDatabase, Effect.succeed(sql)),
      Effect.provideService(OrganizationRemovalStart, startOrganizationRemoval(workflow)),
    );
    yield* job;
    yield* job;
    const outcomes = yield* Effect.forEach(states, (_, index) =>
      Effect.gen(function* () {
        return {
          removed: yield* tombstones(organization(index)),
          started: started
            .filter(({ id }) => id === `run_${index}` || id === `restartable-org_${index}`)
            .map(({ params }) => params),
          beganAgain: Exit.isSuccess(
            yield* Effect.exit(removals.begin(organization(index), "another")),
          ),
        };
      }),
    );
    return { outcomes, earlier, migrated, saved, after: yield* records };
  }).pipe(Effect.provide(emptyDatabase()));

export const oneRunCannotStart = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* migrateOrganizationRemovals;
  yield* migrateOrganizationRemovalStarts;
  yield* migrateOrganizationRemovalStates;
  yield* sql`create table member ("organizationId" text not null, role text not null)`;
  for (const id of ["org_a", "org_b", "org_c"])
    yield* sql`insert into hosted_organization_removal (organization_id, instance_id)
      values (${id}, ${`run_${id}`})`;
  const started: Array<string> = [];
  const workflow = {
    create: ({ id }: { readonly id: string }) =>
      id === "run_org_b"
        ? Effect.die(new Error("Too many requests"))
        : Effect.sync(() => void started.push(id)),
    get: () => Effect.succeed({ status: () => Effect.succeed({ status: "unknown" }) }),
  } as unknown as Parameters<typeof startOrganizationRemoval>[0];
  const pending = yield* dispatchOrganizationRemovals.pipe(
    withBrake,
    Effect.provideService(GroupDatabase, Effect.succeed(sql)),
    Effect.provideService(OrganizationRemovalStart, startOrganizationRemoval(workflow)),
    Effect.as("none"),
    Effect.catchTag("OrganizationRemovalUnavailable", () => Effect.succeed("some")),
    Effect.catchDefect(() => Effect.succeed("crashed")),
  );
  const saved = yield* sql`select organization_id from cloud_organization_removal_start
    order by organization_id`;
  return { started, pending, saved: saved.map((row) => row.organization_id) };
}).pipe(Effect.provide(emptyDatabase()));
