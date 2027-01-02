import { Array as Arr, Clock, Effect, Schema } from "effect";
import type { SqlClient, Statement } from "effect/sql";
import type { SqlError } from "effect/sql/SqlError";
import {
  Json,
  StorageError,
  type AppId,
  VersionId,
  type OwnerId,
  ToolName,
} from "../contracts/shared.ts";
import { ToolRouter, ToolSearchListing, type ToolSearchScope } from "../contracts/tools.ts";
import { query, type Query } from "./database.ts";
import { StoredTool } from "./listing-json.ts";

export interface SearchListingRow {
  readonly listing: ToolSearchListing;
  readonly owner: OwnerId;
  readonly app: AppId;
  readonly version: VersionId;
  readonly target: string;
  readonly at: number;
  readonly digest: string;
  readonly routers: ReadonlyArray<ToolRouter>;
}

export interface SearchToolRow {
  readonly name: ToolName;
  readonly readOnly: boolean;
  readonly terms: ReadonlyArray<string>;
  readonly signature: string;
  readonly tool: StoredTool;
  readonly definitions: ReadonlyArray<number>;
}

export interface RankedTarget {
  readonly listing: ToolSearchListing;
  readonly app: AppId;
  readonly target: string;
  readonly labels: ReadonlyArray<string>;
  readonly scopes: ReadonlyArray<ToolSearchScope>;
  readonly below?: string | undefined;
}

const Kept = Schema.Struct({
  at: Schema.Number,
  digest: Schema.String,
  superseded: Schema.NullOr(Schema.Number),
});
const KeptListing = Schema.Struct({ ...Kept.fields, routers: Schema.Array(ToolRouter) });
const KeptOf = Schema.Struct({
  ...KeptListing.fields,
  listing: Schema.String,
  target: Schema.NullOr(Schema.String),
});
const Listed = Schema.Struct({ listing: Schema.String });
const Renewal = Schema.Struct({ current: Schema.Boolean, expired: Schema.Boolean });
const Ranked = Schema.Struct({
  total: Schema.Int,
  missing: Schema.Array(Schema.Int),
  items: Schema.Array(
    Schema.Struct({
      target: Schema.Int,
      ordinals: Schema.Array(Schema.Int),
      listing: Schema.String,
      tool: StoredTool,
    }),
  ),
  routers: Schema.Array(Schema.Tuple([Schema.String, ToolRouter])),
  definitions: Schema.Array(Schema.Tuple([Schema.String, Schema.Int, Json])),
});
export type RankedPage = typeof Ranked.Type;
const OutlinedInput = Schema.Struct({
  properties: Schema.NullOr(Schema.Array(Schema.String)),
  required: Schema.NullOr(Json),
});
export type OutlinedInput = typeof OutlinedInput.Type;
const Outlined = Schema.Struct({
  target: Schema.Int,
  version: VersionId,
  total: Schema.Int,
  appDescription: Schema.NullOr(Schema.String),
  tools: Schema.Array(
    Schema.Struct({
      name: ToolName,
      readOnly: Schema.Boolean,
      ...OutlinedInput.fields,
      accountInput: Schema.NullOr(OutlinedInput),
    }),
  ),
});
export type OutlinedTarget = typeof Outlined.Type;

const batchRows = 500;
const batchChars = 1_000_000;

export const searchReadBytes = 4 * 1024 * 1024;
const newestListingsPerApp = 8;

export const supersededRetentionMillis = 60 * 60_000;

const BM25 = { k1: 1.2, b: 0.75 } as const;

