/**
 * Linked accounts. Executor is a broker: it stores the grant, refreshes it and
 * hands the app a fresh, real token. Whose account is always said explicitly.
 *
 * ```ts
 * export const accounts = Accounts.declare({
 *   user: { github: GitHub },   // each member links their own
 *   app: { slack: Slack },      // an admin links one for everyone
 * })
 *
 * const { user } = yield* Session.current
 * const github = yield* accounts.user.github.of(user.id)
 * const token = yield* github.accessToken            // Redacted: does not print in logs
 * const repos = yield* github.http.get("https://api.github.com/user/repos")  // token attached, a 401 retried once
 * ```
 *
 * The token is the base; `http` is a convenience that attaches it and, on a
 * 401, reports the rejected token (Executor renews it) and retries once. For a
 * command-line tool or a socket, use `accessToken` and call `reportRejected`
 * when the service refuses it.
 */
import { Clock, Context, Duration, Effect, Option, Redacted, Ref, Schema, Stream } from "effect";
import {
  FetchHttpClient,
  HttpBody,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpServerRequest,
} from "effect/http";
import * as AccountIdentity from "./internal/account-identity.ts";
import * as CatalogStore from "./internal/catalog-store.ts";
import * as Defects from "./internal/defects.ts";
import { CALL_HEADER } from "./contract.ts";
import type {
  AccountCredential,
  AccountDeclaration,
  AccountEvent,
  AccountCheckKind,
  AccountOwner,
  AccountProfile,
  AccountRef,
  ContractError,
  HostCapabilities,
} from "./contract.ts";
import { Host, HostInvocation } from "./internal/host.ts";
import {
  containsAny,
  crossesWithHeader,
  redirectTarget,
  refusal,
  sameOrigin,
} from "./internal/redirect-guard.ts";
import { remember } from "./internal/secrets.ts";
import type { Check, Identity, Many, Provider } from "./Provider.ts";
import * as Session from "./Session.ts";

/**
 * The owner has not linked this account to the app. `url` is the page where
 * they link it: an agent shows it to the person.
 */
export class NotLinked extends Schema.TaggedError<NotLinked>()("NotLinked", {
  account: Schema.String,
  owner: Schema.String,
  url: Schema.optionalKey(Schema.String),
  message: Schema.String,
}) {}

/**
 * The account's credential no longer works (the provider refused a renewed
 * token, or the person revoked access). `url` is where they reconnect it.
 */
export class NeedsReconnection extends Schema.TaggedError<NeedsReconnection>()(
  "NeedsReconnection",
  {
    account: Schema.String,
    owner: Schema.String,
    url: Schema.optionalKey(Schema.String),
    message: Schema.String,
  },
) {}

/** Executor could not answer: not running under Executor, or a host failure. */
export class AccountUnavailable extends Schema.TaggedError<AccountUnavailable>()(
  "AccountUnavailable",
  {
    account: Schema.String,
    message: Schema.String,
    /** For a refusal that ends by itself: how many milliseconds until it does. */
    retryAfterMs: Schema.optional(Schema.Number),
  },
) {}

export type AccountError = NotLinked | NeedsReconnection | AccountUnavailable;

/** The account's credential: the token, and every value it holds (several for a multi-field API key). */
export interface Credential {
  /** The provider's `auth` key the member signed in with, e.g. `"oauth"` or `"key"`, so an app can place the secret the way that method needs. */
  readonly method: string;
  /** The account's name in Executor, e.g. "Work": a member can name each account they link. */
  readonly label: string;
  readonly token: Redacted.Redacted<string>;
  readonly fields: Readonly<Record<string, Redacted.Redacted<string>>>;
  /** Epoch milliseconds, when known. */
  readonly expiresAt: number | null;
}

