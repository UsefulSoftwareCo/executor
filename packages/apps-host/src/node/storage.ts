import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import * as Migrator from "effect/sql/Migrator";
import {
  accountCheckKind,
  manyLinks,
  accountUseCall,
  accountEventLastAttempt,
  accountEventSequence,
  accountTables,
  accountUseCaller,
} from "./account-tables.ts";
import type { StartFailure } from "../../../apps-next/src/contract.ts";
import type { AppIconEntry } from "./icons.ts";

const deployments = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table apps_host_deployments (
    id text primary key,
    app text not null references executor_apps(id) on delete cascade,
    owner text not null,
    build text not null,
    source_commit text,
    description jsonb not null,
    mcp_path text,
    tools jsonb not null,
    instructions text,
    skills jsonb not null,
    created_at timestamp with time zone not null default now()
  )`;
  yield* sql`create index apps_host_deployments_app on apps_host_deployments (app)`;
  yield* sql`create table apps_host_active (
    app text primary key references executor_apps(id) on delete cascade,
    deployment text not null references apps_host_deployments(id)
  )`;
});

const deploymentStatus = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table apps_host_deployments
    add column status text not null default 'active'
    check (status in ('pending', 'active', 'failed', 'superseded'))`;
  yield* sql`create index apps_host_deployments_pending on apps_host_deployments (app)
    where status = 'pending'`;
});

const formatClaims = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table apps_host_formats (
    app text primary key references executor_apps(id) on delete cascade,
    format text not null check (format in ('today', 'apps-host')),
    claimed_at timestamp with time zone not null default now()
  )`;
});

export type AppFormat = "today" | "apps-host";

export class FormatTaken extends Schema.TaggedError<FormatTaken>()("FormatTaken", {
  app: Schema.String,
  format: Schema.Literals(["today", "apps-host"]),
}) {}

const lockApp = (app: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql<{ readonly active_deployment: string | null }>`select active_deployment
      from executor_apps where id = ${app} for update`,
  );

const newFormatRows = (app: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`select 1 from apps_host_deployments
      where app = ${app} and status in ('pending', 'active') limit 1`,
  ).pipe(Effect.map((rows) => rows.length > 0));

const claimedFormat = (app: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql<{ readonly format: AppFormat }>`select format from apps_host_formats where app = ${app}`,
  ).pipe(Effect.map((rows) => rows[0]?.format));

export const claimFormat = (app: string, format: AppFormat) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        const [row] = yield* lockApp(app);
        const claimed = yield* claimedFormat(app);
        const other: AppFormat = format === "today" ? "apps-host" : "today";
        const taken =
          claimed === other ||
          (format === "apps-host" && row !== undefined && row.active_deployment !== null) ||
          (format === "today" && (yield* newFormatRows(app)));
        if (taken) return yield* new FormatTaken({ app, format: other });
        if (claimed === undefined)
          yield* sql`insert into apps_host_formats (app, format) values (${app}, ${format})`;
      }),
    );
  });

export const releaseFormat = (app: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        const [row] = yield* lockApp(app);
        if (row === undefined || row.active_deployment !== null) return;
        if (yield* newFormatRows(app)) return;
        yield* sql`delete from apps_host_formats where app = ${app}`;
      }),
    );
  });

const listingFreshness = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table apps_host_deployments
    add column tools_ttl_ms bigint,
    add column listed_at timestamp with time zone,
    add column refreshed_at timestamp with time zone`;
});

const setupState = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table apps_host_deployments add column needs_setup jsonb`;
});

const approvals = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table apps_host_approvals (
    id text primary key,
    app text not null references executor_apps(id) on delete cascade,
    deployment text not null,
    tool text not null,
    input jsonb not null,
    caller jsonb not null,
    created_at timestamp with time zone not null default now(),
    expires_at timestamp with time zone not null,
    consumed_at timestamp with time zone
  )`;
});

const approvalIssuer = Effect.flatMap(
  SqlClient.SqlClient,
  (sql) => sql`alter table apps_host_approvals add column issuer text`,
);

const approvalRevision = Effect.flatMap(
  SqlClient.SqlClient,
  (sql) => sql`alter table apps_host_approvals add column revision text`,
);

const approvalOrigin = Effect.flatMap(
  SqlClient.SqlClient,
  (sql) => sql`alter table apps_host_approvals add column origin text`,
);

export const recordApproval = (row: {
  readonly id: string;
  readonly app: string;
  readonly deployment: string;
  readonly tool: string;
  readonly input: unknown;
  readonly caller: unknown;
  readonly issuer?: string | undefined;
  readonly origin?: "call" | "calls" | "execute" | undefined;
  readonly revision?: string | undefined;
  readonly expiresAt: Date;
}) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`insert into apps_host_approvals
      (id, app, deployment, tool, input, caller, issuer, origin, revision, expires_at)
      values (${row.id}, ${row.app}, ${row.deployment}, ${row.tool}, ${JSON.stringify(row.input)}::jsonb,
        ${JSON.stringify(row.caller)}::jsonb, ${row.issuer ?? null}, ${row.origin ?? null},
        ${row.revision ?? null}, ${row.expiresAt})`,
  ).pipe(Effect.asVoid);

