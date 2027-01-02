import { Clock, Data, Effect, Option, Redacted, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { traceFailure } from "@executor-js/telemetry/failed-span";
import { DeclaredEvents } from "apps/contracts";
import {
  AppEventDefinition,
  EventAccessRevoked,
  EventArguments,
  EventNotVisible,
  EventCallbackFailed,
  EventDefinitionChanged,
  EventNotFound,
  EventRelayRefused,
  EventSubscription,
  EventSubscriptionId,
  EventSubscriptionInvalid,
  EventsUnavailable,
  StoredEventId,
  defaultEventDeliveryLimits,
  type CallbackFailure,
  type EventOptions,
  type EventSubscriptionKey,
  type EventTarget,
  type ExecutorEvents,
} from "../contracts/events.ts";
import { AccountId, AppId, StorageError } from "../contracts/shared.ts";
import type { Credentials } from "../contracts/storage.ts";
import type { BackgroundWork } from "../contracts/declarations.ts";
import { query, transaction, type Query } from "./database.ts";
import { checkFilters, maxFilterSteps, type FilterVerdict } from "./event-filters.ts";

const canonicalAccounts = (accounts: readonly string[] | undefined) =>
  [...new Set(accounts ?? [])].sort();

const SubscriptionSecrets = Schema.Struct({
  secret: Schema.String,
  previous: Schema.optionalKey(Schema.Struct({ secret: Schema.String, until: Schema.Number })),
  relayedAccounts: Schema.optionalKey(Schema.Array(Schema.String)),
});
const EventBody = Schema.Struct({
  data: Schema.Json,
  filters: Schema.Record(Schema.String, Schema.Json),
  relayedEventId: Schema.optional(Schema.String),
});

const encoder = new TextEncoder();

class SubscriptionChanged extends Data.TaggedError("SubscriptionChanged") {}

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
};

const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");

