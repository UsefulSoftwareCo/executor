import { Effect } from "effect";
import { Hex } from "effect/encoding";

const message = (connection: string) =>
  new TextEncoder().encode(`executor:account-connect:v1:${connection}`);

const KEY_PURPOSE = new TextEncoder().encode("executor:account-connect-key:v1");

const importHmac = (crypto: Crypto, bytes: Uint8Array<ArrayBuffer>) =>
  Effect.tryPromise(() =>
    crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, [
      "sign",
      "verify",
    ]),
  );

export const accountConnectKey = (crypto: Crypto, secret: string) =>
  importHmac(crypto, new TextEncoder().encode(secret));

export const derivedAccountConnectKey = (crypto: Crypto, secret: string) =>
  Effect.gen(function* () {
    const parent = yield* accountConnectKey(crypto, secret);
    const derived = yield* Effect.tryPromise(() => crypto.subtle.sign("HMAC", parent, KEY_PURPOSE));
    return yield* importHmac(crypto, new Uint8Array(derived));
  });

export const signAccountConnect = (crypto: Crypto, key: CryptoKey, connection: string) =>
  Effect.map(
    Effect.tryPromise(() => crypto.subtle.sign("HMAC", key, message(connection))),
    (signed) => Hex.encode(new Uint8Array(signed)),
  );

export const accountConnectValid = (
  crypto: Crypto,
  key: CryptoKey,
  connection: string,
  token: string,
) =>
  Effect.gen(function* () {
    const decoded = Hex.decode(token);
    if (decoded._tag === "Failure") return false;
    return yield* Effect.tryPromise(() =>
      crypto.subtle.verify("HMAC", key, new Uint8Array(decoded.success), message(connection)),
    ).pipe(Effect.orElseSucceed(() => false));
  });

export const withAccountConnectToken = (url: string, token: string) => {
  const target = new URL(url);
  target.hash = `token=${token}`;
  return target.href;
};
