import { StorageError } from "@executor-js/sdk/core";
import { Effect, Redacted } from "effect";
import { Base64Url } from "effect/encoding";
import { SqlClient } from "effect/sql";
import { managedKeyName } from "../contracts/api-keys.ts";
import type { OrganizationId } from "../contracts/organization.ts";

export const hashApiKey = async (key: string) =>
  Base64Url.encode(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key))),
  );

export const isApiKey = (token: string) => token.startsWith("exp_") || token.startsWith("sk_");

export const pinnedKeyMetadata = (organization: OrganizationId) => ({ organization });

const keyAlphabet = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-_";

const keySecret = (length: number) =>
  Array.from(
    crypto.getRandomValues(new Uint8Array(length)),
    (byte) => keyAlphabet[byte % keyAlphabet.length],
  ).join("");

export const managedAccountKey = (organization: OrganizationId, user: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const token = Redacted.make(`exp_${keySecret(64)}`);
    const hash = yield* Effect.tryPromise({
      try: () => hashApiKey(Redacted.value(token)),
      catch: () => new StorageError(),
    });
    yield* sql`insert into apikey (id, "configId", name, prefix, start, key, "referenceId", enabled,
      "rateLimitEnabled", "rateLimitTimeWindow", "rateLimitMax", "requestCount", "createdAt", "updatedAt", metadata)
      values (${crypto.randomUUID()}, 'default', ${managedKeyName}, 'exp_', ${Redacted.value(token).slice(0, 6)}, ${hash}, ${user}, true,
        false, 86400000, 10, 0, now(), now(), ${JSON.stringify({ ...pinnedKeyMetadata(organization), executorApp: true })})`;
    return token;
  }).pipe(Effect.mapError(() => new StorageError()));
