import { withRequestLookups } from "@executor-js/apps-host/portable";
import type { McpBackend } from "@executor-js/mcp";
import { grantAuthorization, type GrantPolicy } from "@executor-js/mcp-auth";
import { AppId, CurrentActor, OwnerId, ToolName } from "@executor-js/sdk/core";
import { Effect } from "effect";
import {
  formats,
  servedAppsDatabase,
  servedAppsHost,
  type Format,
} from "../../../../packages/apps-host/testing/served-apps.ts";
import { CurrentPolicy } from "../../server/src/contracts/authorization.ts";
import { HostedExecutor } from "../../server/src/contracts/executor.ts";
import { GroupDatabase } from "../../server/src/contracts/groups.ts";
import { McpBackendExtension } from "../../server/src/contracts/mcp.ts";
import { CurrentOrganization, OrganizationId } from "../../server/src/contracts/organization.ts";
import { migrateGroups } from "../../server/src/implementation/group-schema.ts";
import { hostedMcpBackend } from "../../server/src/implementation/mcp.ts";
import { migratePersonalAccounts } from "../../server/src/implementation/personal-account-schema.ts";
import { migrateAppAccountLinks } from "../../server/src/implementation/app-account-schema.ts";
import { migrateOrganizationRemovals } from "../../server/src/implementation/organization-removal-schema.ts";
import { migrateResourceAccess } from "../../server/src/implementation/resource-schema.ts";
import { selfHostMcpExtension } from "../src/implementation/apps-host.ts";

const audiences = {
  everyone: { audience: "everyone", creator: "colleague" },
  mine: { audience: "private", creator: "caller" },
  private: { audience: "private", creator: "colleague" },
  team: { audience: "groups", creator: "colleague" },
  hidden: { audience: "groups", creator: "colleague" },
} as const;

const shapes = {
  here: formats,
  settled: ["today", "both"],
  elsewhere: formats,
} as const;
type Organization = keyof typeof shapes;

export const ownerOf = (organization: string) => OwnerId.make(`organization:${organization}`);

const world = Effect.gen(function* () {
  const host = yield* servedAppsHost;
  const { sql } = host;
  yield* sql`create table organization (id text primary key)`;
  yield* sql`create table "user" (id text primary key, name text, email text)`;
  yield* sql`create table member (id text primary key, "organizationId" text not null,
    "userId" text not null, role text not null, "createdAt" timestamptz default now())`;
  yield* migrateGroups;
  yield* migrateResourceAccess;
  yield* migrateOrganizationRemovals;
  yield* migrateAppAccountLinks;
  yield* migratePersonalAccounts;
  yield* sql`insert into "user" (id) values ('caller'), ('colleague')`;
  const share = (
    organization: string,
    name: string,
    format: Format,
    { audience, creator }: (typeof audiences)[keyof typeof audiences],
  ) =>
    Effect.gen(function* () {
      const id = `app_${organization}_${name}_${format}`;
      yield* host.save({ id, owner: ownerOf(organization), format });
      yield* sql`insert into hosted_app_access (id, organization_id, creator_id, audience)
        values (${id}, ${organization}, ${creator}, ${audience})`;
      if (audience === "groups")
        yield* sql`insert into hosted_app_groups
          values (${organization}, ${id}, ${`grp_${name}_${organization}`})`;
      return id;
    });
  for (const [organization, everyFormat] of Object.entries(shapes)) {
    yield* sql`insert into organization values (${organization})`;
    yield* sql`insert into member values
      (${`mem_colleague_${organization}`}, ${organization}, 'colleague', 'owner')`;
    if (organization !== "elsewhere")
      yield* sql`insert into member values
        (${`mem_caller_${organization}`}, ${organization}, 'caller', 'member')`;
    for (const group of ["team", "hidden"] as const)
      yield* sql`insert into hosted_groups (id, organization_id, name)
        values (${`grp_${group}_${organization}`}, ${organization}, ${group})`;
    if (organization !== "elsewhere")
      yield* sql`insert into hosted_group_members
        values (${`grp_team_${organization}`}, ${`mem_caller_${organization}`})`;
    for (const [name, access] of Object.entries(audiences))
      for (const format of everyFormat) yield* share(organization, name, format, access);
  }

  const connect = (organization: Organization, policy: GrantPolicy) =>
    hostedMcpBackend.pipe(
      Effect.provideService(CurrentOrganization, {
        organization: OrganizationId.make(organization),
        owner: ownerOf(organization),
        role: "member",
      }),
      Effect.provideService(CurrentActor, "caller"),
      Effect.provideService(GroupDatabase, Effect.succeed(sql)),
      Effect.provideService(HostedExecutor, Effect.succeed(host.executor)),
      Effect.provideService(McpBackendExtension, selfHostMcpExtension(sql, "http://localhost")),
      Effect.provideService(CurrentPolicy, grantAuthorization(policy)),
      Effect.map((backend): McpBackend<Error> => backend),
    );
  return {
    ...host,
    connect,
    deployFirst: (organization: Organization) =>
      share(organization, "first", "new", audiences.everyone),
  };
});