export interface Account {
  readonly name: string;
  /**
   * Executor's id for this account, stable while it stays linked, where known: a slot that holds
   * several, `.all` and a hook know it; a single slot's `.mine` and `.of` do not, as they ask the
   * host nothing until a token is needed.
   */
  readonly id: string | undefined;
  readonly owner: AccountOwner;
  /** The member who owns it, for a `user` account. */
  readonly userId: string | undefined;
  /**
   * The account's name in Executor ("Work"), where known: `.all` knows it, `.mine` and `.of` do not,
   * as they ask the host nothing until a token is needed. Read it from `credential.label`, which
   * comes with the credential at no extra cost.
   */
  readonly label: string | undefined;
  /** A fresh token. */
  readonly accessToken: Effect.Effect<Redacted.Redacted<string>, AccountError>;
  /** A fresh credential, with every field. */
  readonly credential: Effect.Effect<Credential, AccountError>;
  /** Effect's `HttpClient` with the token attached. On a 401 it reports the token and retries once. */
  readonly http: HttpClient.HttpClient.With<HttpClientError.HttpClientError | AccountError>;
  /** For non-HTTP uses (a CLI, a socket): tell Executor the provider rejected this token. */
  readonly reportRejected: (
    token: Redacted.Redacted<string>,
  ) => Effect.Effect<void, AccountUnavailable>;
}

export interface UserAccount {
  /** The name the app declared it under, e.g. `github`. */
  readonly name: string;
  /** The account of the member with this id. */
  readonly of: (userId: string) => Effect.Effect<Account, never, HttpClient.HttpClient>;
  /** The current caller's account. */
  readonly mine: Effect.Effect<Account, Session.NoSession, HttpClient.HttpClient>;
  /** Every member who has linked it. */
  readonly all: Stream.Stream<Account, AccountUnavailable, HttpClient.HttpClient>;
}

/** The app's own account: an effect of it, carrying the name the app declared it under. */
export type AppAccount = Effect.Effect<Account, never, HttpClient.HttpClient> & {
  readonly name: string;
};

/** One of several accounts under a `many` slot, with Executor's id for it and its name there. */
export interface Listed extends Account {
  readonly id: string;
  readonly label: string;
}

/** A `many` slot of member accounts. Each member may link several; none yet is an empty array. */
export interface ManyUserAccount {
  /** The name the app declared it under, e.g. `mail`. */
  readonly name: string;
  /** The current caller's accounts, oldest linked first. */
  readonly mine: Effect.Effect<
    ReadonlyArray<Listed>,
    Session.NoSession | AccountUnavailable,
    HttpClient.HttpClient
  >;
  /** The accounts of the member with this id, oldest linked first. */
  readonly of: (
    userId: string,
  ) => Effect.Effect<ReadonlyArray<Listed>, AccountUnavailable, HttpClient.HttpClient>;
  /** Every account every member has linked. */
  readonly all: Stream.Stream<Listed, AccountUnavailable, HttpClient.HttpClient>;
  /** One of the caller's own accounts by its id, e.g. the one a tool's input names. */
  readonly pick: (
    id: string,
  ) => Effect.Effect<
    Listed,
    Session.NoSession | NotLinked | AccountUnavailable,
    HttpClient.HttpClient
  >;
}

/** A `many` slot of app accounts: every account an admin linked, oldest first. */
export type ManyAppAccount = Effect.Effect<
  ReadonlyArray<Listed>,
  AccountUnavailable,
  HttpClient.HttpClient
> & {
  readonly name: string;
};

type Slot = Provider | Many;

export interface Declared<U extends Record<string, Slot>, A extends Record<string, Slot>> {
  readonly user: { readonly [K in keyof U]: U[K] extends Many ? ManyUserAccount : UserAccount };
  readonly app: { readonly [K in keyof A]: A[K] extends Many ? ManyAppAccount : AppAccount };
}

/** Every declaration in this bundle, for `describe()`. */
export const declarations: Array<AccountDeclaration> = [];
const checks = new Map<string, Check>();

const ownerLabel = (owner: AccountOwner) => (owner.kind === "app" ? "app" : `user:${owner.userId}`);

const capabilities = (name: string): Effect.Effect<HostCapabilities, AccountUnavailable> =>
  Effect.flatMap(Effect.service(Host), (host) =>
    host.capabilities === undefined
      ? Effect.fail(
          new AccountUnavailable({
            account: name,
            message: "Not running under Executor",
          }),
        )
      : Effect.succeed(host.capabilities),
  );

