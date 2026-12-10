import { Data, Duration, Effect, Schedule } from "effect";
import { SqlClient, type Statement } from "effect/sql";
import { StorageError } from "@executor-js/sdk/core";
import { accountHookLimits, subrequestBudgetReason } from "../contracts/limits.ts";
import type {
  AccountCredential,
  AccountEvent,
  AccountEventResult,
  AccountProfile,
  AccountRef,
  Result,
} from "../../../apps-next/src/contract.ts";

const storage = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.mapError(() => new StorageError()));

export type EventCause = AccountEvent["cause"];

export type EventStart =
  | { readonly deliver: false }
  | { readonly deliver: true; readonly claim: string; readonly remainingMs?: number };

const retryAfterMs = [10_000, 60_000, 5 * 60_000, 30 * 60_000] as const;
export const unlinkBoundMs = accountHookLimits.hookMs;
export const departedCredentialMs = 10 * 60_000;
export const departedCredentialWithheld =
  "The member had left the organization too long before this unlink hook ran for it to be given their credential, so anything the app registered at the provider with that account may still be there.";
export const overdueAfterMs = 30_000;
export const overdueEveryMs = 60_000;
const overdueBatch = 200;
export const unreachedUnlinkMs = retryAfterMs.reduce((total, wait) => total + wait, 0);
const unlinkMinutes = Math.round(unreachedUnlinkMs / 60_000);

const ownerKey = (owner: AccountRef["owner"]) => (owner.kind === "user" ? owner.userId : null);

export const recordEvent = (
  sql: SqlClient.SqlClient,
  input: {
    readonly app: string;
    readonly kind: "linked" | "unlinking";
    readonly cause: EventCause;
    readonly name: string;
    readonly owner: AccountRef["owner"];
    readonly account: string;
  },
) =>
  Effect.gen(function* () {
    const id = `evt_${crypto.randomUUID()}`;
    yield* storage(
      sql`insert into apps_host_account_events
        (id, app, kind, cause, name, owner_kind, user_id, account, label, external_id, state, next_at)
        select ${id}, ${input.app}, ${input.kind}, ${input.cause}, ${input.name},
          ${input.owner.kind}, ${ownerKey(input.owner)}, ${input.account},
          coalesce(a.label, l.label), l.external_id, 'pending', now()
        from (select ${input.account}::text as id) wanted
        left join executor_accounts a on a.id = wanted.id
        left join lateral (
          select label, external_id from apps_host_account_links
          where app = ${input.app} and name = ${input.name} and owner_kind = ${input.owner.kind}
          and coalesce(user_id, '') = ${ownerKey(input.owner) ?? ""} and account = wanted.id
          limit 1
        ) l on true
        where coalesce(a.label, l.label) is not null`,
    );
    return id;
  });

export const beginUnlink = (
  sql: SqlClient.SqlClient,
  input: {
    readonly app: string;
    readonly name: string;
    readonly owner: AccountRef["owner"];
    readonly account: string;
    readonly cause: "unlink" | "removed";
  },
) =>
  Effect.gen(function* () {
    const updated = yield* storage(
      sql`update apps_host_account_links set state = 'unlinking', unlinking_since = now()
        where app = ${input.app} and name = ${input.name} and owner_kind = ${input.owner.kind}
        and coalesce(user_id, '') = ${ownerKey(input.owner) ?? ""} and account = ${input.account}
        and state = 'linked'
        returning 1`,
    );
    if (updated.length === 0) return undefined;
    yield* storage(
      sql`update apps_host_account_events set state = 'failed',
          last_error = 'The account was unlinked before its link hook ran.'
        where app = ${input.app} and name = ${input.name} and owner_kind = ${input.owner.kind}
        and coalesce(user_id, '') = ${ownerKey(input.owner) ?? ""} and account = ${input.account}
        and kind = 'linked' and state = 'pending'`,
    );
    return yield* recordEvent(sql, { ...input, kind: "unlinking" });
  });

