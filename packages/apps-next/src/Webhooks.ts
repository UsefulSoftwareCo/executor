/**
 * A webhook subscription per linked account: register it when the account is
 * linked, unregister it when it is unlinked, and route each delivery, signature
 * checked over the raw bytes, to the account it belongs to.
 *
 * ```ts
 * export const pulls = Webhooks.make({ account: accounts.user.github, path: "/webhooks/github", ... })
 * export const app = Layer.mergeAll(Mcp, pulls)
 * ```
 */
import { Cron, Effect, Layer, Option, Redacted, Schema } from "effect";
import { ClusterCron } from "effect/cluster";
import { Base64, Hex } from "effect/encoding";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { KeyValueStore } from "effect/persistence";
import * as Access from "./Access.ts";
import * as Accounts from "./Accounts.ts";
import * as App from "./App.ts";
import * as Ledger from "./internal/delivery-ledger.ts";
import { RunMember } from "./internal/member.ts";

type Headers = Readonly<Record<string, string | undefined>>;

/** How a provider signs a delivery. */
export interface Signature<R = never> {
  readonly verify: (input: {
    readonly headers: Headers;
    readonly body: Uint8Array;
    readonly secret: Redacted.Redacted<string> | undefined;
  }) => Effect.Effect<boolean, never, R>;
}

const fromText = (text: string, encoding: "hex" | "base64") =>
  encoding === "hex" ? Hex.decode(text) : Base64.decode(text);

const hmacKey = (secret: Redacted.Redacted<string>, usage: "sign" | "verify") =>
  Effect.promise(() =>
    crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(Redacted.value(secret)),
      { name: "HMAC", hash: "SHA-256" },
      false,
      [usage],
    ),
  );

const hmac = (secret: Redacted.Redacted<string>, message: Uint8Array) =>
  Effect.flatMap(hmacKey(secret, "sign"), (key) =>
    Effect.promise(() => crypto.subtle.sign("HMAC", key, new Uint8Array(message))),
  ).pipe(Effect.map((digest) => new Uint8Array(digest)));

const concat = (head: string, body: Uint8Array) => {
  const prefix = new TextEncoder().encode(head);
  const joined = new Uint8Array(prefix.byteLength + body.byteLength);
  joined.set(prefix, 0);
  joined.set(body, prefix.byteLength);
  return joined;
};

/**
 * An HMAC-SHA256 under the secret, in a header (GitHub's `x-hub-signature-256: sha256=<hex>`,
 * X's `x-twitter-webhooks-signature: sha256=<base64>`). `signed` says which bytes it covers:
 * the raw body unless the provider says otherwise. Checked with `crypto.subtle.verify`, which
 * compares in constant time.
 */
export const hmacSha256 = (options: {
  readonly header: string;
  readonly prefix?: string;
  readonly encoding?: "hex" | "base64";
  readonly signed?: (input: {
    readonly headers: Headers;
    readonly body: Uint8Array;
  }) => Uint8Array | undefined;
}): Signature => ({
  verify: ({ headers, body, secret }) =>
    Effect.gen(function* () {
      const sent = headers[options.header.toLowerCase()];
      const prefix = options.prefix ?? "";
      if (secret === undefined || sent === undefined || !sent.startsWith(prefix)) return false;
      const signature = fromText(sent.slice(prefix.length), options.encoding ?? "hex");
      if (signature._tag === "Failure") return false;
      const message = options.signed === undefined ? body : options.signed({ headers, body });
      if (message === undefined) return false;
      const key = yield* hmacKey(secret, "verify");
      return yield* Effect.promise(() =>
        crypto.subtle.verify(
          "HMAC",
          key,
          new Uint8Array(signature.success),
          new Uint8Array(message),
        ),
      );
    }),
});

/**
 * Slack's signature: `x-slack-signature: v0=<hex>` over `v0:<timestamp>:<body>`, refused when
 * `x-slack-request-timestamp` is more than five minutes from now.
 */
export const slackSignature: Signature = {
  verify: (input) =>
    hmacSha256({
      header: "x-slack-signature",
      prefix: "v0=",
      signed: ({ headers, body }) => {
        const timestamp = Number(headers["x-slack-request-timestamp"] ?? "NaN");
        if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300)
          return undefined;
        return concat(`v0:${timestamp}:`, body);
      },
    }).verify(input),
};

