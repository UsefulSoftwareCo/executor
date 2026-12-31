import { Clock, Effect, Redacted, Ref } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import {
  AuthForbidden,
  LocalAuthApi,
  PairingRejected,
  PairingUnauthorized,
  SessionHash,
  type AppSessionTarget,
  type SessionAccess,
  type StoredBrowserSession,
} from "../contracts/auth.ts";
import type { ServerConfig } from "../contracts/config.ts";
import { openBrowserSessions } from "./session-store.ts";

const sessionLifetime = 7 * 24 * 60 * 60_000;
type SessionTarget = "dashboard" | AppSessionTarget;
interface Grant extends Omit<StoredBrowserSession, "hash"> {
  readonly person?: true | undefined;
}
const matches = (access: SessionAccess, target: SessionTarget) =>
  access === "dashboard" || target === "dashboard"
    ? access === target
    : access.app === target.app && access.origin === target.origin;

const personProof = (crypto: Crypto, encryptionKey: Redacted.Redacted<string>) => {
  const encode = (text: string) => new TextEncoder().encode(text);
  return (session: string) =>
    Effect.promise(async () => {
      const key = await crypto.subtle.importKey(
        "raw",
        encode(`executor-local-person:${Redacted.value(encryptionKey)}`),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const signed = new Uint8Array(await crypto.subtle.sign("HMAC", key, encode(session)));
      return Array.from(signed, (byte) => byte.toString(16).padStart(2, "0")).join("");
    });
};

export const makeLocalAuth = (
  crypto: Crypto,
  directory: string,
  encryptionKey: Redacted.Redacted<string>,
) =>
  Effect.gen(function* () {
    const proofOf = personProof(crypto, encryptionKey);
    const grants = yield* Ref.make<ReadonlyMap<SessionHash, Grant>>(new Map());
    const sessions = yield* openBrowserSessions(directory);
    const token = Effect.sync(() =>
      Redacted.make(
        Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
          byte.toString(16).padStart(2, "0"),
        ).join(""),
      ),
    );
    const hash = (value: Redacted.Redacted<string>) =>
      Effect.promise(async () => {
        const bytes = await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(Redacted.value(value)),
        );
        return SessionHash.make(
          Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join(""),
        );
      });
    const current = (key: SessionHash) =>
      Effect.gen(function* () {
        const session = yield* sessions.get(key);
        return session !== null && session.expiresAt.getTime() > (yield* Clock.currentTimeMillis)
          ? session
          : undefined;
      });
    const identified = yield* Ref.make<{
      readonly generation: number;
      readonly entries: ReadonlyMap<
        string,
        { readonly hash: SessionHash | undefined; readonly expiresAt: number | undefined }
      >;
    }>({ generation: 0, entries: new Map() });
    const forgetIdentified = Ref.update(identified, ({ generation }) => ({
      generation: generation + 1,
      entries: new Map(),
    }));
    const identifyKey = (target: SessionTarget, credential: string) =>
      target === "dashboard"
        ? `dashboard\u0000${credential}`
        : `app\u0000${target.app}\u0000${target.origin}\u0000${credential}`;
    const parentSession = (key: SessionHash) =>
      current(key).pipe(
        Effect.map((session) => (session?.access === "dashboard" ? session : undefined)),
      );
    const issueFor = (
      access: SessionAccess,
      supplied?: Redacted.Redacted<string>,
      person?: true | undefined,
    ) =>
      Effect.gen(function* () {
        const credential = supplied ?? (yield* token);
        const key = yield* hash(credential);
        const now = yield* Clock.currentTimeMillis;
        const expiresAt = new Date(now + (access === "dashboard" ? 5 * 60_000 : 60_000));
        yield* Ref.update(grants, (entries) => {
          const next = new Map([...entries].filter(([, grant]) => grant.expiresAt.getTime() > now));
          const group = [...next].filter(
            ([, grant]) => (grant.access === "dashboard") === (access === "dashboard"),
          );
          const limit = access === "dashboard" ? 32 : 100;
          for (const [oldest] of group.slice(0, Math.max(0, group.length - limit + 1)))
            next.delete(oldest);
          return next.set(key, { access, expiresAt, person });
        });
        return { token: credential, expiresAt };
      });
    const exchangeFor = (target: SessionTarget, credential: Redacted.Redacted<string>) =>
      Effect.gen(function* () {
        const key = yield* hash(credential);
        const now = yield* Clock.currentTimeMillis;
        const grant = yield* Ref.modify(grants, (entries) => {
          const next = new Map([...entries].filter(([, grant]) => grant.expiresAt.getTime() > now));
          const found = next.get(key);
          if (found === undefined || !matches(found.access, target))
            return [undefined, next] as const;
          next.delete(key);
          return [found, next] as const;
        });
        if (grant === undefined) return yield* new PairingRejected();
        let expiresAt = now + sessionLifetime;
        if (grant.access !== "dashboard") {
          const parent = yield* parentSession(grant.access.parent);
          if (parent === undefined) return yield* new PairingRejected();
          expiresAt = Math.min(expiresAt, parent.expiresAt.getTime());
        }
        const value = yield* token;
        yield* sessions.put(
          { hash: yield* hash(value), expiresAt: new Date(expiresAt), access: grant.access },
          new Date(now),
        );
        yield* forgetIdentified;
        return {
          session: value,
          proof: grant.person === true ? yield* proofOf(Redacted.value(value)) : undefined,
        };
      });
    const identifyFor = (target: SessionTarget, credential: string | undefined) =>
      Effect.gen(function* () {
        if (credential === undefined || !/^[a-f0-9]{64}$/.test(credential)) return undefined;
        const key = identifyKey(target, credential);
        const now = yield* Clock.currentTimeMillis;
        const before = yield* Ref.get(identified);
        const remembered = before.entries.get(key);
        if (
          remembered !== undefined &&
          (remembered.expiresAt === undefined || remembered.expiresAt > now)
        )
          return remembered.hash;
        const session = yield* current(yield* hash(Redacted.make(credential)));
        const value =
          session === undefined || !matches(session.access, target)
            ? undefined
            : session.access !== "dashboard" &&
                (yield* parentSession(session.access.parent)) === undefined
              ? undefined
              : session.hash;
        yield* Ref.update(identified, (current) => {
          if (current.generation !== before.generation) return current;
          const entries = new Map(current.entries.size >= 512 ? [] : current.entries);
          entries.set(key, { hash: value, expiresAt: session?.expiresAt.getTime() });
          return { generation: current.generation, entries };
        });
        return value;
      }).pipe(Effect.withSpan("auth.local.identifyFor"));
    const identify = (credential: string | undefined) =>
      identifyFor("dashboard", credential).pipe(Effect.withSpan("auth.local.identify"));
    return {
      issue: (supplied?: Redacted.Redacted<string>, to: "person" | "apiKey" = "person") =>
        issueFor("dashboard", supplied, to === "person" ? true : undefined).pipe(
          Effect.withSpan("auth.local.issue"),
        ),
      person: (credential: string | undefined, proof: string | undefined) =>
        Effect.gen(function* () {
          if (credential === undefined || proof === undefined) return false;
          if ((yield* identify(credential)) === undefined) return false;
          return sameSecret(proof, Redacted.make(yield* proofOf(credential)));
        }).pipe(Effect.withSpan("auth.local.person")),
      exchange: (credential: Redacted.Redacted<string>) =>
        exchangeFor("dashboard", credential).pipe(Effect.withSpan("auth.local.exchange")),
      identify,
      valid: (credential: string | undefined) =>
        identify(credential)
          .pipe(Effect.map((value) => value !== undefined))
          .pipe(Effect.withSpan("auth.local.valid")),
      issueApp: (target: AppSessionTarget, parent: SessionHash) =>
        Effect.gen(function* () {
          if ((yield* parentSession(parent)) === undefined) return yield* new PairingRejected();
          return yield* issueFor({ ...target, parent });
        }),
      exchangeApp: (target: AppSessionTarget, credential: Redacted.Redacted<string>) =>
        exchangeFor(target, credential).pipe(Effect.map(({ session }) => session)),
      validApp: (target: AppSessionTarget, credential: string | undefined) =>
        identifyFor(target, credential).pipe(Effect.map((value) => value !== undefined)),
      revoke: (credential: string | undefined) =>
        Effect.gen(function* () {
          if (credential !== undefined) {
            yield* sessions.revoke(yield* hash(Redacted.make(credential)));
            yield* forgetIdentified;
          }
        }).pipe(Effect.withSpan("auth.local.revoke")),
    };
  });
