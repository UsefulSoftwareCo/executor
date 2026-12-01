import { Effect } from "effect";
import type { HttpClient } from "effect/http";

type Identity = Effect.Effect<string | undefined, never, HttpClient.HttpClient>;
type Check = Effect.Effect<void, unknown, HttpClient.HttpClient>;

const identities = new WeakMap<object, { readonly identity: Identity; readonly check: Check }>();

export const remember = (client: object, identity: Identity, check: Check = Effect.void) => {
  identities.set(client, { identity, check });
};

export const identityOf = (client: object): Identity =>
  identities.get(client)?.identity ?? Effect.succeed(undefined);

export const checkOf = (client: object): Check => identities.get(client)?.check ?? Effect.void;