/** A provider's check of the address, answered before `handle`. */
export interface Handshake {
  /** `GET`: answered without a body or a signature (X's CRC). `POST`: answered only after the signature checks (Slack's challenge). */
  readonly method: "GET" | "POST";
  readonly answer: (input: {
    readonly url: URL;
    readonly headers: Headers;
    readonly body: Uint8Array;
    readonly secret: Redacted.Redacted<string> | undefined;
  }) => Effect.Effect<Option.Option<HttpServerResponse.HttpServerResponse>>;
}

/** X's challenge-response check: `GET ?crc_token=<t>` answers `{ response_token: "sha256=<base64 HMAC of t>" }`. */
export const xCrc: Handshake = {
  method: "GET",
  answer: ({ url, secret }) => {
    const token = url.searchParams.get("crc_token");
    if (secret === undefined || token === null || token === "")
      return Effect.succeed(Option.none());
    return Effect.map(hmac(secret, new TextEncoder().encode(token)), (digest) =>
      Option.some(
        HttpServerResponse.jsonUnsafe({ response_token: `sha256=${Base64.encode(digest)}` }),
      ),
    );
  },
};

/** Slack's `url_verification`: a signed POST whose body names a `challenge`, answered with it. */
export const slackChallenge: Handshake = {
  method: "POST",
  answer: ({ body }) =>
    Effect.sync(() => {
      const parsed = Option.liftThrowable((text: string): unknown => JSON.parse(text))(
        new TextDecoder().decode(body),
      ) as Option.Option<{
        readonly type?: unknown;
        readonly challenge?: unknown;
      }>;
      return Option.flatMap(parsed, (value) =>
        value.type === "url_verification" && typeof value.challenge === "string"
          ? Option.some(HttpServerResponse.jsonUnsafe({ challenge: value.challenge }))
          : Option.none(),
      );
    }),
};

type Owned =
  | Accounts.UserAccount
  | Accounts.AppAccount
  | Accounts.ManyUserAccount
  | Accounts.ManyAppAccount;

export interface Delivery {
  readonly headers: Headers;
  readonly body: Uint8Array;
}

interface Common<S, I, RU, RH, RS, RG, RN> {
  /**
   * The accounts subscriptions belong to, one per linked account: `accounts.user.github` (each
   * member's), `accounts.app.github` (the app's), or a `Provider.many` slot (each of several).
   */
  readonly account: Owned;
  /** Without `route`, deliveries arrive at `<path>/<subscription>` (`<path>/*` is declared public); with it, at `<path>`. */
  readonly path: `/${string}`;
  /** What `register` returns and `unregister` needs, e.g. the provider's hook id. */
  readonly state: Schema.Codec<S, I>;
  readonly signature: Signature<RG>;
  /** The app's own secret, when the provider signs with it (X's client secret, Slack's signing secret), e.g. `settings.X_CLIENT_SECRET`. */
  readonly secret?: Effect.Effect<Redacted.Redacted<string>, unknown, RS>;
  /** The provider's checks of the address, answered before `handle`. */
  readonly handshake?: Handshake | ReadonlyArray<Handshake>;
  /**
   * The provider's id for a delivery, such as GitHub's `x-github-delivery` header. With it, an id
   * is claimed in the app's own database before `handle` runs, for each member on their own: a
   * provider that sends one event to several members' webhooks with one id reaches each of them
   * once. A delivery sent again with an id already handled is answered 204 without `handle`, and
   * one sent while the first is still in `handle` is answered 409, for the provider to retry.
   * `handle` then has ten minutes; past them it is stopped and answered 500, and the provider's retry may run it again. When `handle` fails
   * the id is released, so the retry runs it again. If the app stops between the claim and the
   * answer, a retry after those ten minutes runs it again too, so effects outside the app's
   * database need their own idempotency. The last 1000 ids for each member are kept, for at
   * most seven days. Without `id`, a delivery the provider sends again reaches `handle` again.
   */
  readonly id?: (delivery: Delivery) => string;
  /** Larger deliveries are refused with 413 before they are read. Default 1 MiB. */
  readonly maxBodyBytes?: number;
  /**
   * For a subscription that lapses (Gmail's watch lasts seven days): on this schedule each
   * subscription's `run` is called with its account and state, and the state it returns is kept.
   * One account's failure is logged and does not stop the others.
   */
  readonly renew?: {
    readonly cron: Cron.Cron;
    readonly run: (input: {
      readonly account: Accounts.Listed;
      readonly state: S;
    }) => Effect.Effect<S, unknown, RN>;
  };
  readonly unregister: (input: {
    readonly account: Accounts.Linked;
    readonly state: S;
  }) => Effect.Effect<void, unknown, RU>;
  /**
   * Answer fast: start a workflow and return. Runs only after the signature checks, and only while
   * the exact account the subscription was made for is still linked; `account` is that one.
   */
  readonly handle: (input: {
    readonly account: Accounts.Listed;
    readonly state: S;
    readonly delivery: Delivery;
  }) => Effect.Effect<void, unknown, RH>;
}