export const StoredApproval = Schema.Struct({
  id: Schema.String,
  app: Schema.String,
  deployment: Schema.String,
  tool: Schema.String,
  input: Schema.Unknown,
  caller: Schema.Unknown,
  issuer: Schema.NullOr(Schema.String),
  origin: Schema.NullOr(Schema.Literals(["call", "calls", "execute"])),
  revision: Schema.NullOr(Schema.String),
  expires_at: Schema.Unknown,
  expired: Schema.Boolean,
});
export type StoredApproval = typeof StoredApproval.Type;

export const claimApproval = (id: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = new Date(yield* Clock.currentTimeMillis);
    const rows = yield* sql`update apps_host_approvals set consumed_at = ${at}
      where id = ${id} and consumed_at is null
      returning id, app, deployment, tool, input, caller, issuer, origin, revision, expires_at,
        expires_at <= ${at} as expired`;
    const [row] = yield* Schema.decodeUnknownEffect(Schema.Array(StoredApproval))(
      rows.map((row) => ({ ...row, input: parsed(row.input), caller: parsed(row.caller) })),
    );
    return row;
  });

export const readApproval = (id: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = new Date(yield* Clock.currentTimeMillis);
    const rows =
      yield* sql`select id, app, deployment, tool, input, caller, issuer, origin, revision, expires_at,
        expires_at <= ${at} as expired
      from apps_host_approvals where id = ${id} and consumed_at is null and expires_at > ${at}`;
    const [row] = yield* Schema.decodeUnknownEffect(Schema.Array(StoredApproval))(
      rows.map((row) => ({ ...row, input: parsed(row.input), caller: parsed(row.caller) })),
    );
    return row;
  });

export const claimRefresh = (id: string, everyMs: number) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`update apps_host_deployments set refreshed_at = now()
      where id = ${id} and status = 'active'
        and (refreshed_at is null or refreshed_at < now() - (${everyMs} * interval '1 millisecond'))
      returning id`,
  ).pipe(Effect.map((rows) => rows.length > 0));

export const UnavailablePart = Schema.Struct({
  prefix: Schema.NullOr(Schema.String),
  kind: Schema.String,
  message: Schema.String,
});
export type UnavailablePart = typeof UnavailablePart.Type;
const unavailableJson = (parts: ReadonlyArray<UnavailablePart> | null) =>
  parts === null || parts.length === 0 ? null : JSON.stringify(parts);

export const recordListing = (row: {
  readonly id: string;
  readonly tools: ReadonlyArray<McpTool>;
  readonly instructions: string | null;
  readonly unavailable: ReadonlyArray<UnavailablePart> | null;
  readonly ttlMs: number | null;
  readonly listedAt: Date;
}) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`update apps_host_deployments set tools = ${JSON.stringify(row.tools)}::jsonb,
        instructions = ${row.instructions}, tools_ttl_ms = ${row.ttlMs}, listed_at = ${row.listedAt},
        unavailable = ${unavailableJson(row.unavailable)}::jsonb,
        needs_setup = null
      where id = ${row.id} and status = 'active'`,
  ).pipe(Effect.asVoid);

