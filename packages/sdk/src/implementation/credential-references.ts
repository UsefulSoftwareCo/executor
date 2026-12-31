import { Effect, Redacted, Schema } from "effect";
import { AccountFieldsInvalid } from "../contracts/account.ts";
import {
  CredentialReferences,
  type CredentialReference,
  type CredentialSources,
} from "../contracts/credential-references.ts";
import type { ProviderDefinition } from "../contracts/provider.ts";
import {
  CredentialsError,
  JsonObject,
  type AccountId,
  type ProviderId,
} from "../contracts/shared.ts";
import type { Credentials } from "../contracts/storage.ts";

const referencesVersion = 2;
const identity = (account: AccountId) => `${account}#references` as AccountId;

const Stored = Schema.Struct({ values: JsonObject, references: CredentialReferences });
const decodeStored = Schema.decodeUnknownEffect(Stored);

export interface StoredFields {
  readonly values: JsonObject;
  readonly references: CredentialReferences;
}

export const referenced = (references: CredentialReferences | undefined) =>
  references !== undefined && Object.keys(references).length > 0;

export const sealFields = (
  credentials: Credentials,
  account: AccountId,
  fields: Redacted.Redacted<JsonObject>,
  references: CredentialReferences | undefined,
) =>
  references === undefined || !referenced(references)
    ? credentials.encrypt(account, fields)
    : credentials
        .encrypt(identity(account), Redacted.make({ values: Redacted.value(fields), references }))
        .pipe(
          Effect.map((sealed) => {
            const stored = new Uint8Array(1 + sealed.byteLength);
            stored[0] = referencesVersion;
            stored.set(sealed, 1);
            return stored;
          }),
        );

export const openFields = (
  credentials: Credentials,
  account: AccountId,
  stored: Redacted.Redacted<Uint8Array>,
): Effect.Effect<StoredFields, CredentialsError> => {
  const bytes = Redacted.value(stored);
  return bytes[0] === referencesVersion
    ? credentials.decrypt(identity(account), Redacted.make(bytes.subarray(1))).pipe(
        Effect.flatMap((value) => decodeStored(Redacted.value(value))),
        Effect.mapError(() => new CredentialsError()),
      )
    : credentials
        .decrypt(account, stored)
        .pipe(Effect.map((fields) => ({ values: Redacted.value(fields), references: {} })));
};

const unsupported = (source: string) =>
  new CredentialsError({
    unavailable: {
      source,
      reason: "unsupported",
      problem: `This account's credentials are kept in ${source}, which this Executor cannot read.`,
      action: "Update the account's credentials in Executor.",
    },
  });

export const readReferences = (
  sources: CredentialSources | undefined,
  references: CredentialReferences,
  rejected?: JsonObject,
): Effect.Effect<Readonly<Record<string, string>>, CredentialsError> =>
  Effect.gen(function* () {
    const bySource = new Map<string, Record<string, CredentialReference>>();
    for (const [field, reference] of Object.entries(references))
      bySource.set(reference.source, {
        ...bySource.get(reference.source),
        [field]: reference,
      });
    const values: Record<string, string> = {};
    for (const [name, wanted] of bySource) {
      const source =
        sources !== undefined && Object.hasOwn(sources, name) ? sources[name] : undefined;
      if (source === undefined) return yield* unsupported(name);
      const refused = Object.fromEntries(
        Object.keys(wanted).flatMap((field) => {
          const value = rejected?.[field];
          return typeof value === "string" ? [[field, Redacted.make(value)]] : [];
        }),
      );
      const read = yield* source.read({
        references: wanted,
        ...(rejected === undefined ? {} : { rejected: refused }),
      });
      for (const field of Object.keys(wanted)) {
        const value = Object.hasOwn(read, field) ? read[field] : undefined;
        if (value === undefined) return yield* new CredentialsError();
        values[field] = Redacted.value(value);
      }
    }
    return values;
  }).pipe(
    Effect.withSpan("sdk.credentials.readReferences", {
      attributes: { "executor.credentials.references": Object.keys(references).length },
    }),
  );

const FieldTypes = Schema.Struct({
  properties: Schema.Record(Schema.String, Schema.Json),
  required: Schema.optional(Schema.Array(Schema.String)),
});
const Text = Schema.Struct({ type: Schema.Literal("string") });
const NullableText = Schema.Struct({ anyOf: Schema.Array(Schema.Unknown) });
const holdsText = (field: unknown): boolean =>
  Schema.is(Text)(field) || (Schema.is(NullableText)(field) && field.anyOf.some(holdsText));

export const checkReferences = (
  sources: CredentialSources | undefined,
  provider: ProviderId,
  definition: ProviderDefinition,
  method: string,
  fields: JsonObject,
  references: CredentialReferences,
): Effect.Effect<ProviderDefinition, AccountFieldsInvalid> =>
  Effect.gen(function* () {
    const invalid = new AccountFieldsInvalid({ provider, method });
    const auth = Object.hasOwn(definition.auth, method) ? definition.auth[method] : undefined;
    if (auth === undefined || auth.type !== "secrets") return definition;
    const declared = yield* Schema.decodeUnknownEffect(FieldTypes)(auth.fields).pipe(
      Effect.mapError(() => invalid),
    );
    for (const [field, reference] of Object.entries(references))
      if (
        Object.hasOwn(fields, field) ||
        !Object.hasOwn(declared.properties, field) ||
        !holdsText(declared.properties[field]) ||
        sources === undefined ||
        !Object.hasOwn(sources, reference.source) ||
        sources[reference.source]?.accepts(reference) !== true
      )
        return yield* invalid;
    const rest = {
      ...auth.fields,
      properties: Object.fromEntries(
        Object.entries(declared.properties).filter(([name]) => !Object.hasOwn(references, name)),
      ),
      ...(declared.required === undefined
        ? {}
        : { required: declared.required.filter((name) => !Object.hasOwn(references, name)) }),
    };
    return {
      ...definition,
      auth: { ...definition.auth, [method]: { ...auth, fields: rest } },
    };
  });