export const everything: GrantPolicy = { kind: "all" };

export const limitedTo = (...apps: ReadonlyArray<string>): GrantPolicy => ({
  kind: "tools",
  approval: "client",
  apps: apps.map((app) => ({ app: AppId.make(app), tools: { kind: "all" } })),
});

export const eventsOnly = (app: string): GrantPolicy => ({
  kind: "tools",
  approval: "client",
  apps: [{ app: AppId.make(app), tools: { kind: "selected", names: [] }, events: { kind: "all" } }],
});

type ServedAppsWorld = Effect.Success<typeof world>;

const nativeApps = (backend: McpBackend<Error>) =>
  Effect.fromNullishOr(backend.nativeApps).pipe(Effect.orDie);

export const lists = {
  "tools/list": (backend: McpBackend<Error>) =>
    Effect.gen(function* () {
      const native = yield* nativeApps(backend);
      yield* native.declared;
      yield* native.visible;
    }),
  "prompts/list": (backend: McpBackend<Error>) =>
    Effect.flatMap(nativeApps(backend), ({ prompts }) => prompts),
  "resources/list": (backend: McpBackend<Error>) =>
    Effect.flatMap(nativeApps(backend), ({ resources }) => resources),
  "resources/templates/list": (backend: McpBackend<Error>) =>
    Effect.flatMap(nativeApps(backend), ({ resourceTemplates }) => resourceTemplates),
};

export const listsAndIndexes = {
  ...lists,
  "tools/list that names the caller's apps": (backend: McpBackend<Error>) =>
    Effect.gen(function* () {
      const native = yield* nativeApps(backend);
      yield* native.declared;
      yield* backend.listApps({ toolsOnly: true });
      yield* native.visible;
    }),
  search: (backend: McpBackend<Error>) => backend.listApps({ toolsOnly: true }),
};

export const opens: Readonly<
  Record<string, (backend: McpBackend<Error>, app: string) => Effect.Effect<unknown, Error>>
> = {
  callTool: (backend, app) =>
    backend.callTool({ app: AppId.make(app), tool: ToolName.make("any"), input: {} }),
  listTools: (backend, app) => backend.listTools({ app: AppId.make(app) }),
  listAccounts: (backend, app) => backend.listAccounts({ app: AppId.make(app) }),
  listSkills: (backend, app) => backend.listSkills({ app: AppId.make(app) }),
};

export const servedTo = (backend: McpBackend<Error>) =>
  nativeApps(backend).pipe(
    Effect.flatMap(({ served }) => served),
    Effect.map((apps) => apps.map(({ app }) => app).toSorted()),
  );

export const inOneRequest = withRequestLookups;

export const withServedApps = <A, E, R>(use: (world: ServedAppsWorld) => Effect.Effect<A, E, R>) =>
  Effect.flatMap(world, use).pipe(Effect.scoped, Effect.provide(servedAppsDatabase));
