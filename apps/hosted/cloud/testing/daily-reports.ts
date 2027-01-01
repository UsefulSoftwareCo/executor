import {
  migrateOrganizationRemovals,
  migrateOrganizationRemovalStates,
} from "@executor-js/hosted-server";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import { emptyDatabase } from "@executor-js/lab";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { restartFailedOrganizationRemovals } from "../src/infrastructure/organization-removal-workflow.ts";
import { reportsDuring } from "./sent-reports.ts";

export interface Erase {
  readonly id: string;
  readonly status: "held" | "erasing" | "running" | "done";
  readonly deletedHoursAgo: number;
  readonly dueHoursAgo: number;
  readonly finishedHoursAgo?: number;
}

const neverRan = {
  get: () => Effect.die(new Error("instance.not_found")),
} as unknown as Parameters<typeof restartFailedOrganizationRemovals>[0];

export const dailyReports = (options: {
  readonly erases?: ReadonlyArray<Erase>;
  readonly members?: ReadonlyArray<readonly [organization: string, role: string]>;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* migrateOrganizationRemovals;
    yield* migrateOrganizationRemovalStates;
    yield* sql`create table member ("organizationId" text not null, role text not null)`;
    for (const [organization, role] of options.members ?? [])
      yield* sql`insert into member values (${organization}, ${role})`;
    for (const erase of options.erases ?? [])
      yield* sql`insert into hosted_organization_removal
        (organization_id, instance_id, status, started_at, erase_at, finished_at)
        values (${erase.id}, 'run', ${erase.status},
          now() - ${erase.deletedHoursAgo}::int * interval '1 hour',
          now() - ${erase.dueHoursAgo}::int * interval '1 hour',
          ${erase.finishedHoursAgo === undefined ? null : sql`now() - ${erase.finishedHoursAgo}::int * interval '1 hour'`})`;
    const sent = yield* reportsDuring(
      restartFailedOrganizationRemovals(neverRan).pipe(
        Effect.provideService(GroupDatabase, Effect.succeed(sql)),
      ),
    );
    return sent.flatMap((report) => report.exception.values);
  }).pipe(Effect.provide(emptyDatabase()));
