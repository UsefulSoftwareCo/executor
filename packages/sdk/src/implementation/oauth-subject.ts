import type { OAuthSubjectTokenField } from "apps/contracts";
import { Clock, Data, Effect, Match, Option, Redacted } from "effect";
import { SubjectAccountConsent } from "../contracts/executor.ts";
import {
  hasOboGrant,
  OAuthSetupFailed,
  type OAuthGrant,
  type OAuthReconnectRequired,
  type OAuthRenewalFailed,
} from "../contracts/oauth.ts";
import {
  providerMethod,
  type Provider,
  type ProviderDefinition,
  type ProviderNotFound,
} from "../contracts/provider.ts";
import {
  AccountId,
  type CredentialsError,
  type JsonObject,
  type OwnerId,
  type ProviderId,
  StorageError,
} from "../contracts/shared.ts";
import type { StoredAccount } from "../contracts/storage.ts";
import { lockedAccount, ownedAccount } from "./accounts.ts";
import { query, type Query } from "./database.ts";
import {
  invalidExchangeRequest,
  subjectGrantStage,
  type JwtBearerInput,
  type OAuthProtocol,
  type TokenAnswer,
  type TokenExchangeInput,
} from "./oauth-protocol.ts";
import type { AccountUseRefused, CredentialPurpose } from "./oauth.ts";
import type { AccountCredential } from "./provider.ts";

/**
 * RFC 8693 §2.1 and RFC 7523 §2.1 need a subject token for every exchange.
 * `SubjectTokenUnavailable` says the grant's binding can supply none until the account is
 * connected again; `SubjectTokenDeferred` says the subject account `reconnect` holds no `field`
 * token right now, so the grant is kept and asks again on its next use, and names `retryAfter`
 * when the account was renewed too recently to be renewed for one yet; `SubjectTokenRefused`
 * says the service refused the subject account's token and its renewal brought no other: `final`
 * when the renewal left the token as it was, otherwise the account cannot supply another yet, and
 * the grant is kept and sends no exchange for 30 seconds; `SubjectTokenEndpointUntrusted` says
 * nobody confirmed sending a subject account's token to the token endpoint, client, audience,
 * resource or set of scopes a new or changed binding names, or that the token endpoint a connect
 * resolved is not the one the person was shown.
 */
export class SubjectTokenUnavailable extends Data.TaggedError("SubjectTokenUnavailable")<{}> {}

export class SubjectTokenDeferred extends Data.TaggedError("SubjectTokenDeferred")<{
  readonly reconnect: AccountId;
  readonly field: OAuthSubjectTokenField;
  readonly retryAfter?: Date;
}> {}

export class SubjectTokenRefused extends Data.TaggedError("SubjectTokenRefused")<{
  readonly final: boolean;
}> {}

export class SubjectTokenEndpointUntrusted extends Data.TaggedError(
  "SubjectTokenEndpointUntrusted",
)<{}> {}

export type SubjectTokenError =
  | SubjectTokenUnavailable
  | SubjectTokenDeferred
  | AccountUseRefused
  | StorageError
  | CredentialsError
  | OAuthReconnectRequired
  | OAuthRenewalFailed;

type OboExchange = { readonly subjectTokenField: OAuthSubjectTokenField } & (
  | ({ readonly grant: "token_exchange" } & Omit<TokenExchangeInput, "subjectToken">)
  | ({ readonly grant: "jwt_bearer" } & Omit<JwtBearerInput, "subjectToken">)
);

export interface IssuedTokens {
  readonly tokens: TokenAnswer;
  readonly subjectAccount?: AccountId | undefined;
  readonly keeping?: string | undefined;
}

interface SubjectAccountToken {
  readonly account: StoredAccount;
  readonly provider: ProviderDefinition;
  readonly fields: JsonObject;
  readonly field: OAuthSubjectTokenField;
}

export interface SuppliedSubjectToken {
  readonly token: Redacted.Redacted<string>;
  readonly suppliedBy: SubjectAccountToken;
}

