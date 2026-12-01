import { Clock, Effect, Option, Result, Schema } from "effect";
import { Base64Url } from "effect/encoding";
import { HttpClient, HttpClientResponse } from "effect/http";
import { pushCerts, pushIssuers } from "./google.ts";

export class PushRefused extends Schema.TaggedError<PushRefused>()("PushRefused", {
  message: Schema.String,
}) {}

const refused = (message: string) => new PushRefused({ message });

const Keys = Schema.Struct({
  keys: Schema.Array(
    Schema.Struct({ kid: Schema.String, kty: Schema.String, n: Schema.String, e: Schema.String }),
  ),
});
const Header = Schema.fromJsonString(
  Schema.Struct({ alg: Schema.Literal("RS256"), kid: Schema.String }),
);
const Claims = Schema.fromJsonString(
  Schema.Struct({
    iss: Schema.String,
    aud: Schema.String,
    exp: Schema.Finite,
    email: Schema.optional(Schema.String),
    email_verified: Schema.optional(Schema.Boolean),
  }),
);

const text = (part: string) =>
  Result.match(Base64Url.decodeString(part), {
    onFailure: () => Effect.fail(refused("The token is not base64url")),
    onSuccess: Effect.succeed,
  });

const bytes = (part: string) =>
  Result.match(Base64Url.decode(part), {
    onFailure: () => Effect.fail(refused("The token's signature is not base64url")),
    onSuccess: (value) => Effect.succeed(new Uint8Array(value)),
  });

export interface PushSender {
  readonly audience: string;
  readonly serviceAccount: string;
}

export const verifyPush = (
  authorization: string | undefined,
  { audience, serviceAccount }: PushSender,
) =>
  Effect.gen(function* () {
    const token = /^Bearer (\S+)$/u.exec(authorization ?? "")?.[1];
    if (token === undefined) return yield* Effect.fail(refused("No bearer token on the push"));
    const [head, body, signature] = token.split(".");
    if (head === undefined || body === undefined || signature === undefined) {
      return yield* Effect.fail(refused("The token is not a JWT"));
    }
    const header = yield* Effect.flatMap(text(head), Schema.decodeUnknownEffect(Header)).pipe(
      Effect.mapError(() => refused("The token's header is not one Google signs")),
    );
    const claims = yield* Effect.flatMap(text(body), Schema.decodeUnknownEffect(Claims)).pipe(
      Effect.mapError(() => refused("The token's claims are unreadable")),
    );
    const client = yield* HttpClient.HttpClient;
    const keys = yield* client.get(pushCerts).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(Keys)),
      Effect.mapError(() => refused("Google's signing keys could not be read")),
    );
    const jwk = Option.fromNullishOr(keys.keys.find((key) => key.kid === header.kid));
    if (Option.isNone(jwk)) return yield* Effect.fail(refused("The token's key is not Google's"));
    const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const;
    const key = yield* Effect.tryPromise({
      try: () =>
        crypto.subtle.importKey(
          "jwk",
          { ...jwk.value, alg: "RS256", ext: true },
          algorithm,
          false,
          ["verify"],
        ),
      catch: () => refused("Google's key could not be used"),
    });
    const signed = new TextEncoder().encode(`${head}.${body}`);
    const signatureBytes = yield* bytes(signature);
    const valid = yield* Effect.tryPromise({
      try: () => crypto.subtle.verify(algorithm, key, signatureBytes, signed),
      catch: () => refused("The token's signature could not be checked"),
    });
    if (!valid) return yield* Effect.fail(refused("The token's signature is wrong"));
    if (!pushIssuers.includes(claims.iss))
      return yield* Effect.fail(refused("The token was not issued by Google"));
    if (claims.aud !== audience)
      return yield* Effect.fail(refused("The token is for another address"));
    if (claims.email === undefined || claims.email.toLowerCase() !== serviceAccount.toLowerCase())
      return yield* Effect.fail(refused("The token was not signed for the app's service account"));
    if (claims.email_verified !== true)
      return yield* Effect.fail(refused("Google has not verified the token's service account"));
    if (claims.exp * 1000 < (yield* Clock.currentTimeMillis)) {
      return yield* Effect.fail(refused("The token has expired"));
    }
    return claims;
  });