const call = <A>(name: string, f: (host: HostCapabilities) => Promise<A>) =>
  Effect.flatMap(capabilities(name), (host) =>
    Effect.tryPromise({
      try: () => f(host),
      catch: (cause) => new AccountUnavailable({ account: name, message: String(cause) }),
    }),
  );

const unavailable = (account: string, error: ContractError) =>
  new AccountUnavailable({
    account,
    message: error.message,
    ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
  });

const fromError = (ref: AccountRef, error: ContractError): AccountError => {
  const fields = {
    account: ref.name,
    owner: ownerLabel(ref.owner),
    message: error.message,
    ...(error.url === undefined ? {} : { url: error.url }),
  };
  return error.reason === "NotLinked"
    ? new NotLinked(fields)
    : error.reason === "NeedsReconnection"
      ? new NeedsReconnection(fields)
      : unavailable(ref.name, error);
};

/** The user the app is acting for: the caller of the current request, if any. */
const requestInvocation = Effect.map(
  Effect.serviceOption(HttpServerRequest.HttpServerRequest),
  Option.match({
    onNone: () => null,
    onSome: (request) => {
      const header = request.headers[CALL_HEADER];
      if (header === undefined) return null;
      try {
        const parsed = JSON.parse(header) as { readonly invocation?: unknown };
        return typeof parsed.invocation === "string" ? parsed.invocation : null;
      } catch {
        return null;
      }
    },
  }),
);

const invocation = Effect.flatMap(Effect.service(HostInvocation), (hosted) =>
  hosted === null ? requestInvocation : Effect.succeed(hosted),
);

const caller = Effect.map(
  Effect.option(Session.current),
  Option.match({
    onNone: () => null,
    onSome: (session) => session.user.id,
  }),
);

const redacted = (credential: AccountCredential): Credential => ({
  method: credential.method,
  label: credential.label,
  token: Redacted.make(credential.token),
  fields: Object.fromEntries(
    Object.entries(credential.fields).map(([key, value]) => [key, Redacted.make(value)]),
  ),
  expiresAt: credential.expiresAt,
});

const declaredHosts = (name: string): ReadonlyArray<string> =>
  declarations.find((declaration) => declaration.name === name)?.provider.hosts ?? [];

const secretsOf = (name: string, value: AccountCredential): ReadonlyArray<string> => {
  const method = declarations.find((declaration) => declaration.name === name)?.provider.auth[
    value.method
  ];
  const plain: unknown = method?.plain;
  return [
    value.token,
    ...Object.entries(value.fields).flatMap(([field, text]) =>
      Array.isArray(plain) && plain.includes(field) ? [] : [text],
    ),
  ];
};

const hostMatches = (pattern: string, url: URL) => {
  const separator = pattern.lastIndexOf(":");
  const [host, port] =
    separator > 0 && /^\d+$/u.test(pattern.slice(separator + 1))
      ? [pattern.slice(0, separator), pattern.slice(separator + 1)]
      : [pattern, ""];
  if (port !== url.port) return false;
  const hostname = url.hostname.toLowerCase();
  if (!host.startsWith("*.")) return hostname === host.toLowerCase();
  const domain = host.slice(2).toLowerCase();
  if (!hostname.endsWith(`.${domain}`)) return false;
  const label = hostname.slice(0, -(domain.length + 1));
  return label.length > 0 && !label.includes(".");
};

const onDeclaredHost = (name: string, url: URL) =>
  declaredHosts(name).some((pattern) => hostMatches(pattern, url));

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 20;

const manualRedirects = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(Effect.serviceOption(FetchHttpClient.RequestInit), (init) =>
    effect.pipe(
      Effect.provideService(FetchHttpClient.RequestInit, {
        ...Option.getOrElse(init, () => ({})),
        redirect: "manual",
      }),
    ),
  );

/** How long before a token's expiry a resolved copy is no longer reused, mirroring the broker's renewal window. */
const TOKEN_MARGIN_MS = 30_000;

/** The credential one invocation resolved, so every request it makes reuses it. */
interface HeldCredential {
  readonly invocation: string;
  readonly credential: Credential;
  readonly freshUntil: number;
}

