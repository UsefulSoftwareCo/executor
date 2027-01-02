import type { LinkAuthority } from "../contracts/link-authority.ts";
import {
  beginUnlink,
  departedCredentialMs,
  departedCredentialWithheld,
  recordEvent,
  removingAccount,
  unlinkBoundMs,
  type Doorbell,
} from "./account-events.ts";
import { Effect, Redacted, Result as Read, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { SqlClient } from "effect/sql";
import { withoutCredentials } from "./credential-text.ts";
import {
  AccountCheckRefused,
  type AccountCheckWarning,
  AccountConnectionRefused,
  OAuthReconnectRequired,
  StorageError,
  identifyProvider,
  type AccountId,
  type AppId,
  type Executor,
  type NewFormatAccounts,
  type OwnerId,
  ProviderDefinition,
} from "@executor-js/sdk/core";
import type {
  AccountCredential,
  AccountDeclaration,
  AccountOwnerEntry,
  AccountProfile,
  AccountRef,
  AppDescription,
  ContractError,
  Result,
} from "../../../apps-next/src/contract.ts";
import { sha256Hex } from "./settings-cipher.ts";

const ok = <A>(value: A): Result<A> => ({ ok: true, value });
const failure = (
  reason: string,
  message: string,
  url?: string,
): { ok: false; error: ContractError } => ({
  ok: false,
  error: url === undefined ? { reason, message } : { reason, message, url },
});

const storage = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.mapError(() => new StorageError()));

const json = (value: unknown): unknown => (typeof value === "string" ? JSON.parse(value) : value);

const PROFILE_FIELDS = [
  "externalId",
  "displayName",
  "username",
  "email",
  "avatarUrl",
  "profileUrl",
] as const;

const hidden = (code: number) =>
  code <= 0x1f ||
  (code >= 0x7f && code <= 0x9f) ||
  (code >= 0x200b && code <= 0x200f) ||
  (code >= 0x202a && code <= 0x202e) ||
  (code >= 0x2066 && code <= 0x2069);

const CHECK_KINDS: ReadonlySet<string> = new Set([
  "unauthorized",
  "forbidden",
  "rate_limited",
  "unavailable",
  "rejected",
  "unverified",
]);

const displayText = (value: string, max: number) =>
  Array.from(value)
    .filter((character) => !hidden(character.codePointAt(0) ?? 0))
    .join("")
    .slice(0, max);

const displayInfo = (info: Readonly<Record<string, string>>) =>
  Object.fromEntries(
    PROFILE_FIELDS.flatMap((field) => {
      const value = info[field];
      return typeof value === "string" && value.length > 0
        ? [[field, displayText(value, 200)]]
        : [];
    }),
  );

export const activeDescription = (
  sql: SqlClient.SqlClient,
  app: string,
  also: "removing" | "nothing" = "nothing",
) =>
  Effect.map(
    sql`select d.description from apps_host_active a
      join apps_host_deployments d on d.id = a.deployment
      join executor_apps e on e.id = a.app and e.active_deployment is null
      where a.app = ${app} and ${also === "removing" ? sql`true` : sql`d.status = 'active'`}`,
    (rows) =>
      rows[0] === undefined ? undefined : (json(rows[0]["description"]) as AppDescription),
  );

export const unreadableProvider = (declaration: {
  readonly name: string;
  readonly provider?: Partial<AccountDeclaration["provider"]>;
}) => {
  const { checked: _checked, ...definition } = declaration.provider ?? {};
  const read = Schema.decodeUnknownResult(ProviderDefinition)(definition);
  return Read.isSuccess(read)
    ? undefined
    : `Account "${declaration.name}": Account provider "${definition.name ?? declaration.name}" has an invalid declaration: ${read.failure.message}`;
};

export const declarationOf = (description: AppDescription, name: string) =>
  description.accounts.find((account) => account.name === name);

const usable = (sql: SqlClient.SqlClient) => sql`(state = 'linked' or exists (
  select 1 from apps_host_account_events e
  where e.app = apps_host_account_links.app and e.account = apps_host_account_links.account
  and e.name = apps_host_account_links.name
  and coalesce(e.user_id, '') = coalesce(apps_host_account_links.user_id, '')
  and e.kind = 'unlinking' and e.state = 'pending'
  and e.delivering_since > now() - interval '30 seconds'))`;

const JUST_RENEWED = "30 seconds";

const ownerKey = (owner: AccountRef["owner"]) => (owner.kind === "user" ? owner.userId : null);

const LinkRow = Schema.Struct({
  account: Schema.String,
  label: Schema.String,
  owner_kind: Schema.Literals(["user", "app"]),
  user_id: Schema.NullOr(Schema.String),
  state: Schema.Literals(["linked", "unlinking"]),
});

const PreparedLinkRow = Schema.Struct({
  ...LinkRow.fields,
  linked_by: Schema.NullOr(Schema.String),
  check_status: Schema.NullOr(Schema.String),
});

type PreparedLink = typeof PreparedLinkRow.Type;

const holderOf = (link: Readonly<Record<string, unknown>>) => {
  const holder = link["owner_kind"] === "user" ? link["user_id"] : link["linked_by"];
  return typeof holder === "string" ? holder : undefined;
};