/**
 * RFC 6749 §5.2: what may still renew a grant once `invalid_grant` refuses its token request.
 * `dropRefresh` when it was the refresh token that ended on a grant that can exchange its
 * subject token instead, `replaceSubject` when the exchange presented `supplied`, whose subject
 * account may hold a newer token by now.
 */
export type RetryStep =
  | { readonly kind: "dropRefresh" }
  | { readonly kind: "replaceSubject"; readonly supplied: SuppliedSubjectToken };

interface SubjectLookup {
  readonly purpose: CredentialPurpose;
  readonly owner: OwnerId;
  readonly field: OAuthSubjectTokenField;
  readonly subjectAccount: AccountId | undefined;
  readonly visited: ReadonlySet<AccountId>;
  readonly rebinding?: boolean;
}

interface OboConnect {
  readonly protocol: OAuthProtocol;
  readonly exchange: OboExchange;
  readonly existing: AccountId | undefined;
  readonly input: {
    readonly owner: OwnerId;
    readonly subjectAccount?: AccountId | undefined;
    readonly confirmedTokenEndpoint?: string | undefined;
  };
}

interface OAuthSubjectDependencies {
  readonly db: Query;
  readonly readGrant: (
    account: AccountId,
    encrypted: Uint8Array,
  ) => Effect.Effect<OAuthGrant, StorageError | CredentialsError>;
  readonly storedProvider: (
    provider: ProviderId,
  ) => Effect.Effect<Provider, StorageError | ProviderNotFound>;
  /**
   * RFC 6749 §6: `rejected` refreshes the account, at most once in its rejection window, when
   * it still holds those fields. With `retainIdToken` that renewal also keeps the ID token it is
   * issued, and every later one does; an account that keeps none yet is renewed whatever fields
   * it holds.
   */
  readonly resolveAccount: (request: {
    readonly purpose: CredentialPurpose;
    readonly account: StoredAccount;
    readonly provider: ProviderDefinition;
    readonly visited: ReadonlySet<AccountId>;
    readonly rejected?: JsonObject;
    readonly retainIdToken?: boolean;
  }) => Effect.Effect<
    {
      readonly credential: AccountCredential;
      readonly deferred: boolean;
      readonly retryAfterMs?: number | undefined;
    },
    | AccountUseRefused
    | StorageError
    | CredentialsError
    | OAuthReconnectRequired
    | OAuthRenewalFailed
  >;
}

const subjectAccountOf = (
  db: Query,
  account: AccountId,
): Effect.Effect<AccountId | null, StorageError> =>
  query(() => db.findFirst("oauthGrants", { where: (b) => b("id", "=", account) })).pipe(
    Effect.map((row) => row?.subjectAccount ?? null),
  );

const leadsBackTo = (db: Query, subject: AccountId, dependents: ReadonlySet<AccountId>) =>
  Effect.gen(function* () {
    const seen = new Set<AccountId>();
    let cursor: AccountId | null = subject;
    while (cursor !== null && !dependents.has(cursor) && !seen.has(cursor)) {
      seen.add(cursor);
      cursor = yield* subjectAccountOf(db, cursor);
    }
    return cursor !== null && dependents.has(cursor);
  });

type ExchangeTarget = {
  readonly server: { readonly token_endpoint: string };
  readonly client: { readonly client_id: string };
  readonly scopes: ReadonlyArray<string>;
  readonly scopeSeparator?: string | undefined;
  readonly resource?: string | undefined;
  readonly subjectTokenField: OAuthSubjectTokenField;
} & (
  | {
      readonly grant: "token_exchange";
      readonly audience?: string | undefined;
      readonly subjectTokenType?: string | undefined;
      readonly requestedTokenType?: string | undefined;
    }
  | { readonly grant: "jwt_bearer"; readonly requestedTokenUse?: string | undefined }
);

/**
 * RFC 8693 §2.1 and RFC 7523 §2.1: what an exchange sends its subject token to, how it presents
 * it and what it asks for with it. The token endpoint alone does not say, since one endpoint
 * such as Microsoft Entra's `/organizations` serves every client and audience.
 */