export type CredentialCheck = (
  app: string,
  account: AccountRef,
  credential: AccountCredential,
) => Effect.Effect<Result<AccountProfile>, unknown>;

export interface Doorbell {
  readonly ring: (app: string, events?: ReadonlyArray<string>) => Effect.Effect<void>;
  readonly background: (work: Effect.Effect<void>) => Effect.Effect<void>;
  readonly connect: (
    wake: (app: string) => Effect.Effect<void, unknown>,
    sql: SqlClient.SqlClient,
    check?: CredentialCheck,
  ) => Effect.Effect<void>;
  readonly check?: CredentialCheck;
}

export const losingUnlinkRingsForTest = (
  doorbell: Doorbell,
  sql: SqlClient.SqlClient,
  count: number,
): Doorbell => {
  let lost = 0;
  return {
    ...doorbell,
    ring: (app, events) =>
      Effect.gen(function* () {
        if (lost < count) {
          const pending = yield* sql`select 1 from apps_host_account_events
            where app = ${app} and kind = 'unlinking' and state = 'pending' limit 1`.pipe(
            Effect.orElseSucceed(() => []),
          );
          if (pending.length > 0) {
            lost += 1;
            return;
          }
        }
        yield* doorbell.ring(app, events);
      }),
  };
};

const ownedBy = (sql: SqlClient.SqlClient, owners: ReadonlyArray<string> | undefined) =>
  owners === undefined
    ? sql``
    : sql` and app in (select id from executor_apps where owner in ${sql.in(owners)})`;

export const ringOverdue = (
  sql: SqlClient.SqlClient,
  doorbell: Doorbell,
  afterMs: number = overdueAfterMs,
  owners?: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const after = `${afterMs} milliseconds`;
    const rows = yield* storage(
      sql`select distinct app from (
          select app from apps_host_account_events
          where state = 'pending' and next_at <= now() - ${after}::interval
            and (delivering_since is null or delivering_since <= now() - ${after}::interval)${ownedBy(sql, owners)}
          order by next_at limit ${overdueBatch}
        ) overdue`,
    );
    const apps = rows.map((row) => String(row["app"]));
    yield* Effect.forEach(apps, (app) => doorbell.ring(app), { discard: true });
    return apps;
  });

export const endLinksAfterDeparture =
  (
    departed: (organization: string, member: string) => Effect.Effect<void, unknown>,
    run: (work: Effect.Effect<void>) => Effect.Effect<unknown>,
  ) =>
  (organization: string, member: string) =>
    run(
      departed(organization, member).pipe(
        Effect.tapCause((cause) =>
          Effect.logWarning(
            "Ending a departed member's links to new-format apps failed; trying again",
            {
              cause,
            },
          ),
        ),
        Effect.retry({ schedule: Schedule.exponential(Duration.millis(500)), times: 4 }),
        Effect.catchCause((cause) =>
          Effect.logError("A departed member's links to new-format apps were not ended", {
            cause,
          }),
        ),
        Effect.withSpan("apps-host.member_departed", { root: true }),
      ),
    ).pipe(Effect.asVoid);

class RingEventsNotVisible extends Data.TaggedError("RingEventsNotVisible")<{}> {
  override get message() {
    return "The ring's account events were not visible to the ring's database connection after 5 s.";
  }
}

