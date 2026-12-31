import type {
  CredentialReference,
  OAuthClientId,
  OAuthClientSelection,
  ProviderDefinition,
} from "@executor-js/sdk";
import { Option, Schema, type Redacted } from "effect";
import type { ComponentType, ReactNode } from "react";

export const accountMethodOptions = (definition: Pick<ProviderDefinition, "name" | "auth">) => {
  const methods = Object.entries(definition.auth);
  const signIn = `Sign in with ${definition.name}`;
  const oauthOptions = methods.flatMap(([name, auth]) => {
    if (auth.type !== "oauth2") return [];
    const url = auth.discover ?? auth.authorizationUrl ?? auth.tokenUrl;
    return [{ name, host: new URL(url).host }];
  });
  const oauthLabels = oauthOptions.map(({ name, host }) => ({
    name,
    label:
      oauthOptions.length === 1
        ? signIn
        : oauthOptions.some((other) => other.name !== name && other.host === host)
          ? `${signIn} (${host}, ${name})`
          : `${signIn} (${host})`,
  }));
  const secretLabels = methods.flatMap(([name, auth]) =>
    auth.type === "secrets" ? [{ name, label: auth.label }] : [],
  );
  return [...oauthLabels, ...secretLabels];
};

const Field = Schema.Struct({
  type: Schema.Literals(["string", "number", "integer", "boolean"]),
  description: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  enum: Schema.optional(Schema.Array(Schema.Union([Schema.String, Schema.Number, Schema.Boolean]))),
});
const NullField = Schema.Struct({ type: Schema.Literal("null") });
const NullableField = Schema.Struct({
  anyOf: Schema.Union([Schema.Tuple([Field, NullField]), Schema.Tuple([NullField, Field])]),
  description: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
});
const Fields = Schema.Struct({
  properties: Schema.Record(Schema.String, Schema.Unknown),
  required: Schema.optional(Schema.Array(Schema.String)),
});
export type AccountFormFields = {
  readonly properties: Readonly<Record<string, typeof Field.Type>>;
  readonly required?: readonly string[] | undefined;
  readonly plain?: readonly string[] | undefined;
  readonly raw?: readonly string[] | undefined;
};
export type StoredElsewhere = Readonly<Record<string, CredentialReference | null>>;
export interface CredentialStore {
  readonly name: string;
  readonly Picker: ComponentType<{
    readonly label: string;
    readonly service: string;
    readonly chosen: CredentialReference | null;
    readonly onChange: (chosen: CredentialReference | null) => void;
    readonly disabled: boolean;
  }>;
}
export const chosenReferences = (elsewhere: StoredElsewhere) => {
  const chosen = Object.entries(elsewhere).flatMap(([name, pointer]) =>
    pointer === null ? [] : [[name, pointer] as const],
  );
  return chosen.length === 0 ? {} : { references: Object.fromEntries(chosen) };
};
export const credentialValues = (
  fields: AccountFormFields,
  values: Readonly<Record<string, string>>,
  elsewhere: StoredElsewhere = {},
) =>
  Object.fromEntries(
    Object.entries(fields.properties).flatMap(([name, field]) => {
      if (Object.hasOwn(elsewhere, name)) return [];
      const value = values[name] ?? "";
      if (value === "" && !fields.required?.includes(name)) return [];
      return [
        [
          name,
          field.type === "boolean"
            ? value === "true"
            : field.type === "string"
              ? value
              : Number(value),
        ],
      ];
    }),
  );
export const credentialsComplete = (
  fields: AccountFormFields,
  values: Readonly<Record<string, string>>,
  elsewhere: StoredElsewhere = {},
) =>
  !Object.values(elsewhere).includes(null) &&
  (fields.required ?? []).every(
    (name) => Object.hasOwn(elsewhere, name) || (values[name] !== undefined && values[name] !== ""),
  );
export const accountFields = (
  method:
    | {
        readonly type: "secrets";
        readonly fields: unknown;
        readonly plain?: readonly string[];
        readonly raw?: readonly string[];
      }
    | { readonly type: "oauth2" },
) =>
  method.type === "secrets"
    ? Option.gen(function* () {
        const fields = yield* Schema.decodeUnknownOption(Fields)(method.fields);
        const properties: Record<string, typeof Field.Type> = {};
        for (const [name, value] of Object.entries(fields.properties)) {
          properties[name] = yield* Schema.decodeUnknownOption(Field)(value).pipe(
            Option.orElse(() =>
              Option.gen(function* () {
                const nullable = yield* Schema.decodeUnknownOption(NullableField)(value);
                const field = yield* Option.fromUndefinedOr(
                  nullable.anyOf.find((item) => item.type !== "null"),
                );
                return {
                  ...field,
                  ...(nullable.title === undefined ? {} : { title: nullable.title }),
                  ...(nullable.description === undefined
                    ? {}
                    : { description: nullable.description }),
                };
              }),
            ),
          );
        }
        return {
          ...fields,
          properties,
          ...(method.plain === undefined ? {} : { plain: method.plain }),
          ...(method.raw === undefined ? {} : { raw: method.raw }),
        };
      })
    : undefined;

export interface AccountSubmission {
  readonly method: string;
  readonly fields: Redacted.Redacted<Readonly<Record<string, string | number | boolean>>>;
  readonly references?: Readonly<Record<string, CredentialReference>>;
}
export interface AccountOAuthProps {
  readonly method: string;
  readonly disabled: boolean;
  readonly clientGuide: string | undefined;
  readonly onPendingChange: (pending: boolean) => void;
  readonly access: ReactNode;
}

export interface OAuthSubmission {
  readonly client?: OAuthClientSelection;
  readonly register?: boolean;
  readonly update?: OAuthClientId;
  readonly chooseAgain?: true;
}

export type ClientChoice =
  | { readonly kind: "current" }
  | { readonly kind: "registered"; readonly id: OAuthClientId }
  | { readonly kind: "automatic" }
  | { readonly kind: "manual" };

export const clientChoiceKey = (choice: ClientChoice) =>
  choice.kind === "registered" ? `client:${choice.id}` : choice.kind;

export const chosenClient = (
  choices: ReadonlyArray<ClientChoice>,
  picked: ClientChoice | undefined,
): ClientChoice | undefined => {
  const offered =
    picked && choices.find((choice) => clientChoiceKey(choice) === clientChoiceKey(picked));
  if (offered !== undefined) return offered;
  const first = choices[0];
  if (first?.kind === "manual") return first;
  if (picked !== undefined) return undefined;
  const severalSaved = choices.filter((choice) => choice.kind === "registered").length > 1;
  return severalSaved && first?.kind === "registered" ? undefined : first;
};