/** One address and one secret per account: the default, for a provider with a registration API (GitHub). */
export interface PerAccountOptions<S, I, RR, RU, RH, RS, RG, RN> extends Common<
  S,
  I,
  RU,
  RH,
  RS,
  RG,
  RN
> {
  readonly route?: undefined;
  /** `secret` is the app's own secret when given, otherwise one made for this subscription. */
  readonly register: (input: {
    readonly account: Accounts.Linked;
    readonly callbackUrl: string;
    readonly secret: Redacted.Redacted<string>;
  }) => Effect.Effect<S, unknown, RR>;
}

/**
 * One address for the app (`<path>`), for a provider that sends every account's events to the
 * app's one webhook (X, Slack, Pub/Sub). `route` returns the provider's ids of the accounts a
 * delivery is for (X's `filter.user_id`, Slack's `team_id`); each linked account whose
 * `externalId` is one of them gets it.
 */
export interface RoutedOptions<S, I, RR, RU, RH, RS, RG, RN> extends Common<
  S,
  I,
  RU,
  RH,
  RS,
  RG,
  RN
> {
  readonly route: (delivery: Delivery) => Effect.Effect<ReadonlyArray<string>, unknown>;
  readonly register: (input: {
    readonly account: Accounts.Linked;
    readonly callbackUrl: string;
  }) => Effect.Effect<S, unknown, RR>;
}

export type Options<S, I, RR, RU, RH, RS, RG, RN> =
  | PerAccountOptions<S, I, RR, RU, RH, RS, RG, RN>
  | RoutedOptions<S, I, RR, RU, RH, RS, RG, RN>;

const randomId = (bytes: number) => Hex.encode(crypto.getRandomValues(new Uint8Array(bytes)));

const isUser = (account: Owned): boolean => "of" in account;

const ownerOf = (userId: string | null): Accounts.Account["owner"] =>
  userId === null ? { kind: "app" } : { kind: "user", userId };

const liveAccount = (name: string, userId: string | null, accountId: string) =>
  Accounts.linkedById(name, ownerOf(userId), accountId);

export function make<S, I, RR, RU, RH, RS = never, RG = never, RN = never>(
  options: RoutedOptions<S, I, RR, RU, RH, RS, RG, RN>,
): ReturnType<typeof shared<S, I, RR, RU, RH, RS, RG, RN>>;
export function make<S, I, RR, RU, RH, RS = never, RG = never, RN = never>(
  options: PerAccountOptions<S, I, RR, RU, RH, RS, RG, RN>,
): ReturnType<typeof perAccount<S, I, RR, RU, RH, RS, RG, RN>>;
export function make<S, I, RR, RU, RH, RS, RG, RN>(options: Options<S, I, RR, RU, RH, RS, RG, RN>) {
  return options.route === undefined ? perAccount(options) : shared(options);
}

const handshakesOf = (handshake: Handshake | ReadonlyArray<Handshake> | undefined) =>
  handshake === undefined
    ? []
    : Array.isArray(handshake)
      ? (handshake as ReadonlyArray<Handshake>)
      : [handshake as Handshake];

