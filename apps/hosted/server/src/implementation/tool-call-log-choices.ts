import type { Statement } from "effect/sql";
import { toolCallFilterChoices } from "../contracts/tool-call-log.ts";

export interface ChoiceScope {
  readonly organization: string;
  readonly since: string;
}

const latestSources = (sql: Statement.Constructor, { organization }: ChoiceScope) => {
  const columns = sql`source, source_id, source_name, user_id, user_name, started_at`;
  return sql`latest_sources as (
    (select ${columns} from hosted_tool_calls
      where organization_id = ${organization} and source_id is not null
      order by source_id, started_at desc limit 1)
    union all
    select next.* from latest_sources seen cross join lateral (
      select ${columns} from hosted_tool_calls
      where organization_id = ${organization} and source_id > seen.source_id
      order by source_id, started_at desc limit 1) next
  )`;
};

const dashboardLookback = 50;

// external: with user_id = Postgres may follow started_at alone, and reads the whole log for a member
// who has few calls. Bounded on both sides, only the index on user_id gives the order. That reads
// all of a member's calls when few of them are recent, so only a host with a small log asks for it.
const callsOfMember = (sql: Statement.Constructor, scope: ChoiceScope, smallLog: boolean) =>
  smallLog
    ? sql`user_id >= m."userId" and user_id <= m."userId"
            and started_at >= ${scope.since}::timestamptz
          order by user_id, started_at desc`
    : sql`user_id = m."userId" and started_at >= ${scope.since}::timestamptz
          order by started_at desc`;

export const memberChoices = (sql: Statement.Constructor, scope: ChoiceScope, smallLog = false) =>
  sql`with recursive ${latestSources(sql, scope)}, by_source as (
      select user_id, user_name, started_at from latest_sources
      where user_id is not null and started_at >= ${scope.since}::timestamptz
    ), by_member as (
      select m."userId" as user_id, called.user_name, called.started_at
      from member m cross join lateral (
        select recent.user_name, recent.started_at from (
          select organization_id, user_name, started_at from hosted_tool_calls
          where ${callsOfMember(sql, scope, smallLog)} limit ${dashboardLookback}) recent
        where recent.organization_id = ${scope.organization}
        order by recent.started_at desc limit 1) called
      where m."organizationId" = ${scope.organization}
    ), called as (
      select distinct on (user_id) user_id, user_name, started_at
      from (select * from by_source union all select * from by_member) calls
      order by user_id, started_at desc
    )
    select called.user_id as id, called.user_name as name,
      case when m.id is null then null else u.email end as email,
      case when m.id is null then null else u.image end as image
    from called left join "user" u on u.id = called.user_id
    left join member m on m."organizationId" = ${scope.organization} and m."userId" = called.user_id
    order by called.started_at desc limit ${toolCallFilterChoices}`;

export const agentChoices = (sql: Statement.Constructor, scope: ChoiceScope, user: string | null) =>
  sql`with recursive ${latestSources(sql, scope)}
    select a.source, a.source_id as id, a.source_name as name,
      (select oc.icon from "mcpGrant" g join "oauthClient" oc on oc."clientId" = g."clientId"
        where a.source = 'agent' and g.id = a.source_id) as icon
    from latest_sources a
    where a.started_at >= ${scope.since}::timestamptz
      ${user === null ? sql`` : sql`and a.user_id = ${user}`}
    order by a.started_at desc limit ${toolCallFilterChoices}`;

export const appChoices = (sql: Statement.Constructor, { organization, since }: ChoiceScope) =>
  sql`with recursive latest_tools as (
      (select app_id, tool, started_at from hosted_tool_calls
        where organization_id = ${organization}
        order by app_id, tool, started_at desc limit 1)
      union all
      select next.* from latest_tools seen cross join lateral (
        select * from (
          (select app_id, tool, started_at from hosted_tool_calls
            where organization_id = ${organization} and app_id = seen.app_id and tool > seen.tool
            order by tool, started_at desc limit 1)
          union all
          (select app_id, tool, started_at from hosted_tool_calls
            where organization_id = ${organization} and app_id = seen.app_id
              and seen.tool is not null and tool is null
            order by tool, started_at desc limit 1)
          union all
          (select app_id, tool, started_at from hosted_tool_calls
            where organization_id = ${organization} and app_id > seen.app_id
            order by app_id, tool, started_at desc limit 1)
        ) candidates order by app_id, tool limit 1) next
    ), latest as (
      select distinct on (app_id) app_id, tool, started_at from latest_tools
      where started_at >= ${since}::timestamptz
      order by app_id, started_at desc
    )
    select latest.app_id as id, named.app_name as name
    from latest cross join lateral (
      select c.app_name from hosted_tool_calls c
      where c.organization_id = ${organization} and c.app_id = latest.app_id
        and c.tool is not distinct from latest.tool and c.started_at = latest.started_at
      limit 1) named
    order by latest.started_at desc limit ${toolCallFilterChoices}`;

export const connectionChoices = (
  sql: Statement.Constructor,
  { organization, since }: ChoiceScope,
) =>
  sql`with recursive latest_connections as (
      (select connection_id, connection_name, started_at from hosted_tool_calls
        where organization_id = ${organization} and connection_id is not null
        order by connection_id, started_at desc limit 1)
      union all
      select next.* from latest_connections seen cross join lateral (
        select connection_id, connection_name, started_at from hosted_tool_calls
        where organization_id = ${organization} and connection_id > seen.connection_id
        order by connection_id, started_at desc limit 1) next
    )
    select connection_id as id, connection_name as name from latest_connections
    where started_at >= ${since}::timestamptz
    order by started_at desc limit ${toolCallFilterChoices}`;

export const ownChoices = (
  sql: Statement.Constructor,
  { organization, since }: ChoiceScope,
  user: string,
) => {
  const own = sql`c.organization_id = ${organization} and c.user_id = ${user}
    and c.started_at >= ${since}::timestamptz`;
  return {
    members: sql`select u.id, called.user_name as name, u.email, u.image
      from "user" u cross join lateral (
        select c.user_name from hosted_tool_calls c where ${own}
        order by c.started_at desc limit 1) called
      where u.id = ${user}`,
    apps: sql`select c.app_id as id,
        (array_agg(c.app_name order by c.started_at desc))[1] as name
      from hosted_tool_calls c where ${own}
      group by c.app_id order by max(c.started_at) desc limit ${toolCallFilterChoices}`,
    connections: sql`select c.connection_id as id,
        (array_agg(c.connection_name order by c.started_at desc))[1] as name
      from hosted_tool_calls c where ${own} and c.connection_id is not null
      group by c.connection_id order by max(c.started_at) desc limit ${toolCallFilterChoices}`,
  };
};