const makeAccount = (
  ref: AccountRef,
  label?: string,
  given?: AccountCredential,
  id: string | undefined = ref.accountId,
): Effect.Effect<Account, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const base = yield* Effect.service(HttpClient.HttpClient);
    const held = yield* Ref.make<HeldCredential | undefined>(undefined);
    let secrets: ReadonlyArray<string> = [];
    const kept = (value: AccountCredential) => {
      secrets = secretsOf(ref.name, value);
      remember(ref.name, ref.owner, [value.token, ...Object.values(value.fields)], secrets);
      return redacted(value);
    };
    const resolve = Effect.gen(function* () {
      const use = { caller: yield* caller, invocation: yield* invocation };
      if (use.invocation !== null) {
        const now = yield* Clock.currentTimeMillis;
        const current = yield* Ref.get(held);
        if (
          current !== undefined &&
          current.invocation === use.invocation &&
          now < current.freshUntil
        )
          return current.credential;
      }
      const result = yield* call(ref.name, (host) => host.accounts.token(ref, use));
      if (!result.ok) return yield* Effect.fail(fromError(ref, result.error));
      const value = kept(result.value);
      if (use.invocation !== null)
        yield* Ref.set(held, {
          invocation: use.invocation,
          credential: value,
          freshUntil: value.expiresAt === null ? Infinity : value.expiresAt - TOKEN_MARGIN_MS,
        });
      return value;
    });
    const credential: Effect.Effect<Credential, AccountError> =
      given !== undefined ? Effect.sync(() => kept(given)) : resolve;
    const accessToken = Effect.map(credential, (value) => value.token);
    const reported = (token: Redacted.Redacted<string>) =>
      given !== undefined
        ? Effect.succeed(false)
        : Effect.andThen(
            Ref.set(held, undefined),
            Effect.flatMap(
              call(ref.name, (host) => host.accounts.rejected(ref, Redacted.value(token))),
              (result) =>
                result.ok
                  ? Effect.succeed(result.value.renewed)
                  : Effect.fail(unavailable(ref.name, result.error)),
            ),
          );
    const offHost = (url: URL) =>
      Defects.callerMayRead(
        new AccountUnavailable({
          account: ref.name,
          message:
            `${url.host} is not one of the hosts ${ref.name}'s provider declares, so account.http does not send its token there. ` +
            `Add "${url.host}" to the provider's hosts, or use account.accessToken with a client of your own.`,
        }),
      );
    const follow = (
      request: HttpClientRequest.HttpClientRequest,
      token: Redacted.Redacted<string>,
    ) =>
      Effect.gen(function* () {
        const origin = new URL(request.url).origin;
        let current = request;
        for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
          const url = new URL(current.url);
          if (!onDeclaredHost(ref.name, url)) return yield* Effect.fail(offHost(url));
          const carried = url.origin === origin;
          const response = yield* manualRedirects(
            base.execute(carried ? HttpClientRequest.bearerToken(current, token) : current),
          );
          const location = response.headers["location"];
          if (!REDIRECT_STATUSES.has(response.status) || location === undefined)
            return { response, carried };
          const next = redirectTarget(location, url);
          if (next === undefined) return { response, carried };
          if (!sameOrigin(new URL(origin), next) && containsAny(location, secrets))
            return yield* Effect.fail(
              new AccountUnavailable({
                account: ref.name,
                message: refusal(next, secrets, url),
              }),
            );
          const asGet =
            response.status === 303 ||
            ((response.status === 301 || response.status === 302) && current.method === "POST");
          if (!asGet && current.body._tag !== "Empty") return { response, carried };
          current = HttpClientRequest.setUrl(current, next.href);
          if (next.origin !== url.origin)
            for (const [name, value] of Object.entries(current.headers))
              if (
                name === "authorization" ||
                name === "cookie" ||
                name === "proxy-authorization" ||
                (!sameOrigin(url, next) && !crossesWithHeader(name, value, secrets))
              )
                current = HttpClientRequest.removeHeader(current, name);
          if (asGet)
            current = HttpClientRequest.setBody(
              HttpClientRequest.setMethod(current, current.method === "HEAD" ? "HEAD" : "GET"),
              HttpBody.empty,
            ).pipe(
              HttpClientRequest.removeHeader("content-type"),
              HttpClientRequest.removeHeader("content-length"),
            );
        }
        return yield* Effect.fail(
          new AccountUnavailable({
            account: ref.name,
            message: `${request.url} redirected more than ${MAX_REDIRECTS} times, so account.http stopped following it.`,
          }),
        );
      });
    const http = HttpClient.transform(base, (_, request) =>
      Effect.gen(function* () {
        const token = yield* accessToken;
        const first = yield* follow(request, token);
        if (first.response.status !== 401 || !first.carried) return first.response;
        yield* reported(token);
        const fresh = yield* accessToken;
        const retried = yield* follow(request, fresh);
        if (retried.response.status !== 401 || !retried.carried) return retried.response;
        yield* reported(fresh);
        yield* accessToken;
        return retried.response;
      }),
    );
    AccountIdentity.remember(
      http,
      id !== undefined
        ? Effect.succeed(id)
        : listed(ref.name, ref.owner).pipe(
            Effect.map((list) => (list.accounts.length === 1 ? list.accounts[0]?.id : undefined)),
            Effect.orElseSucceed(() => undefined),
          ),
      Effect.asVoid(credential),
    );
    AccountIdentity.signsWith(
      http,
      Effect.flatMap(credential, ({ method, token, fields }) =>
        CatalogStore.revisionOf(
          JSON.stringify([
            ref.name,
            ref.owner,
            id ?? null,
            method,
            Redacted.value(token),
            Object.entries(fields)
              .map(([field, value]) => [field, Redacted.value(value)] as const)
              .sort(([a], [b]) => (a < b ? -1 : 1)),
          ]),
        ),
      ),
    );
    return {
      name: ref.name,
      id,
      owner: ref.owner,
      userId: ref.owner.kind === "user" ? ref.owner.userId : undefined,
      label,
      accessToken,
      credential,
      http,
      reportRejected: (token) => Effect.asVoid(reported(token)),
    } satisfies Account;
  });