const answeredBy =
  (handshakes: ReadonlyArray<Handshake>) =>
  (method: "GET" | "POST", input: Parameters<Handshake["answer"]>[0]) =>
    Effect.gen(function* () {
      for (const handshake of handshakes) {
        if (handshake.method !== method) continue;
        const answer = yield* handshake.answer(input);
        if (Option.isSome(answer)) return answer;
      }
      return Option.none<HttpServerResponse.HttpServerResponse>();
    });

const readBody = (limit: number) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const length = Number(request.headers["content-length"] ?? "NaN");
    if (!Number.isFinite(length) || length > limit)
      return {
        _tag: "Refused",
        response: HttpServerResponse.empty({ status: length > limit ? 413 : 411 }),
      } as const;
    const read = yield* Effect.option(request.arrayBuffer);
    if (read._tag === "None")
      return { _tag: "Refused", response: HttpServerResponse.empty({ status: 400 }) } as const;
    const body = new Uint8Array(read.value);
    if (body.byteLength > limit)
      return { _tag: "Refused", response: HttpServerResponse.empty({ status: 413 }) } as const;
    return { _tag: "Read", request, body } as const;
  });

const renewal = <S, I, RR, RU, RH, RS, RG, RN>(
  options: Options<S, I, RR, RU, RH, RS, RG, RN>,
  keyPrefix: string,
  read: (
    key: string,
    text: string,
  ) => {
    readonly userId: string | null;
    readonly accountId?: string | undefined;
    readonly state: unknown;
  },
  write: (text: string, state: unknown) => string,
) => {
  const renew = options.renew;
  if (renew === undefined) return Layer.empty;
  return ClusterCron.make({
    name: `webhooks${options.path}`,
    cron: renew.cron,
    execute: Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;
      const keys = (yield* store.keys).filter((key) => key.startsWith(keyPrefix));
      for (const key of keys) {
        yield* Effect.gen(function* () {
          const text = yield* store.get(key);
          if (text === undefined) return;
          const record = read(key, text);
          if (record.accountId === undefined) return;
          const live = yield* liveAccount(options.account.name, record.userId, record.accountId);
          if (Option.isNone(live)) return;
          const state = yield* Schema.decodeUnknownEffect(options.state)(record.state);
          const renewed = yield* renew.run({ account: live.value, state });
          const encoded = yield* Schema.encodeEffect(options.state)(renewed);
          yield* store.set(key, write(text, encoded));
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logError(`Renewing the webhook subscription ${key} failed`, cause),
          ),
        );
      }
    }).pipe(Effect.orDie),
  });
};

