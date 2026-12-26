import { createHmac } from "node:crypto";
import { Effect, Schema } from "effect";
import { databaseHost } from "./database-host.ts";

const password = "password-123456";
const Setup = Schema.Struct({
  totpURI: Schema.String,
  backupCodes: Schema.Array(Schema.String),
});

export const twoFactorHost = Effect.gen(function* () {
  const host = yield* databaseHost;
  const signIn = (name: string) => {
    const person = host.browser();
    return person("/sign-in/email", { email: `${name}@example.com`, password }).pipe(
      Effect.map(({ status, answer }) => ({ person, status, answer })),
    );
  };
  type Person = ReturnType<typeof host.browser>;
  const signedInAs = (person: Person) =>
    Effect.map(person("/get-session"), ({ answer }) =>
      answer === null
        ? null
        : Schema.decodeUnknownSync(
            Schema.Struct({ user: Schema.Struct({ email: Schema.String }) }),
          )(answer).user.email,
    );
  const turnOn = (person: Person) =>
    Effect.gen(function* () {
      const started = yield* person("/two-factor/enable", { password });
      const { totpURI, backupCodes } = yield* Schema.decodeUnknownEffect(Setup)(started.answer);
      const secret = fromBase32(new URL(totpURI).searchParams.get("secret") ?? "");
      const code = Effect.sync(() => authenticatorCode(secret, Date.now()));
      const confirmed = yield* person("/two-factor/verify-totp", { code: yield* code });
      return { status: confirmed.status, backupCodes, code };
    });
  return { ...host, signIn, signedInAs, turnOn };
});

const fromBase32 = (text: string) => {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...text.replaceAll("=", "")]
    .map((letter) => alphabet.indexOf(letter).toString(2).padStart(5, "0"))
    .join("");
  return Uint8Array.from({ length: Math.floor(bits.length / 8) }, (_, at) =>
    Number.parseInt(bits.slice(at * 8, at * 8 + 8), 2),
  );
};

// RFC 6238 with the defaults every authenticator app uses: SHA-1, 30 seconds, 6 digits.
const authenticatorCode = (secret: Uint8Array, now: number) => {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const digest = createHmac("sha1", secret).update(counter).digest();
  const at = (digest[digest.length - 1] ?? 0) & 15;
  return String((digest.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
};