export const makeDoorbell = (
  fork: (work: Effect.Effect<void>) => void = (work) => void Effect.runFork(work),
): Doorbell => {
  let connected:
    | {
        readonly wake: (app: string) => Effect.Effect<void, unknown>;
        readonly sql: SqlClient.SqlClient;
        readonly check: CredentialCheck | undefined;
      }
    | undefined;
  const waiting = new Set<string>();
  const deliver = (app: string, events: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const target = connected;
      if (target === undefined) {
        waiting.add(app);
        yield* Effect.annotateCurrentSpan("apps.ring.outcome", "queued until connected");
        return;
      }
      const visible =
        events.length === 0
          ? target.sql`select 1 from apps_host_account_events
              where app = ${app} and state = 'pending' and next_at <= now() limit 1`
          : target.sql`select 1 from apps_host_account_events where id in ${target.sql.in([...events])}`;
      const due = yield* visible.pipe(
        Effect.flatMap((rows) =>
          rows.length > 0 ? Effect.succeed(true) : Effect.fail(new RingEventsNotVisible()),
        ),
        Effect.retry({ schedule: Schedule.spaced(Duration.millis(100)), times: 50 }),
        Effect.catchTag("RingEventsNotVisible", (notVisible) =>
          events.length === 0 ? Effect.succeed(false) : Effect.fail(notVisible),
        ),
        Effect.withSpan("apps-host.ring.visible"),
      );
      if (!due) {
        yield* Effect.annotateCurrentSpan("apps.ring.outcome", "nothing due");
        return;
      }
      yield* target.wake(app).pipe(Effect.withSpan("apps-host.ring.wake"));
      yield* Effect.annotateCurrentSpan("apps.ring.outcome", "woken");
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.annotateCurrentSpan("apps.ring.outcome", "lost").pipe(
          Effect.andThen(
            Effect.logError("A ring for an app's account events did not reach the app host", {
              app,
              events: events.length,
              cause,
            }),
          ),
        ),
      ),
      Effect.withSpan("apps-host.ring", {
        root: true,
        attributes: { "apps.app": app, "apps.ring.events": events.length },
      }),
    );
  return {
    ring: (app, events = []) =>
      Effect.sync(() => {
        fork(deliver(app, events));
      }),
    background: (work) => Effect.sync(() => fork(work)),
    check: (app, account, credential) =>
      Effect.suspend(() => {
        const check = connected?.check;
        return check === undefined
          ? Effect.fail(new Error("The app host is not running yet."))
          : check(app, account, credential);
      }),
    connect: (wake, sql, check) =>
      Effect.gen(function* () {
        connected = { wake, sql, check };
        const queued = [...waiting];
        waiting.clear();
        for (const app of queued) fork(deliver(app, []));
      }),
  };
};