export const credentialOf = (
  declaration: AccountDeclaration,
  method: string,
  label: string,
  resolved: {
    readonly fields: Redacted.Redacted<unknown>;
    readonly expiresAt: number | undefined;
  },
): AccountCredential | undefined => {
  const raw = Redacted.value(resolved.fields) as Record<string, unknown>;
  const fields = Object.fromEntries(
    Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
  const auth = declaration.provider.auth[method];
  const plain = new Set(auth?.type === "secrets" ? (auth.plain ?? []) : []);
  const token =
    fields["access_token"] ??
    Object.entries(fields)
      .filter(([name]) => !plain.has(name))
      .map(([, value]) => value)[0];
  if (token === undefined) return undefined;
  return {
    method,
    label,
    token,
    fields,
    expiresAt: resolved.expiresAt ?? null,
    scopes: (fields["scope"] ?? "").split(/[\s,]+/u).filter((scope) => scope !== ""),
  };
};

export const checkOnce = (
  doorbell: Doorbell,
  input: {
    readonly app: AppId;
    readonly requirement: string;
    readonly owner: AccountRef["owner"];
  },
  credential: AccountCredential,
  values: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const check = doorbell.check;
    if (check === undefined) return undefined;
    const answered = yield* check(
      input.app,
      { name: input.requirement, owner: input.owner },
      credential,
    ).pipe(Effect.option);
    if (answered._tag === "None" || !answered.value.ok)
      return {
        kind: "unverified",
        message: "The check could not run.",
      } satisfies AccountCheckWarning;
    const profile = answered.value.value;
    if (profile.status !== "failed") return undefined;
    const message = displayText(withoutCredentials(profile.message, values), 500);
    if (profile.kind !== "unauthorized" && profile.kind !== "forbidden")
      return { kind: profile.kind, message } satisfies AccountCheckWarning;
    return yield* new AccountCheckRefused({
      app: input.app as AppId,
      requirement: input.requirement,
      kind: profile.kind,
      appMessage: message,
    });
  });

