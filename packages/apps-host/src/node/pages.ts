import { Deferred, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import {
  type AccountId,
  type AppId,
  OAuthReconnectRequired,
  type OwnerId,
} from "@executor-js/sdk/core";
import type {
  AccountDeclaration,
  AccountRef,
  AppDescription,
} from "../../../apps-next/src/contract.ts";
import { activeDescription, declarationOf, unreadableProvider, type Broker } from "./accounts.ts";
import type { AccountEvents } from "./account-events.ts";
import type { Settings } from "./settings.ts";
import type { AppsHost } from "./host-process.ts";
import { iconRoute } from "./icons.ts";
import {
  recordStart,
  startsLastHour,
  STARTS_PER_HOUR,
  type AccountLink,
  type StartConnection,
} from "./account-link.ts";
import type { CheckSaved } from "./check-saved.ts";
import type { PagesAccess, PagesAction, PagesPerson } from "../contracts/pages-access.ts";

export interface PagesLinks {
  readonly requirement: (
    app: { readonly id: AppId; readonly owner: OwnerId },
    name: string,
  ) => Effect.Effect<{ readonly provider: string } | null | undefined, unknown>;
  readonly linkExisting: (input: {
    readonly app: { readonly id: AppId; readonly owner: OwnerId };
    readonly requirement: string;
    readonly account: string;
    readonly subject: string;
  }) => Effect.Effect<void, unknown>;
}

export const pagesPrefix = "/dashboard/api/apps-host/apps";

const LinkBody = Schema.Struct({ account: Schema.String });
const UnlinkQuery = Schema.Struct({
  userId: Schema.optionalKey(Schema.String),
  account: Schema.optionalKey(Schema.String),
});
const CheckBody = Schema.Struct({ account: Schema.String });
const ReturnBody = Schema.Struct({ token: Schema.String });
const EndLinksBody = Schema.Struct({
  owner: Schema.String,
  app: Schema.optionalKey(Schema.String),
});
const SettingBody = Schema.Struct({ value: Schema.String });

class Refused {
  readonly _tag = "Refused";
  readonly message: string;
  constructor(message: string) {
    this.message = message;
  }
}

const refused = (message: string) => json({ _tag: "Refused", message }, 403);

const noApp = "There is no deployed app here, or you may not see it.";

const refusalFor = (
  action: Exclude<PagesAction, "accounts.uses" | "members.endLinks" | "connections.return">,
  scope: "user" | "app" | undefined,
  name: string | undefined,
) => {
  const account = name === undefined ? "this account" : `"${name}"`;
  switch (action) {
    case "accounts.read":
      return "You may not see this app's accounts: only people who may use the app can.";
    case "accounts.connect":
    case "accounts.link":
      return scope === "app"
        ? `You may not link ${account}: the app uses it for everyone, so only someone who manages the app can link it.`
        : `You may not link ${account}: only people who may use the app can, and each links only their own.`;
    case "accounts.unlink":
      return scope === "app"
        ? `You may not unlink ${account}: only someone who manages the app can.`
        : `You may not unlink ${account} for that member: only they, or someone who manages the app, can.`;
    case "accounts.check":
      return `You may not check ${account}: only its owner, or someone who manages the app, can.`;
    case "settings.read":
    case "settings.write":
    case "settings.check":
      return "You may not see or change this app's settings: only someone who manages the app can.";
  }
};

const usesRefusal =
  "You may not see which apps used this account: only its owner, or someone it is shared with who may manage it, can.";
const endLinksRefusal =
  "You may not end this member's links: only someone who manages the organisation's members can, or, for one app, someone who manages that app.";
const connectionRefusal =
  "You may not complete this link: it was started by someone else, or the account is not one you may link to this app.";

const usedOnePassword = (account: AccountId) => {
  const { description, recovery } = new OAuthReconnectRequired({
    account,
    refused: "one_password",
  });
  return {
    status: "failed",
    kind: "one_password",
    message: `${description} ${recovery.action}`,
    info: null,
    checkedAt: null,
  };
};

const shownProvider = (provider: AccountDeclaration["provider"]) => ({
  name: provider.name,
  hosts: provider.hosts ?? [],
  methods: Object.entries(provider.auth).map(([name, method]) => ({
    name,
    type: method.type,
    label: method.type === "secrets" ? method.label : null,
  })),
  checked: provider.checked === true,
});

const unusable = (message: string) => ({
  status: "failed",
  kind: "unverified",
  message,
  info: null,
  checkedAt: null,
});

const json = (value: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(value, { status, headers: { "cache-control": "no-store" } });

export interface PageLinkObserver {
  readonly linking: <A, E, R>(
    input: Parameters<PagesLinks["linkExisting"]>[0] & { readonly scope: "user" | "app" },
    link: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
  readonly unlinked: (input: {
    readonly app: { readonly id: AppId; readonly owner: OwnerId };
    readonly account: string | undefined;
    readonly scope: "user" | "app";
    readonly subject: string;
  }) => Effect.Effect<void>;
}

export const pagesRoutes = (options: {
  readonly sql: SqlClient.SqlClient;
  readonly broker: Broker;
  readonly settings: Settings;
  readonly events: AccountEvents;
  readonly links: PagesLinks;
  readonly observer: PageLinkObserver | undefined;
  readonly host: Effect.Effect<AppsHost, unknown>;
  readonly accountLink: AccountLink;
  readonly startConnection: StartConnection;
  readonly checkSaved: CheckSaved;
  readonly endMemberLinks: (input: {
    readonly owner: OwnerId;
    readonly member: string;
    readonly app?: AppId | undefined;
  }) => Effect.Effect<number, unknown>;
  readonly settingsChanged: (app: string) => Effect.Effect<void, unknown>;
  readonly access: PagesAccess;
  readonly background: (work: Effect.Effect<void>) => Effect.Effect<void>;
}) => {
  const { sql } = options;

  const checkOnce = (app: string, ref: AccountRef, account: string) =>
    Effect.gen(function* () {
      const read = yield* Effect.flatMap(options.host, (host) => host.readProfile(app, ref));
      return yield* options.broker.recordProfile(
        app,
        account,
        read.ok
          ? read.value
          : { status: "failed", kind: "unverified", message: read.error.message },
      );
    });
  type Recorded = Effect.Success<ReturnType<typeof checkOnce>>;
  const running = new Map<string, Deferred.Deferred<Recorded, unknown>>();
  const runCheck = (app: string, ref: AccountRef, account: string) =>
    Effect.gen(function* () {
      const key = `${app}\u0000${account}`;
      const joined = running.get(key);
      if (joined !== undefined) return yield* Deferred.await(joined);
      const done = yield* Deferred.make<Recorded, unknown>();
      running.set(key, done);
      return yield* checkOnce(app, ref, account).pipe(
        Effect.onExit((exit) =>
          Effect.andThen(
            Effect.sync(() => running.delete(key)),
            Deferred.done(done, exit),
          ),
        ),
      );
    });

  const recheckAfter = 5 * 60 * 1000;
  const stale = (checkedAt: unknown, now: number) =>
    checkedAt === null ||
    checkedAt === undefined ||
    now - new Date(checkedAt instanceof Date ? checkedAt : String(checkedAt)).getTime() >=
      recheckAfter;

  const recheckStale = (
    app: string,
    description: AppDescription,
    person: PagesPerson,
    rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
  ) =>
    Effect.gen(function* () {
      const checked = new Set(
        description.accounts
          .filter(
            (declaration) =>
              unreadableProvider(declaration) === undefined &&
              declaration.provider.checked === true,
          )
          .map((declaration) => declaration.name),
      );
      const now = Date.now();
      const candidates = new Map<string, Readonly<Record<string, unknown>>>();
      for (const row of rows) {
        const account = String(row["account"]);
        if (
          row["state"] === "linked" &&
          checked.has(String(row["name"])) &&
          (person.seesEveryMember ||
            (row["owner_kind"] === "user" && row["user_id"] === person.userId)) &&
          stale(row["health_checked_at"], now) &&
          !candidates.has(account)
        )
          candidates.set(account, row);
      }
      const claimed = new Set<string>();
      for (const [account, row] of candidates) {
        if (!(yield* options.broker.claimCheck(app, account, `${recheckAfter} milliseconds`)))
          continue;
        claimed.add(account);
        const ref: AccountRef = {
          name: String(row["name"]),
          owner:
            row["owner_kind"] === "user"
              ? { kind: "user", userId: String(row["user_id"]) }
              : { kind: "app" },
          accountId: account,
        };
        yield* options.background(
          runCheck(app, ref, account).pipe(
            Effect.asVoid,
            Effect.catchCause((cause) =>
              Effect.logWarning("A re-check of a linked account did not finish", {
                app,
                account,
                cause,
              }),
            ),
            Effect.withSpan("apps-host.accounts.recheck", {
              root: true,
              attributes: { "apps.app": app },
            }),
          ),
        );
      }
      return claimed;
    });

  const appOf = Effect.gen(function* () {
    const params = yield* HttpRouter.params;
    const id = params["app"] ?? "";
    const rows = yield* sql`select id, owner from executor_apps where id = ${id}`;
    const description = yield* activeDescription(sql, id);
    const row = rows[0];
    if (row === undefined || description === undefined) return undefined;
    return {
      app: { id: String(row["id"]) as AppId, owner: String(row["owner"]) as OwnerId },
      description,
      name: params["name"],
    };
  });

  type Target = {
    readonly app: { readonly id: AppId; readonly owner: OwnerId };
    readonly description: AppDescription;
    readonly name: string | undefined;
  };
  type Ask = (extra?: {
    readonly scope?: "user" | "app" | undefined;
    readonly member?: string | undefined;
  }) => Effect.Effect<PagesPerson, Refused, HttpServerRequest.HttpServerRequest>;

  const handle = (
    action: Exclude<PagesAction, "accounts.uses" | "members.endLinks" | "connections.return">,
    work: (
      target: Target,
      ask: Ask,
    ) => Effect.Effect<
      HttpServerResponse.HttpServerResponse,
      unknown,
      HttpServerRequest.HttpServerRequest
    >,
  ): Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    never,
    HttpServerRequest.HttpServerRequest | HttpRouter.RouteContext
  > =>
    Effect.gen(function* () {
      const target = yield* appOf;
      if (target === undefined) return refused(noApp);
      const ask: Ask = (extra = {}) =>
        options
          .access({ app: target.app, action, scope: extra.scope, member: extra.member })
          .pipe(Effect.mapError(() => new Refused(refusalFor(action, extra.scope, target.name))));
      return yield* work(target, ask);
    }).pipe(
      Effect.catch((error: unknown) => {
        const tag =
          typeof error === "object" && error !== null && "_tag" in error
            ? String((error as { _tag: unknown })._tag)
            : "Failed";
        return Effect.succeed(
          tag === "SchemaError"
            ? json({ _tag: "InvalidRequest" }, 400)
            : error instanceof Refused
              ? refused(error.message)
              : tag === "AccountConnectionRefused"
                ? json({ _tag: tag, message: connectionRefusal }, 403)
                : json({ _tag: tag }, 500),
        );
      }),
    );

  const accounts = handle("accounts.read", ({ app, description }, ask) =>
    Effect.gen(function* () {
      const person = yield* ask();
      yield* options.events.reap(app.id);
      const links =
        yield* sql`select l.name, l.owner_kind, l.user_id, l.linked_by, l.account, l.state,
          a.label, c.health, c.health_kind, c.health_message, c.info, c.health_checked_at,
          (c.status = 'rejected' and c.generation = a.credential_generation) as needs_reconnection,
          substring(a.encrypted_credentials from 1 for 1) = '\\x02'::bytea as used_one_password
        from apps_host_account_links l
        join executor_accounts a on a.id = l.account
        left join apps_host_account_checks c on c.app = l.app and c.account = l.account
        where l.app = ${app.id} order by l.created_at`;
      const visible = links.filter(
        (row) =>
          person.seesEveryMember || row["owner_kind"] === "app" || row["user_id"] === person.userId,
      );
      const held = new Set(yield* options.broker.heldByMembers(app.owner, links));
      const checking = yield* recheckStale(
        app.id,
        description,
        person,
        visible.filter((row) => held.has(row) && row["used_one_password"] !== true),
      );
      const declared = yield* Effect.forEach(description.accounts, (declaration) =>
        Effect.gen(function* () {
          const unreadable = unreadableProvider(declaration);
          const requirement =
            unreadable === undefined
              ? yield* options.links.requirement(app, declaration.name)
              : undefined;
          const provider = requirement?.provider ?? null;
          const mine = links.filter(
            (row) =>
              row["name"] === declaration.name &&
              (declaration.owner === "app" || row["user_id"] === person.userId),
          );
          const candidates =
            provider === null
              ? []
              : yield* sql`select id, label from executor_accounts
                  where owner = ${app.owner} and provider = ${provider} order by created_at`;
          const usable = yield* person.usableAccounts(
            candidates.map((candidate) => String(candidate["id"])),
          );
          const choices = candidates.filter((candidate) => usable.has(String(candidate["id"])));
          return {
            name: declaration.name,
            owner: declaration.owner,
            many: declaration.many === true,
            linkedForYou: mine.some((row) => row["state"] === "linked" && held.has(row)),
            provider: {
              id: provider,
              ...(unreadable === undefined
                ? shownProvider(declaration.provider)
                : {
                    name: String(declaration.provider?.name ?? declaration.name),
                    hosts: [],
                    methods: [],
                    checked: false,
                  }),
            },
            links: visible
              .filter((row) => row["name"] === declaration.name)
              .map((row) => ({
                owner:
                  row["owner_kind"] === "user"
                    ? { kind: "user", userId: String(row["user_id"]) }
                    : { kind: "app" },
                account: String(row["account"]),
                label: String(row["label"]),
                state: String(row["state"]),
                needsReconnection:
                  row["needs_reconnection"] === true ||
                  row["used_one_password"] === true ||
                  (row["state"] === "linked" && !held.has(row)),
                checking: checking.has(String(row["account"])),
                check:
                  unreadable !== undefined
                    ? unusable(unreadable)
                    : row["used_one_password"] === true
                      ? usedOnePassword(row["account"] as AccountId)
                      : row["health"] === null || row["health"] === undefined
                        ? null
                        : {
                            status: String(row["health"]),
                            kind: row["health_kind"] === null ? null : String(row["health_kind"]),
                            message:
                              row["health_message"] === null ? null : String(row["health_message"]),
                            info:
                              typeof row["info"] === "string"
                                ? JSON.parse(row["info"])
                                : row["info"],
                            checkedAt: row["health_checked_at"],
                          },
              })),
            choices: choices
              .filter((choice) => !mine.some((row) => row["account"] === choice["id"]))
              .map((choice) => ({ account: String(choice["id"]), label: String(choice["label"]) })),
          };
        }),
      );
      const failures = (yield* options.events.failures(app.id)).filter(
        (row) =>
          person.seesEveryMember ||
          row["user_id"] === null ||
          row["user_id"] === undefined ||
          row["user_id"] === person.userId,
      );
      const instant = (value: unknown) =>
        new Date(value instanceof Date ? value : String(value)).toISOString();
      const hookFailures = failures.map((row) => ({
        id: String(row["id"]),
        hook: row["kind"] === "unlinking" ? ("unlink" as const) : ("link" as const),
        cause: String(row["cause"]),
        name: String(row["name"]),
        userId:
          row["user_id"] === null || row["user_id"] === undefined ? null : String(row["user_id"]),
        account: String(row["account"]),
        label: String(row["label"]),
        error:
          row["last_error"] === null || row["last_error"] === undefined
            ? null
            : String(row["last_error"]),
        attempts: Number(row["attempts"]),
        since: instant(row["created_at"]),
        lastAttemptAt:
          row["last_attempt_at"] === null || row["last_attempt_at"] === undefined
            ? null
            : instant(row["last_attempt_at"]),
        retryAt: row["state"] === "pending" ? instant(row["next_at"]) : null,
      }));
      return json({ accounts: declared, hookFailures });
    }),
  );

  const declaredScope = (description: AppDescription, name: string | undefined) =>
    description.accounts.find((entry) => entry.name === name)?.owner;

  const connect = handle("accounts.connect", ({ app, description, name }, ask) =>
    Effect.gen(function* () {
      const scope = declaredScope(description, name);
      const person = yield* ask({ scope });
      if (scope === undefined || name === undefined) return json({ _tag: "NotDeclared" }, 404);
      if ((yield* startsLastHour(sql, app.id, person.userId)) >= STARTS_PER_HOUR)
        return json({ _tag: "TooManyStarts" }, 429);
      const started = yield* options.startConnection({
        app,
        requirement: name,
        scope,
        caller: person.userId,
      });
      yield* recordStart(sql, {
        connection: started.connection,
        app: app.id,
        startedBy: person.userId,
      });
      return json({ connection: started.connection, scope, url: started.url });
    }),
  );

  const link = handle("accounts.link", ({ app, description, name }, ask) =>
    Effect.gen(function* () {
      const scope = declaredScope(description, name);
      const person = yield* ask({ scope });
      if (scope === undefined || name === undefined) return json({ _tag: "NotDeclared" }, 404);
      const body = yield* Schema.decodeUnknownEffect(LinkBody)(
        yield* (yield* HttpServerRequest.HttpServerRequest).json,
      );
      if (!(yield* person.usableAccounts([body.account])).has(body.account))
        return refused(
          "You may not link that account: link one of your own, or one shared with you that you may use.",
        );
      const checked = yield* options
        .checkSaved({ app, requirement: name, account: body.account, subject: person.userId })
        .pipe(Effect.result);
      if (checked._tag === "Failure" && checked.failure._tag === "AccountCheckRefused")
        return json(
          {
            _tag: "AccountCheckRefused",
            kind: checked.failure.kind,
            message: checked.failure.appMessage,
          },
          422,
        );
      if (checked._tag === "Failure") return yield* Effect.fail(checked.failure);
      const input = {
        app,
        requirement: name,
        account: body.account,
        subject: person.userId,
      };
      const link = options.links.linkExisting(input);
      yield* options.observer === undefined
        ? link
        : options.observer.linking({ ...input, scope }, link);
      return json(
        checked.success === undefined ? { linked: true } : { linked: true, check: checked.success },
      );
    }),
  );

  const unlink = handle("accounts.unlink", ({ app, description, name }, ask) =>
    Effect.gen(function* () {
      const scope = declaredScope(description, name);
      if (scope === undefined || name === undefined) return json({ _tag: "NotDeclared" }, 404);
      const request = yield* HttpServerRequest.HttpServerRequest;
      const query = yield* Schema.decodeUnknownEffect(UnlinkQuery)(
        Object.fromEntries(new URL(request.url, "http://local").searchParams),
      );
      const person = yield* ask({ scope, member: query.userId });
      const owner: AccountRef["owner"] =
        scope === "app" ? { kind: "app" } : { kind: "user", userId: query.userId ?? person.userId };
      const many = description.accounts.find((entry) => entry.name === name)?.many === true;
      if (many && query.account === undefined)
        return json(
          {
            _tag: "AccountNotNamed",
            message: `${name} holds several accounts, so unlinking names one: ?account=<id>.`,
          },
          400,
        );
      const unlinking = yield* options.broker.unlink(app.id, {
        name,
        owner,
        ...(query.account === undefined ? {} : { accountId: query.account }),
      });
      if (unlinking && options.observer !== undefined)
        yield* options.observer.unlinked({
          app,
          account: query.account,
          scope,
          subject: person.userId,
        });
      if (unlinking) yield* Effect.flatMap(options.host, (host) => host.events(app.id));
      return json({ unlinking });
    }),
  );

  const checkAccount = handle("accounts.check", ({ app, description, name }, ask) =>
    Effect.gen(function* () {
      const body = yield* Schema.decodeUnknownEffect(CheckBody)(
        yield* (yield* HttpServerRequest.HttpServerRequest).json,
      );
      const person = yield* ask({ scope: declaredScope(description, name) });
      const ref = yield* options.broker.linkRef(app.id, body.account);
      if (
        ref === undefined ||
        ref.name !== name ||
        !(
          person.seesEveryMember ||
          (ref.owner.kind === "user" && ref.owner.userId === person.userId)
        )
      )
        return refused(
          `You may not check that account for ${name === undefined ? "this app" : `"${name}"`}: only its owner, or someone who manages the app, can.`,
        );
      const declaration = declarationOf(description, ref.name);
      const unreadable = declaration && unreadableProvider(declaration);
      return json(
        unreadable === undefined
          ? yield* runCheck(app.id, ref, body.account)
          : unusable(unreadable),
      );
    }),
  );

  const retryHook = handle("accounts.unlink", ({ app }, ask) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const event = decodeURIComponent(
        /\/accounts\/hooks\/([^/]+)\/retry$/u.exec(
          new URL(request.url, "http://pages.internal").pathname,
        )?.[1] ?? "",
      );
      const found = yield* options.events.retryable(app.id, event);
      if (found === undefined)
        return json({ _tag: "NotFound", message: "This app has no such hook delivery." }, 404);
      yield* ask({ scope: found.scope, member: found.member });
      if (found.kind !== "linked")
        return json(
          {
            _tag: "NotRetryable",
            message:
              "An unlink hook cannot run again: the account is no longer linked, so the hook would have nothing to work with.",
          },
          409,
        );
      if (found.state !== "failed")
        return json(
          {
            _tag: "NotRetryable",
            message: "This hook has not failed; Executor is still delivering it.",
          },
          409,
        );
      if (!(yield* options.events.retry(app.id, event)))
        return json(
          {
            _tag: "NotRetryable",
            message: "The account is no longer linked here, so its link hook cannot run again.",
          },
          409,
        );
      yield* Effect.flatMap(options.host, (host) => host.events(app.id));
      return json({ retrying: true });
    }),
  );

  const settingsList = handle("settings.read", ({ app }, ask) =>
    Effect.gen(function* () {
      yield* ask();
      return json({ settings: yield* options.settings.list(app.id) });
    }),
  );

  const settingSet = handle("settings.write", ({ app, name }, ask) =>
    Effect.gen(function* () {
      const person = yield* ask();
      const body = yield* Schema.decodeUnknownEffect(SettingBody)(
        yield* (yield* HttpServerRequest.HttpServerRequest).json,
      );
      const saved = yield* options.settings.set(app.id, name ?? "", body.value, person.userId);
      if (!saved) return json({ _tag: "NotSettable" }, 404);
      yield* options.settingsChanged(app.id);
      return json({ saved: true });
    }),
  );

  const settingCheck = handle("settings.check", ({ app, name }, ask) =>
    Effect.gen(function* () {
      yield* ask();
      const host = yield* options.host;
      return json(yield* host.checkSetting(app.id, name ?? ""));
    }),
  );

  const uses = Effect.gen(function* () {
    const params = yield* HttpRouter.params;
    const rows = yield* sql`select id, owner from executor_accounts
      where id = ${params["account"] ?? ""}`;
    const account = rows[0];
    if (account === undefined) return refused(usesRefusal);
    const allowed = yield* options
      .access({
        action: "accounts.uses",
        account: { id: String(account["id"]), owner: String(account["owner"]) as OwnerId },
      })
      .pipe(Effect.option);
    if (allowed._tag === "None") return refused(usesRefusal);
    const used =
      yield* sql`select u.app, a.name, u.claimed_caller, u.host_caller, u.host_call, u.pinned_by, u.uses, u.last_at
      from apps_host_account_uses u join executor_apps a on a.id = u.app
      where u.account = ${String(account["id"])}
      order by u.last_at desc limit 100`;
    return json({
      meaning: {
        hostCaller:
          "Who was signed in on the call the app used the account in, as Executor recorded it; null when nobody was (scheduled work, workflows, hooks).",
        claimedCaller:
          "Who the app said it was acting for; the app's own word, not checked by Executor.",
        hostCall:
          "The call the app used the account in, as Executor recorded it: a member's call by its kind and name, hook:<kind>:<name> for a link or unlink hook, profile:<name> or check:<name> for a check Executor ran, outside any call for work the app started on its own, or null for a use recorded before Executor kept this.",
        pinnedBy:
          "The grant whose pin chose this account for the call, or null when the caller's own link did.",
      },
      uses: used.map((row) => ({
        app: String(row["app"]),
        appName: String(row["name"]),
        hostCaller: row["host_caller"] === "" ? null : String(row["host_caller"]),
        claimedCaller: row["claimed_caller"] === "" ? null : String(row["claimed_caller"]),
        hostCall: row["host_call"] === "" ? null : String(row["host_call"]),
        pinnedBy:
          row["pinned_by"] === "" || row["pinned_by"] === undefined
            ? null
            : String(row["pinned_by"]),
        uses: Number(row["uses"]),
        lastAt: row["last_at"],
      })),
    });
  }).pipe(Effect.catch(() => Effect.succeed(json({ _tag: "Failed" }, 500))));

  const endLinks = Effect.gen(function* () {
    const params = yield* HttpRouter.params;
    const body = yield* Schema.decodeUnknownEffect(EndLinksBody)(
      yield* (yield* HttpServerRequest.HttpServerRequest).json,
    );
    const owner = body.owner as OwnerId;
    const app =
      body.app === undefined
        ? undefined
        : (yield* sql`select id, owner from executor_apps where id = ${body.app} and owner = ${owner}`)[0];
    if (body.app !== undefined && app === undefined) return refused(endLinksRefusal);
    const allowed = yield* options
      .access({
        action: "members.endLinks",
        owner,
        member: params["member"] ?? "",
        app: app === undefined ? undefined : { id: String(app["id"]) as AppId, owner },
      })
      .pipe(Effect.option);
    if (allowed._tag === "None") return refused(endLinksRefusal);
    const ended = yield* options.endMemberLinks({
      owner,
      member: params["member"] ?? "",
      app: app === undefined ? undefined : (String(app["id"]) as AppId),
    });
    return json({ ended });
  }).pipe(Effect.catch(() => Effect.succeed(json({ _tag: "Failed" }, 400))));

  const linkReturn = Effect.gen(function* () {
    const params = yield* HttpRouter.params;
    const body = yield* Schema.decodeUnknownEffect(ReturnBody)(
      yield* (yield* HttpServerRequest.HttpServerRequest).json,
    );
    const connection = params["connection"] ?? "";
    const started = yield* options.accountLink.startOf(connection);
    if (started === undefined) return json({ url: null });
    const person = yield* options
      .access({ action: "connections.return", app: started.app, startedBy: started.startedBy })
      .pipe(Effect.option);
    if (person._tag === "None" || person.value.userId !== started.startedBy)
      return json({ url: null });
    return json({ url: yield* options.accountLink.returnOf(connection, body.token) });
  }).pipe(Effect.catch(() => Effect.succeed(json({ _tag: "Failed" }, 400))));

  return Layer.mergeAll(
    iconRoute(options.sql),
    HttpRouter.add("POST", "/dashboard/api/apps-host/connections/:connection/return", linkReturn),
    HttpRouter.add("GET", "/dashboard/api/apps-host/accounts/:account/uses", uses),
    HttpRouter.add("POST", "/dashboard/api/apps-host/members/:member/end-links", endLinks),
    HttpRouter.add("GET", `${pagesPrefix}/:app/accounts`, accounts),
    HttpRouter.add("POST", `${pagesPrefix}/:app/accounts/:name/connections`, connect),
    HttpRouter.add("PUT", `${pagesPrefix}/:app/accounts/:name/link`, link),
    HttpRouter.add("DELETE", `${pagesPrefix}/:app/accounts/:name/link`, unlink),
    HttpRouter.add("POST", `${pagesPrefix}/:app/accounts/:name/check`, checkAccount),
    HttpRouter.add("POST", `${pagesPrefix}/:app/accounts/hooks/:event/retry`, retryHook),
    HttpRouter.add("GET", `${pagesPrefix}/:app/settings`, settingsList),
    HttpRouter.add("PUT", `${pagesPrefix}/:app/settings/:name`, settingSet),
    HttpRouter.add("POST", `${pagesPrefix}/:app/settings/:name/check`, settingCheck),
  );
};