export const makeAccountEvents = (options: {
  readonly sql: SqlClient.SqlClient;
  readonly retryAfterMs?: ReadonlyArray<number> | undefined;
  readonly overdueAfterMs?: number | undefined;
  readonly recordProfile: (
    app: string,
    account: string,
    profile: AccountProfile,
  ) => Effect.Effect<unknown, StorageError>;
}) => {
  const { sql } = options;

  const nextDue = (app: string) =>
    Effect.map(
      storage(
        sql`select min(next_at) as next from apps_host_account_events
          where app = ${app} and state = 'pending'`,
      ),
      (rows) => {
        const next = rows[0]?.["next"];
        return next === null || next === undefined ? null : new Date(String(next)).getTime();
      },
    );

  const removeLink = (row: Record<string, unknown>) =>
    storage(
      sql`delete from apps_host_account_links
        where app = ${String(row["app"])} and name = ${String(row["name"])}
        and coalesce(user_id, '') = ${row["user_id"] === null ? "" : String(row["user_id"])}
        and account = ${String(row["account"])} and state = 'unlinking'`,
    );

  const finishStaleUnlinks = (app: string) =>
    Effect.gen(function* () {
      const stale = yield* storage(
        sql`update apps_host_account_events set state = 'failed',
            last_error = case when delivering_since is not null
              then 'The unlink hook started but did not finish within 30 seconds; the account was unlinked anyway.'
              when attempts > 0
              then ${`The unlink hook was cut off and did not run again within the ${unlinkMinutes} minutes an unlink may take; the account was unlinked without it.`}
              else ${`The unlink hook never reached the app in ${unlinkMinutes} minutes of ringing it again; the account was unlinked without it.`}
            end
          where app = ${app} and kind = 'unlinking' and state = 'pending'
          and (delivering_since < now() - ${`${unlinkBoundMs} milliseconds`}::interval
            or (delivering_since is null
              and created_at < now() - ${`${unreachedUnlinkMs} milliseconds`}::interval))
          returning app, name, user_id, account`,
      );
      for (const row of stale) yield* removeLink(row);
      yield* storage(
        sql`delete from apps_host_account_links l where l.app = ${app} and l.state = 'unlinking'
          and l.unlinking_since < now() - ${`${unlinkBoundMs} milliseconds`}::interval
          and not exists (
            select 1 from apps_host_account_events e
            where e.app = l.app and e.account = l.account and e.name = l.name
            and coalesce(e.user_id, '') = coalesce(l.user_id, '')
            and e.kind = 'unlinking' and e.state = 'pending')`,
      );
    });

  const due = (app: string) =>
    Effect.gen(function* () {
      yield* finishStaleUnlinks(app);
      const rows = yield* storage(
        sql`select e.id, e.kind, e.cause, e.name, e.owner_kind, e.user_id, e.account, e.label,
            coalesce(c.info ->> 'externalId', e.external_id) as external_id
          from apps_host_account_events e
          left join apps_host_account_checks c on c.app = e.app and c.account = e.account
          where e.app = ${app} and e.state = 'pending' and e.next_at <= now()
          order by e.seq limit 10`,
      );
      const known = yield* storage(
        sql`select account, info ->> 'externalId' as external_id from apps_host_account_checks
          where app = ${app}`,
      );
      const externalIds = new Map(known.map((row) => [String(row["account"]), row["external_id"]]));
      const externalOf = (row: Record<string, unknown>) => {
        const known = externalIds.get(String(row["account"])) ?? row["external_id"];
        return typeof known === "string" ? known : null;
      };
      const events = rows.map((row): AccountEvent => ({
        id: String(row["id"]),
        kind: row["kind"] === "linked" ? "linked" : "unlinking",
        cause: row["cause"] as EventCause,
        account: {
          name: String(row["name"]),
          owner:
            row["owner_kind"] === "user"
              ? { kind: "user", userId: String(row["user_id"]) }
              : { kind: "app" },
          accountId: String(row["account"]),
          label: String(row["label"]),
          externalId: externalOf(row),
        },
      }));
      const pendingIds = events.map((event) => event.id);
      const later = yield* storage(
        sql`select min(next_at) as next from apps_host_account_events
          where app = ${app} and state = 'pending'
          and ${pendingIds.length === 0 ? sql`true` : sql`id not in ${sql.in(pendingIds)}`}`,
      );
      const next = later[0]?.["next"];
      return {
        events,
        next: next === null || next === undefined ? null : new Date(String(next)).getTime(),
      };
    });

  const shortestClaimMs = accountHookLimits.resultReserveMs + accountHookLimits.shortestHookMs;

  const start = (app: string, id: string) =>
    Effect.map(
      storage(
        sql`update apps_host_account_events
          set delivering_since = case
            when delivering_since is null then clock_timestamp()
            when kind = 'unlinking' then delivering_since + interval '1 microsecond'
            else greatest(clock_timestamp(), delivering_since + interval '1 microsecond')
          end
          where id = ${id} and app = ${app} and state = 'pending'
          and next_at <= clock_timestamp()
          and (kind <> 'unlinking' or delivering_since is null
            or delivering_since > clock_timestamp()
              - ${`${unlinkBoundMs - shortestClaimMs} milliseconds`}::interval)
          returning delivering_since::text as claim,
            case when kind = 'unlinking' then floor(1000 * extract(epoch from
              delivering_since + ${`${unlinkBoundMs} milliseconds`}::interval - clock_timestamp()))
            end as remaining_ms`,
      ),
      (rows): EventStart => {
        const row = rows[0];
        if (row === undefined) return { deliver: false };
        const remaining = row["remaining_ms"];
        return remaining === null || remaining === undefined
          ? { deliver: true, claim: String(row["claim"]) }
          : { deliver: true, claim: String(row["claim"]), remainingMs: Number(remaining) };
      },
    );

  const release = (app: string, id: string, claim: string) =>
    Effect.map(
      storage(
        sql`update apps_host_account_events set delivering_since = null
          where id = ${id} and app = ${app} and state = 'pending'
          and delivering_since = ${claim}::timestamptz
          returning 1`,
      ),
      (rows) => ({ released: rows.length > 0 }),
    );

  const waits = `{${(options.retryAfterMs ?? retryAfterMs).join(",")}}`;

  const budgetRetry = (outcome: AccountEventResult, wait: Statement.Fragment) => {
    const budget = !outcome.ok && outcome.error.reason === subrequestBudgetReason;
    const retried = sql`(kind = 'unlinking' and ${budget}::boolean and ${wait} is not null
      and now() + (${wait} + ${unlinkBoundMs}) * interval '1 millisecond'
        < created_at + ${`${unreachedUnlinkMs} milliseconds`}::interval)`;
    return {
      retried,
      gaveUp: sql`(kind = 'unlinking' and ${budget}::boolean and not ${retried})`,
    };
  };

  const result = (app: string, id: string, outcome: AccountEventResult, claim: string) =>
    Effect.gen(function* () {
      const ok = outcome.ok;
      const error = outcome.ok ? null : outcome.error.message.slice(0, 2000);
      const withheld =
        error === null
          ? departedCredentialWithheld
          : `${departedCredentialWithheld} The hook also failed: ${error}`;
      const wait = sql`(${waits}::bigint[])[attempts + 1]`;
      const retried = sql`(kind <> 'unlinking' and not ${ok}::boolean and ${wait} is not null)`;
      const budget = budgetRetry(outcome, wait);
      const again = sql`(${retried} or ${budget.retried})`;
      const matched = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const rows = yield* sql`update apps_host_account_events set
                state = case
                  when ${budget.retried} then 'pending'
                  when kind = 'unlinking' then case
                    when ${ok}::boolean and last_error is distinct from ${departedCredentialWithheld}::text
                    then 'delivered' else 'failed' end
                  when ${ok}::boolean then 'delivered'
                  when ${retried} then 'pending'
                  else 'failed' end,
                last_error = case
                  when ${budget.retried} and last_error = ${departedCredentialWithheld}::text
                  then last_error
                  when kind = 'unlinking' and last_error = ${departedCredentialWithheld}::text
                  then ${withheld}::text
                  when ${budget.gaveUp}
                  then ${error}::text || ' Executor ran it ' || (attempts + 1)::text
                    || ${` times and gives up: another try could not finish within the ${unlinkMinutes} minutes an unlink may take.`}::text
                  when kind = 'unlinking' or not ${ok}::boolean then ${error}::text
                  else last_error end,
                next_at = case when ${again}
                  then now() + ${wait} * interval '1 millisecond' else next_at end,
                delivering_since = case when ${again} then null else delivering_since end,
                attempts = attempts + 1, last_attempt_at = now()
              where id = ${id} and app = ${app} and state = 'pending'
              and delivering_since = ${claim}::timestamptz
              returning app, kind, name, user_id, account, state`;
            const row = rows[0];
            if (row === undefined) return undefined;
            if (row["kind"] === "unlinking" && row["state"] !== "pending") yield* removeLink(row);
            return row;
          }),
        )
        .pipe(Effect.mapError(() => new StorageError()));
      if (matched !== undefined && matched["kind"] === "linked" && outcome.profile !== undefined)
        yield* options.recordProfile(app, String(matched["account"]), outcome.profile);
      return { next: yield* nextDue(app) };
    });

  const deployed = (app: string) =>
    storage(
      sql`insert into apps_host_account_events
        (id, app, kind, cause, name, owner_kind, user_id, account, label, state, next_at)
        select 'evt_' || md5(random()::text || clock_timestamp()::text || l.account || l.name),
          l.app, 'linked', 'deploy', l.name, l.owner_kind, l.user_id, l.account, a.label,
          'pending', now()
        from apps_host_account_links l join executor_accounts a on a.id = l.account
        where l.app = ${app} and l.state = 'linked'
        and not exists (
          select 1 from apps_host_account_events e
          where e.app = l.app and e.account = l.account and e.name = l.name
          and coalesce(e.user_id, '') = coalesce(l.user_id, '')
          and e.kind = 'linked' and e.state = 'pending'
        )`,
    );

  const waitingAfter = `${options.overdueAfterMs ?? overdueAfterMs} milliseconds`;
  const failures = (app: string) =>
    storage(
      sql`select id, kind, cause, name, user_id, account, label, last_error, attempts, created_at,
          state, next_at, last_attempt_at
        from apps_host_account_events
        where app = ${app}
          and (state = 'failed' or (state = 'pending' and last_error is not null)
            or (state = 'pending' and attempts = 0 and next_at <= now() - ${waitingAfter}::interval
              and (delivering_since is null or delivering_since <= now() - ${waitingAfter}::interval)))
        order by created_at desc limit 50`,
    );

  const retryable = (app: string, id: string) =>
    Effect.map(
      storage(
        sql`select kind, name, owner_kind, user_id, state from apps_host_account_events
          where id = ${id} and app = ${app}`,
      ),
      (rows) =>
        rows[0] === undefined
          ? undefined
          : {
              kind: String(rows[0]["kind"]),
              scope: rows[0]["owner_kind"] === "app" ? ("app" as const) : ("user" as const),
              member: rows[0]["user_id"] === null ? undefined : String(rows[0]["user_id"]),
              state: String(rows[0]["state"]),
            },
    );

  const retry = (app: string, id: string) =>
    Effect.map(
      storage(
        sql`update apps_host_account_events e
          set state = 'pending', next_at = now(), delivering_since = null
          where e.id = ${id} and e.app = ${app} and e.state = 'failed' and e.kind = 'linked'
          and exists (
            select 1 from apps_host_account_links l
            where l.app = e.app and l.account = e.account and l.name = e.name
            and coalesce(l.user_id, '') = coalesce(e.user_id, '') and l.state = 'linked')
          returning e.id`,
      ),
      (rows) => rows.length > 0,
    );

  return {
    due,
    start,
    release,
    result,
    deployed,
    failures,
    retryable,
    retry,
    reap: finishStaleUnlinks,
  };
};