const questions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table apps_host_questions (
    id text primary key,
    app text not null references executor_apps(id) on delete cascade,
    origin text not null,
    caller text not null,
    caller_user text not null,
    caller_organization text not null,
    resend jsonb,
    created_at timestamp with time zone not null default now(),
    expires_at timestamp with time zone not null
  )`;
  yield* sql`create index apps_host_questions_expires on apps_host_questions (expires_at)`;
});

export const QuestionResend = Schema.Struct({
  deployment: Schema.String,
  tool: Schema.String,
  path: Schema.String,
  input: Schema.Json,
  requestState: Schema.NullOr(Schema.String),
  answers: Schema.Record(Schema.String, Schema.Json),
  key: Schema.String,
  form: Schema.Json,
  remaining: Schema.Array(Schema.Struct({ key: Schema.String, form: Schema.Json })),
  pins: Schema.optionalKey(
    Schema.Struct({ by: Schema.String, accounts: Schema.Array(Schema.String) }),
  ),
});
export type QuestionResend = typeof QuestionResend.Type;

export const StoredQuestion = Schema.Struct({
  id: Schema.String,
  app: Schema.String,
  origin: Schema.Literals(["call", "calls", "execute"]),
  caller: Schema.String,
  caller_user: Schema.String,
  caller_organization: Schema.String,
  resend: Schema.NullOr(QuestionResend),
  expired: Schema.Boolean,
});
export type StoredQuestion = typeof StoredQuestion.Type;

export const recordQuestion = (row: {
  readonly id: string;
  readonly app: string;
  readonly origin: StoredQuestion["origin"];
  readonly caller: string;
  readonly callerUser: string;
  readonly callerOrganization: string;
  readonly resend: QuestionResend | null;
  readonly expiresAt: Date;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`delete from apps_host_questions where expires_at <= ${new Date(yield* Clock.currentTimeMillis)}`;
    yield* sql`insert into apps_host_questions
      (id, app, origin, caller, caller_user, caller_organization, resend, expires_at)
      values (${row.id}, ${row.app}, ${row.origin}, ${row.caller}, ${row.callerUser},
        ${row.callerOrganization}, ${row.resend === null ? null : JSON.stringify(row.resend)}::jsonb,
        ${row.expiresAt})`;
  });

const decodeQuestions = (rows: ReadonlyArray<Record<string, unknown>>) =>
  Schema.decodeUnknownEffect(Schema.Array(StoredQuestion))(
    rows.map((row) => ({ ...row, resend: row.resend === null ? null : parsed(row.resend) })),
  ).pipe(Effect.map((decoded) => decoded[0]));

export const readQuestion = (id: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = new Date(yield* Clock.currentTimeMillis);
    return yield* decodeQuestions(
      yield* sql`select id, app, origin, caller, caller_user, caller_organization, resend,
        expires_at <= ${at} as expired from apps_host_questions where id = ${id}`,
    );
  });

export const claimQuestion = (id: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = new Date(yield* Clock.currentTimeMillis);
    return yield* decodeQuestions(
      yield* sql`delete from apps_host_questions where id = ${id}
        returning id, app, origin, caller, caller_user, caller_organization, resend,
          expires_at <= ${at} as expired`,
    );
  });

const memberToolLists = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table apps_host_list_contents (
    deployment text not null references apps_host_deployments(id) on delete cascade,
    digest text not null,
    tools jsonb not null,
    instructions text,
    tool_count integer not null,
    bytes integer not null,
    created_at timestamp with time zone not null default now(),
    used_at timestamp with time zone not null default now(),
    primary key (deployment, digest)
  )`;
  yield* sql`create table apps_host_per_member (
    deployment text primary key references apps_host_deployments(id) on delete cascade,
    since timestamp with time zone not null default now()
  )`;
  yield* sql`create table apps_host_member_lists (
    deployment text not null references apps_host_deployments(id) on delete cascade,
    member text not null,
    digest text not null,
    ttl_ms bigint,
    listed_at timestamp with time zone not null,
    refreshed_at timestamp with time zone,
    used_at timestamp with time zone not null default now(),
    primary key (deployment, member)
  )`;
});

const memberListLinks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table apps_host_member_lists add column links text not null default ''`;
});

const memberListTotal = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table apps_host_list_contents add column listed_total integer`;
});

const deployAttempts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table apps_host_deploy_attempts (
    owner text not null,
    at_ms bigint not null
  )`;
  yield* sql`create index apps_host_deploy_attempts_owner
    on apps_host_deploy_attempts (owner, at_ms)`;
});

export const admitDeployAttempt = (owner: string, nowMs: number, perHour: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`select pg_advisory_xact_lock(hashtext(${owner}))`;
        yield* sql`delete from apps_host_deploy_attempts
          where owner = ${owner} and at_ms <= ${nowMs - 3_600_000}`;
        const [counted] = yield* sql<{
          readonly attempts: number | string;
          readonly oldest: number | string | null;
        }>`select count(*) as attempts, min(at_ms) as oldest
          from apps_host_deploy_attempts where owner = ${owner}`;
        const attempts = Number(counted?.attempts ?? 0);
        if (attempts >= perHour)
          return { admitted: false, oldestMs: Number(counted?.oldest ?? nowMs) } as const;
        yield* sql`insert into apps_host_deploy_attempts (owner, at_ms) values (${owner}, ${nowMs})`;
        return { admitted: true } as const;
      }),
    );
  });

const icons = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table apps_host_icons (
    deployment text not null references apps_host_deployments(id) on delete cascade,
    hash text not null,
    mime text not null,
    bytes bytea not null,
    app_position integer,
    primary key (deployment, hash)
  )`;
  yield* sql`create index apps_host_icons_hash on apps_host_icons (hash)`;
});

export const storeIcons = (
  deployment: string,
  icons: ReadonlyArray<{
    readonly hash: string;
    readonly mimeType: string;
    readonly bytes: Uint8Array;
  }>,
  appOrder: ReadonlyArray<AppIconEntry> = [],
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const icon of icons) {
      const position = appOrder.findIndex((entry) => entry.hash === icon.hash);
      const app = position === -1 ? null : position;
      const theme = appOrder[position]?.theme ?? null;
      yield* sql`insert into apps_host_icons (deployment, hash, mime, bytes, app_position, app_theme)
        values (${deployment}, ${icon.hash}, ${icon.mimeType}, ${icon.bytes}, ${app}, ${theme})
        on conflict (deployment, hash) do update
          set app_position = excluded.app_position, app_theme = excluded.app_theme`;
    }
  });

