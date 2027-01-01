import {
  appsHostDashboard,
  appsHostForwarder,
  versionedInToday,
  viewAsExecutor,
  withRequestLookups,
} from "@executor-js/apps-host/portable";
import type { McpBackend } from "@executor-js/mcp";
import { grantAuthorization, type GrantPolicy } from "@executor-js/mcp-auth";
import { AppId, CurrentActor, OwnerId, shownApp, ToolName, VersionId } from "@executor-js/sdk/core";
import { appSignInCallbackPath } from "apps/ui/auth";
import { Effect, Layer } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  formats,
  servedAppsDatabase,
  servedAppsHost,
  type Format,
} from "../../../../packages/apps-host/testing/served-apps.ts";
import {
  AppUiBaseUrl,
  HostedAppRuntime,
  HostedAppSessions,
} from "../../server/src/contracts/app-ui.ts";
import { CurrentUserId } from "../../server/src/contracts/auth.ts";
import { CurrentPolicy } from "../../server/src/contracts/authorization.ts";
import { HostedExecutor } from "../../server/src/contracts/executor.ts";
import { GroupDatabase } from "../../server/src/contracts/groups.ts";
import { McpBackendExtension } from "../../server/src/contracts/mcp.ts";
import { CurrentOrganization, OrganizationId } from "../../server/src/contracts/organization.ts";
import { migrateGroups } from "../../server/src/implementation/group-schema.ts";
import { usableApp } from "../../server/src/implementation/access.ts";
import { appAddresses } from "../../server/src/implementation/app-addresses.ts";
import { hostedAppUi } from "../../server/src/implementation/app-ui.ts";
import { hostedMcpBackend } from "../../server/src/implementation/mcp.ts";
import { inventory } from "../../server/src/implementation/organization.ts";
import { resourceDirectory } from "../../server/src/implementation/resource-access.ts";
import { migratePersonalAccounts } from "../../server/src/implementation/personal-account-schema.ts";
import { migrateAppAccountLinks } from "../../server/src/implementation/app-account-schema.ts";
import { migrateOrganizationRemovals } from "../../server/src/implementation/organization-removal-schema.ts";
import { migrateResourceAccess } from "../../server/src/implementation/resource-schema.ts";
import { getTool, indexTools, shownTools } from "../../server/src/implementation/tools.ts";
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
  yield* sql`create table organization (id text primary key, metadata text)`;
  yield* sql`create table "user" (id text primary key, name text, email text)`;
  yield* sql`create table member (id text primary key, "organizationId" text not null,
    "userId" text not null, role text not null, "createdAt" timestamptz default now())`;
  yield* migrateGroups;
  yield* migrateResourceAccess;
  yield* migrateOrganizationRemovals;
  yield* migrateAppAccountLinks;
  yield* migratePersonalAccounts;
  yield* sql`create table hosted_provisioning (kind text, organization_id text, status text)`;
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
  const asCaller =
    (organization: Organization) =>
    <A, E, R>(read: Effect.Effect<A, E, R>) =>
      read.pipe(
        Effect.provideService(CurrentOrganization, {
          organization: OrganizationId.make(organization),
          owner: ownerOf(organization),
          role: "member",
        }),
        Effect.provideService(CurrentActor, "caller"),
        Effect.provideService(CurrentUserId, "caller"),
        Effect.provideService(GroupDatabase, Effect.succeed(sql)),
        Effect.provideService(HostedExecutor, Effect.succeed(host.executor)),
        Effect.provideService(CurrentPolicy, grantAuthorization(everything)),
      );
  const appsPage = (organization: Organization) => resourceDirectory().pipe(asCaller(organization));
  const inventoryOf = (organization: Organization) =>
    inventory(ownerOf(organization)).pipe(asCaller(organization));
  const dashboard = appsHostDashboard(host.executor, {
    caller: Effect.die("Reading an app asks for no caller"),
  });
  const viewed = viewAsExecutor(dashboard.view(host.executor));
  const ui = hostedAppUi(
    appAddresses("https://dashboard.test", AppUiBaseUrl.make("https://apps.test")),
  );
  const fromTheApi = <A, E, R>(read: Effect.Effect<A, E, R>) =>
    read.pipe(Effect.provideService(HostedExecutor, Effect.succeed(viewed)), asCaller("here"));
  const appPage = (app: string, by: "person" | "program" = "person", path = "/") =>
    appsHostForwarder(host.executor, {
      app: Effect.succeed(app),
      versioned: versionedInToday(host.executor),
      reserved: () => false,
      check: Effect.void,
      caller: Effect.succeed(undefined),
      signIn: Effect.succeed(HttpServerResponse.text("sign in")),
      respond: (response) => response,
    })(Effect.succeed(HttpServerResponse.text("today's page"))).pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(
          new Request(new URL(path, "http://app.test"), {
            headers: { "sec-fetch-mode": by === "person" ? "navigate" : "cors" },
          }),
        ),
      ),
      Effect.map((response) => HttpServerResponse.toWeb(response)),
      Effect.flatMap((response) =>
        Effect.map(
          Effect.promise(() => response.text()),
          (text) => ({ status: response.status, text }),
        ),
      ),
    );
  const saysDeployed: Readonly<
    Record<string, (app: string) => Effect.Effect<unknown, { readonly _tag: string }>>
  > = {
    "its page": (app: string) =>
      ui
        .location(AppId.make(app))
        .pipe(
          Effect.provide([Layer.mock(HostedAppRuntime, {}), Layer.mock(HostedAppSessions, {})]),
          fromTheApi,
        ),
    "its tools": (app: string) => shownTools({ app: AppId.make(app) }).pipe(fromTheApi),
    "its tools' names": (app: string) => indexTools({ app: AppId.make(app) }).pipe(fromTheApi),
    "one tool": (app: string) =>
      getTool({ app: AppId.make(app), tool: ToolName.make("any") }).pipe(fromTheApi),
    "its tools by version": (app: string) =>
      shownTools({ app: AppId.make(app), version: VersionId.make(`dpl_new_${app}`) }).pipe(
        fromTheApi,
      ),
  };
  return {
    ...host,
    connect,
    appsPage,
    inventoryOf,
    appPage,
    saysDeployed,
    signInReturn: (app: string) => appPage(app, "person", appSignInCallbackPath),
    appToWorkWith: (app: string) =>
      usableApp(viewed, ownerOf("here"), AppId.make(app)).pipe(asCaller("here")),
    shownAs: {
      api: (app: string) =>
        shownApp(host.executor, { app: AppId.make(app), owner: ownerOf("here") }),
      dashboard: (app: string) =>
        shownApp(viewed, {
          app: AppId.make(app),
          owner: ownerOf("here"),
        }),
    },
    factsOf: (app: string) => dashboard.facts(AppId.make(app)),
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