const AccountsRead = Context.Reference<Set<string> | undefined>("apps/Accounts/AccountsRead", {
  defaultValue: () => undefined,
});

const noted = <A, E, R>(name: string, effect: Effect.Effect<A, E, R>) =>
  Effect.andThen(
    Effect.map(Effect.service(AccountsRead), (read) => void read?.add(name)),
    effect,
  );

/**
 * The member accounts `effect` reads (a `user` slot's `mine`, `of` or `pick`), by declared name,
 * with what it answers. A part runs the `http` it is given through this to learn which accounts
 * its calls use, however the author composed the client from them.
 */
export const accountsReadBy = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<{ readonly value: A; readonly accounts: ReadonlyArray<string> }, E, R> =>
  Effect.suspend(() => {
    const read = new Set<string>();
    return Effect.map(Effect.provideService(effect, AccountsRead, read), (value) => ({
      value,
      accounts: [...read],
    }));
  });

/**
 * Note `names` as read by the enclosing {@link accountsReadBy}, for work that read them on behalf
 * of this request elsewhere, such as a listing shared with other requests of the same caller.
 */
export const notedRead = (names: ReadonlyArray<string>): Effect.Effect<void> =>
  Effect.map(Effect.service(AccountsRead), (read) => {
    for (const name of names) read?.add(name);
  });

const userAccount = (name: string): UserAccount => {
  const of = (userId: string) =>
    noted(name, makeAccount({ name, owner: { kind: "user", userId } }));
  return {
    name,
    of,
    mine: Effect.flatMap(Session.current, (session) => of(session.user.id)),
    all: Stream.unwrap(
      Effect.flatMap(
        call(name, (host) => host.accounts.owners(name)),
        (result) =>
          result.ok
            ? Effect.succeed(
                Stream.mapEffect(Stream.fromIterable(result.value), (entry) =>
                  makeAccount(
                    { name, owner: entry.owner },
                    entry.label,
                    undefined,
                    entry.accountId,
                  ),
                ),
              )
            : Effect.fail(unavailable(name, result.error)),
      ),
    ),
  };
};