const exchangeTarget = (exchange: ExchangeTarget) =>
  JSON.stringify([
    exchange.grant,
    exchange.server.token_endpoint,
    exchange.client.client_id,
    exchange.scopes.toSorted(),
    exchange.scopes.length > 1 ? (exchange.scopeSeparator ?? " ") : null,
    exchange.resource ?? null,
    exchange.subjectTokenField,
    ...(exchange.grant === "token_exchange"
      ? [
          exchange.audience ?? null,
          exchange.subjectTokenType ?? null,
          exchange.requestedTokenType ?? null,
        ]
      : [exchange.requestedTokenUse ?? null]),
  ]);

const subjectTokenMissing = () =>
  Effect.fail(new OAuthSetupFailed({ reason: "subject_token_unavailable" }));

/**
 * RFC 8693 §2.1 and RFC 7523 §2.1 need a subject token for every exchange: the reason a connect
 * reports for each way its subject account supplied none, or nobody confirmed sending it.
 */
export const subjectSetupFailures = {
  SubjectTokenUnavailable: subjectTokenMissing,
  SubjectTokenDeferred: ({ field, retryAfter }: SubjectTokenDeferred) =>
    retryAfter !== undefined
      ? Effect.fail(new OAuthSetupFailed({ reason: "rate_limited", retryAfter }))
      : field === "id_token"
        ? Effect.fail(new OAuthSetupFailed({ reason: "subject_id_token_unavailable" }))
        : subjectTokenMissing(),
  AccountUseRefused: subjectTokenMissing,
  SubjectTokenEndpointUntrusted: () =>
    Effect.fail(new OAuthSetupFailed({ reason: "subject_token_endpoint_untrusted" })),
  OAuthReconnectRequired: () =>
    Effect.fail(new OAuthSetupFailed({ reason: "subject_token_rejected" })),
  OAuthRenewalFailed: (error: OAuthRenewalFailed) =>
    Effect.fail(
      new OAuthSetupFailed({
        reason: Match.value(error.reason).pipe(
          Match.whenOr(
            "rate_limited",
            "service_unavailable",
            "incompatible_response",
            (reason) => reason,
          ),
          Match.orElse(() => "subject_token_rejected" as const),
        ),
        ...(error.cause === undefined ? {} : { cause: error.cause }),
        ...(error.retryAfter === undefined ? {} : { retryAfter: error.retryAfter }),
      }),
    ),
};

const exchangeToken = (
  protocol: OAuthProtocol,
  exchange: OboExchange,
  token: Redacted.Redacted<string>,
) => {
  const subjectToken = Redacted.value(token);
  return exchange.grant === "token_exchange"
    ? protocol.tokenExchange({ ...exchange, subjectToken })
    : protocol.jwtBearer({ ...exchange, subjectToken });
};

/**
 * The subject token of an RFC 8693 token exchange or an RFC 7523 JWT bearer grant: the subject
 * account that supplies it, the exchange that presents it, and the binding a connect saves.
 * `resolveAccount` reads a subject account's own credentials, so an account whose subject
 * account also exchanges a token renews along the whole chain.
 */