export type AccountEvents = ReturnType<typeof makeAccountEvents>;

export const endMemberLinks = (
  sql: SqlClient.SqlClient,
  doorbell: Doorbell,
  input: { readonly owner: string; readonly member: string; readonly app?: string | undefined },
) =>
  Effect.gen(function* () {
    const links = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const linked = yield* sql`select l.app, l.name, l.account
            from apps_host_account_links l join executor_apps a on a.id = l.app
            join executor_accounts acc on acc.id = l.account
            where a.owner = ${input.owner} and l.owner_kind = 'user'
            and l.user_id = ${input.member} and l.state = 'linked'
            and ${input.app === undefined ? sql`true` : sql`l.app = ${input.app}`}
            for update of l`;
          yield* Effect.forEach(
            linked,
            (link) =>
              beginUnlink(sql, {
                app: String(link["app"]),
                name: String(link["name"]),
                owner: { kind: "user", userId: input.member },
                account: String(link["account"]),
                cause: "unlink",
              }),
            { discard: true },
          );
          return linked;
        }),
      )
      .pipe(Effect.mapError(() => new StorageError()));
    for (const app of new Set(links.map((link) => String(link["app"])))) yield* doorbell.ring(app);
    return links.length;
  });

export const unlinkRemovedAccounts = (
  sql: SqlClient.SqlClient,
  doorbell: Doorbell,
  owners?: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const links = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const orphaned = yield* sql`select l.app, l.name, l.owner_kind, l.user_id, l.account
            from apps_host_account_links l
            where l.state = 'linked'
            and not exists (select 1 from executor_accounts a where a.id = l.account)${ownedBy(sql, owners)}
            for update of l skip locked`;
          yield* Effect.forEach(
            orphaned,
            (link) =>
              beginUnlink(sql, {
                app: String(link["app"]),
                name: String(link["name"]),
                owner:
                  link["owner_kind"] === "user"
                    ? { kind: "user", userId: String(link["user_id"]) }
                    : { kind: "app" },
                account: String(link["account"]),
                cause: "removed",
              }),
            { discard: true },
          );
          return orphaned;
        }),
      )
      .pipe(Effect.mapError(() => new StorageError()));
    for (const app of new Set(links.map((link) => String(link["app"])))) yield* doorbell.ring(app);
    return links.length;
  });