export type LocalAuth = Effect.Success<ReturnType<typeof makeLocalAuth>>;
export const sessionCookie = (config: Pick<ServerConfig, "port" | "browserOrigin">) =>
  `executor_session_${
    config.browserOrigin === undefined ? config.port : new URL(config.browserOrigin).port || "443"
  }`;
export const personCookie = (config: Pick<ServerConfig, "port" | "browserOrigin">) =>
  sessionCookie(config).replace("executor_session_", "executor_person_");
export const pairingUrl = (base: string, token: Redacted.Redacted<string>) =>
  Redacted.make(`${base}/#pair=${Redacted.value(token)}`);

const sameSecret = (supplied: string, secret: Redacted.Redacted<string>) => {
  const left = new TextEncoder().encode(supplied);
  const right = new TextEncoder().encode(Redacted.value(secret));
  let difference = left.length ^ right.length;
  for (const [index, byte] of right.entries()) difference |= (left[index] ?? 0) ^ byte;
  return difference === 0;
};
type Secrets = ReadonlyArray<Redacted.Redacted<string> | undefined>;
const oneOf = (supplied: string | undefined, secrets: Secrets) =>
  supplied !== undefined &&
  secrets.some((secret) => secret !== undefined && sameSecret(supplied, secret));

export const bearerMatches = (authorization: string | undefined, secrets: Secrets) =>
  authorization?.startsWith("Bearer ") === true &&
  oneOf(authorization.slice("Bearer ".length), secrets);

