import {
  migrateOrganizationRemovals,
  migrateOrganizationRemovalStates,
} from "@executor-js/hosted-server";
import { GroupDatabase } from "@executor-js/hosted-server/groups";
import { emptyDatabase } from "@executor-js/lab";
import { ConfigProvider, Effect } from "effect";
import { SqlClient } from "effect/sql";
import {
  organizationEraseChoice,
  OrganizationEraseMode,
  type OrganizationErase,
} from "../src/contracts/organization-erase.ts";
import { migrateOrganizationRemovalStarts } from "../src/implementation/migrations.ts";
import {
  dispatchOrganizationRemovals,
  OrganizationRemovalStart,
} from "../src/infrastructure/organization-removal-workflow.ts";

export const chosen = (setting: string | undefined) =>
  organizationEraseChoice.pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnv({
        env: setting === undefined ? {} : { EXECUTOR_ORGANIZATION_ERASE: setting },
      }),
    ),
  );

export const heldAfterTheJob = (mode: OrganizationErase) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`create table member ("organizationId" text not null, role text not null)`;
    yield* migrateOrganizationRemovals;
    yield* migrateOrganizationRemovalStates;
    yield* migrateOrganizationRemovalStarts;
    for (const [organization, erase] of [
      ["due", sql`now() - interval '1 minute'`],
      ["kept", sql`now() + interval '1 day'`],
      ["without-owner", sql`now() + interval '1 day'`],
    ] as const)
      yield* sql`insert into hosted_organization_removal
        (organization_id, instance_id, status, started_at, erase_at)
        values (${organization}, ${organization}, 'held', now() - interval '15 days', ${erase})`;
    yield* sql`insert into member values ('due', 'owner'), ('kept', 'owner')`;
    yield* dispatchOrganizationRemovals.pipe(
      Effect.provideService(GroupDatabase, Effect.succeed(sql)),
      Effect.provideService(OrganizationRemovalStart, () => Effect.void),
      Effect.provideService(OrganizationEraseMode, mode),
    );
    const held = yield* sql`select organization_id from hosted_organization_removal
      where status = 'held' order by organization_id`;
    return held.map((row) => row.organization_id);
  }).pipe(Effect.provide(emptyDatabase()));