const listed = (
  name: string,
  owner: AccountOwner,
): Effect.Effect<
  { readonly accounts: ReadonlyArray<Listed>; readonly url: string | null },
  AccountUnavailable,
  HttpClient.HttpClient
> =>
  Effect.flatMap(
    call(name, (host) => host.accounts.list(name, owner)),
    (result) =>
      result.ok
        ? Effect.map(
            Effect.forEach(result.value.accounts, (entry) =>
              Effect.map(
                makeAccount({ name, owner, accountId: entry.accountId }, entry.label),
                (account): Listed => ({ ...account, id: entry.accountId, label: entry.label }),
              ),
            ),
            (accounts) => ({ accounts, url: result.value.url }),
          )
        : Effect.fail(unavailable(name, result.error)),
  );

/** A member account the current caller has not linked, with Executor's link for linking it. */
export interface Unlinked {
  readonly name: string;
  readonly url: string;
}

/**
 * The `user` accounts the app declares that the current caller has not linked, each with the
 * secure link where they link it themselves: one question to Executor per account. None when
 * nobody is signed in, the app declares none, or Executor cannot say.
 */
export const callerUnlinked: Effect.Effect<ReadonlyArray<Unlinked>> = Effect.gen(function* () {
  const session = yield* Effect.option(Session.current);
  if (Option.isNone(session)) return [];
  const owner: AccountOwner = { kind: "user", userId: session.value.user.id };
  const found = yield* Effect.forEach(
    declarations.filter((declaration) => declaration.owner === "user"),
    (declaration) =>
      call(declaration.name, (host) => host.accounts.list(declaration.name, owner)).pipe(
        Effect.map((result): ReadonlyArray<Unlinked> =>
          result.ok && result.value.accounts.length === 0 && result.value.url !== null
            ? [{ name: declaration.name, url: result.value.url }]
            : [],
        ),
        Effect.orElseSucceed((): ReadonlyArray<Unlinked> => []),
      ),
  );
  return found.flat();
});

/**
 * The account with this Executor id, if it is still linked under `name` for `owner`: one question
 * to Executor, which lists only live links. A single slot and a `many` slot answer alike.
 */
export const linkedById = (
  name: string,
  owner: AccountOwner,
  accountId: string,
): Effect.Effect<Option.Option<Listed>, AccountUnavailable, HttpClient.HttpClient> =>
  Effect.map(listed(name, owner), (list) =>
    Option.fromUndefinedOr(list.accounts.find((account) => account.id === accountId)),
  );

const manyUserAccount = (name: string): ManyUserAccount => {
  const of = (userId: string) =>
    noted(
      name,
      Effect.map(listed(name, { kind: "user", userId }), (list) => list.accounts),
    );
  const mine = Effect.flatMap(Session.current, (session) => of(session.user.id));
  return {
    name,
    of,
    mine,
    all: Stream.unwrap(
      Effect.flatMap(
        call(name, (host) => host.accounts.owners(name)),
        (result) =>
          result.ok
            ? Effect.succeed(
                Stream.mapEffect(
                  Stream.fromIterable(
                    result.value.flatMap((entry) =>
                      entry.accountId === undefined
                        ? []
                        : [{ ...entry, accountId: entry.accountId }],
                    ),
                  ),
                  (entry) =>
                    Effect.map(
                      makeAccount(
                        { name, owner: entry.owner, accountId: entry.accountId },
                        entry.label,
                      ),
                      (account): Listed => ({
                        ...account,
                        id: entry.accountId,
                        label: entry.label,
                      }),
                    ),
                ),
              )
            : Effect.fail(unavailable(name, result.error)),
      ),
    ),
    pick: (id) =>
      noted(
        name,
        Effect.gen(function* () {
          const session = yield* Session.current;
          const owner: AccountOwner = { kind: "user", userId: session.user.id };
          const list = yield* listed(name, owner);
          const found = list.accounts.find((account) => account.id === id);
          if (found !== undefined) return found;
          return yield* new NotLinked({
            account: name,
            owner: ownerLabel(owner),
            message: `No ${name} account ${id} is linked for ${ownerLabel(owner)}.`,
            ...(list.url === null ? {} : { url: list.url }),
          });
        }),
      ),
  };
};