const shared = <S, I, RR, RU, RH, RS, RG, RN>(
  options: RoutedOptions<S, I, RR, RU, RH, RS, RG, RN>,
) => {
  const Routed = Schema.Struct({
    userId: Schema.NullOr(Schema.String),
    externalId: Schema.String,
    state: Schema.Unknown,
  });
  const RoutedJson = Schema.fromJsonString(Routed);
  const Ids = Schema.fromJsonString(Schema.Array(Schema.String));
  const route = options.route;
  const appSecret = options.secret ?? Effect.succeed(undefined);
  const name = options.account.name;
  const prefix = `apps.webhooks:${options.path}`;
  const byAccount = (id: string) => `${prefix}@${id}`;
  const byExternal = (externalId: string) => `${prefix}^${externalId}`;
  const limit = options.maxBodyBytes ?? 1024 * 1024;
  const handshakes = handshakesOf(options.handshake);
  const answered = answeredBy(handshakes);
  Access.declare({ public: [options.path] });
  const ours = (account: Accounts.Linked) =>
    account.name === name && isUser(options.account) === (account.owner.kind === "user");
  const idsFor = (externalId: string) =>
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;
      const text = yield* store.get(byExternal(externalId));
      return text === undefined ? [] : Schema.decodeSync(Ids)(text);
    });

  Accounts.hooks<RR | RU | RS | KeyValueStore.KeyValueStore>(
    { user: {}, app: {} },
    {
      onLink: ({ account }) =>
        Effect.gen(function* () {
          if (!ours(account)) return;
          const store = yield* KeyValueStore.KeyValueStore;
          if ((yield* store.get(byAccount(account.id))) !== undefined) return;
          const externalId = account.externalId;
          if (externalId === null)
            return yield* Effect.die(
              `Webhooks.make: ${name} has no externalId, so its deliveries cannot be routed to it`,
            );
          const callbackUrl = `${yield* App.url}${options.path}`;
          const state = yield* options.register({ account, callbackUrl });
          const encoded = yield* Schema.encodeEffect(options.state)(state);
          yield* store.set(
            byAccount(account.id),
            Schema.encodeSync(RoutedJson)({
              userId: account.userId ?? null,
              externalId,
              state: encoded,
            }),
          );
          const ids = yield* idsFor(externalId);
          if (!ids.includes(account.id))
            yield* store.set(byExternal(externalId), Schema.encodeSync(Ids)([...ids, account.id]));
        }),
      onUnlink: ({ account }) =>
        Effect.gen(function* () {
          if (!ours(account)) return;
          const store = yield* KeyValueStore.KeyValueStore;
          const text = yield* store.get(byAccount(account.id));
          if (text === undefined) return;
          const record = Schema.decodeSync(RoutedJson)(text);
          const forget = Effect.gen(function* () {
            yield* store.remove(byAccount(account.id));
            const left = (yield* idsFor(record.externalId)).filter((id) => id !== account.id);
            yield* left.length === 0
              ? store.remove(byExternal(record.externalId))
              : store.set(byExternal(record.externalId), Schema.encodeSync(Ids)(left));
          });
          yield* Schema.decodeUnknownEffect(options.state)(record.state).pipe(
            Effect.flatMap((state) => options.unregister({ account, state })),
            Effect.ensuring(Effect.orDie(forget)),
          );
        }),
    },
  );

  const deliveries = HttpRouter.add(
    "POST",
    options.path,
    Effect.gen(function* () {
      const read = yield* readBody(limit);
      if (read._tag === "Refused") return read.response;
      const { request, body } = read;
      const secret = yield* appSecret;
      const signed = yield* options.signature.verify({ headers: request.headers, body, secret });
      if (!signed) return HttpServerResponse.empty({ status: 401 });
      const handshake = yield* answered("POST", {
        url: new URL(request.url, "http://app.internal"),
        headers: request.headers,
        body,
        secret,
      });
      if (Option.isSome(handshake)) return handshake.value;
      const delivery = { headers: request.headers, body };
      const store = yield* KeyValueStore.KeyValueStore;
      const claimed =
        options.id === undefined
          ? undefined
          : yield* Ledger.claim(options.path, options.id(delivery));
      if (claimed?._tag === "Handled") return HttpServerResponse.empty({ status: 204 });
      if (claimed?._tag === "Handling") return HttpServerResponse.empty({ status: 409 });
      const outcome = yield* Effect.exit(
        Ledger.within(
          claimed,
          Effect.gen(function* () {
            for (const externalId of yield* route(delivery)) {
              for (const id of yield* idsFor(externalId)) {
                const text = yield* store.get(byAccount(id));
                if (text === undefined) continue;
                const record = Schema.decodeSync(RoutedJson)(text);
                const live = yield* liveAccount(name, record.userId, id);
                if (Option.isNone(live)) continue;
                const account = live.value;
                const state = yield* Schema.decodeUnknownEffect(options.state)(record.state);
                yield* options
                  .handle({ account, state, delivery })
                  .pipe(Effect.provideService(RunMember, account.userId ?? null));
              }
            }
          }),
        ),
      );
      yield* Ledger.settle(claimed, outcome._tag === "Success");
      if (outcome._tag === "Failure") {
        yield* Effect.logError(
          "The webhook's route or handle failed; the delivery was not taken",
          outcome.cause,
        );
        return HttpServerResponse.empty({ status: 500 });
      }
      return HttpServerResponse.empty({ status: 204 });
    }),
  );
  const renewing = renewal(
    options,
    `${prefix}@`,
    (key, text) => ({
      ...Schema.decodeSync(RoutedJson)(text),
      accountId: key.slice(`${prefix}@`.length),
    }),
    (text, state) =>
      Schema.encodeSync(RoutedJson)({ ...Schema.decodeSync(RoutedJson)(text), state }),
  );
  if (!handshakes.some((handshake) => handshake.method === "GET"))
    return Layer.mergeAll(deliveries, renewing);
  const checks = HttpRouter.add(
    "GET",
    options.path,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const handshake = yield* answered("GET", {
        url: new URL(request.url, "http://app.internal"),
        headers: request.headers,
        body: new Uint8Array(),
        secret: yield* appSecret,
      });
      return Option.getOrElse(handshake, () => HttpServerResponse.empty({ status: 400 }));
    }),
  );
  return Layer.mergeAll(deliveries, checks, renewing);
};