export const removingApp = (sql: SqlClient.SqlClient, doorbell: Doorbell, app: string) =>
  Effect.gen(function* () {
    const links = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const linked = yield* sql`select name, owner_kind, user_id, account
            from apps_host_account_links
            where app = ${app} and state = 'linked' for update`;
          yield* Effect.forEach(
            linked,
            (link) =>
              beginUnlink(sql, {
                app,
                name: String(link["name"]),
                owner:
                  link["owner_kind"] === "user"
                    ? { kind: "user", userId: String(link["user_id"]) }
                    : { kind: "app" },
                account: String(link["account"]),
                cause: "removed",
              }),
            { discard: true },
          );
          return linked;
        }),
      )
      .pipe(Effect.mapError(() => new StorageError()));
    if (links.length === 0) return;
    yield* doorbell.ring(app);
    yield* storage(
      sql`select 1 from apps_host_account_events
        where app = ${app} and kind = 'unlinking' and state = 'pending' limit 1`,
    ).pipe(
      Effect.flatMap((rows) => (rows.length === 0 ? Effect.void : Effect.fail("waiting" as const))),
      Effect.retry({ schedule: Schedule.spaced(Duration.millis(250)), times: unlinkBoundMs / 250 }),
      Effect.ignore,
    );
  });

export const removingAccount = (sql: SqlClient.SqlClient, doorbell: Doorbell, account: string) =>
  Effect.gen(function* () {
    const apps = new Set<string>();
    const links = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const linked = yield* sql`select app, name, owner_kind, user_id
            from apps_host_account_links
            where account = ${account} and state = 'linked' for update`;
          yield* Effect.forEach(
            linked,
            (link) =>
              beginUnlink(sql, {
                app: String(link["app"]),
                name: String(link["name"]),
                owner:
                  link["owner_kind"] === "user"
                    ? { kind: "user", userId: String(link["user_id"]) }
                    : { kind: "app" },
                account,
                cause: "removed",
              }),
            { discard: true },
          );
          return linked;
        }),
      )
      .pipe(Effect.mapError(() => new StorageError()));
    for (const link of links) apps.add(String(link["app"]));
    for (const app of apps) yield* doorbell.ring(app);
    if (apps.size === 0) return;
    yield* storage(
      sql`select 1 from apps_host_account_events
        where account = ${account} and kind = 'unlinking' and state = 'pending' limit 1`,
    ).pipe(
      Effect.flatMap((rows) => (rows.length === 0 ? Effect.void : Effect.fail("waiting" as const))),
      Effect.retry({ schedule: Schedule.spaced(Duration.millis(250)), times: unlinkBoundMs / 250 }),
      Effect.ignore,
    );
  });