export const makeNewFormatAccounts = (options: {
  readonly sql: SqlClient.SqlClient;
  readonly subject: Effect.Effect<string, StorageError>;
  readonly doorbell: Doorbell;
  readonly authorize: LinkAuthority;
}) =>
  Effect.gen(function* () {
    const crypto = { random: yield* SecureRandom.SecureRandom, digest: yield* Digest.Digest };
    const { sql } = options;
    const providerOf = (declaration: AccountDeclaration) =>
      Effect.gen(function* () {
        const { checked: _checked, ...definition } = declaration.provider;
        const identified = yield* identifyProvider(definition as ProviderDefinition, crypto);
        yield* storage(
          sql`insert into executor_providers (id, definition)
            values (${identified.id}, ${JSON.stringify(identified.shared)}::json)
            on conflict (id) do nothing`,
        );
        return identified;
      });
    const checkCredential = (input: {
      readonly app: { readonly id: AppId; readonly owner: OwnerId };
      readonly requirement: string;
      readonly method: string;
      readonly fields: Readonly<Record<string, string>>;
    }) =>
      Effect.gen(function* () {
        const description = yield* storage(activeDescription(sql, input.app.id));
        const declaration =
          description === undefined ? undefined : declarationOf(description, input.requirement);
        if (declaration === undefined || declaration.provider.checked !== true) return undefined;
        const credential = credentialOf(declaration, input.method, "", {
          fields: Redacted.make(input.fields),
          expiresAt: undefined,
        });
        if (credential === undefined) return undefined;
        const owner: AccountRef["owner"] =
          declaration.owner === "app"
            ? { kind: "app" }
            : { kind: "user", userId: yield* options.subject };
        return yield* checkOnce(
          options.doorbell,
          { app: input.app.id, requirement: input.requirement, owner },
          credential,
          Object.values(input.fields),
        );
      });
    const link = (input: {
      readonly subject?: string;
      readonly connection: string | null;
      readonly app: { readonly id: AppId; readonly owner: OwnerId };
      readonly requirement: string;
      readonly scope: "user" | "app";
      readonly account: { readonly id: AccountId; readonly owner: OwnerId };
    }) =>
      Effect.gen(function* () {
        const subject = input.subject ?? (yield* options.subject);
        if (input.connection !== null) {
          const started = yield* storage(
            sql`select started_by from apps_host_connection_starts
              where connection = ${input.connection}`,
          );
          const startedBy = started[0]?.["started_by"];
          if (startedBy !== undefined && String(startedBy) !== subject)
            return yield* new AccountConnectionRefused({
              app: input.app.id,
              requirement: input.requirement,
            });
        }
        yield* options.authorize({
          connection: input.connection,
          app: input.app,
          requirement: input.requirement,
          scope: input.scope,
          subject,
          account: input.account,
        });
        const userId = input.scope === "user" ? subject : null;
        const owner: AccountRef["owner"] =
          userId === null ? { kind: "app" } : { kind: "user", userId };
        yield* storage(sql`select 1 from executor_apps where id = ${input.app.id} for update`);
        const description = yield* storage(activeDescription(sql, input.app.id));
        const many =
          description !== undefined && declarationOf(description, input.requirement)?.many === true;
        const existing = yield* storage(
          sql`select account from apps_host_account_links
              where app = ${input.app.id} and name = ${input.requirement}
              and coalesce(user_id, '') = ${userId ?? ""} and state = 'linked'
              order by created_at desc`,
        );
        if (existing.some((row) => row["account"] === input.account.id)) return undefined;
        const replaced = many ? undefined : existing[0]?.["account"];
        const unlinkEvent =
          typeof replaced === "string"
            ? yield* beginUnlink(sql, {
                app: input.app.id,
                name: input.requirement,
                owner,
                account: replaced,
                cause: "unlink",
              })
            : undefined;
        const revived = yield* storage(
          sql`update apps_host_account_links
              set state = 'linked', unlinking_since = null, linked_by = ${subject},
                label = coalesce((select a.label from executor_accounts a where a.id = account), label)
              where app = ${input.app.id} and name = ${input.requirement}
              and coalesce(user_id, '') = ${userId ?? ""} and account = ${input.account.id}
              and state = 'unlinking'
              returning 1`,
        );
        if (revived.length > 0)
          yield* storage(
            sql`update apps_host_account_events set state = 'failed',
                last_error = 'Linked again before its unlink hook ran.'
              where app = ${input.app.id} and name = ${input.requirement}
              and coalesce(user_id, '') = ${userId ?? ""} and account = ${input.account.id}
              and kind = 'unlinking' and state = 'pending'`,
          );
        else
          yield* storage(
            sql`insert into apps_host_account_links
                  (app, name, owner_kind, user_id, account, linked_by, label)
                select ${input.app.id}, ${input.requirement}, ${input.scope}, ${userId},
                  a.id, ${subject}, a.label
                from executor_accounts a where a.id = ${input.account.id}`,
          );
        const linkEvent = yield* recordEvent(sql, {
          app: input.app.id,
          kind: "linked",
          cause: "link",
          name: input.requirement,
          owner,
          account: input.account.id,
        });
        return unlinkEvent === undefined ? [linkEvent] : [unlinkEvent, linkEvent];
      }).pipe(
        sql.withTransaction,
        Effect.mapError((error) => (error._tag === "SqlError" ? new StorageError() : error)),
        Effect.flatMap((events) =>
          events === undefined ? Effect.void : options.doorbell.ring(input.app.id, events),
        ),
      );
    const accounts: NewFormatAccounts = {
      requirement: (app, name) =>
        Effect.gen(function* () {
          const description = yield* storage(activeDescription(sql, app.id));
          if (description === undefined) return undefined;
          const declaration = declarationOf(description, name);
          if (declaration === undefined) return null;
          const provider = yield* providerOf(declaration);
          return {
            scope: declaration.owner,
            provider: provider.id,
            definition: provider.definition,
          };
        }),
      connected: (input) => link({ ...input, connection: input.connection }),
      checkCredential,
      linked: (app, account) =>
        Effect.map(
          storage(
            sql`select 1 from apps_host_account_links
              where app = ${app.id} and account = ${account} and ${usable(sql)}`,
          ),
          (rows) => rows.length > 0,
        ),
      accountRemoving: (account) => removingAccount(sql, options.doorbell, account),
      accountLinked: (account) =>
        storage(
          sql`select 1 from apps_host_account_links
            where account = ${account} and state = 'linked' limit 1`,
        ).pipe(Effect.map((rows) => rows.length > 0)),
    };
    const linkExisting = (input: {
      readonly app: { readonly id: AppId; readonly owner: OwnerId };
      readonly requirement: string;
      readonly account: string;
      readonly subject: string;
    }) =>
      Effect.gen(function* () {
        const refused = new AccountConnectionRefused({
          app: input.app.id,
          requirement: input.requirement,
        });
        const description = yield* storage(activeDescription(sql, input.app.id));
        const declaration =
          description === undefined ? undefined : declarationOf(description, input.requirement);
        if (declaration === undefined) return yield* refused;
        const provider = yield* providerOf(declaration);
        const owned = yield* storage(
          sql`select 1 from executor_accounts where id = ${input.account}
            and owner = ${input.app.owner} and provider = ${provider.id}`,
        );
        if (owned.length === 0) return yield* refused;
        yield* link({
          subject: input.subject,
          connection: null,
          app: input.app,
          requirement: input.requirement,
          scope: declaration.owner,
          account: { id: input.account as AccountId, owner: input.app.owner },
        });
      });
    return Object.assign(accounts, { linkExisting });
  });

export type AccountMembers = (
  owner: OwnerId,
  users: ReadonlyArray<string>,
) => Effect.Effect<ReadonlySet<string>, StorageError>;

export const onePersonHost = "one person owns every account" as const;

export type Membership = AccountMembers | typeof onePersonHost;

