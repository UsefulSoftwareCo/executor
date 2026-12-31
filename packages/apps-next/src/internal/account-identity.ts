import { Effect } from "effect";
import type { HttpClient } from "effect/http";

type Identity = Effect.Effect<string | undefined, never, HttpClient.HttpClient>;
type Check = Effect.Effect<void, unknown, HttpClient.HttpClient>;

/** Names the credential a client sends now, without revealing it. */
type Fingerprint = Effect.Effect<string, unknown, HttpClient.HttpClient>;

const identities = new WeakMap<object, { readonly identity: Identity; readonly check: Check }>();

const fingerprints = new WeakMap<object, Fingerprint>();

/** Note the credential `client` sends, for {@link fingerprintOf}. */
export const signsWith = (client: object, fingerprint: Fingerprint) => {
  fingerprints.set(client, fingerprint);
};

/**
 * The credential `client` sends, or `undefined` when nothing says: a client an author composed may
 * send any account's.
 */
export const fingerprintOf = (client: object): Fingerprint | undefined => fingerprints.get(client);

const used = new WeakMap<object, ReadonlySet<string>>();

/** Note the ids of the accounts `credential` has given credentials of, for {@link usedBy}. */
export const usedWith = (credential: object, ids: ReadonlySet<string>) => {
  used.set(credential, ids);
};

/**
 * Executor's ids for the accounts `credential` has given credentials of so far. A copy of an
 * account object shares its `credential`, and with it these ids.
 */
export const usedBy = (credential: object): ReadonlySet<string> =>
  used.get(credential) ?? new Set();

export const remember = (client: object, identity: Identity, check: Check = Effect.void) => {
  identities.set(client, { identity, check });
};

export const identityOf = (client: object): Identity =>
  identities.get(client)?.identity ?? Effect.succeed(undefined);

export const checkOf = (client: object): Check => identities.get(client)?.check ?? Effect.void;