const digest = (text: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", encoder.encode(text))).pipe(Effect.map(hex));

const messageIdOf = (delivery: string) =>
  digest(delivery).pipe(Effect.map((value) => `msg_${value.slice(0, 32)}`));

export const subscriptionId = (key: EventSubscriptionKey) =>
  digest(
    canonical(
      key.selection === undefined
        ? [key.principal, key.callbackUrl, key.name, key.arguments]
        : [key.principal, key.callbackUrl, key.name, key.arguments, key.selection],
    ),
  ).pipe(Effect.map((value) => EventSubscriptionId.make(`evs_${value.slice(0, 32)}`)));

const secretKey = (secret: string) => {
  if (!secret.startsWith("whsec_")) return Option.none();
  const decoded = Base64.decode(secret.slice("whsec_".length));
  if (decoded._tag === "Failure") return Option.none();
  const bytes = decoded.success;
  return bytes.byteLength >= 24 && bytes.byteLength <= 64 ? Option.some(bytes) : Option.none();
};

const sign = (secret: string, id: string, timestamp: number, body: string) =>
  Effect.gen(function* () {
    const key = Option.getOrThrow(secretKey(secret));
    const imported = yield* Effect.promise(() =>
      crypto.subtle.importKey(
        "raw",
        Uint8Array.from(key),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      ),
    );
    const signature = yield* Effect.promise(() =>
      crypto.subtle.sign("HMAC", imported, encoder.encode(`${id}.${timestamp}.${body}`)),
    );
    return `v1,${Base64.encode(new Uint8Array(signature))}`;
  });

const sameText = (left: string, right: string) => {
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  let difference = a.length ^ b.length;
  for (let index = 0; index < Math.max(a.length, b.length); index++)
    difference |= (a[index] ?? 0) ^ (b[index] ?? 0);
  return difference === 0;
};

const randomToken = () =>
  Base64.encode(crypto.getRandomValues(new Uint8Array(24)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

const uncheckedFilters = {
  "over-limit": `Checking these arguments against the event's filters takes more than ${maxFilterSteps} steps, which is the limit. The app's author can simplify the filters.`,
  "invalid-filters":
    "The event's filters are not a valid JSON Schema, so no arguments can be checked against them.",
};

const matches = (args: EventArguments, filters: Readonly<Record<string, unknown>>) =>
  Object.entries(args).every(
    ([key, value]) => Object.hasOwn(filters, key) && filters[key] === value,
  );

const failureOf = (status: number): CallbackFailure => (status >= 500 ? "http_5xx" : "http_4xx");

export const makeEvents = (input: {
  readonly db: Query;
  readonly credentials: Credentials;
  readonly options: EventOptions | undefined;
  readonly background: BackgroundWork | undefined;
}): ExecutorEvents => {
  const { db, credentials, options, background } = input;
  const limits = { ...defaultEventDeliveryLimits, ...options?.limits };
  const storage = <A>(effect: Effect.Effect<A, unknown>) =>
    effect.pipe(Effect.mapError(() => new StorageError()));
  const now = Clock.currentTimeMillis;

  const declared = (app: AppId) =>
    Effect.gen(function* () {
      const row = yield* query(() => db.findFirst("apps", { where: (b) => b("id", "=", app) }));
      if (row === null) return { owner: undefined, events: {} as DeclaredEvents };
      if (row.activeDeployment === null)
        return {
          owner: row.owner,
          events:
            options?.newFormatDeclared === undefined
              ? ({} as DeclaredEvents)
              : yield* options.newFormatDeclared(AppId.make(app)),
        };
      const version = yield* query(() =>
        db.findFirst("deployments", { where: (b) => b("id", "=", row.activeDeployment) }),
      );
      const parsed = Schema.decodeUnknownOption(
        Schema.Struct({ events: Schema.optional(DeclaredEvents) }),
      )(version?.requirements);
      const events: DeclaredEvents = Option.match(parsed, {
        onNone: () => ({}),
        onSome: (value) => value.events ?? {},
      });
      return { owner: row.owner, events };
    });

  const readSubscription = (id: EventSubscriptionId) =>
    Effect.gen(function* () {
      const row = yield* query(() =>
        db.findFirst("eventSubscriptions", { where: (b) => b("id", "=", id) }),
      );
      if (row === null) return null;
      const metadata = yield* storage(Schema.decodeUnknownEffect(EventSubscription)(row));
      return { row, metadata };
    });

  const secretsOf = (id: EventSubscriptionId, encrypted: Uint8Array) =>
    credentials.decrypt(id, Redacted.make(encrypted)).pipe(
      Effect.flatMap((value) =>
        Schema.decodeUnknownEffect(SubscriptionSecrets)(Redacted.value(value)),
      ),
      Effect.mapError(() => new StorageError()),
    );

  const headers = (
    subscription: EventSubscriptionId,
    secrets: typeof SubscriptionSecrets.Type,
    messageId: string,
    body: string,
    time: number,
  ) =>
    Effect.gen(function* () {
      const timestamp = Math.floor(time / 1000);
      const signatures = [yield* sign(secrets.secret, messageId, timestamp, body)];
      if (secrets.previous !== undefined && secrets.previous.until > time)
        signatures.push(yield* sign(secrets.previous.secret, messageId, timestamp, body));
      return {
        "content-type": "application/json",
        "webhook-id": messageId,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": signatures.join(" "),
        "x-mcp-subscription-id": subscription,
      };
    });

  const verify = (id: EventSubscriptionId, url: string, secrets: typeof SubscriptionSecrets.Type) =>
    Effect.gen(function* () {
      if (options === undefined) return yield* new EventsUnavailable();
      const challenge = randomToken();
      const body = JSON.stringify({ type: "verification", challenge });
      const signed = yield* headers(
        id,
        secrets,
        `msg_verification_${crypto.randomUUID()}`,
        body,
        yield* now,
      );
      const response = yield* options.sender.send(
        { url, headers: signed, body },
        limits.requestTimeoutMs,
        { readBody: true },
      );
      if (response.status < 200 || response.status >= 300)
        return yield* new EventCallbackFailed({ reason: failureOf(response.status) });
      const echoed = Schema.decodeUnknownOption(
        Schema.fromJsonString(Schema.Struct({ challenge: Schema.String })),
      )(response.body);
      if (Option.isNone(echoed) || !sameText(echoed.value.challenge, challenge))
        return yield* new EventCallbackFailed({ reason: "challenge_failed" });
    });

  const validUrl = (value: string) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === "https:" ||
          (url.protocol === "http:" && options?.allowInsecureCallbacks === true)) &&
        url.username === "" &&
        url.password === "" &&
        url.hash === ""
      );
    } catch {
      return false;
    }
  };

  const grantedTtl = (ttlMs: number | null | undefined) =>
    ttlMs === undefined
      ? limits.defaultTtlMs
      : ttlMs === null
        ? limits.maxTtlMs
        : Math.min(Math.max(ttlMs, limits.minTtlMs), limits.maxTtlMs);

  const attemptSubscribe = (request: Parameters<ExecutorEvents["subscribe"]>[0]) =>
    Effect.gen(function* () {
      if (options === undefined) return yield* new EventsUnavailable();
      const secret = Redacted.value(request.secret);
      if (Option.isNone(secretKey(secret)))
        return yield* new EventSubscriptionInvalid({
          field: "secret",
          message: "The secret must be whsec_ followed by the base64 of 24 to 64 bytes.",
        });
      if (!validUrl(request.key.callbackUrl))
        return yield* new EventSubscriptionInvalid({
          field: "callbackUrl",
          message: "The callback URL must be an absolute https URL without credentials.",
        });
      if (request.ttlMs !== undefined && request.ttlMs !== null && request.ttlMs <= 0)
        return yield* new EventSubscriptionInvalid({
          field: "ttlMs",
          message: "The lifetime must be a positive number of milliseconds, or null.",
        });
      const id = yield* subscriptionId(request.key);
      const existing = yield* readSubscription(id);
      const target: EventTarget | undefined =
        existing === null
          ? request.target
          : existing.metadata.app === null
            ? { owner: existing.metadata.owner, app: null, event: null }
            : { app: existing.metadata.app, event: existing.metadata.event };
      if (target === undefined) return yield* new EventNotFound({ kind: "event" });
      const { app, event } = target;
      const resolved =
        app === null
          ? { owner: target.owner, exists: true, filters: undefined }
          : event !== null && request.relayed !== undefined
            ? {
                owner: (yield* declared(app)).owner,
                exists: true,
                filters: request.relayed.filters,
              }
            : yield* declared(app).pipe(
                Effect.map(({ owner, events }) => ({
                  owner,
                  exists: owner !== undefined && (event === null || Object.hasOwn(events, event)),
                  filters:
                    event !== null && Object.hasOwn(events, event)
                      ? events[event]!.filters
                      : undefined,
                })),
              );
      const owner = resolved.owner;
      const verdict: FilterVerdict =
        resolved.filters !== undefined
          ? checkFilters(resolved.filters, request.key.arguments)
          : Object.keys(request.key.arguments).length === 0
            ? "fits"
            : "refused";
      if (resolved.exists && (verdict === "over-limit" || verdict === "invalid-filters"))
        return yield* new EventSubscriptionInvalid({
          field: "arguments",
          message: uncheckedFilters[verdict],
        });
      const fits = resolved.exists && verdict === "fits";
      if (existing !== null && !fits) {
        yield* stopWith(id, "changed");
        return yield* resolved.exists
          ? new EventDefinitionChanged()
          : new EventNotFound({ kind: "event" });
      }
      if (owner === undefined || !resolved.exists)
        return yield* new EventNotFound({ kind: "event" });
      if (!fits)
        return yield* new EventSubscriptionInvalid({
          field: "arguments",
          message:
            resolved.filters === undefined
              ? "A selection of several events takes no filter arguments; select one event to filter it."
              : "The arguments must be filters this event declares, each with a value its schema accepts.",
        });
      const time = yield* now;
      const current = existing === null ? undefined : yield* secretsOf(id, existing.row.encrypted);
      const active =
        existing?.metadata.status === "active" && existing.metadata.expiresAt.getTime() > time;
      const rotated = current !== undefined && current.secret !== secret;
      const relayedAccounts = canonicalAccounts(request.relayed?.accounts);
      const secrets: typeof SubscriptionSecrets.Type = {
        secret,
        ...(rotated
          ? { previous: { secret: current.secret, until: time + limits.secretOverlapMs } }
          : current !== undefined && current.previous !== undefined && current.previous.until > time
            ? { previous: current.previous }
            : {}),
        ...(relayedAccounts.length === 0 ? {} : { relayedAccounts }),
      };
      const windowStart = new Date(time - limits.verificationReuseMs);
      const verifiedBefore =
        active && !rotated && existing.row.verifiedAt > windowStart
          ? existing.row.verifiedAt
          : (yield* query(() =>
              db.findFirst("eventSubscriptions", {
                where: (b) =>
                  b.and(
                    b("principal", "=", request.key.principal),
                    b("callbackUrl", "=", request.key.callbackUrl),
                    b("status", "=", "active"),
                    b("verifiedAt", ">", windowStart),
                  ),
                orderBy: ["verifiedAt", "desc"],
              }),
            ))?.verifiedAt;
      const reuse = verifiedBefore !== undefined && !rotated;
      if (!reuse) yield* verify(id, request.key.callbackUrl, secrets);
      const encrypted = yield* credentials.encrypt(
        id,
        Redacted.make(Schema.encodeSync(SubscriptionSecrets)(secrets)),
      );
      const expiresAt = new Date(time + grantedTtl(request.ttlMs));
      const values = {
        status: "active",
        stopped: null,
        subject: request.subject,
        expiresAt,
        verifiedAt: reuse ? verifiedBefore : new Date(time),
        encrypted,
      };
      const revision = crypto.randomUUID();
      yield* transaction(db, () =>
        existing === null
          ? query(() =>
              db.create("eventSubscriptions", {
                id,
                owner,
                app,
                event,
                name: request.key.name,
                arguments: request.key.arguments,
                selection: request.key.selection ?? null,
                callbackUrl: request.key.callbackUrl,
                principal: request.key.principal,
                createdAt: new Date(time),
                revision,
                ...values,
              }),
            )
          : query(() =>
              db.updateMany("eventSubscriptions", {
                where: (b) => b.and(b("id", "=", id), b("revision", "=", existing.row.revision)),
                set: { ...values, revision },
              }),
            ),
      ).pipe(
        Effect.catchTag("StorageError", (error) =>
          Effect.gen(function* () {
            if (existing === null && (yield* readSubscription(id)) !== null)
              return yield* new SubscriptionChanged();
            return yield* error;
          }),
        ),
      );
      const written = yield* readSubscription(id);
      if (written?.row.revision !== revision) return yield* new SubscriptionChanged();
      return { id, refreshBefore: expiresAt };
    });
  const subscribe: ExecutorEvents["subscribe"] = (request) =>
    attemptSubscribe(request).pipe(
      Effect.retry({ while: (error) => error instanceof SubscriptionChanged, times: 3 }),
      Effect.catchTag("SubscriptionChanged", () => Effect.fail(new StorageError())),
      Effect.withSpan("sdk.events.subscribe"),
    );

  const stopWith = (
    id: EventSubscriptionId,
    reason: "unsubscribed" | "revoked" | "expired" | "changed",
    guard?: {
      readonly revision: string;
      readonly delivery: { readonly id: string; readonly lease: string };
    },
  ) =>
    Effect.gen(function* () {
      const time = new Date(yield* now);
      yield* transaction(db, () =>
        Effect.gen(function* () {
          if (guard !== undefined) {
            yield* query(() =>
              db.updateMany("eventDeliveries", {
                where: (b) =>
                  b.and(
                    b("id", "=", guard.delivery.id),
                    b("lease", "=", guard.delivery.lease),
                    b("status", "=", "pending"),
                  ),
                set: { lease: guard.delivery.lease },
              }),
            );
            const held = yield* query(() =>
              db.findFirst("eventDeliveries", { where: (b) => b("id", "=", guard.delivery.id) }),
            );
            if (held === null || held.lease !== guard.delivery.lease || held.status !== "pending")
              return;
          }
          yield* query(() =>
            db.updateMany("eventSubscriptions", {
              where: (b) =>
                b.and(
                  b("id", "=", id),
                  b("status", "=", "active"),
                  reason === "expired" ? b("expiresAt", "<=", time) : true,
                  guard === undefined ? true : b("revision", "=", guard.revision),
                ),
              set: { status: "stopped", stopped: reason, revision: crypto.randomUUID() },
            }),
          );
          const current = yield* query(() =>
            db.findFirst("eventSubscriptions", { where: (b) => b("id", "=", id) }),
          );
          if (current === null || current.status !== "stopped" || current.stopped !== reason)
            return;
          yield* query(() =>
            db.updateMany("eventDeliveries", {
              where: (b) => b.and(b("subscription", "=", id), b("status", "=", "pending")),
              set: { status: "dropped", finishedAt: time },
            }),
          );
        }),
      );
    });

  const RELAY_TOLERANCE_SECONDS = 5 * 60;

  const relaySecretOf = (
    secret: string,
    id: EventSubscriptionId,
    accounts: ReadonlyArray<string> = [],
  ) =>
    Effect.gen(function* () {
      const imported = yield* Effect.promise(() =>
        crypto.subtle.importKey(
          "raw",
          Uint8Array.from(Option.getOrThrow(secretKey(secret))),
          { name: "HMAC", hash: "SHA-256" },
          false,
          ["sign"],
        ),
      );
      const derived = yield* Effect.promise(() =>
        crypto.subtle.sign(
          "HMAC",
          imported,
          encoder.encode(["executor.event-relay", id, ...accounts].join(":")),
        ),
      );
      return `whsec_${Base64.encode(new Uint8Array(derived))}`;
    });

  const relaySecret: ExecutorEvents["relaySecret"] = ({ id, secret, accounts }) =>
    Effect.map(
      relaySecretOf(Redacted.value(secret), id, canonicalAccounts(accounts)),
      Redacted.make,
    );

  const RelayedVerification = Schema.fromJsonString(
    Schema.Struct({ type: Schema.Literal("verification"), challenge: Schema.String }),
  );
  const RelayedDelivery = Schema.fromJsonString(
    Schema.Struct({
      eventId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
      timestamp: Schema.optional(Schema.String),
      data: Schema.Json,
    }),
  );

  const relay: ExecutorEvents["relay"] = (input) =>
    Effect.gen(function* () {
      const refuse = (reason: EventRelayRefused["reason"]) => new EventRelayRefused({ reason });
      const id = Schema.decodeUnknownOption(EventSubscriptionId)(input.subscription);
      if (Option.isNone(id)) return yield* refuse("subscription");
      const found = yield* readSubscription(id.value);
      const time = yield* now;
      if (
        found === null ||
        found.metadata.status !== "active" ||
        found.metadata.expiresAt.getTime() <= time ||
        found.metadata.app === null ||
        found.metadata.event === null
      )
        return yield* refuse("subscription");
      const { events: declaredEvents } = yield* declared(found.metadata.app);
      const deliveredByExecutor = Object.hasOwn(declaredEvents, found.metadata.event);
      if (deliveredByExecutor) return yield* refuse("subscription");
      const messageId = input.headers["webhook-id"];
      const stamp = Number(input.headers["webhook-timestamp"]);
      const offered = (input.headers["webhook-signature"] ?? "").split(" ").filter(Boolean);
      if (
        messageId === undefined ||
        !Number.isSafeInteger(stamp) ||
        Math.abs(Math.floor(time / 1000) - stamp) > RELAY_TOLERANCE_SECONDS
      )
        return yield* refuse("signature");
      const secrets = yield* secretsOf(id.value, found.row.encrypted);
      const accepted = [
        secrets.secret,
        ...(secrets.previous !== undefined && secrets.previous.until > time
          ? [secrets.previous.secret]
          : []),
      ];
      let verified = false;
      for (const secret of accepted) {
        const expected = yield* sign(
          yield* relaySecretOf(secret, id.value, secrets.relayedAccounts),
          messageId,
          stamp,
          input.body,
        );
        if (offered.some((signature) => sameText(signature, expected))) verified = true;
      }
      if (!verified) return yield* refuse("signature");
      const verification = Schema.decodeUnknownOption(RelayedVerification)(input.body);
      if (Option.isSome(verification))
        return { kind: "verification", challenge: verification.value.challenge } as const;
      const delivered = Schema.decodeUnknownOption(RelayedDelivery)(input.body);
      if (Option.isNone(delivered)) return yield* refuse("body");
      const occurrence = delivered.value;
      const app = found.metadata.app;
      const name = found.metadata.event;
      const occurredAt =
        occurrence.timestamp === undefined || Number.isNaN(Date.parse(occurrence.timestamp))
          ? time
          : Date.parse(occurrence.timestamp);
      const relayedAccounts = secrets.relayedAccounts ?? [];
      const subscriptionScopedEventId = `relay_${yield* digest(
        [found.row.id, occurrence.eventId, ...relayedAccounts].join("\n"),
      )}`;
      const fresh = StoredEventId.make(`evr_${crypto.randomUUID()}`);
      const encrypted = yield* credentials.encrypt(
        fresh,
        Redacted.make({
          data: occurrence.data,
          filters: found.metadata.arguments,
          relayedEventId: occurrence.eventId,
        }),
      );
      const queued = yield* transaction(db, () =>
        Effect.gen(function* () {
          const seen = yield* query(() =>
            db.findFirst("events", {
              where: (b) =>
                b.and(
                  b("app", "=", app),
                  b("name", "=", name),
                  b("eventId", "=", subscriptionScopedEventId),
                ),
            }),
          );
          const stored = seen?.id ?? fresh;
          if (seen === null)
            yield* query(() =>
              db.create("events", {
                id: fresh,
                app,
                name,
                eventId: subscriptionScopedEventId,
                account: null,
                accounts: [...relayedAccounts],
                occurredAt: new Date(occurredAt),
                encrypted,
                createdAt: new Date(time),
              }),
            );
          const deliveryId = `${found.row.id}/${stored}`;
          const queuedBefore = yield* query(() =>
            db.findFirst("eventDeliveries", { where: (b) => b("id", "=", deliveryId) }),
          );
          if (queuedBefore !== null) return false;
          yield* query(() =>
            db.create("eventDeliveries", {
              id: deliveryId,
              subscription: found.row.id,
              event: stored,
              status: "pending",
              attempts: 0,
              nextAt: new Date(time),
              lease: null,
              leaseUntil: new Date(0),
              lastError: null,
              createdAt: new Date(time),
              finishedAt: null,
            }),
          );
          return true;
        }),
      );
      if (queued && background !== undefined)
        yield* background(
          deliver({ maxDeliveries: 16 }).pipe(
            Effect.asVoid,
            Effect.catch(() => Effect.logWarning("Immediate relayed event delivery failed")),
          ),
        );
      return { kind: "accepted" } as const;
    }).pipe(Effect.withSpan("sdk.events.relay"));

  const find: ExecutorEvents["find"] = (key) =>
    subscriptionId(key).pipe(
      Effect.flatMap(readSubscription),
      Effect.map((found) => found?.metadata ?? null),
    );

  const record: ExecutorEvents["record"] = ({ app, accounts, events, member }) =>
    Effect.gen(function* () {
      if (events.length === 0) return;
      const time = yield* now;
      const appRow = yield* query(() =>
        db.findFirst("apps", { select: ["owner"], where: (b) => b("id", "=", app) }),
      );
      const subscriptions = yield* query(() =>
        db.findMany("eventSubscriptions", {
          where: (b) =>
            b.and(
              b("status", "=", "active"),
              b("expiresAt", ">", new Date(time)),
              b.or(
                b.and(
                  b("app", "=", app),
                  b.or(
                    b("event", "in", [...new Set(events.map((occurrence) => occurrence.name))]),
                    b("event", "is", null),
                  ),
                ),
                appRow === null
                  ? false
                  : b.and(b("app", "is", null), b("owner", "=", appRow.owner)),
              ),
            ),
        }),
      );
      const prepared = yield* Effect.forEach(events, (occurrence) =>
        Effect.gen(function* () {
          const id = StoredEventId.make(`evr_${crypto.randomUUID()}`);
          const encrypted = yield* credentials.encrypt(
            id,
            Redacted.make({ data: occurrence.data, filters: occurrence.filters }),
          );
          const matching = subscriptions.filter(
            (row) =>
              (member === undefined || row.subject === member) &&
              (row.event === occurrence.name || row.event === null) &&
              Option.match(Schema.decodeUnknownOption(EventArguments)(row.arguments), {
                onNone: () => false,
                onSome: (args) => matches(args, occurrence.filters),
              }),
          );
          return { id, encrypted, occurrence, matching };
        }),
      );
      const queued = yield* transaction(db, () =>
        Effect.gen(function* () {
          let queued = false;
          for (const { id, encrypted, occurrence, matching } of prepared) {
            const seen = yield* query(() =>
              db.findFirst("events", {
                where: (b) =>
                  b.and(
                    b("app", "=", app),
                    b("name", "=", occurrence.name),
                    b("eventId", "=", occurrence.id),
                  ),
              }),
            );
            if (seen !== null) continue;
            yield* query(() =>
              db.create("events", {
                id,
                app,
                name: occurrence.name,
                eventId: occurrence.id,
                account: occurrence.account,
                accounts: [...accounts],
                occurredAt: new Date(occurrence.occurredAt),
                encrypted,
                createdAt: new Date(time),
              }),
            );
            for (const subscription of matching) {
              queued = true;
              yield* query(() =>
                db.create("eventDeliveries", {
                  id: `${subscription.id}/${id}`,
                  subscription: subscription.id,
                  event: id,
                  status: "pending",
                  attempts: 0,
                  nextAt: new Date(time),
                  lease: null,
                  leaseUntil: new Date(0),
                  lastError: null,
                  createdAt: new Date(time),
                  finishedAt: null,
                }),
              );
            }
          }
          return queued;
        }),
      );
      if (queued && input.background !== undefined)
        yield* input.background(
          deliver({ maxDeliveries: 16 }).pipe(
            Effect.asVoid,
            Effect.catch(() => Effect.logWarning("Immediate event delivery failed")),
          ),
        );
    }).pipe(Effect.withSpan("sdk.events.record", { attributes: { "executor.app.id": app } }));

  const claim = (id: string) =>
    Effect.gen(function* () {
      const lease = crypto.randomUUID();
      const time = yield* now;
      yield* query(() =>
        db.updateMany("eventDeliveries", {
          where: (b) =>
            b.and(
              b("id", "=", id),
              b("status", "=", "pending"),
              b("nextAt", "<=", new Date(time)),
              b("leaseUntil", "<=", new Date(time)),
            ),
          set: { lease, leaseUntil: new Date(time + limits.leaseMs) },
        }),
      );
      const row = yield* query(() =>
        db.findFirst("eventDeliveries", { where: (b) => b("id", "=", id) }),
      );
      return row !== null && row.lease === lease ? { ...row, lease } : null;
    });

  const finish = (
    delivery: { readonly id: string; readonly lease: string },
    set: {
      readonly status: "pending" | "delivered" | "failed" | "dropped";
      readonly attempts?: number;
      readonly nextAt?: Date;
      readonly lastError?: string | null;
      readonly createdAt?: Date;
    },
    time: number,
  ) =>
    query(() =>
      db.updateMany("eventDeliveries", {
        where: (b) =>
          b.and(
            b("id", "=", delivery.id),
            b("lease", "=", delivery.lease),
            b("status", "=", "pending"),
          ),
        set: {
          ...set,
          lease: null,
          leaseUntil: new Date(0),
          ...(set.status === "pending" ? {} : { finishedAt: new Date(time) }),
        },
      }),
    );

  const attempt = (delivery: {
    readonly id: string;
    readonly lease: string;
    readonly subscription: string;
    readonly event: string;
    readonly attempts: number;
  }) =>
    Effect.gen(function* () {
      const time = yield* now;
      const id = EventSubscriptionId.make(delivery.subscription);
      const found = yield* readSubscription(id);
      const occurrence = yield* query(() =>
        db.findFirst("events", { where: (b) => b("id", "=", delivery.event) }),
      );
      if (
        found === null ||
        occurrence === null ||
        found.metadata.status !== "active" ||
        found.metadata.expiresAt.getTime() <= time
      )
        return yield* finish(delivery, { status: "dropped" }, time);
      if (options?.newFormatDeclared === undefined) {
        const emitter = yield* query(() =>
          db.findFirst("apps", { where: (b) => b("id", "=", occurrence.app) }),
        );
        if (emitter !== null && emitter.activeDeployment === null) {
          yield* query(() =>
            db.updateMany("events", {
              where: (b) => b("id", "=", occurrence.id),
              set: { createdAt: new Date(time) },
            }),
          );
          return yield* finish(
            delivery,
            {
              status: "pending",
              attempts: delivery.attempts,
              lastError: "new_format_off",
              nextAt: new Date(time + limits.firstBackoffMs),
              createdAt: new Date(time),
            },
            time,
          );
        }
      }
      if (occurrence.createdAt.getTime() < time - limits.retentionMs)
        return yield* finish(delivery, { status: "dropped", lastError: "expired" }, time);
      const retry = (reason: string) =>
        Effect.gen(function* () {
          const failedAt = yield* now;
          const attempts = delivery.attempts + 1;
          return yield* attempts >= limits.maxAttempts
            ? finish(delivery, { status: "failed", attempts, lastError: reason }, failedAt)
            : finish(
                delivery,
                {
                  status: "pending",
                  attempts,
                  lastError: reason,
                  nextAt: new Date(
                    failedAt +
                      Math.min(limits.firstBackoffMs * 2 ** (attempts - 1), limits.maxBackoffMs),
                  ),
                },
                failedAt,
              );
        });
      const accounts = yield* Schema.decodeUnknownEffect(Schema.Array(AccountId))(
        occurrence.accounts,
      ).pipe(Effect.mapError(() => new StorageError()));
      const authorized = yield* options!
        .authorize({
          subscription: found.metadata,
          app: AppId.make(occurrence.app),
          event: occurrence.name,
          account: occurrence.account,
          accounts,
        })
        .pipe(
          Effect.map((scope) =>
            scope?.permits(accounts) === false ? ("hidden" as const) : ("allowed" as const),
          ),
          Effect.catch((error) =>
            Effect.succeed(
              Schema.is(EventAccessRevoked)(error)
                ? ("revoked" as const)
                : Schema.is(EventNotVisible)(error)
                  ? ("hidden" as const)
                  : ("unavailable" as const),
            ),
          ),
        );
      if (authorized === "revoked")
        return yield* stopWith(id, "revoked", { revision: found.row.revision, delivery });
      if (authorized === "hidden")
        return yield* finish(delivery, { status: "dropped", lastError: "not_visible" }, time);
      if (authorized === "unavailable") return yield* retry("authorization");
      const body = yield* credentials
        .decrypt(StoredEventId.make(occurrence.id), Redacted.make(occurrence.encrypted))
        .pipe(
          Effect.flatMap((value) => Schema.decodeUnknownEffect(EventBody)(Redacted.value(value))),
          Effect.mapError(() => new StorageError()),
        );
      const source =
        found.metadata.selection === null
          ? undefined
          : yield* query(() =>
              db.findFirst("apps", {
                select: ["slug"],
                where: (b) => b("id", "=", occurrence.app),
              }),
            );
      if (source === null) return yield* finish(delivery, { status: "dropped" }, time);
      const text = JSON.stringify({
        eventId: body.relayedEventId ?? occurrence.eventId,
        name: found.metadata.name,
        timestamp: occurrence.occurredAt.toISOString(),
        data:
          source === undefined
            ? body.data
            : { app: source.slug, event: occurrence.name, data: body.data },
        cursor: null,
      });
      if (encoder.encode(text).byteLength > limits.maxBodyBytes)
        return yield* finish(delivery, { status: "failed", lastError: "too_large" }, time);
      const secrets = yield* secretsOf(id, found.row.encrypted);
      const signed = yield* headers(id, secrets, yield* messageIdOf(delivery.id), text, time);
      const response = yield* options!.sender
        .send(
          { url: found.metadata.callbackUrl, headers: signed, body: text },
          limits.requestTimeoutMs,
          { readBody: false },
        )
        .pipe(Effect.result);
      if (response._tag === "Failure") return yield* retry(response.failure.reason);
      const status = response.success.status;
      if (status >= 200 && status < 300)
        return yield* finish(
          delivery,
          { status: "delivered", attempts: delivery.attempts + 1, lastError: null },
          time,
        );
      if (status === 410 || status === 413)
        return yield* finish(
          delivery,
          { status: "failed", attempts: delivery.attempts + 1, lastError: `http_${status}` },
          time,
        );
      return yield* retry(failureOf(status));
    }).pipe(Effect.withSpan("sdk.events.attempt"));

  const cleanup = (
    time: number,
    subscriptionIds: readonly string[] | undefined,
    appIds: readonly string[] | undefined,
  ) =>
    Effect.gen(function* () {
      const cutoff = new Date(time - limits.retentionMs);
      yield* query(() =>
        db.updateMany("eventDeliveries", {
          where: (b) =>
            b.and(
              b("status", "=", "pending"),
              b("createdAt", "<", cutoff),
              within(b as never, "subscription", subscriptionIds) as never,
            ),
          set: {
            status: "dropped",
            lastError: "expired",
            lease: null,
            leaseUntil: new Date(0),
            finishedAt: new Date(time),
          },
        }),
      );
      yield* query(() =>
        db.deleteMany("eventDeliveries", {
          where: (b) =>
            b.and(
              b("status", "!=", "pending"),
              b("finishedAt", "<", cutoff),
              within(b as never, "subscription", subscriptionIds) as never,
            ),
        }),
      );
      yield* query(() =>
        db.deleteMany("events", {
          where: (b) =>
            b.and(b("createdAt", "<", cutoff), within(b as never, "app", appIds) as never),
        }),
      );
    });

  const scope = options?.owners;
  const scopedOwners = scope === undefined ? [] : "only" in scope ? scope.only : scope.except;
  const ownedSubscriptions = Effect.suspend(() =>
    scope === undefined
      ? Effect.succeed(undefined)
      : scopedOwners.length === 0
        ? Effect.succeed([] as string[])
        : query(() =>
            db.findMany("eventSubscriptions", {
              select: ["id"],
              where: (b) => b("owner", "in", [...scopedOwners]),
            }),
          ).pipe(Effect.map((rows) => rows.map((row) => row.id))),
  );
  const ownedApps = Effect.suspend(() =>
    scope === undefined
      ? Effect.succeed(undefined)
      : scopedOwners.length === 0
        ? Effect.succeed([] as string[])
        : query(() =>
            db.findMany("apps", {
              select: ["id"],
              where: (b) => b("owner", "in", [...scopedOwners]),
            }),
          ).pipe(Effect.map((rows) => rows.map((row) => String(row.id)))),
  );
  const within = <B>(
    b: B & {
      (column: string, op: "in" | "not in", values: readonly string[]): unknown;
    },
    column: string,
    ids: readonly string[] | undefined,
  ) =>
    ids === undefined || scope === undefined
      ? true
      : "only" in scope
        ? ids.length === 0
          ? false
          : b(column, "in", ids)
        : ids.length === 0
          ? true
          : b(column, "not in", ids);

  const deliver: ExecutorEvents["deliver"] = ({ maxDeliveries }) =>
    Effect.gen(function* () {
      if (options === undefined) return false;
      const time = yield* now;
      const subscriptionIds = yield* ownedSubscriptions;
      const lapsed = yield* query(() =>
        db.findMany("eventSubscriptions", {
          where: (b) =>
            b.and(
              b("status", "=", "active"),
              b("expiresAt", "<=", new Date(time)),
              within(b as never, "id", subscriptionIds) as never,
            ),
          limit: 100,
        }),
      );
      for (const row of lapsed)
        yield* stopWith(EventSubscriptionId.make(row.id), "expired").pipe(
          Effect.withTracerEnabled(true),
        );
      const due = yield* query(() =>
        db.findMany("eventDeliveries", {
          where: (b) =>
            b.and(
              b("status", "=", "pending"),
              b("nextAt", "<=", new Date(time)),
              b("leaseUntil", "<=", new Date(time)),
              within(b as never, "subscription", subscriptionIds) as never,
            ),
          orderBy: ["nextAt", "asc"],
          limit: maxDeliveries,
        }),
      );
      yield* Effect.forEach(
        due,
        (row) =>
          claim(row.id).pipe(
            traceFailure("sdk.events.claim"),
            Effect.flatMap((claimed) =>
              claimed === null
                ? Effect.void
                : attempt(claimed).pipe(Effect.withTracerEnabled(true)),
            ),
            Effect.catch(() => Effect.logWarning("Event delivery attempt failed")),
          ),
        { concurrency: 8, discard: true },
      );
      yield* cleanup(time, subscriptionIds, yield* ownedApps).pipe(
        traceFailure("sdk.events.retention"),
        Effect.catch(() => Effect.logWarning("Event retention cleanup failed")),
      );
      return due.length === maxDeliveries;
    }).pipe(Effect.withSpan("sdk.events.deliver"));

  return {
    definitions: ({ app }) =>
      declared(app).pipe(
        Effect.flatMap(({ events }) =>
          storage(
            Schema.decodeUnknownEffect(Schema.Array(AppEventDefinition))(
              Object.entries(events).map(([name, event]) => ({ app, name, ...event })),
            ),
          ),
        ),
      ),
    subscribe,
    relaySecret,
    relay,
    unsubscribe: (key) =>
      subscriptionId(key).pipe(Effect.flatMap((id) => stopWith(id, "unsubscribed"))),
    find,
    list: ({ app }) =>
      query(() =>
        db.findMany("eventSubscriptions", {
          where: (b) => b("app", "=", app),
          orderBy: ["createdAt", "desc"],
        }),
      ).pipe(
        Effect.flatMap((rows) =>
          storage(Schema.decodeUnknownEffect(Schema.Array(EventSubscription))(rows)),
        ),
      ),
    stop: ({ id, reason }) => stopWith(id, reason),
    record,
    deliver,
    nextWake: Effect.flatMap(ownedSubscriptions, (subscriptionIds) =>
      query(() =>
        db.findFirst("eventDeliveries", {
          where: (b) =>
            b.and(
              b("status", "=", "pending"),
              within(b as never, "subscription", subscriptionIds) as never,
            ),
          orderBy: ["nextAt", "asc"],
        }),
      ),
    ).pipe(Effect.map((row) => (row === null ? null : row.nextAt))),
    lapsed: Effect.gen(function* () {
      const time = new Date(yield* now);
      const subscriptionIds = yield* ownedSubscriptions;
      const row = yield* query(() =>
        db.findFirst("eventSubscriptions", {
          select: ["id"],
          where: (b) =>
            b.and(
              b("status", "=", "active"),
              b("expiresAt", "<=", time),
              within(b as never, "id", subscriptionIds) as never,
            ),
        }),
      );
      return row !== null;
    }),
  };
};