const manyAppAccount = (name: string): ManyAppAccount =>
  Object.assign(
    Effect.map(listed(name, { kind: "app" }), (list) => list.accounts),
    { name },
  );

/** Declare the accounts the app uses: `user` accounts each member links, `app` accounts an admin links once. */
const isMany = (slot: Slot): slot is Many => "many" in slot;

const declareSlot = (name: string, owner: "user" | "app", slot: Slot) => {
  const provider = isMany(slot) ? slot.many : slot;
  const declaration: AccountDeclaration = {
    name,
    owner,
    provider: provider.description,
    ...(isMany(slot) ? { many: true as const } : {}),
  };
  const at = declarations.findIndex((each) => each.name === name);
  if (at === -1) declarations.push(declaration);
  else declarations[at] = declaration;
  if (provider.check !== undefined) checks.set(name, provider.check);
};

/**
 * Declare the accounts the app uses: `user` accounts each member links, `app` accounts an admin
 * links once. `Provider.many(provider)` makes a slot that holds several accounts of one provider.
 */
export const declare = <
  const U extends Record<string, Slot> = {},
  const A extends Record<string, Slot> = {},
>(spec: {
  readonly user?: U;
  readonly app?: A;
}): Declared<U, A> => {
  const user: Record<string, UserAccount | ManyUserAccount> = {};
  const app: Record<string, AppAccount | ManyAppAccount> = {};
  for (const [name, slot] of Object.entries(spec.user ?? {})) {
    declareSlot(name, "user", slot);
    user[name] = isMany(slot) ? manyUserAccount(name) : userAccount(name);
  }
  for (const [name, slot] of Object.entries(spec.app ?? {})) {
    declareSlot(name, "app", slot);
    app[name] = isMany(slot)
      ? manyAppAccount(name)
      : Object.assign(makeAccount({ name, owner: { kind: "app" } }), { name });
  }
  return { user, app } as Declared<U, A>;
};

/**
 * The account a hook runs for. Its token works in both hooks, in an unlink hook for a member who
 * left the organization too, within 10 minutes of their departure.
 */
export interface Linked extends Account {
  /** Executor's id for this account: stable while it stays linked, new only when a different account is linked. */
  readonly id: string;
  /** The account's id at the provider, when its check returned one (e.g. a Slack team id). */
  readonly externalId: string | null;
}

export interface HookEvent {
  /** Stable for one delivery, so a retried delivery can be recognised. */
  readonly id: string;
  /**
   * Why it runs. `link`/`unlink`: a person linked or unlinked the account. `deploy`: a new version
   * was activated and every linked account is offered to the link hook again, so a hook added later
   * runs for accounts linked before it existed. `removed`: the account, or the app itself, is being removed from Executor.
   */
  readonly cause: AccountEvent["cause"];
  readonly account: Linked;
}

export interface HookHandlers<R> {
  /** After an account is linked to the app. */
  readonly onLink?: (event: HookEvent) => Effect.Effect<void, unknown, R>;
  /**
   * Before an account is unlinked, while its token still works, for a member removed from the
   * organization too (within 10 minutes of the removal).
   */
  readonly onUnlink?: (event: HookEvent) => Effect.Effect<void, unknown, R>;
}

/**
 * Hooks on linking and unlinking, e.g. to register a webhook at the provider
 * and remove it again. The link hook runs more than once for the same account:
 * after every deploy (`cause: "deploy"`), and again when a delivery is retried
 * after a failure (same `id`). Make it safe to repeat: check what is already
 * registered before registering. An `onUnlink` that fails or takes longer than
 * about 30 seconds does not stop the unlink; the failure is shown on the app's
 * page. A failing `onLink` is retried a few times, then shown there too.
 *
 * Unlinking stops Executor handing out new tokens for the account. A token
 * already handed to the app stays usable until the provider expires it:
 * unlinking does not revoke it at the provider.
 */
export const hooks = <R>(
  _accounts: Declared<Record<string, Slot>, Record<string, Slot>>,
  handlers: HookHandlers<R>,
): HookHandlers<R> => {
  registered.push(handlers as HookHandlers<unknown>);
  return handlers;
};

