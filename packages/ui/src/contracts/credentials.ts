import type {
  OAuthClientId,
  OAuthClientSelection,
  OAuthConnectOptions,
  ProviderDefinition,
} from "@executor-js/sdk";
import { canParseUrl } from "@executor-js/utils/url";
import { Option, Schema, type Redacted } from "effect";
import type { ReactNode } from "react";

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

export const signInHost = (auth: { readonly authorizationUrl?: string | undefined }) =>
  auth.authorizationUrl === undefined ? undefined : new URL(auth.authorizationUrl).host;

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
export const credentialValues = (
  fields: AccountFormFields,
  values: Readonly<Record<string, string>>,
) =>
  Object.fromEntries(
    Object.entries(fields.properties).flatMap(([name, field]) => {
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
) => (fields.required ?? []).every((name) => values[name] !== undefined && values[name] !== "");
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
}
export interface AccountOAuthProps {
  readonly method: string;
  readonly disabled: boolean;
  readonly clientGuide: string | undefined;
  readonly signInHost: string | undefined;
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

export const issuerLabel = (issuer: string) => {
  if (!canParseUrl(issuer)) return issuer;
  const url = new URL(issuer);
  const path = url.pathname.replace(/\/$/, "");
  return `${url.host}${path}`;
};

export const onlyManualClient = (choices: ReadonlyArray<ClientChoice>) =>
  choices.length > 0 && choices.every((choice) => choice.kind === "manual");

export const savedElsewhere = (
  setup: OAuthConnectOptions | "unresolved",
  providerName: string,
  choices: ReadonlyArray<ClientChoice>,
): string | undefined =>
  onlyManualClient(choices) &&
  setup !== "unresolved" &&
  setup.grant === "authorization_code" &&
  setup.savedForNamedIssuer === true &&
  setup.namedIssuer !== undefined
    ? `Your saved client for ${issuerLabel(setup.namedIssuer)} can’t be used here, because that service doesn’t confirm the sign-in address ${providerName} uses. Enter the client’s details once more.`
    : undefined;
