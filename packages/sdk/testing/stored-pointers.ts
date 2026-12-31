import { Effect, Redacted } from "effect";
import type { CredentialReferences } from "../src/contracts/credential-references.ts";
import { AccountId, type JsonObject } from "../src/contracts/shared.ts";
import { openFields, sealFields } from "../src/implementation/credential-references.ts";
import { aesGcmCredentials } from "../src/implementation/credentials.ts";

const key = Redacted.make("ab".repeat(32));

export const storedPointers = (
  accountId: string,
  values: JsonObject,
  references: CredentialReferences,
) =>
  Effect.gen(function* () {
    const account = AccountId.make(accountId);
    const credentials = yield* aesGcmCredentials(key, globalThis.crypto);
    const stored = yield* sealFields(credentials, account, Redacted.make(values), references);
    const before = (bytes: Uint8Array) =>
      credentials.decrypt(account, Redacted.make(bytes)).pipe(
        Effect.map((fields) => ({ read: Redacted.value(fields) })),
        Effect.catch((error) => Effect.succeed({ refused: error._tag })),
      );
    return {
      now: yield* openFields(credentials, account, Redacted.make(stored)),
      before: yield* before(stored),
      withoutFirstByte: yield* before(stored.subarray(1)),
      elsewhere: yield* openFields(
        credentials,
        AccountId.make("acc_another"),
        Redacted.make(stored),
      ).pipe(
        Effect.map((fields) => ({ read: fields })),
        Effect.catch((error) => Effect.succeed({ refused: error._tag })),
      ),
    };
  });