const perAccount = <S, I, RR, RU, RH, RS, RG, RN>(
  options: PerAccountOptions<S, I, RR, RU, RH, RS, RG, RN>,
) => {
  const Subscription = Schema.Struct({
    userId: Schema.NullOr(Schema.String),
    accountId: Schema.optional(Schema.String),
    secret: Schema.NullOr(Schema.String),
    state: Schema.Unknown,
  });
  const SubscriptionJson = Schema.fromJsonString(Subscription);
  const name = options.account.name;
  const prefix = `apps.webhooks:${options.path}`;
  const byAccount = (account: Accounts.Linked) => `${prefix}@${account.id}`;
  const bySubscription = (id: string) => `${prefix}#${id}`;
  const limit = options.maxBodyBytes ?? 1024 * 1024;
  const handshakes =
    options.handshake === undefined
      ? []
      : Array.isArray(options.handshake)
        ? (options.handshake as ReadonlyArray<Handshake>)
        : [options.handshake as Handshake];
  Access.declare({ public: [`${options.path}/*`] });

  const ours = (account: Accounts.Linked) =>
    account.name === name && isUser(options.account) === (account.owner.kind === "user");

  const appSecret = options.secret;
  const secretOf = (record: typeof Subscription.Type) =>
    record.secret !== null
      ? Effect.succeed(Redacted.make(record.secret))
      : appSecret === undefined
        ? Effect.die("A subscription without a secret of its own needs the app's secret")
        : appSecret;

  Accounts.hooks<RR | RU | RS | KeyValueStore.KeyValueStore>(
    { user: {}, app: {} },
    {
      onLink: ({ account }) =>
        Effect.gen(function* () {
          if (!ours(account)) return;
          const store = yield* KeyValueStore.KeyValueStore;
          const userId = account.userId ?? null;
          const existing = yield* store.get(byAccount(account));
          if (existing !== undefined) {
            const text = yield* store.get(bySubscription(existing));
            if (text === undefined) return;
            const record = Schema.decodeSync(SubscriptionJson)(text);
            if (record.accountId === account.id) return;
            return yield* store.set(
              bySubscription(existing),
              Schema.encodeSync(SubscriptionJson)({ ...record, accountId: account.id }),
            );
          }
          const id = randomId(16);
          const own = appSecret === undefined ? Redacted.make(randomId(32)) : undefined;
          const secret = own ?? (yield* appSecret!);
          const callbackUrl = `${yield* App.url}${options.path}/${id}`;
          const state = yield* options.register({ account, callbackUrl, secret });
          const encoded = yield* Schema.encodeEffect(options.state)(state);
          yield* store.set(
            bySubscription(id),
            Schema.encodeSync(SubscriptionJson)({
              userId,
              accountId: account.id,
              secret: own === undefined ? null : Redacted.value(own),
              state: encoded,
            }),
          );
          yield* store.set(byAccount(account), id);
        }),
      onUnlink: ({ account }) =>
        Effect.gen(function* () {
          if (!ours(account)) return;
          const store = yield* KeyValueStore.KeyValueStore;
          const id = yield* store.get(byAccount(account));
          if (id === undefined) return;
          const forget = Effect.andThen(
            store.remove(bySubscription(id)),
            store.remove(byAccount(account)),
          );
          const text = yield* store.get(bySubscription(id));
          if (text === undefined) return yield* forget;
          const record = Schema.decodeSync(SubscriptionJson)(text);
          yield* Schema.decodeUnknownEffect(options.state)(record.state).pipe(
            Effect.flatMap((state) => options.unregister({ account, state })),
            Effect.ensuring(Effect.orDie(forget)),
          );
        }),
    },
  );

  const subscriptionOfRequest = Effect.gen(function* () {
    const { subscription } = yield* HttpRouter.params;
    const store = yield* KeyValueStore.KeyValueStore;
    const text =
      subscription === undefined ? undefined : yield* store.get(bySubscription(subscription));
    return text === undefined
      ? Option.none<typeof Subscription.Type>()
      : Option.some(Schema.decodeSync(SubscriptionJson)(text));
  });

  const answered = (method: "GET" | "POST", input: Parameters<Handshake["answer"]>[0]) =>
    Effect.gen(function* () {
      for (const handshake of handshakes) {
        if (handshake.method !== method) continue;
        const answer = yield* handshake.answer(input);
        if (Option.isSome(answer)) return answer;
      }
      return Option.none<HttpServerResponse.HttpServerResponse>();
    });

  const deliveries = HttpRouter.add(
    "POST",
    `${options.path}/:subscription`,
    Effect.gen(function* () {
      const found = yield* subscriptionOfRequest;
      if (Option.isNone(found)) return HttpServerResponse.empty({ status: 404 });
      const record = found.value;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const length = Number(request.headers["content-length"] ?? "NaN");
      if (!Number.isFinite(length) || length > limit)
        return HttpServerResponse.empty({ status: length > limit ? 413 : 411 });
      const read = yield* Effect.option(request.arrayBuffer);
      if (read._tag === "None") return HttpServerResponse.empty({ status: 400 });
      const body = new Uint8Array(read.value);
      if (body.byteLength > limit) return HttpServerResponse.empty({ status: 413 });
      const secret = yield* secretOf(record);
      const signed = yield* options.signature.verify({ headers: request.headers, body, secret });
      if (!signed) return HttpServerResponse.empty({ status: 401 });
      const handshake = yield* answered("POST", {
        url: new URL(request.url, "http://app.internal"),
        headers: request.headers,
        body,
        secret,
      });
      if (Option.isSome(handshake)) return handshake.value;
      const live =
        record.accountId === undefined
          ? Option.none<Accounts.Listed>()
          : yield* liveAccount(name, record.userId, record.accountId);
      if (Option.isNone(live)) return HttpServerResponse.empty({ status: 410 });
      const account = live.value;
      const state = yield* Schema.decodeUnknownEffect(options.state)(record.state);
      const delivery = { headers: request.headers, body };
      const claimed =
        options.id === undefined
          ? undefined
          : yield* Ledger.claim(
              Ledger.memberAddress(options.path, account.userId ?? null),
              options.id(delivery),
              options.path,
            );
      if (claimed?._tag === "Handled") return HttpServerResponse.empty({ status: 204 });
      if (claimed?._tag === "Handling") return HttpServerResponse.empty({ status: 409 });
      const handled = yield* Effect.exit(
        Ledger.within(
          claimed,
          options
            .handle({ account, state, delivery })
            .pipe(Effect.provideService(RunMember, account.userId ?? null)),
        ),
      );
      yield* Ledger.settle(claimed, handled._tag === "Success");
      if (handled._tag === "Failure") {
        yield* Effect.logError(
          "The webhook's handle failed; the delivery was not taken",
          handled.cause,
        );
        return HttpServerResponse.empty({ status: 500 });
      }
      return HttpServerResponse.empty({ status: 204 });
    }),
  );

  const renewing = renewal(
    options,
    `${prefix}#`,
    (_key, text) => Schema.decodeSync(SubscriptionJson)(text),
    (text, state) =>
      Schema.encodeSync(SubscriptionJson)({ ...Schema.decodeSync(SubscriptionJson)(text), state }),
  );
  if (!handshakes.some((handshake) => handshake.method === "GET"))
    return Layer.mergeAll(deliveries, renewing);

  const checks = HttpRouter.add(
    "GET",
    `${options.path}/:subscription`,
    Effect.gen(function* () {
      const found = yield* subscriptionOfRequest;
      if (Option.isNone(found)) return HttpServerResponse.empty({ status: 404 });
      const request = yield* HttpServerRequest.HttpServerRequest;
      const handshake = yield* answered("GET", {
        url: new URL(request.url, "http://app.internal"),
        headers: request.headers,
        body: new Uint8Array(),
        secret: yield* secretOf(found.value),
      });
      return Option.getOrElse(handshake, () => HttpServerResponse.empty({ status: 400 }));
    }),
  );
  return Layer.mergeAll(deliveries, checks, renewing);
};