const registered: Array<HookHandlers<unknown>> = [];

/** How many link and unlink hooks this bundle registered, for `describe()`. */
export const hookCounts = (): {
  readonly onLink: number;
  readonly onUnlink: number;
} => ({
  onLink: registered.filter((handlers) => handlers.onLink !== undefined).length,
  onUnlink: registered.filter((handlers) => handlers.onUnlink !== undefined).length,
});

const CHECK_KINDS = new Set([
  "unauthorized",
  "forbidden",
  "rate_limited",
  "unavailable",
  "rejected",
]);
const IDENTITY_FIELDS = [
  "externalId",
  "displayName",
  "username",
  "email",
  "avatarUrl",
  "profileUrl",
] as const;

const tagOf = (error: unknown) => {
  const tag =
    typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : "";
  return /^[A-Za-z][A-Za-z0-9]{0,40}$/u.test(tag) ? tag : "Error";
};

const failedCheck = (error: unknown): AccountProfile => {
  if (typeof error === "object" && error !== null) {
    const { kind, message } = error as { readonly kind?: unknown; readonly message?: unknown };
    if (typeof kind === "string" && CHECK_KINDS.has(kind) && typeof message === "string")
      return { status: "failed", kind: kind as AccountCheckKind, message };
  }
  const tag = tagOf(error);
  if (tag === "Unverified" || tag === "NotLinked" || tag === "AccountUnavailable")
    return {
      status: "failed",
      kind: "unverified",
      message: String((error as { readonly message: unknown }).message),
    };
  if (tag === "NeedsReconnection")
    return {
      status: "failed",
      kind: "unauthorized",
      message: String((error as { readonly message: unknown }).message),
    };
  if (tag === "TimeoutError")
    return {
      status: "failed",
      kind: "unverified",
      message: "The check did not finish within 10 s.",
    };
  return {
    status: "failed",
    kind: "unverified",
    message: `The check could not complete (${tag}).`,
  };
};

const identityInfo = (identity: Identity) =>
  Object.fromEntries(
    IDENTITY_FIELDS.flatMap((field) => {
      const value = identity[field];
      return typeof value === "string" ? [[field, value]] : [];
    }),
  );

/**
 * Run a linked account's check, here in the app, bounded to 10 s: its provider's `check`, given
 * the account. A failure says its kind; one that is no {@link CheckFailure} could not verify it.
 */
export const runCheck = (
  ref: AccountRef,
  given?: AccountCredential,
): Effect.Effect<AccountProfile, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const check = checks.get(ref.name);
    if (check === undefined) return { status: "unchecked" } as const;
    const account = yield* makeAccount(ref, given?.label, given);
    return yield* check(account).pipe(
      Effect.map((identity): AccountProfile => ({ status: "ok", info: identityInfo(identity) })),
      Effect.timeout(Duration.seconds(10)),
      Effect.catch((error) => Effect.succeed(failedCheck(error))),
      Effect.catchCause(() =>
        Effect.succeed<AccountProfile>({
          status: "failed",
          kind: "unverified",
          message: "The check could not complete (Defect).",
        }),
      ),
    );
  });

/**
 * Runs the registered hooks for one event, in the app's own context. `externalId` is what the
 * check run just before returned, when it returned one.
 */
export const runHooks = (
  event: AccountEvent,
  externalId: string | null = event.account.externalId,
): Effect.Effect<void, unknown, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const handlers = registered
      .map((entry) => (event.kind === "linked" ? entry.onLink : entry.onUnlink))
      .filter((handler) => handler !== undefined);
    if (handlers.length === 0) return;
    const id = event.account.accountId;
    if (id === undefined)
      return yield* Effect.die(
        new Error(`The host sent a hook event for ${event.account.name} without its account id.`),
      );
    const account = yield* makeAccount(event.account, event.account.label);
    const linked: Linked = { ...account, id, externalId };
    for (const handler of handlers) {
      yield* handler({
        id: event.id,
        cause: event.cause,
        account: linked,
      }) as Effect.Effect<void, unknown>;
    }
  });