export const makeOAuthSubject = ({
  db,
  readGrant,
  storedProvider,
  resolveAccount,
}: OAuthSubjectDependencies) => {
  const savedGrant = (account: AccountId, encrypted: Uint8Array) =>
    Effect.option(readGrant(account, encrypted)).pipe(Effect.map(Option.getOrUndefined));

  const storedGrant = (account: AccountId) =>
    Effect.gen(function* () {
      const row = yield* query(() =>
        db.findFirst("oauthGrants", { where: (b) => b("id", "=", account) }),
      );
      const grant = row === null ? undefined : yield* savedGrant(account, row.encrypted);
      if (row !== null && grant === undefined)
        yield* Effect.logWarning("A saved OAuth grant could not be read").pipe(
          Effect.annotateLogs("executor.account.id", account),
        );
      return row === null || grant === undefined
        ? undefined
        : { grant, subjectAccount: row.subjectAccount, refused: row.status === "reconnect" };
    });

  const idTokenExchanged = (account: AccountId) =>
    Effect.gen(function* () {
      const dependents = yield* query(() =>
        db.findMany("oauthGrants", { where: (b) => b("subjectAccount", "=", account) }),
      );
      for (const dependent of dependents) {
        const grant = yield* savedGrant(AccountId.make(dependent.id), dependent.encrypted);
        if (grant !== undefined && hasOboGrant(grant) && grant.subjectTokenField === "id_token")
          return true;
      }
      return false;
    });

  const heldIdToken = (account: AccountId) =>
    storedGrant(account).pipe(
      Effect.map((saved) =>
        saved !== undefined && "idToken" in saved.grant ? saved.grant.idToken : undefined,
      ),
    );

  const heldToken = (account: AccountId, field: OAuthSubjectTokenField, fields: JsonObject) =>
    Effect.gen(function* () {
      const value = field === "id_token" ? yield* heldIdToken(account) : fields[field];
      return typeof value === "string" && value.length > 0 ? value : undefined;
    });

  /**
   * https://openid.net/specs/openid-connect-core-1_0.html#RefreshTokenResponse: a refresh may
   * issue an ID token, and an account keeps one only once a binding needs it. A `rebinding`
   * connect, one that binds a new or changed subject account, renews the account once, so the
   * binding is saved only when its refresh issues ID tokens; otherwise an account that holds
   * none is renewed, at most once in its rejection window, and keeps the ID token of that
   * renewal and of each later one. A renewal that waits out the rejection window proves
   * nothing about the service, so it answers with how long to wait. A `client_credentials`
   * account signs no user in and is never asked.
   */
  const accountIdToken = (
    request: Parameters<OAuthSubjectDependencies["resolveAccount"]>[0],
    rebinding: boolean,
  ) =>
    Effect.gen(function* () {
      const { account, provider } = request;
      const method = providerMethod(provider, account.method);
      if (
        method?.type !== "oauth2" ||
        method.grant === "client_credentials" ||
        method.scopes?.includes("openid") !== true
      )
        return undefined;
      const retaining = (rejected: JsonObject) =>
        resolveAccount({ ...request, rejected, retainIdToken: true });
      const waiting = (renewal: { readonly retryAfterMs?: number | undefined }) =>
        renewal.retryAfterMs === undefined ? undefined : { retryAfterMs: renewal.retryAfterMs };
      const saved = rebinding ? yield* storedGrant(account.id) : undefined;
      const first =
        saved === undefined ? yield* resolveAccount(request) : yield* retaining(saved.grant.fields);
      const fields = Redacted.value(first.credential.fields);
      const held = yield* heldIdToken(account.id);
      if (held !== undefined) return { token: held, fields };
      if (saved !== undefined) return waiting(first);
      const renewed = yield* retaining(fields);
      const token = yield* heldIdToken(account.id);
      return token === undefined
        ? waiting(renewed)
        : { token, fields: Redacted.value(renewed.credential.fields) };
    });

  const readSubjectToken = ({
    purpose,
    owner,
    field,
    subjectAccount: id,
    visited,
    rebinding,
  }: SubjectLookup): Effect.Effect<SuppliedSubjectToken, SubjectTokenError> =>
    Effect.gen(function* () {
      if (id === undefined || visited.has(id)) return yield* new SubjectTokenUnavailable();
      const account = yield* ownedAccount(db, { account: id, owner }).pipe(
        Effect.catchTag("AccountNotFound", () => Effect.fail(new SubjectTokenUnavailable())),
      );
      const provider = yield* storedProvider(account.provider).pipe(
        Effect.catchTag("ProviderNotFound", () => Effect.fail(new StorageError())),
      );
      if (providerMethod(provider.definition, account.method)?.type !== "oauth2")
        return yield* new SubjectTokenUnavailable();
      const request = {
        purpose,
        account,
        provider: provider.definition,
        visited: new Set([...visited, account.id]),
      };
      const supplied =
        field === "id_token"
          ? yield* accountIdToken(request, rebinding === true)
          : yield* resolveAccount(request).pipe(
              Effect.map(({ credential }) => {
                const fields = Redacted.value(credential.fields);
                const token = fields[field];
                return typeof token === "string" && token.length > 0
                  ? { token, fields }
                  : undefined;
              }),
            );
      if (supplied === undefined) return yield* new SubjectTokenDeferred({ reconnect: id, field });
      if ("retryAfterMs" in supplied)
        return yield* new SubjectTokenDeferred({
          reconnect: id,
          field,
          retryAfter: new Date((yield* Clock.currentTimeMillis) + supplied.retryAfterMs),
        });
      return {
        token: Redacted.make(supplied.token),
        suppliedBy: { account, provider: provider.definition, fields: supplied.fields, field },
      };
    });

  /**
   * RFC 6749 §5.2's `invalid_grant` refuses the subject token presented, which may only be
   * stale, so its subject account is renewed, at most once in its rejection window, and answers
   * with the token it then holds, or with `SubjectTokenRefused` when that is none or the one
   * refused.
   */
  const replacedSubjectToken = (
    { purpose, visited }: Pick<SubjectLookup, "purpose" | "visited">,
    { token: refused, suppliedBy }: SuppliedSubjectToken,
  ) =>
    Effect.gen(function* () {
      const renewed = yield* resolveAccount({
        purpose,
        account: suppliedBy.account,
        provider: suppliedBy.provider,
        visited: new Set([...visited, suppliedBy.account.id]),
        rejected: suppliedBy.fields,
        retainIdToken: suppliedBy.field === "id_token",
      });
      const token = yield* heldToken(
        suppliedBy.account.id,
        suppliedBy.field,
        Redacted.value(renewed.credential.fields),
      );
      const unchanged = token === Redacted.value(refused);
      if (token === undefined || unchanged)
        return yield* new SubjectTokenRefused({ final: unchanged && !renewed.deferred });
      return Redacted.make(token);
    });

  const exchangeForSubject = ({
    protocol,
    exchange,
    ...lookup
  }: SubjectLookup & { readonly protocol: OAuthProtocol; readonly exchange: OboExchange }) =>
    Effect.gen(function* () {
      const supplied = yield* readSubjectToken(lookup);
      return yield* exchangeToken(protocol, exchange, supplied.token).pipe(
        Effect.catchIf(
          (error) =>
            error.reason === "invalid_grant" ||
            invalidExchangeRequest(subjectGrantStage(exchange.grant), error),
          (refusal) =>
            replacedSubjectToken(lookup, supplied).pipe(
              Effect.catchTag("SubjectTokenRefused", () => Effect.fail(refusal)),
              Effect.flatMap((token) => exchangeToken(protocol, exchange, token)),
            ),
        ),
      );
    });

  /**
   * external: under Postgres READ COMMITTED a transaction does not read another's uncommitted
   * binding, so connects that each lock only their own two accounts can all pass the cycle walk
   * and together close a longer chain. A connect that saves a subject account first takes its
   * owner's transaction-scoped advisory lock, so an owner's bindings change one at a time and the
   * walk reads every binding committed before it. Under that lock a reconnect that `keeps` its
   * subject account also finds it still bound, or another connect has rebound the account since
   * this one read it. A reconnect nobody confirmed in a browser is `keeping` the binding and
   * exchange target it read before its exchange: under the lock it saves only over a grant that
   * still has both, so a connect that rebound or retargeted the account while the exchange was in
   * flight is never undone without consent, and a renewal of the account in that time changes
   * neither. The two row locks, taken in ascending ID order, keep the connect apart from a
   * concurrent deletion of either account.
   */
  const lockedWithSubject = (
    tx: Query,
    {
      owner,
      existing,
      subject,
      keeps,
      keeping,
    }: {
      readonly owner: OwnerId;
      readonly existing: AccountId | undefined;
      readonly subject: AccountId | undefined;
      readonly keeps: boolean;
      readonly keeping: string | undefined;
    },
  ) =>
    Effect.gen(function* () {
      if (subject !== undefined) yield* tx.exclusive({ kind: "oauth-subject-accounts", owner });
      const lockSubject =
        subject === undefined
          ? Effect.void
          : lockedAccount(tx, { account: subject, owner }).pipe(
              Effect.asVoid,
              Effect.catchTag("AccountNotFound", () => Effect.fail(new SubjectTokenUnavailable())),
            );
      const subjectFirst = existing !== undefined && subject !== undefined && subject < existing;
      if (subjectFirst) yield* lockSubject;
      const stored =
        existing === undefined ? undefined : yield* lockedAccount(tx, { account: existing, owner });
      if (!subjectFirst) yield* lockSubject;
      if (existing !== undefined && subject !== undefined && keeping !== undefined) {
        const row = yield* query(() =>
          tx.findFirst("oauthGrants", { where: (b) => b("id", "=", existing) }),
        );
        const grant = row === null ? undefined : yield* savedGrant(existing, row.encrypted);
        if (
          row?.subjectAccount !== subject ||
          grant === undefined ||
          !hasOboGrant(grant) ||
          exchangeTarget(grant) !== keeping
        )
          return yield* new SubjectTokenEndpointUntrusted();
      }
      if (
        existing !== undefined &&
        subject !== undefined &&
        ((keeps && (yield* subjectAccountOf(tx, existing)) !== subject) ||
          (yield* leadsBackTo(tx, subject, new Set([existing]))))
      )
        return yield* new SubjectTokenUnavailable();
      return stored;
    });

  const oboTokens = ({ protocol, exchange, existing, input }: OboConnect) =>
    Effect.gen(function* () {
      const saved = existing === undefined ? undefined : yield* storedGrant(existing);
      const previous = saved !== undefined && hasOboGrant(saved.grant) ? saved.grant : undefined;
      const subjectAccount = input.subjectAccount ?? saved?.subjectAccount ?? undefined;
      if (subjectAccount === undefined) return yield* new SubjectTokenUnavailable();
      const rebinding =
        saved?.subjectAccount !== subjectAccount ||
        previous?.subjectTokenField !== exchange.subjectTokenField;
      const target = exchangeTarget(exchange);
      const retargeted = previous === undefined || exchangeTarget(previous) !== target;
      const shown = input.confirmedTokenEndpoint;
      const confirmed =
        shown !== undefined && new URL(shown).href === new URL(exchange.server.token_endpoint).href;
      const consented = confirmed && (yield* SubjectAccountConsent);
      if ((shown !== undefined && !confirmed) || ((rebinding || retargeted) && !consented))
        return yield* new SubjectTokenEndpointUntrusted();
      if (existing !== undefined && (yield* leadsBackTo(db, subjectAccount, new Set([existing]))))
        return yield* new SubjectTokenUnavailable();
      const tokens = yield* exchangeForSubject({
        protocol,
        purpose: "resolve",
        owner: input.owner,
        exchange,
        field: exchange.subjectTokenField,
        subjectAccount,
        visited: new Set(existing === undefined ? [] : [existing]),
        rebinding,
      });
      return {
        tokens,
        subjectAccount,
        keeping: consented ? undefined : target,
      } satisfies IssuedTokens;
    });

  const exchangeRenewal = (
    protocol: OAuthProtocol,
    exchange: OboExchange,
    lookup: SubjectLookup,
    replacing: SuppliedSubjectToken | undefined,
  ) =>
    Effect.gen(function* () {
      if (replacing !== undefined)
        return {
          request: exchangeToken(
            protocol,
            exchange,
            yield* replacedSubjectToken(lookup, replacing),
          ),
        };
      const supplied = yield* readSubjectToken(lookup);
      const onRefusal: RetryStep = { kind: "replaceSubject", supplied };
      return { request: exchangeToken(protocol, exchange, supplied.token), onRefusal };
    });

  return { exchangeRenewal, oboTokens, lockedWithSubject, idTokenExchanged };
};

export type OAuthSubject = ReturnType<typeof makeOAuthSubject>;