export const readAppIcons = (deployments: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const byDeployment = new Map<string, Array<AppIconEntry>>();
    if (deployments.length === 0) return byDeployment;
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      readonly deployment: string;
      readonly hash: string;
      readonly app_theme: string | null;
    }>`
      select deployment, hash, app_theme from apps_host_icons
      where deployment in ${sql.in(deployments)} and app_position is not null
      order by deployment, app_position`;
    for (const row of rows)
      byDeployment.set(row.deployment, [
        ...(byDeployment.get(row.deployment) ?? []),
        {
          hash: row.hash,
          ...(row.app_theme === "light" || row.app_theme === "dark"
            ? { theme: row.app_theme }
            : {}),
        },
      ]);
    return byDeployment;
  });

export const readIconBytes = (deployment: string, hashes: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const found = new Map<string, { readonly mime: string; readonly bytes: Uint8Array }>();
    if (hashes.length === 0) return found;
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      readonly hash: string;
      readonly mime: string;
      readonly bytes: Uint8Array;
    }>`
      select hash, mime, bytes from apps_host_icons
      where deployment = ${deployment} and hash in ${sql.in(hashes)}`;
    for (const row of rows) found.set(row.hash, { mime: row.mime, bytes: row.bytes });
    return found;
  });

export const readIcon = (hash: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly mime: string; readonly bytes: Uint8Array }>`
      select mime, bytes from apps_host_icons where hash = ${hash} limit 1`;
    return rows[0];
  });

const listUnavailable = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table apps_host_list_contents add column unavailable jsonb`;
  yield* sql`alter table apps_host_deployments add column unavailable jsonb`;
});

const linksOutliveAccounts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table apps_host_account_links
    drop constraint apps_host_account_links_account_fkey`;
  yield* sql`alter table apps_host_account_links add column label text, add column external_id text`;
  yield* sql`update apps_host_account_links l set label = a.label
    from executor_accounts a where a.id = l.account`;
  yield* sql`update apps_host_account_links l set external_id = c.info ->> 'externalId'
    from apps_host_account_checks c where c.app = l.app and c.account = l.account`;
});

const mcpGrants = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table apps_host_mcp_grants (
    grant_id text primary key,
    app text not null,
    slug text not null,
    created_at timestamp with time zone not null default now()
  )`;
  yield* sql`create index apps_host_mcp_grants_app on apps_host_mcp_grants (app)`;
});

const iconTheme = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table apps_host_icons
    add column app_theme text check (app_theme in ('light', 'dark'))`;
});

const migrateAppsHostTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table if not exists apps_host_migrations (
    migration_id integer primary key,
    created_at timestamp with time zone not null default now(),
    name text not null
  )`;
  yield* Migrator.make({})({
    table: "apps_host_migrations",
    loader: Migrator.fromRecord({
      "1_deployments": deployments,
      "2_deployment_status": deploymentStatus,
      "4_format_claims": formatClaims,
      "5_listing_freshness": listingFreshness,
      "6_setup_state": setupState,
      "7_approvals": approvals,
      "8_questions": questions,
      "9_approval_issuer": approvalIssuer,
      "10_approval_origin": approvalOrigin,
      "11_accounts": accountTables,
      "12_account_use_caller": accountUseCaller,
      "13_account_event_last_attempt": accountEventLastAttempt,
      "14_member_tool_lists": memberToolLists,
      "15_member_list_links": memberListLinks,
      "16_member_list_total": memberListTotal,
      "17_account_check_kind": accountCheckKind,
      "18_many_links": manyLinks,
      "19_list_unavailable": listUnavailable,
      "20_account_use_call": accountUseCall,
      "21_icons": icons,
      "22_account_event_sequence": accountEventSequence,
      "23_links_outlive_accounts": linksOutliveAccounts,
      "24_mcp_grants": mcpGrants,
      "25_deploy_attempts": deployAttempts,
      "26_icon_theme": iconTheme,
      "27_approval_revision": approvalRevision,
    }),
  });
});

export const appsHostMigrationLockTimeout = "5s";

export const migrateAppsHost = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql.onDialectOrElse({
        pg: () => sql`select set_config('lock_timeout', ${appsHostMigrationLockTimeout}, true)`,
        orElse: () => Effect.void,
      });
      yield* migrateAppsHostTables;
    }),
  );
});

export const McpToolUi = Schema.Struct({
  resourceUri: Schema.String,
  visibility: Schema.optionalKey(Schema.Array(Schema.Literals(["model", "app"]))),
});
export type McpToolUi = typeof McpToolUi.Type;

export const McpTool = Schema.Struct({
  name: Schema.String,
  title: Schema.optionalKey(Schema.String),
  description: Schema.String,
  inputSchema: Schema.Record(Schema.String, Schema.Json),
  outputSchema: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  readOnly: Schema.Boolean,
  approval: Schema.optionalKey(Schema.Literal("per-call")),
  revision: Schema.optionalKey(Schema.String),
  perTool: Schema.optionalKey(Schema.Literal(true)),
  ui: Schema.optionalKey(McpToolUi),
  icons: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        hash: Schema.String,
        mimeType: Schema.String,
        sizes: Schema.optionalKey(Schema.Array(Schema.String)),
        theme: Schema.optionalKey(Schema.Literals(["light", "dark"])),
      }),
    ),
  ),
});
export type McpTool = typeof McpTool.Type;

export const StoredSkill = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  files: Schema.Record(Schema.String, Schema.String),
});
export type StoredSkill = typeof StoredSkill.Type;

export const ActiveDeployment = Schema.Struct({
  app: Schema.String,
  id: Schema.String,
  owner: Schema.String,
  build: Schema.String,
  source_commit: Schema.NullOr(Schema.String),
  instructions: Schema.NullOr(Schema.String),
  unavailable: Schema.NullOr(Schema.Array(UnavailablePart)),
  skills: Schema.Array(StoredSkill),
  mcp_path: Schema.NullOr(Schema.String),
  public_paths: Schema.Array(Schema.String),
  tools_ttl_ms: Schema.NullOr(Schema.Number),
  listed_at: Schema.NullOr(Schema.Date),
  refreshed_at: Schema.NullOr(Schema.Date),
  needs_setup: Schema.NullOr(
    Schema.Struct({
      reason: Schema.String,
      message: Schema.String,
      settings: Schema.Array(Schema.String),
    }),
  ),
  created_at: Schema.Date,
  description: Schema.NullOr(Schema.Unknown),
  per_member: Schema.Boolean,
  deploying: Schema.Boolean,
});
export type ActiveDeployment = typeof ActiveDeployment.Type;

const Json = Schema.fromJsonString(Schema.Unknown);
const parsed = (value: unknown) =>
  typeof value === "string" ? Schema.decodeUnknownSync(Json)(value) : value;

const decodeActive = Schema.decodeUnknownEffect(Schema.Array(ActiveDeployment));

const ActiveId = Schema.Struct({ app: Schema.String, deployment: Schema.String });
export type ActiveId = typeof ActiveId.Type;

export const readActiveIds = (apps: ReadonlyArray<string> | "all") =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql`select a.app, a.deployment from apps_host_active a
      join executor_apps e on e.id = a.app and e.active_deployment is null
      where ${apps === "all" ? sql`true` : apps.length === 0 ? sql`false` : sql`a.app in ${sql.in(apps)}`}`;
    return yield* Schema.decodeUnknownEffect(Schema.Array(ActiveId))(rows);
  });

export const readActive = (apps: ReadonlyArray<string> | "all") =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql`select d.app, d.id, d.owner, d.build, d.source_commit,
        d.instructions, d.unavailable, d.skills, d.mcp_path,
        coalesce(d.description -> 'publicPaths', '[]'::jsonb) as public_paths, d.created_at,
        d.tools_ttl_ms, d.listed_at, d.refreshed_at, d.needs_setup, d.description,
        exists (select 1 from apps_host_per_member p where p.deployment = d.id) as per_member,
        exists (select 1 from apps_host_deployments n where n.app = d.app
          and n.status = 'pending' and n.created_at > d.created_at) as deploying
      from apps_host_active a join apps_host_deployments d on d.id = a.deployment
      join executor_apps e on e.id = a.app and e.active_deployment is null
      where ${apps === "all" ? sql`true` : apps.length === 0 ? sql`false` : sql`a.app in ${sql.in(apps)}`}`;
    return yield* decodeActive(
      rows.map((row) => ({
        ...row,
        unavailable: row.unavailable === null ? null : parsed(row.unavailable),
        skills: parsed(row.skills),
        public_paths: parsed(row.public_paths),
        needs_setup: row.needs_setup === null ? null : parsed(row.needs_setup),
        description: row.description === null ? null : parsed(row.description),
        tools_ttl_ms: row.tools_ttl_ms === null ? null : Number(row.tools_ttl_ms),
        listed_at:
          row.listed_at === null
            ? null
            : row.listed_at instanceof Date
              ? row.listed_at
              : new Date(String(row.listed_at)),
        refreshed_at:
          row.refreshed_at === null
            ? null
            : row.refreshed_at instanceof Date
              ? row.refreshed_at
              : new Date(String(row.refreshed_at)),
        created_at:
          row.created_at instanceof Date ? row.created_at : new Date(String(row.created_at)),
        per_member: row.per_member === true || row.per_member === "t",
        deploying: row.deploying === true || row.deploying === "t",
      })),
    );
  });

const decodeTools = Schema.decodeUnknownEffect(Schema.Array(McpTool));
const decodeTool = Schema.decodeUnknownEffect(Schema.NullOr(McpTool));

export const readListedTools = (deployment: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql`select d.tools from apps_host_deployments d
      where d.id = ${deployment}`;
    const row = rows[0];
    return row === undefined ? [] : yield* decodeTools(parsed(row.tools));
  });

export const readListedTool = (deployment: string, name: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql`select jsonb_path_query_first(d.tools, '$[*] ? (@.name == $name)',
        jsonb_build_object('name', ${name}::text)) as tool
      from apps_host_deployments d where d.id = ${deployment}`;
    const tool = rows[0]?.tool;
    return tool === undefined || tool === null
      ? undefined
      : ((yield* decodeTool(parsed(tool))) ?? undefined);
  });

const PageTools = Schema.Struct({
  app: Schema.String,
  deployment: Schema.String,
  tools: Schema.Array(McpTool),
});
export type PageTools = typeof PageTools.Type;
const decodePageTools = Schema.decodeUnknownEffect(Schema.Array(PageTools));

export const readPageTools = (apps: ReadonlyArray<string> | "all") =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql`select a.app, d.id as deployment,
        jsonb_path_query_array(d.tools, '$[*] ? (exists(@.ui))') as tools
      from apps_host_active a join apps_host_deployments d on d.id = a.deployment
      join executor_apps e on e.id = a.app and e.active_deployment is null
      where jsonb_path_exists(d.tools, '$[*] ? (exists(@.ui))')
        and ${apps === "all" ? sql`true` : apps.length === 0 ? sql`false` : sql`a.app in ${sql.in(apps)}`}`;
    return yield* decodePageTools(rows.map((row) => ({ ...row, tools: parsed(row.tools) })));
  });

export const recordPending = (row: {
  readonly id: string;
  readonly app: string;
  readonly owner: string;
  readonly build: string;
  readonly sourceCommit: string | null;
  readonly skills: ReadonlyArray<StoredSkill>;
  readonly createdAt: Date;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* lockApp(row.app);
        yield* sql`insert into apps_host_deployments
          (id, app, owner, build, source_commit, description, tools, skills, created_at, status)
          values (${row.id}, ${row.app}, ${row.owner}, ${row.build}, ${row.sourceCommit},
            '{}'::jsonb, '[]'::jsonb, ${JSON.stringify(row.skills)}::jsonb, ${row.createdAt},
            'pending')`;
      }),
    );
  });

export const retainPageBuilds = <E>(
  app: string,
  kept: ReadonlyArray<string>,
  inFlightSince: Date,
  retain: (app: string, builds: ReadonlyArray<string>) => Effect.Effect<void, E>,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* lockApp(app);
        const rows = yield* sql<{ readonly build: string }>`select build
          from apps_host_deployments where app = ${app}
            and (status = 'active' or (status <> 'superseded' and created_at > ${inFlightSince}))`;
        yield* retain(app, [...new Set([...kept, ...rows.map((row) => row.build)])]);
      }),
    );
  });

export const markFailed = (id: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql`update apps_host_deployments set status = 'failed' where id = ${id} and status = 'pending'`,
  ).pipe(Effect.asVoid);

export const recordActivation = (row: {
  readonly id: string;
  readonly app: string;
  readonly description: unknown;
  readonly mcpPath: string | null;
  readonly tools: ReadonlyArray<McpTool>;
  readonly instructions: string | null;
  readonly unavailable: ReadonlyArray<UnavailablePart> | null;
  readonly ttlMs: number | null;
  readonly listedAt: Date | null;
  readonly needsSetup: StartFailure | null;
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        const [owner] = yield* lockApp(row.app);
        if (owner !== undefined && owner.active_deployment !== null)
          return yield* new FormatTaken({ app: row.app, format: "today" });
        yield* sql`update apps_host_deployments set status = 'superseded'
          where app = ${row.app} and status = 'active' and id <> ${row.id}`;
        yield* sql`update apps_host_deployments set status = 'active',
            description = ${JSON.stringify(row.description)}::jsonb, mcp_path = ${row.mcpPath},
            tools = ${JSON.stringify(row.tools)}::jsonb, instructions = ${row.instructions},
            unavailable = ${unavailableJson(row.unavailable)}::jsonb,
            tools_ttl_ms = ${row.ttlMs}, listed_at = ${row.listedAt}, refreshed_at = null,
            needs_setup = ${row.needsSetup === null ? null : JSON.stringify(row.needsSetup)}::jsonb
          where id = ${row.id}`;
        yield* sql`insert into apps_host_active (app, deployment) values (${row.app}, ${row.id})
          on conflict (app) do update set deployment = excluded.deployment`;
      }),
    );
  });

export const PendingDeployment = Schema.Struct({
  id: Schema.String,
  app: Schema.String,
  owner: Schema.String,
  build: Schema.String,
  created_at: Schema.Date,
});
export type PendingDeployment = typeof PendingDeployment.Type;

export const readPending = (app: string | "all") =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql`select id, app, owner, build, created_at from apps_host_deployments
      where status = 'pending' and ${app === "all" ? sql`true` : sql`app = ${app}`}
      order by created_at`;
    return yield* Schema.decodeUnknownEffect(Schema.Array(PendingDeployment))(
      rows.map((row) => ({
        ...row,
        created_at:
          row.created_at instanceof Date ? row.created_at : new Date(String(row.created_at)),
      })),
    );
  });

export const forgetApp = (app: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`delete from apps_host_active where app = ${app}`;
        yield* sql`delete from apps_host_deployments where app = ${app}`;
      }),
    );
  });

export const liveBuilds = Effect.flatMap(
  SqlClient.SqlClient,
  (sql) => sql<{ readonly build: string }>`select build from apps_host_deployments
    where status in ('pending', 'active')`,
).pipe(Effect.map((rows) => rows.map((row) => row.build)));

export const markPerMember = (deployment: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`insert into apps_host_per_member (deployment) values (${deployment})
      on conflict (deployment) do nothing`,
  ).pipe(Effect.asVoid);

export const unmarkPerMember = (deployment: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`delete from apps_host_per_member where deployment = ${deployment}`,
  ).pipe(Effect.asVoid);

const MemberListRow = Schema.Struct({
  digest: Schema.String,
  tools: Schema.Array(McpTool),
  instructions: Schema.NullOr(Schema.String),
  unavailable: Schema.NullOr(Schema.Array(UnavailablePart)),
  listed_total: Schema.NullOr(Schema.Number),
  ttl_ms: Schema.NullOr(Schema.Number),
  listed_at: Schema.Date,
  refreshed_at: Schema.NullOr(Schema.Date),
  links: Schema.String,
  touch_needed: Schema.Boolean,
});
export type MemberListRow = typeof MemberListRow.Type;

const MemberToolRow = Schema.Struct({
  digest: Schema.String,
  unavailable: Schema.NullOr(Schema.Array(UnavailablePart)),
  ttl_ms: Schema.NullOr(Schema.Number),
  listed_at: Schema.Date,
  links: Schema.String,
  touch_needed: Schema.Boolean,
});

const dateOf = (value: unknown) => (value instanceof Date ? value : new Date(String(value)));

export const memberLinks = (app: string, userId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql`select l.name, l.account, a.credential_generation
      from apps_host_account_links l join executor_accounts a on a.id = l.account
      where l.app = ${app} and l.state = 'linked'
        and (l.owner_kind = 'app' or l.user_id = ${userId})
      order by l.name, l.owner_kind, l.account`;
    return rows.map((row) => ({
      name: String(row.name),
      stamp: `${String(row.name)}=${String(row.account)}@${String(row.credential_generation)}`,
    }));
  });

export const readMemberList = (deployment: string, member: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql`select m.digest, c.tools, c.instructions, c.unavailable, c.listed_total,
        m.ttl_ms,
        m.listed_at,
        m.refreshed_at, m.links,
        (m.used_at < now() - interval '1 minute'
          or c.used_at < now() - interval '1 minute') as touch_needed
      from apps_host_member_lists m
      join apps_host_list_contents c on c.deployment = m.deployment and c.digest = m.digest
      where m.deployment = ${deployment} and m.member = ${member}`;
    const row = rows[0];
    if (row === undefined) return undefined;
    return yield* Schema.decodeUnknownEffect(MemberListRow)({
      ...row,
      tools: parsed(row.tools),
      unavailable: row.unavailable === null ? null : parsed(row.unavailable),
      listed_total: row.listed_total === null ? null : Number(row.listed_total),
      ttl_ms: row.ttl_ms === null ? null : Number(row.ttl_ms),
      listed_at: dateOf(row.listed_at),
      refreshed_at: row.refreshed_at === null ? null : dateOf(row.refreshed_at),
      touch_needed: row.touch_needed === true || row.touch_needed === "t",
    });
  });

export const readMemberTool = (deployment: string, member: string, name: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql`select m.digest, c.unavailable, m.ttl_ms, m.listed_at, m.links,
        (m.used_at < now() - interval '1 minute'
          or c.used_at < now() - interval '1 minute') as touch_needed,
        jsonb_path_query_first(c.tools, '$[*] ? (@.name == $name)',
          jsonb_build_object('name', ${name}::text)) as tool
      from apps_host_member_lists m
      join apps_host_list_contents c on c.deployment = m.deployment and c.digest = m.digest
      where m.deployment = ${deployment} and m.member = ${member}`;
    const row = rows[0];
    if (row === undefined) return undefined;
    const meta = yield* Schema.decodeUnknownEffect(MemberToolRow)({
      digest: row.digest,
      unavailable: row.unavailable === null ? null : parsed(row.unavailable),
      ttl_ms: row.ttl_ms === null ? null : Number(row.ttl_ms),
      listed_at: dateOf(row.listed_at),
      links: row.links,
      touch_needed: row.touch_needed === true || row.touch_needed === "t",
    });
    const tool =
      row.tool === undefined || row.tool === null
        ? undefined
        : ((yield* decodeTool(parsed(row.tool))) ?? undefined);
    return { ...meta, tool };
  });

const underDeploymentMemberListLock = <A, E, R>(
  deployment: string,
  change: (sql: SqlClient.SqlClient) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`select pg_advisory_xact_lock(hashtext(${`apps-host-member-lists:${deployment}`}))`;
        return yield* change(sql);
      }),
    );
  });

export const writeMemberList = (row: {
  readonly deployment: string;
  readonly member: string;
  readonly digest: string;
  readonly tools: ReadonlyArray<McpTool>;
  readonly instructions: string | null;
  readonly unavailable: ReadonlyArray<UnavailablePart> | null;
  readonly listedTotal: number | null;
  readonly ttlMs: number | null;
  readonly bytes: number;
  readonly listedAt: Date;
  readonly links: string;
  readonly betweenForTest?: Effect.Effect<void> | undefined;
}) =>
  underDeploymentMemberListLock(row.deployment, (sql) =>
    Effect.gen(function* () {
      const existing = yield* sql`select 1 from apps_host_list_contents
      where deployment = ${row.deployment} and digest = ${row.digest}`;
      if (existing.length === 0)
        yield* sql`insert into apps_host_list_contents
          (deployment, digest, tools, instructions, tool_count, bytes, listed_total, unavailable)
        values (${row.deployment}, ${row.digest}, ${JSON.stringify(row.tools)}::jsonb,
          ${row.instructions}, ${row.tools.length}, ${row.bytes}, ${row.listedTotal},
          ${unavailableJson(row.unavailable)}::jsonb)
        on conflict (deployment, digest) do update set used_at = now()`;
      else
        yield* sql`update apps_host_list_contents set used_at = now()
        where deployment = ${row.deployment} and digest = ${row.digest}`;
      if (row.betweenForTest !== undefined) yield* row.betweenForTest;
      yield* sql`insert into apps_host_member_lists
        (deployment, member, digest, ttl_ms, listed_at, refreshed_at, links)
      values (${row.deployment}, ${row.member}, ${row.digest}, ${row.ttlMs}, ${row.listedAt}, null,
        ${row.links})
      on conflict (deployment, member) do update set digest = excluded.digest,
        ttl_ms = excluded.ttl_ms, listed_at = excluded.listed_at, refreshed_at = null,
        links = excluded.links, used_at = now()
      where apps_host_member_lists.listed_at <= excluded.listed_at`;
      return { newContents: existing.length === 0 };
    }),
  );

export const claimMemberRefresh = (deployment: string, member: string, everyMs: number) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`update apps_host_member_lists set refreshed_at = now()
      where deployment = ${deployment} and member = ${member}
        and (refreshed_at is null or refreshed_at < now() - (${everyMs} * interval '1 millisecond'))
      returning member`,
  ).pipe(Effect.map((rows) => rows.length > 0));

export const touchMemberList = (deployment: string, member: string, digest: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`update apps_host_member_lists set used_at = now()
      where deployment = ${deployment} and member = ${member}
        and used_at < now() - interval '1 minute'`;
    yield* sql`update apps_host_list_contents set used_at = now()
      where deployment = ${deployment} and digest = ${digest}
        and used_at < now() - interval '1 minute'`;
  });

export const evictMemberLists = (
  deployment: string,
  limits: {
    readonly listsPerDeployment: number;
    readonly bytesPerDeployment: number;
    readonly membersPerDeployment: number;
  },
) =>
  underDeploymentMemberListLock(deployment, (sql) =>
    Effect.gen(function* () {
      const members = yield* sql`delete from apps_host_member_lists
      where deployment = ${deployment} and member in (
        select member from apps_host_member_lists where deployment = ${deployment}
        order by used_at desc, member offset ${limits.membersPerDeployment})
      returning member`;
      const over = yield* sql`select digest from (
        select digest,
          row_number() over (order by used_at desc, digest) as place,
          sum(bytes) over (order by used_at desc, digest rows unbounded preceding) as held
        from apps_host_list_contents where deployment = ${deployment}) ranked
      where place > 1 and (place > ${limits.listsPerDeployment} or held > ${limits.bytesPerDeployment})`;
      const overDigests = over.map((row) => String(row.digest));
      const pointed =
        overDigests.length === 0
          ? []
          : yield* sql`delete from apps_host_member_lists
            where deployment = ${deployment} and digest in ${sql.in(overDigests)}
            returning member`;
      const dropped = yield* sql`delete from apps_host_list_contents c
      where c.deployment = ${deployment} and not exists (
        select 1 from apps_host_member_lists m
        where m.deployment = c.deployment and m.digest = c.digest)
      returning digest`;
      return {
        members: members.length + pointed.length,
        digests: dropped.map((row) => String(row.digest)),
      };
    }),
  );

export const listContentsExist = (deployment: string, digest: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`select 1 from apps_host_list_contents
      where deployment = ${deployment} and digest = ${digest}`,
  ).pipe(Effect.map((rows) => rows.length > 0));