export const makeBroker = (options: {
  readonly sql: SqlClient.SqlClient;
  readonly executor: Executor;
  readonly accountsUrl: (app: string) => Effect.Effect<string, StorageError>;
  readonly members: Membership;
}) => {
  const members = options.members === onePersonHost ? undefined : options.members;
  const departedCredential = `${departedCredentialMs} milliseconds`;
  const { sql, executor } = options;

  const appOwner = (app: string) =>
    Effect.map(storage(sql`select owner from executor_apps where id = ${app}`), (rows) =>
      rows[0] === undefined ? undefined : (rows[0]["owner"] as OwnerId),
    );

  const heldByMembers = <Link extends Readonly<Record<string, unknown>>>(
    owner: OwnerId,
    links: ReadonlyArray<Link>,
  ): Effect.Effect<ReadonlyArray<Link>, StorageError> => {
    if (members === undefined || links.length === 0) return Effect.succeed(links);
    const holders = new Set(links.flatMap((link) => holderOf(link) ?? []));
    return Effect.map(members(owner, [...holders]), (present) =>
      links.filter((link) => {
        const holder = holderOf(link);
        return holder !== undefined && present.has(holder);
      }),
    );
  };

  const linkOf = (app: string, ref: AccountRef) =>
    Effect.flatMap(
      storage(
        sql`select apps_host_account_links.account, apps_host_account_links.owner_kind,
            apps_host_account_links.user_id, apps_host_account_links.state, a.label
          from apps_host_account_links
          join executor_accounts a on a.id = apps_host_account_links.account
          where apps_host_account_links.app = ${app} and apps_host_account_links.name = ${ref.name}
          and apps_host_account_links.owner_kind = ${ref.owner.kind}
          and coalesce(apps_host_account_links.user_id, '') = ${ownerKey(ref.owner) ?? ""}
          and ${
            ref.accountId === undefined
              ? sql`apps_host_account_links.state = 'linked'`
              : sql`apps_host_account_links.account = ${ref.accountId} and ${usable(sql)}`
          }`,
      ),
      (rows) =>
        rows[0] === undefined
          ? Effect.succeed(undefined)
          : storage(Schema.decodeUnknownEffect(LinkRow)(rows[0])),
    );

  const appWithDeclaration = (app: string, name: string) =>
    Effect.map(
      storage(
        sql`select x.owner,
            (
              select declaration
              from jsonb_array_elements(d.description -> 'accounts') as declaration
              where declaration ->> 'name' = ${name}
              limit 1
            ) as declaration
          from executor_apps x
          join apps_host_active a on a.app = x.id
          join apps_host_deployments d on d.id = a.deployment
          where x.id = ${app} and x.active_deployment is null`,
      ),
      (rows) =>
        rows[0] === undefined
          ? undefined
          : {
              owner: rows[0]["owner"] as OwnerId,
              declaration:
                rows[0]["declaration"] === null || rows[0]["declaration"] === undefined
                  ? undefined
                  : (json(rows[0]["declaration"]) as AccountDeclaration),
            },
    );

  const preparedLinks = (
    app: string,
    ref: AccountRef,
    accounts: ReadonlyArray<string> | undefined,
  ) => {
    const scope =
      accounts === undefined
        ? ref.accountId === undefined
          ? sql`apps_host_account_links.state = 'linked'`
          : sql`apps_host_account_links.account = ${ref.accountId} and ${usable(sql)}`
        : sql`apps_host_account_links.account in ${sql.in([...accounts])} and ${usable(sql)}`;
    return Effect.flatMap(
      storage(
        sql`select apps_host_account_links.account, apps_host_account_links.owner_kind,
            apps_host_account_links.user_id, apps_host_account_links.linked_by,
            apps_host_account_links.state, a.label, c.status as check_status
          from apps_host_account_links
          join executor_accounts a on a.id = apps_host_account_links.account
          left join apps_host_account_checks c on c.app = apps_host_account_links.app
            and c.account = apps_host_account_links.account
            and c.generation = a.credential_generation
          where apps_host_account_links.app = ${app} and apps_host_account_links.name = ${ref.name}
          and apps_host_account_links.owner_kind = ${ref.owner.kind}
          and coalesce(apps_host_account_links.user_id, '') = ${ownerKey(ref.owner) ?? ""}
          and ${scope}`,
      ),
      (rows) => storage(Schema.decodeUnknownEffect(Schema.Array(PreparedLinkRow))(rows)),
    );
  };

  const firstInPinnedOrder = (rows: ReadonlyArray<PreparedLink>, pinned: ReadonlyArray<string>) => {
    const rank = new Map(pinned.map((account, index) => [account, index]));
    let picked: PreparedLink | undefined;
    for (const row of rows) {
      const index = rank.get(row.account);
      if (index === undefined) continue;
      if (picked === undefined || index < (rank.get(picked.account) ?? Infinity)) picked = row;
    }
    return picked;
  };

  const ownerText = (ref: AccountRef) =>
    ref.owner.kind === "app" ? "the app" : `user ${ref.owner.userId}`;

  const notLinked = (app: string, ref: AccountRef) =>
    Effect.map(options.accountsUrl(app), (url) =>
      failure("NotLinked", `${ref.name} is not linked for ${ownerText(ref)}. ${url}`, url),
    );
  const reconnect = (app: string, ref: AccountRef, cause?: unknown) =>
    Effect.map(options.accountsUrl(app), (url) =>
      failure(
        "NeedsReconnection",
        Schema.is(OAuthReconnectRequired)(cause) && cause.refused === "one_password"
          ? `${cause.description} ${cause.recovery.action} ${url}`
          : `${ref.name} for ${ownerText(ref)} was refused by the service. ${url}`,
        url,
      ),
    );

  const departedHook = (
    app: string,
    ref: AccountRef,
    link: Pick<PreparedLink, "account" | "owner_kind" | "user_id">,
    delivering: string | undefined,
  ) =>
    Effect.gen(function* () {
      if (delivering === undefined || ref.accountId === undefined) return "refused" as const;
      const rows = yield* storage(
        sql`select created_at < now() - ${departedCredential}::interval as late
          from apps_host_account_events
          where id = ${delivering} and app = ${app} and kind = 'unlinking' and state = 'pending'
          and account = ${link.account} and name = ${ref.name}
          and coalesce(user_id, '') = ${link.user_id ?? ""}
          and delivering_since > now() - ${`${unlinkBoundMs} milliseconds`}::interval`,
      );
      if (rows[0] === undefined) return "refused" as const;
      if (link.owner_kind === "user" && rows[0]["late"] !== true) return "handed" as const;
      yield* storage(
        sql`update apps_host_account_events set last_error = ${departedCredentialWithheld}
          where id = ${delivering} and last_error is null`,
      );
      return "refused" as const;
    });

  const prepare = (
    app: string,
    ref: AccountRef,
    delivering?: string | undefined,
    checking = false,
    pinned?: ReadonlyArray<string> | undefined,
  ) =>
    Effect.gen(function* () {
      const deployed = yield* appWithDeclaration(app, ref.name);
      if (deployed === undefined) return failure("Unavailable", `App ${app} is not deployed`);
      const { owner, declaration } = deployed;
      if (declaration === undefined || declaration.owner !== ref.owner.kind)
        return failure(
          "NotDeclared",
          `The app declares no ${ref.owner.kind} account "${ref.name}"`,
        );
      const unreadable = unreadableProvider(declaration);
      if (unreadable !== undefined) return failure("Unavailable", unreadable);
      const candidates =
        pinned === undefined
          ? undefined
          : pinned.filter((account) => ref.accountId === undefined || ref.accountId === account);
      if (candidates !== undefined && candidates.length === 0) return yield* notLinked(app, ref);
      const rows = yield* preparedLinks(app, ref, candidates);
      const held = yield* heldByMembers(owner, rows);
      const first = (links: ReadonlyArray<PreparedLink>) =>
        pinned === undefined ? links[0] : firstInPinnedOrder(links, candidates ?? []);
      const link = first(held) ?? first(rows);
      if (link === undefined) return yield* notLinked(app, ref);
      if (!held.includes(link) && (yield* departedHook(app, ref, link, delivering)) === "refused")
        return yield* notLinked(app, ref);
      const account = link.account as AccountId;
      if (link.check_status === "rejected" && !checking) return yield* reconnect(app, ref);
      return { ok: true as const, owner, account, declaration, label: link.label };
    });

  const resolveError = (app: string, ref: AccountRef) => (error: { readonly _tag: string }) =>
    error._tag === "AccountNotLinkedToApp"
      ? notLinked(app, ref)
      : error._tag === "OAuthReconnectRequired"
        ? reconnect(app, ref, error)
        : Effect.succeed(
            failure(
              "Unavailable",
              `Executor could not read ${ref.name}'s credential (${error._tag})`,
            ),
          );

  const markRejected = (app: string, account: AccountId, message: string) =>
    storage(
      sql`insert into apps_host_account_checks (app, account, generation, status, message, checked_at)
        select ${app}, a.id, a.credential_generation, 'rejected', ${message}, now()
        from executor_accounts a where a.id = ${account}
        on conflict (app, account) do update set generation = excluded.generation,
          status = 'rejected', message = excluded.message, checked_at = now()`,
    );

  const token = (
    app: string,
    ref: AccountRef,
    use: {
      readonly caller: string | null;
      readonly hostCaller?: string | null | undefined;
      readonly hostCall?: string | undefined;
      readonly delivering?: string | null | undefined;
      readonly checking?: boolean | undefined;
      readonly pins?: { readonly by: string; readonly accounts: ReadonlyArray<string> } | null;
    },
  ) =>
    Effect.gen(function* () {
      const pinned =
        use.pins !== undefined &&
        use.pins !== null &&
        use.pins.accounts.length > 0 &&
        ref.owner.kind === "user" &&
        typeof use.hostCaller === "string" &&
        ref.owner.userId === use.hostCaller
          ? use.pins
          : undefined;
      const prepared = yield* prepare(
        app,
        ref,
        use.delivering ?? undefined,
        use.checking === true,
        pinned?.accounts,
      );
      if (!prepared.ok) return prepared;
      const brokered = yield* executor.brokeredAccounts
        .resolve({ app: { id: app as AppId, owner: prepared.owner }, account: prepared.account })
        .pipe(
          Effect.map((value) => ({ value })),
          Effect.catch(resolveError(app, ref)),
        );
      if (!("value" in brokered)) return brokered;
      const credential = credentialOf(
        prepared.declaration,
        brokered.value.method,
        prepared.label,
        brokered.value,
      );
      if (credential === undefined)
        return failure("Unavailable", `${ref.name}'s credential holds no token`);
      const caller = (use.caller ?? "").slice(0, 200);
      const hostCaller = (use.hostCaller ?? "").slice(0, 200);
      const hostCall = (use.hostCall ?? "outside any call").slice(0, 200);
      const pinnedBy = (pinned?.by ?? "").slice(0, 200);
      yield* storage(
        sql`with use_recorded as (
            insert into apps_host_account_uses
              (app, account, claimed_caller, host_caller, host_call, pinned_by, uses, last_at)
            values (${app}, ${prepared.account}, ${caller}, ${hostCaller}, ${hostCall}, ${pinnedBy}, 1, now())
            on conflict (app, account, claimed_caller, host_caller, host_call, pinned_by) do update
            set uses = apps_host_account_uses.uses + 1, last_at = now()
          )
          delete from apps_host_account_uses
          where app = ${app} and account = ${prepared.account}
          and (select count(*) from apps_host_account_uses
            where app = ${app} and account = ${prepared.account}) >= 50
          and (claimed_caller, host_caller, host_call, pinned_by) not in (
            select claimed_caller, host_caller, host_call, pinned_by from apps_host_account_uses
            where app = ${app} and account = ${prepared.account}
            order by ((claimed_caller, host_caller, host_call, pinned_by)
              = (${caller}, ${hostCaller}, ${hostCall}, ${pinnedBy})) desc, last_at desc
            limit 50)`,
      );
      return ok({ ...credential, accountId: String(prepared.account) });
    }).pipe(
      Effect.withSpan("apps-host.accounts.token", { attributes: { app, account: ref.name } }),
    );

  const owners = (app: string, name: string) =>
    Effect.gen(function* () {
      const rows = yield* storage(
        sql`select l.owner_kind, l.user_id, l.linked_by, l.account, a.label, x.owner
          from apps_host_account_links l
          join executor_accounts a on a.id = l.account
          join executor_apps x on x.id = l.app
          where l.app = ${app} and l.name = ${name} and l.state = 'linked'
          order by l.created_at`,
      );
      const kept = yield* heldByMembers(String(rows[0]?.["owner"]) as OwnerId, rows);
      return ok(
        kept.map((row): AccountOwnerEntry => ({
          owner:
            row["owner_kind"] === "user"
              ? { kind: "user", userId: String(row["user_id"]) }
              : { kind: "app" },
          label: String(row["label"]),
          accountId: String(row["account"]),
        })),
      );
    });

  const linkedAccounts = (app: string, name: string, owner: AccountRef["owner"]) =>
    Effect.gen(function* () {
      const rows = yield* storage(
        sql`select l.owner_kind, l.user_id, l.linked_by, l.account, a.label, x.owner
          from apps_host_account_links l
          join executor_accounts a on a.id = l.account
          join executor_apps x on x.id = l.app
          where l.app = ${app} and l.name = ${name} and l.owner_kind = ${owner.kind}
          and coalesce(l.user_id, '') = ${ownerKey(owner) ?? ""} and l.state = 'linked'
          order by l.created_at, l.account`,
      );
      const kept = yield* heldByMembers(String(rows[0]?.["owner"]) as OwnerId, rows);
      return kept.map((row) => ({
        accountId: String(row["account"]),
        label: String(row["label"]),
      }));
    });

  const list = (app: string, name: string, owner: AccountRef["owner"]) =>
    Effect.map(
      Effect.all([options.accountsUrl(app), linkedAccounts(app, name, owner)], { concurrency: 2 }),
      ([url, accounts]) => ok({ accounts, url }),
    );

  const rejected = (app: string, ref: AccountRef, reported: string) =>
    Effect.gen(function* () {
      const prepared = yield* prepare(app, ref);
      if (!prepared.ok) return prepared;
      const target = {
        app: { id: app as AppId, owner: prepared.owner },
        account: prepared.account,
      };
      const current = yield* executor.brokeredAccounts.resolve(target).pipe(
        Effect.map((value) => ({ value })),
        Effect.catch(resolveError(app, ref)),
      );
      if (!("value" in current)) return current;
      const held = credentialOf(
        prepared.declaration,
        current.value.method,
        prepared.label,
        current.value,
      );
      if (held === undefined)
        return failure("Unavailable", `${ref.name}'s credential holds no token`);
      if (held.token !== reported) return ok({ renewed: true });
      const check = yield* storage(
        sql`select renewed_hash from apps_host_account_checks
          where app = ${app} and account = ${prepared.account}
          and checked_at > now() - ${JUST_RENEWED}::interval`,
      );
      if (check[0]?.["renewed_hash"] === (yield* sha256Hex(reported))) {
        yield* markRejected(
          app,
          prepared.account,
          "The service refused the token Executor had just renewed for it.",
        );
        return ok({ renewed: false });
      }
      const renewal = yield* executor.brokeredAccounts
        .renewRejected({ ...target, rejected: current.value.fields })
        .pipe(
          Effect.map((value) => ({ value })),
          Effect.catchTag("OAuthReconnectRequired", () =>
            Effect.succeed({ reconnect: true as const }),
          ),
          Effect.catchTag("OAuthRenewalFailed", () =>
            Effect.succeed(
              failure(
                "RetryLater",
                `The service refused ${ref.name}'s token, and Executor could not renew it.`,
              ),
            ),
          ),
          Effect.catch(resolveError(app, ref)),
        );
      if ("reconnect" in renewal) {
        yield* markRejected(app, prepared.account, "The service refused to renew the account.");
        return ok({ renewed: false });
      }
      if (!("value" in renewal)) return renewal;
      const outcome = renewal.value;
      if (outcome.outcome === "deferred")
        return {
          ok: false,
          error: {
            reason: "RetryLater",
            message: `${ref.name}'s token is being renewed.`,
            retryAfterMs: outcome.retryAfterMs,
          },
        } satisfies { ok: false; error: ContractError };
      if (outcome.outcome === "newer") return ok({ renewed: true });
      if (outcome.outcome === "unrenewable") {
        yield* markRejected(app, prepared.account, "The service refused the account's credential.");
        return ok({ renewed: false });
      }
      const fresh = credentialOf(
        prepared.declaration,
        outcome.credential.method,
        prepared.label,
        outcome.credential,
      );
      if (fresh === undefined)
        return failure("Unavailable", `${ref.name}'s renewed credential holds no token`);
      const renewedHash = yield* sha256Hex(fresh.token);
      yield* storage(
        sql`insert into apps_host_account_checks (app, account, generation, status, renewed_hash)
          values (${app}, ${prepared.account}, ${outcome.credential.generation}, 'ok', ${renewedHash})
          on conflict (app, account) do update set generation = excluded.generation,
            status = 'ok', renewed_hash = excluded.renewed_hash, checked_at = now()`,
      );
      return ok({ renewed: true });
    }).pipe(
      Effect.withSpan("apps-host.accounts.rejected", { attributes: { app, account: ref.name } }),
    );

  const linkRef = (app: string, account: string) =>
    Effect.map(
      storage(
        sql`select name, owner_kind, user_id from apps_host_account_links
          where app = ${app} and account = ${account} and state = 'linked' limit 1`,
      ),
      (rows): AccountRef | undefined =>
        rows[0] === undefined
          ? undefined
          : {
              name: String(rows[0]["name"]),
              owner:
                rows[0]["owner_kind"] === "user"
                  ? { kind: "user", userId: String(rows[0]["user_id"]) }
                  : { kind: "app" },
              accountId: account,
            },
    );

  const heldValues = (app: string, account: string) =>
    Effect.gen(function* () {
      const owner = yield* appOwner(app);
      if (owner === undefined) return undefined;
      const links = yield* storage(
        sql`select owner_kind, user_id, linked_by from apps_host_account_links
          where app = ${app} and account = ${account}`,
      );
      if ((yield* heldByMembers(owner, links)).length === 0) return undefined;
      const resolved = yield* executor.brokeredAccounts
        .resolve({ app: { id: app as AppId, owner }, account: account as AccountId })
        .pipe(Effect.option);
      if (resolved._tag === "None") return undefined;
      const raw = Redacted.value(resolved.value.fields) as Record<string, unknown>;
      return Object.values(raw).filter((value): value is string => typeof value === "string");
    });

  const checkMessage = (app: string, account: string, message: string) =>
    Effect.map(heldValues(app, account), (values) =>
      values === undefined
        ? "The check failed."
        : displayText(withoutCredentials(message, values), 500),
    );

  const recordProfile = (app: string, account: string, profile: AccountProfile) =>
    Effect.gen(function* () {
      if (profile.status === "unchecked")
        return { status: "unchecked" as const, kind: null, message: null, info: null };
      const info = profile.status === "ok" ? displayInfo(profile.info) : null;
      const message =
        profile.status === "failed" ? yield* checkMessage(app, account, profile.message) : null;
      const health = profile.status === "ok" ? "ok" : "failed";
      const kind =
        profile.status !== "failed"
          ? null
          : CHECK_KINDS.has(profile.kind)
            ? profile.kind
            : "unverified";
      yield* storage(
        sql`insert into apps_host_account_checks
            (app, account, generation, status, health, health_kind, health_message, info, health_checked_at)
          select ${app}, a.id, a.credential_generation, 'ok', ${health}, ${kind}, ${message},
            ${info === null ? null : JSON.stringify(info)}::jsonb, now()
          from executor_accounts a where a.id = ${account}
          on conflict (app, account) do update set health = excluded.health,
            health_kind = excluded.health_kind,
            health_message = excluded.health_message,
            info = coalesce(excluded.info, apps_host_account_checks.info),
            health_checked_at = now()`,
      );
      const externalId = info?.["externalId"];
      if (typeof externalId === "string")
        yield* storage(
          sql`update apps_host_account_links set external_id = ${externalId}
            where app = ${app} and account = ${account}`,
        );
      if (health === "ok")
        yield* storage(
          sql`update apps_host_account_checks set status = 'ok', message = null, checked_at = now()
            where app = ${app} and account = ${account} and status = 'rejected'`,
        );
      if (kind === "unauthorized")
        yield* markRejected(app, account as AccountId, message ?? "The check refused the account.");
      return { status: health, kind, message, info };
    });

  const unlink = (app: string, ref: AccountRef) =>
    Effect.gen(function* () {
      const link = yield* linkOf(app, ref);
      if (link === undefined) return false;
      const event = yield* beginUnlink(sql, {
        app,
        name: ref.name,
        owner: ref.owner,
        account: link.account,
        cause: "unlink",
      });
      return event !== undefined;
    });

  const outgrown = (
    app: string,
    owner: OwnerId,
    changed: ReadonlyArray<{ readonly name: string; readonly definition: unknown }>,
  ) =>
    Effect.gen(function* () {
      if (changed.length === 0) return new Set<string>();
      const declared = new Map(changed.map((entry) => [entry.name, entry.definition]));
      const rows = yield* storage(
        sql`select l.name, l.account, l.owner_kind, l.user_id, l.linked_by, p.definition
          from apps_host_account_links l
          join executor_accounts a on a.id = l.account
          join executor_providers p on p.id = a.provider
          where l.app = ${app} and l.state = 'linked' and l.name in ${sql.in([...declared.keys()])}`,
      );
      const held = new Set(yield* heldByMembers(owner, rows));
      const needing = new Set<string>();
      for (const row of rows) {
        const name = String(row["name"]);
        const account = String(row["account"]) as AccountId;
        const now = signInOf(declared.get(name));
        const asked = signInOf(
          typeof row["definition"] === "string" ? JSON.parse(row["definition"]) : row["definition"],
        );
        const issuerMoved = now.issuers.some((issuer) => !asked.issuers.includes(issuer));
        const unasked = now.scopes.filter((scope) => !asked.scopes.includes(scope));
        if (!issuerMoved && (unasked.length === 0 || !held.has(row))) continue;
        const granted = issuerMoved
          ? []
          : yield* executor.brokeredAccounts
              .resolve({ app: { id: app as AppId, owner }, account })
              .pipe(
                Effect.map((resolved) => {
                  const fields = Redacted.value(resolved.fields) as Record<string, unknown>;
                  return typeof fields["scope"] === "string"
                    ? fields["scope"].split(/[\s,]+/u).filter((scope) => scope !== "")
                    : [];
                }),
                Effect.orElseSucceed((): ReadonlyArray<string> => []),
              );
        const missing = unasked.filter((scope) => !granted.includes(scope));
        if (!issuerMoved && missing.length === 0) continue;
        yield* markRejected(
          app,
          account,
          issuerMoved
            ? "The app now signs this account in somewhere else. Link it again."
            : `The app now asks for ${missing.join(", ")}, which this account was not granted. Link it again.`,
        );
        needing.add(name);
      }
      return needing;
    });

  const narrowed = (app: string) =>
    Effect.gen(function* () {
      yield* storage(sql`select 1 from executor_apps where id = ${app} for update`);
      const description = yield* storage(activeDescription(sql, app));
      const single = (description?.accounts ?? []).filter((entry) => entry.many !== true);
      if (single.length === 0) return { counts: [] };
      const rows = yield* storage(
        sql`select name, owner_kind, user_id, account from apps_host_account_links
          where app = ${app} and state = 'linked'
          and name in ${sql.in(single.map((entry) => entry.name))}
          order by created_at desc, account`,
      );
      const kept = new Set<string>();
      const counts = new Map<string, number>();
      for (const row of rows) {
        const name = String(row["name"]);
        const userId = row["user_id"] === null ? null : String(row["user_id"]);
        const slot = `${name}\u0000${userId ?? ""}`;
        if (!kept.has(slot)) {
          kept.add(slot);
          continue;
        }
        const event = yield* beginUnlink(sql, {
          app,
          name,
          owner: userId === null ? { kind: "app" } : { kind: "user", userId },
          account: String(row["account"]),
          cause: "unlink",
        });
        if (event === undefined) continue;
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
      return {
        counts: single.flatMap((entry) => {
          const unlinked = counts.get(entry.name);
          return unlinked === undefined ? [] : [{ name: entry.name, scope: entry.owner, unlinked }];
        }),
      };
    }).pipe(
      sql.withTransaction,
      Effect.mapError((error) => (error._tag === "SqlError" ? new StorageError() : error)),
    );

  const claimCheck = (app: string, account: string, olderThan: string) =>
    Effect.map(
      storage(
        sql`insert into apps_host_account_checks (app, account, generation, status, health_checked_at)
          select ${app}, a.id, a.credential_generation, 'ok', now()
          from executor_accounts a where a.id = ${account}
          on conflict (app, account) do update set health_checked_at = now()
          where apps_host_account_checks.health_checked_at is null
            or apps_host_account_checks.health_checked_at < now() - ${olderThan}::interval
          returning 1`,
      ),
      (rows) => rows.length > 0,
    );

  return {
    token,
    heldByMembers,
    owners,
    list,
    rejected,
    linkRef,
    recordProfile,
    claimCheck,
    unlink,
    outgrown,
    narrowed,
  };
};

export type Broker = ReturnType<typeof makeBroker>;

const signInOf = (definition: unknown) => {
  const auth =
    definition !== null && typeof definition === "object" && "auth" in definition
      ? ((definition as { readonly auth?: unknown }).auth ?? {})
      : {};
  const methods = Object.values(auth as Record<string, unknown>).filter(
    (method): method is Record<string, unknown> =>
      method !== null &&
      typeof method === "object" &&
      (method as { type?: unknown }).type === "oauth2",
  );
  const text = (value: unknown) => {
    if (typeof value !== "string") return [];
    try {
      return [new URL(value).origin];
    } catch {
      return [value];
    }
  };
  return {
    scopes: [
      ...new Set(
        methods.flatMap((method) =>
          Array.isArray(method["scopes"])
            ? method["scopes"].filter((scope) => typeof scope === "string")
            : [],
        ),
      ),
    ] as ReadonlyArray<string>,
    issuers: [
      ...new Set(
        methods.flatMap((method) => [
          ...text(method["discover"]),
          ...text(method["authorizationUrl"]),
          ...text(method["tokenUrl"]),
        ]),
      ),
    ] as ReadonlyArray<string>,
  };
};