export const localCredential = (
  config: Pick<ServerConfig, "apiKey" | "password">,
  supplied: string | undefined,
) => oneOf(supplied, [config.apiKey, config.password]);

export const localBearer = (
  config: Pick<ServerConfig, "apiKey" | "password">,
  authorization: string | undefined,
) => bearerMatches(authorization, [config.apiKey, config.password]);

export const localRequest = (port: number, browserOrigin?: string) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const origins = [
      `http://127.0.0.1:${port}`,
      `http://localhost:${port}`,
      ...(browserOrigin === undefined ? [] : [browserOrigin]),
    ];
    if (
      !origins.some((origin) => new URL(origin).host === request.headers.host) ||
      (request.headers.origin !== undefined && !origins.includes(request.headers.origin)) ||
      (request.headers["sec-fetch-site"] === "cross-site" &&
        !(
          request.method === "GET" &&
          new URL(request.url, origins[0]).pathname === "/api/auth/oauth2/authorize" &&
          request.headers["sec-fetch-mode"] === "navigate" &&
          request.headers["sec-fetch-dest"] === "document"
        ))
    )
      return yield* new AuthForbidden();
    return request;
  });

export const requestOrigin = (
  config: ServerConfig,
  request: HttpServerRequest.HttpServerRequest,
) => {
  if (config.browserOrigin === undefined) return `http://127.0.0.1:${config.port}`;
  const browser = new URL(config.browserOrigin);
  return request.headers.origin === config.browserOrigin ||
    request.headers.host === browser.host ||
    (request.headers.host === `127.0.0.1:${config.port}` &&
      request.headers["x-forwarded-host"] === browser.host &&
      request.headers["x-forwarded-proto"] === "https")
    ? config.browserOrigin
    : `http://127.0.0.1:${config.port}`;
};

export const authHandlers = (auth: LocalAuth, config: ServerConfig) => {
  const name = sessionCookie(config);
  const personName = personCookie(config);
  const options = { httpOnly: true, sameSite: "strict" as const, path: "/" };
  const response = (authenticated: boolean) =>
    HttpServerResponse.jsonUnsafe(
      { authenticated },
      {
        headers: { "cache-control": "no-store" },
      },
    );
  const handlers = HttpApiBuilder.group(LocalAuthApi, "auth", (handlers) =>
    handlers
      .handle("session", () =>
        Effect.gen(function* () {
          const request = yield* localRequest(config.port, config.browserOrigin);
          return response(yield* auth.valid(request.cookies[name]));
        }),
      )
      .handle("exchange", ({ payload }) =>
        Effect.gen(function* () {
          const request = yield* localRequest(config.port, config.browserOrigin);
          const { session, proof } = yield* auth.exchange(payload.token);
          const cookie = {
            ...options,
            secure: requestOrigin(config, request).startsWith("https:"),
            maxAge: sessionLifetime,
          };
          return yield* response(true).pipe(
            HttpServerResponse.setCookie(name, Redacted.value(session), cookie),
            Effect.flatMap((paired) =>
              proof === undefined
                ? HttpServerResponse.expireCookie(paired, personName, options)
                : HttpServerResponse.setCookie(paired, personName, proof, cookie),
            ),
            Effect.orDie,
          );
        }),
      )
      .handle("logout", () =>
        Effect.gen(function* () {
          const request = yield* localRequest(config.port, config.browserOrigin);
          yield* auth.revoke(request.cookies[name]);
          return yield* response(false).pipe(
            HttpServerResponse.expireCookie(name, options),
            Effect.flatMap(HttpServerResponse.expireCookie(personName, options)),
            Effect.orDie,
          );
        }),
      )
      .handle("pair", () =>
        Effect.gen(function* () {
          const request = yield* localRequest(config.port, config.browserOrigin);
          let person: boolean;
          if (request.headers.origin === undefined) {
            const { authorization } = request.headers;
            if (!localBearer(config, authorization)) return yield* new PairingUnauthorized();
            person = bearerMatches(authorization, [config.password]);
          } else {
            if (!(yield* auth.valid(request.cookies[name]))) return yield* new AuthForbidden();
            person = yield* auth.person(request.cookies[name], request.cookies[personName]);
          }
          const issued = yield* auth.issue(undefined, person ? "person" : "apiKey");
          return {
            url: pairingUrl(
              config.browserOrigin ?? `http://127.0.0.1:${config.port}`,
              issued.token,
            ),
            expiresAt: issued.expiresAt,
          };
        }),
      ),
  );
  return handlers;
};