export const makeToolSearchStore = (sql: SqlClient.SqlClient) => {
  const keysOf = (properties: Statement.Fragment) =>
    sql`case when json_typeof(${properties}) = 'object' then
      (select coalesce(json_agg(p.key order by p.at), '[]'::json)
        from json_object_keys(${properties}) with ordinality as p(key, at)) end`;
  const failed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.mapError(() => new StorageError()));
  const inScope = (scope: ToolSearchScope) =>
    sql`(${scope.readOnly ? sql`s.read_only` : sql`false`} or ${
      scope.names.length === 0 ? sql`false` : sql`s.name in ${sql.in(scope.names)}`
    })`;
  const failedRouters = sql`case when strpos(routers::text, '"error"') = 0 then '[]'::json else
      (select coalesce(json_agg(r.router order by r.at), '[]'::json)
        from json_array_elements(routers) with ordinality as r(router, at)
        where r.router->'error' is not null) end as routers`;
  const targets = (input: ReadonlyArray<RankedTarget>) => ({
    values: sql.csv(
      input.map(
        (target, index) =>
          sql`(${index}::int, ${target.listing}::text, ${target.app}::text, ${target.target}::text, ${target.labels.join(" ")}::text, ${target.labels.length}::int)`,
      ),
    ),
    permitted: sql.or(
      input.map((target, index) =>
        sql.and([
          sql`t.ordinal = ${index}`,
          ...target.scopes.map(inScope),
          ...(target.below === undefined
            ? []
            : [sql`(s.name = ${target.below} or starts_with(s.name, ${`${target.below}.`}))`]),
        ]),
      ),
    ),
  });
  const insertBatched = <A, R extends Record<string, unknown>>(
    items: ReadonlyArray<A>,
    encode: (item: A, index: number) => { readonly row: R; readonly chars: number },
    insert: (rows: Arr.NonEmptyReadonlyArray<R>) => Effect.Effect<unknown, SqlError>,
  ) =>
    Effect.gen(function* () {
      let batch: Array<R> = [];
      let chars = 0;
      for (const [index, item] of items.entries()) {
        const encoded = encode(item, index);
        if (
          Arr.isArrayNonEmpty(batch) &&
          (batch.length >= batchRows || chars + encoded.chars > batchChars)
        ) {
          yield* insert(batch);
          batch = [];
          chars = 0;
        }
        batch.push(encoded.row);
        chars += encoded.chars;
      }
      if (Arr.isArrayNonEmpty(batch)) yield* insert(batch);
    });
  const removeRows = (listings: ReadonlyArray<ToolSearchListing>) =>
    Effect.gen(function* () {
      yield* sql`delete from executor_tool_search where listing in ${sql.in(listings)}`;
      yield* sql`delete from executor_tool_search_definitions where listing in ${sql.in(listings)}`;
    });
  const sharing = (row: SearchListingRow) =>
    sql`app = ${row.app} and (target = ${row.target} or target is null)`;
  const turn = (row: SearchListingRow) =>
    sql`pg_advisory_xact_lock(hashtext(${row.app}::text), hashtext(${row.target}::text))`;
  const removeExpired = (row: SearchListingRow, now: number) =>
    Effect.gen(function* () {
      const expired = yield* sql`select listing from executor_tool_search_listings
        where ${sharing(row)} and superseded < ${now - supersededRetentionMillis}
        for update skip locked`.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Listed))),
      );
      if (expired.length === 0) return;
      const listings = expired.map((kept) => ToolSearchListing.make(kept.listing));
      yield* removeRows(listings);
      yield* sql`delete from executor_tool_search_listings where listing in ${sql.in(listings)}`;
    });
  const supersede = (row: SearchListingRow, now: number) =>
    Effect.gen(function* () {
      yield* sql`update executor_tool_search_listings set superseded = ${now}
        where ${sharing(row)} and listing <> ${row.listing} and superseded is null and at < ${row.at}`;
      yield* removeExpired(row, now);
    });
  // external: a transaction keeps one of the few database connections while its client is busy between
  // two statements. Most writes find the same tools again, so one statement records those. It sees the
  // index as it was before its turn, so only a row it has updated is known to be there still.
  const renew = (row: SearchListingRow, now: number) =>
    sql`with turn as materialized (select ${turn(row)} as taken),
        renewed as (
          update executor_tool_search_listings set at = ${row.at}, superseded = null
          from turn
          where listing = ${row.listing} and at < ${row.at} and digest = ${row.digest}
          returning listing),
        revived as (
          update executor_tool_search_listings set superseded = null
          from turn
          where listing = ${row.listing} and at >= ${row.at}
          returning listing),
        retired as (
          update executor_tool_search_listings set superseded = ${now}
          where ${sharing(row)} and listing <> ${row.listing} and superseded is null
            and at < ${row.at} and exists (select 1 from renewed)
          returning listing)
      select exists (select 1 from renewed) or exists (select 1 from revived) as current,
        exists (select 1 from renewed) and exists (
          select 1 from executor_tool_search_listings
          where ${sharing(row)} and listing <> ${row.listing}
            and superseded < ${now - supersededRetentionMillis}) as expired`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Tuple([Renewal]))),
      Effect.map(([renewal]) => renewal),
    );
  const claim = (
    listing: Record<string, unknown> & { readonly listing: ToolSearchListing },
  ): Effect.Effect<typeof Kept.Type | undefined, SqlError | Schema.SchemaError> =>
    Effect.gen(function* () {
      const inserted = yield* sql`insert into executor_tool_search_listings ${sql.insert(listing)}
        on conflict (listing) do nothing returning listing`.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Listed))),
      );
      if (inserted.length > 0) return undefined;
      const [kept] = yield* sql`select at::float8 as at, digest, superseded::float8 as superseded
        from executor_tool_search_listings where listing = ${listing.listing} for update`.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Kept))),
      );
      return kept ?? (yield* claim(listing));
    });
  return {
    listing: (listing: ToolSearchListing, target: string) =>
      sql`select at::float8 as at, digest, superseded::float8 as superseded, ${failedRouters}
        from executor_tool_search_listings where listing = ${listing} and target = ${target}`.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(KeptListing))),
        Effect.map((rows) => rows[0]),
        failed,
      ),
    listings: (
      wanted: ReadonlyArray<{ readonly listing: ToolSearchListing; readonly target: string }>,
    ) =>
      wanted.length === 0
        ? Effect.succeed([])
        : sql`select listing, target, at::float8 as at, digest,
            superseded::float8 as superseded, ${failedRouters}
          from executor_tool_search_listings
          where listing in ${sql.in([...new Set(wanted.map((entry) => entry.listing))])}`.pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(KeptOf))),
            Effect.map((rows) =>
              wanted.map((entry) => {
                const row = rows.find(
                  (candidate) =>
                    candidate.listing === entry.listing && candidate.target === entry.target,
                );
                return row === undefined
                  ? undefined
                  : {
                      at: row.at,
                      digest: row.digest,
                      routers: row.routers,
                      superseded: row.superseded,
                    };
              }),
            ),
            failed,
          ),
    dropListings: (listings: ReadonlyArray<ToolSearchListing>) =>
      Effect.gen(function* () {
        if (listings.length === 0) return;
        yield* removeRows(listings);
        yield* sql`delete from executor_tool_search_listings where listing in ${sql.in(listings)}`;
      }).pipe(failed),
    revive: (listing: ToolSearchListing) =>
      sql`update executor_tool_search_listings set superseded = null
        where listing = ${listing} returning listing`.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Listed))),
        Effect.map((rows) => rows.length > 0),
        failed,
      ),
    write: (
      row: SearchListingRow,
      content: {
        readonly tools: ReadonlyArray<SearchToolRow>;
        readonly definitions: ReadonlyArray<Json>;
      },
    ) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const renewal = yield* renew(row, now);
        if (renewal.current) {
          if (renewal.expired)
            yield* sql`select ${turn(row)}`.pipe(
              Effect.andThen(removeExpired(row, now)),
              sql.withTransaction,
            );
          return;
        }
        yield* Effect.gen(function* () {
          const routers = JSON.stringify(row.routers);
          const listing = {
            listing: row.listing,
            owner: row.owner,
            app: row.app,
            deployment: row.version,
            target: row.target,
            at: row.at,
            digest: row.digest,
            routers,
            superseded: null,
          };
          yield* sql`select ${turn(row)}`;
          const kept = yield* claim(listing);
          if (kept !== undefined) {
            if (kept.at >= row.at) {
              if (kept.superseded !== null)
                yield* sql`update executor_tool_search_listings set superseded = null
                where listing = ${row.listing}`;
              return;
            }
            if (kept.digest === row.digest) {
              yield* sql`update executor_tool_search_listings set at = ${row.at}, superseded = null
              where listing = ${row.listing}`;
              return yield* supersede(row, now);
            }
            yield* sql`update executor_tool_search_listings
            set deployment = ${row.version}, at = ${row.at}, digest = ${row.digest},
              routers = ${routers}, superseded = null
            where listing = ${row.listing}`;
            yield* removeRows([row.listing]);
          }
          yield* insertBatched(
            content.definitions,
            (definition, position) => {
              const json = JSON.stringify(definition);
              return {
                row: {
                  id: `${row.listing}:${position}`,
                  listing: row.listing,
                  position,
                  definition: json,
                },
                chars: json.length,
              };
            },
            (rows) => sql`insert into executor_tool_search_definitions ${sql.insert(rows)}`,
          );
          yield* insertBatched(
            content.tools,
            (tool, index) => {
              const json = JSON.stringify(tool.tool);
              const terms = tool.terms.join(" ");
              return {
                row: {
                  id: `${row.listing}:${index}`,
                  listing: row.listing,
                  name: tool.name,
                  read_only: tool.readOnly,
                  terms,
                  length: tool.terms.length,
                  signature: tool.signature,
                  tool: json,
                  definitions: JSON.stringify(tool.definitions),
                },
                chars: json.length + terms.length,
              };
            },
            (rows) => sql`insert into executor_tool_search ${sql.insert(rows)}`,
          );
          yield* supersede(row, now);
        }).pipe(sql.withTransaction);
      }).pipe(failed),
    outline: (input: {
      readonly targets: ReadonlyArray<RankedTarget>;
      readonly tools: number;
      readonly described: number;
      readonly appDescription?: number | undefined;
    }) =>
      input.targets.length === 0
        ? Effect.succeed([])
        : Effect.gen(function* () {
            const { values, permitted } = targets(input.targets);
            // external: Postgres fails to take apart json holding an escaped NUL or half a surrogate pair
            const appDescription =
              input.appDescription === undefined
                ? sql`null::text`
                : sql`case when max(ranked.total) > 0 then (
                    select left(ltrim(whole.router->>'description', E' \\t\\r\\n'),
                      ${input.appDescription}::int)
                    from executor_tool_search_listings l
                    cross join lateral json_array_elements(l.routers) with ordinality as r(router, at)
                    cross join lateral (select case when replace(r.router::text, '\\\\', '') ~* '\\\\u(0000|d[89a-f])'
                      then null else r.router end offset 0) as whole(router)
                    where l.listing = present.listing and whole.router->>'path' = ''
                    order by r.at limit 1) end`;
            return yield* sql`with t(ordinal, listing, app, target, labels, length) as (values ${values}),
              present as materialized (
                select t.ordinal, l.listing, l.deployment from t
                join executor_tool_search_listings l
                  on l.listing = t.listing and l.app = t.app and l.target = t.target),
              scope as (
                select t.ordinal, min(s.id) as id, s.name, bool_and(s.read_only) as read_only
                from present t join executor_tool_search s on s.listing = t.listing
                where ${permitted}
                group by t.ordinal, s.name, s.signature),
              ranked as (
                select ordinal, id, name, read_only,
                  row_number() over (partition by ordinal order by name collate "C", id) as rank,
                  count(*) over (partition by ordinal) as total
                from scope)
              select present.ordinal::int as target, present.deployment as version,
                coalesce(max(ranked.total), 0)::int as total,
                ${appDescription} as "appDescription",
                coalesce(json_agg(json_build_object(
                  'name', ranked.name, 'readOnly', ranked.read_only,
                  'properties', described.properties, 'required', described.required,
                  'accountInput', described.account_input)
                  order by ranked.rank) filter (where ranked.id is not null), '[]'::json) as tools
              from present
              left join ranked
                on ranked.ordinal = present.ordinal and ranked.rank <= ${input.tools}
              left join lateral (
                select i.required, ${keysOf(sql`i.properties`)} as properties,
                  case when json_typeof(per_account.input) = 'object'
                      and coalesce(per_account."accountId" -> 'const', per_account."accountId" -> 'enum')
                        is not null then
                    json_build_object('properties', ${keysOf(sql`own.properties`)},
                      'required', own.required) end as account_input
                from executor_tool_search s
                cross join lateral json_to_record(s.tool) as f("inputSchema" json)
                cross join lateral json_to_record(f."inputSchema")
                  as i(properties json, required json, "anyOf" json)
                cross join lateral (select i."anyOf" -> 0 -> 'properties' offset 0) as branch(properties)
                left join lateral json_to_record(
                  case when json_typeof(branch.properties) = 'object' then branch.properties end)
                  as per_account("accountId" json, input json) on true
                left join lateral json_to_record(
                  case when json_typeof(per_account.input) = 'object' then per_account.input end)
                  as own(properties json, required json) on true
                where s.id = case when ranked.rank <= ${input.described} then ranked.id end) described on true
              group by present.ordinal, present.listing, present.deployment
              order by present.ordinal`.pipe(
              Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Outlined))),
            );
          }).pipe(failed),
    takesAccount: (input: ReadonlyArray<Pick<RankedTarget, "app" | "scopes">>) =>
      input.length === 0
        ? Effect.succeed([])
        : sql`with t(ordinal, app) as (values ${sql.csv(
            input.map(({ app }, index) => sql`(${index}::int, ${app}::text)`),
          )})
          select t.ordinal::int as target from t
          where (
            select json_typeof(own.properties -> 'input') = 'object'
              and coalesce(own.properties -> 'accountId' -> 'const',
                own.properties -> 'accountId' -> 'enum') is not null
            from (
              select l.listing, l.superseded is not null as replaced, l.at
              from executor_tool_search_listings l where l.app = t.app
              order by replaced, l.at desc limit ${newestListingsPerApp}) newest
            cross join lateral (
              select s.tool from executor_tool_search s
              where s.listing = newest.listing and (${sql.or(
                input.map(({ scopes }, index) =>
                  sql.and([sql`t.ordinal = ${index}`, ...scopes.map(inScope)]),
                ),
              )})
              limit 1) named
            cross join lateral (
              select named.tool -> 'inputSchema' -> 'anyOf' -> 0 -> 'properties' offset 0
            ) as own(properties)
            order by newest.replaced, newest.at desc
            limit 1)
          order by t.ordinal`.pipe(
            Effect.flatMap(
              Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ target: Schema.Int }))),
            ),
            Effect.map((rows) => rows.map(({ target }) => target)),
            failed,
          ),
    page: (input: {
      readonly targets: ReadonlyArray<RankedTarget>;
      readonly terms: ReadonlyArray<string>;
      readonly offset: number;
      readonly limit: number;
      readonly omitOutput: boolean;
    }) =>
      Effect.gen(function* () {
        if (input.targets.length === 0)
          return {
            total: 0,
            missing: [],
            items: [],
            routers: [],
            definitions: [],
          } satisfies RankedPage;
        const { values, permitted } = targets(input.targets);
        const terms = input.terms.join(" ");
        const listings = [...new Set(input.targets.map((target) => target.listing))];
        // external: Postgres fails to take apart json holding an escaped NUL or half a surrogate pair
        const unreadable = sql`strpos(s.tool::text, '\\u') > 0`;
        const kept = input.omitOutput
          ? sql`case when ${unreadable} then s.tool else
                (select json_object_agg(f.key, case f.key when 'shared' then
                    (select coalesce(json_agg(k.key), '[]'::json)
                      from json_array_elements_text(f.value) as k(key) where k.key <> 'outputSchema')
                    else f.value end order by f.at)
                  from json_each(s.tool) with ordinality as f(key, value, at)
                  where f.key <> 'outputSchema') end as tool,
              case when ${unreadable} then s.definitions else
                (select coalesce(json_agg(d.value), '[]'::json)
                  from json_to_record(s.tool) as f("inputSchema" json),
                    json_to_record(f."inputSchema") as i("$defs" json),
                    json_each(case json_typeof(i."$defs") when 'object' then i."$defs" end) as d)
                end as definitions`
          : sql`s.tool, s.definitions`;
        const router = sql`case when ${unreadable} and s.tool::text ~* '\\\\u(0000|d[89a-f])'
            then null else s.tool->>'router' end as router`;
        // external: Postgres must not search the word index, which holds every owner's tools. Behind offset 0 it
        // guesses that few tools hold a word and may compare every tool with each; coalesce makes it guess half.
        const held = sql`select s.id, string_to_array(s.terms, ' ') as words
          from executor_tool_search s where s.listing in ${sql.in(listings)} offset 0`;
        const scored =
          input.terms.length === 0
            ? sql`scored as (select app, name, signature, 0::float8 as score from scope)`
            : sql`q(term) as (select distinct unnest(string_to_array(${terms}::text, ' '))),
              stats as materialized (
                select count(*)::float8 as n, coalesce(nullif(avg(length), 0), 1)::float8 as avgdl
                from scope),
              own as materialized (
                select held.id, held.words
                from (${held}) held
                where coalesce(held.words && string_to_array(${terms}::text, ' '), false)),
              labelled as materialized (
                select t.ordinal from t
                where string_to_array(t.labels, ' ') && string_to_array(${terms}::text, ' ')),
              hits as materialized (
                select scope.ordinal, scope.id, scope.app, scope.name, scope.signature, scope.length, w.term,
                  count(*)::float8 as tf
                from scope
                join t using (ordinal)
                left join own using (id),
                unnest(coalesce(own.words, '{}'::text[]) || string_to_array(t.labels, ' '))
                  as w(term)
                where (own.id is not null or scope.ordinal in (select ordinal from labelled))
                  and w.term in (select term from q)
                group by scope.ordinal, scope.id, scope.app, scope.name, scope.signature, scope.length, w.term),
              df as materialized (select term, count(*)::float8 as df from hits group by term),
              scored as (
                select hits.app, hits.name, hits.signature,
                  sum(ln(1 + (stats.n - df.df + 0.5) / (df.df + 0.5)) * hits.tf * ${BM25.k1 + 1}::float8
                    / (hits.tf + ${BM25.k1}::float8 * (${1 - BM25.b}::float8
                      + ${BM25.b}::float8 * hits.length / stats.avgdl)))::float8 as score
                from hits join df using (term) cross join stats
                group by hits.ordinal, hits.id, hits.app, hits.name, hits.signature)`;
        const [page] =
          yield* sql`with t(ordinal, listing, app, target, labels, length) as (values ${values}),
          present as (
            select t.ordinal from t
            join executor_tool_search_listings l
              on l.listing = t.listing and l.app = t.app and l.target = t.target),
          scope as materialized (
            select t.ordinal, t.app, s.id, s.name, s.signature, s.length + t.length as length
            from t
            join present using (ordinal)
            join executor_tool_search s on s.listing = t.listing
            where ${permitted}),
          ${scored},
          best as (
            select app, name, signature, max(score) as score
            from scored
            group by app, name, signature),
          merged as (
            select (array_agg(scope.id order by scope.ordinal, scope.id))[1] as id,
              min(scope.ordinal) as target, best.name, best.score,
              array_agg(scope.ordinal order by scope.ordinal, scope.id) as ordinals
            from best
            join scope
              on scope.app = best.app and scope.name = best.name
                and scope.signature = best.signature
            group by best.app, best.name, best.signature, best.score),
          page as (
            select id, target, ordinals,
              row_number() over (order by score desc, target, name collate "C") as rank
            from merged
            order by score desc, target, name collate "C"
            offset ${input.offset} limit ${input.limit}),
          shown as materialized (
            select page.rank, page.target, page.ordinals, s.listing, ${router}, ${kept}
            from page
            join executor_tool_search s on s.id = page.id),
          used as (
            select listing, router as path, min(rank) as rank from shown
            where router is not null
            group by listing, router),
          routed as materialized (
            select used.rank, used.listing, r.router
            from (select distinct listing from used) named
            join executor_tool_search_listings l on l.listing = named.listing
            cross join lateral json_array_elements(l.routers) as r(router)
            join used on used.listing = l.listing and used.path = r.router->>'path'),
          defined as materialized (
            select needed.rank, d.listing, d.position, d.definition
            from (select shown.listing || ':' || p.position as id, min(shown.rank) as rank
              from shown, json_array_elements_text(shown.definitions) as p(position)
              group by 1) needed
            join executor_tool_search_definitions d on d.id = needed.id),
          fits as materialized (
            select rank from (
              select rank, sum(sum(bytes)) over (order by rank) as total, min(rank) over () as first
              from (
                select rank, octet_length(tool::text) as bytes from shown
                union all select rank, octet_length(router::text) from routed
                union all select rank, octet_length(definition::text) from defined) as part
              group by rank) as sized
            where total <= ${searchReadBytes} or rank = first)
          select (select count(*) from merged)::int as total,
            coalesce((select json_agg(t.ordinal order by t.ordinal) from t
              where not exists (select 1 from present where present.ordinal = t.ordinal)),
              '[]'::json) as missing,
            coalesce((select json_agg(json_build_object(
                'target', shown.target, 'ordinals', to_json(shown.ordinals),
                'listing', shown.listing, 'tool', shown.tool)
              order by shown.rank) from shown join fits using (rank)), '[]'::json) as items,
            coalesce((select json_agg(json_build_array(routed.listing, routed.router))
              from routed join fits using (rank)), '[]'::json) as routers,
            coalesce((select json_agg(json_build_array(defined.listing, defined.position,
                defined.definition))
              from defined join fits using (rank)), '[]'::json) as definitions`.pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Ranked))),
          );
        return page ?? { total: 0, missing: [], items: [], routers: [], definitions: [] };
      }).pipe(failed),
  };
};
export type ToolSearchStore = ReturnType<typeof makeToolSearchStore>;

export const removeToolSearch = (tx: Query, apps: ReadonlyArray<AppId>) =>
  Effect.gen(function* () {
    if (apps.length === 0) return;
    const listings = yield* query(() =>
      tx.findMany("toolSearchListings", {
        select: ["listing"],
        where: (b) => b("app", "in", apps),
      }),
    );
    if (listings.length > 0) {
      const ids = listings.map((row) => row.listing);
      yield* query(() => tx.deleteMany("toolSearch", { where: (b) => b("listing", "in", ids) }));
      yield* query(() =>
        tx.deleteMany("toolSearchDefinitions", { where: (b) => b("listing", "in", ids) }),
      );
    }
    yield* query(() => tx.deleteMany("toolSearchListings", { where: (b) => b("app", "in", apps) }));
  });
