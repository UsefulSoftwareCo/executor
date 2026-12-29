import type { ProviderError } from "./provider-error.ts";
import type { NetworkRefused } from "./network.ts";
/** Credential-free OpenAPI request declarations and validation schemas retained with app source. */
import { Schema, type Effect } from "effect";
import { AccountId, HttpUrl, JsonObject } from "./schema.ts";
import { parseUrl } from "@executor-js/utils/url";
import { StatedError } from "./failure.ts";
import { ApiErrorResponse, type OpenapiResponseError } from "./api-response-error.ts";

/** Tagged error shapes retain an explicit source for their public message. */
export const OpenapiErrorResponse = Schema.Struct({
  code: ApiErrorResponse.fields.code,
  status: ApiErrorResponse.fields.status,
  message: Schema.Union([
    Schema.Struct({ source: Schema.Literal("body") }),
    Schema.Struct({ source: Schema.Literal("schema"), value: ApiErrorResponse.fields.message }),
  ]),
  schema: JsonObject,
});
/** A retained declaration used to validate an HTTP failure before exposing its code. */
export type OpenapiErrorResponse = typeof OpenapiErrorResponse.Type;

/** Resolved OpenAPI parameter shared by import validation and request construction. */
export const OpenapiParameter = Schema.Struct({
  name: Schema.String,
  /** OpenAPI 3.2's `querystring` is the whole query string, serialized from one `content` value. */
  in: Schema.Literals(["path", "query", "querystring", "header", "cookie"]),
  required: Schema.optionalKey(Schema.Boolean),
  schema: Schema.optionalKey(JsonObject),
  style: Schema.optionalKey(Schema.String),
  explode: Schema.optionalKey(Schema.Boolean),
  allowReserved: Schema.optionalKey(Schema.Boolean),
  allowEmptyValue: Schema.optionalKey(Schema.Boolean),
  content: Schema.optionalKey(JsonObject),
});
export type OpenapiParameter = typeof OpenapiParameter.Type;
/** Preserve media schemas and Encoding Objects for Swagger request construction. */
export const OpenapiRequestBody = Schema.Struct({
  required: Schema.optionalKey(Schema.Boolean),
  content: Schema.Record(
    Schema.String,
    Schema.Struct({
      schema: Schema.optionalKey(JsonObject),
      encoding: Schema.optionalKey(JsonObject),
    }),
  ),
});

/** Credential-free operation data emitted by the OpenAPI importer. */
export const OpenapiOperation = Schema.Struct({
  /** The tool name after `queries.` or `mutations.`, grouped as `<group>.<leaf>`. */
  name: Schema.NonEmptyString,
  /** The document's operationId, when it declares one. `kinds` overrides are keyed by it. */
  operationId: Schema.optionalKey(Schema.String),
  description: Schema.String,
  method: Schema.Literals(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "QUERY"]),
  path: Schema.String,
  baseUrl: HttpUrl,
  openapi: Schema.String,
  securitySchemes: Schema.Record(Schema.String, JsonObject),
  /** The resolved OpenAPI Operation Object; Executor schemas remain separate. */
  request: Schema.Struct({
    parameters: Schema.Array(OpenapiParameter),
    requestBody: Schema.optionalKey(OpenapiRequestBody),
    security: Schema.Array(Schema.Record(Schema.String, Schema.Array(Schema.String))),
    responses: Schema.Record(Schema.String, JsonObject),
  }),
  /** Streams remain in the metadata but cannot run through a single-result tool call. */
  streaming: Schema.optionalKey(Schema.Literal(true)),
  /** The operation's OpenAPI tags, shown to agents as labels within its router. */
  tags: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  input: JsonObject,
  outputSchema: Schema.optionalKey(JsonObject),
  errorResponses: Schema.optionalKey(Schema.Array(OpenapiErrorResponse)),
});
export type OpenapiOperation = typeof OpenapiOperation.Type;

/** Safe methods, whose operations are queries unless `kinds` says otherwise. QUERY is OpenAPI 3.2's. */
export const isOpenapiReadMethod = (method: OpenapiOperation["method"]) =>
  method === "GET" || method === "HEAD" || method === "OPTIONS" || method === "QUERY";

/** Map a selected account field to one Swagger credential value. */
export const CredentialBinding = Schema.Struct({
  scheme: Schema.String,
  field: Schema.String,
  part: Schema.Literals(["value", "username", "password"]),
  prefix: Schema.String,
});
export type CredentialBinding = typeof CredentialBinding.Type;

/** Selected credentials stay in the server runtime, separate from operation metadata. */
export const OpenapiAccount = Schema.Struct({
  id: Schema.optional(AccountId),
  method: Schema.String,
  fields: Schema.Record(Schema.String, Schema.Unknown),
});
export type OpenapiAccount = typeof OpenapiAccount.Type;

/**
 * Parameter values bound by the selected account, grouped as in tool input. Callers may omit
 * these parameters; an explicit value still takes precedence and the API still authorizes it.
 */
export const OpenapiParameterDefaults = Schema.Struct({
  path: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  query: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
export type OpenapiParameterDefaults = typeof OpenapiParameterDefaults.Type;

/** Parsed options for one account's evaluation. */
export const OpenapiToolsOptions = Schema.Struct({
  operations: Schema.Array(OpenapiOperation),
  /**
   * Component schemas stored once per app and referenced as `#/$defs/<name>`. Operations
   * generated before shared definitions carry their own `$defs` and omit this.
   */
  definitions: Schema.optional(Schema.Record(Schema.String, JsonObject)),
  methods: Schema.Record(Schema.String, Schema.Array(CredentialBinding)),
  oauth: Schema.Array(Schema.String),
  account: Schema.optional(OpenapiAccount),
  parameterDefaults: Schema.optional(OpenapiParameterDefaults),
  signal: Schema.optional(Schema.instanceOf(AbortSignal)),
  fetch: Schema.optional(
    Schema.declare((value): value is typeof globalThis.fetch => typeof value === "function"),
  ),
});
/** JSON imports are decoded at the helper boundary, without assertions in app source. */
export type OpenapiToolsOptions = Omit<
  typeof OpenapiToolsOptions.Type,
  "operations" | "definitions"
> & {
  readonly operations: unknown;
  readonly definitions?: unknown;
};

/** The operation a failed call addressed: its method and templated path, never parameter values. */
export const OpenapiFailedOperation = Schema.Struct({
  method: OpenapiOperation.fields.method,
  path: Schema.String,
});
export type OpenapiFailedOperation = typeof OpenapiFailedOperation.Type;

/** A response media type without parameters, such as `text/html`. */
export const OpenapiMediaType = Schema.String.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/u),
);

/**
 * Safe failures omit request headers and credentials. A `request` failure with a status names the
 * response that no declared error matched, or the success response whose body could not be read, by
 * its media type and declared length. Of a refused request's body it carries only the message, and
 * code when there is one, that the service stated; the rest of the body is never read into it.
 */
export class OpenapiError extends Schema.TaggedError<OpenapiError>()("OpenapiError", {
  reason: Schema.Literals(["invalid_definition", "invalid_input", "request", "source_fetch"]),
  /** Only the public document's origin. Paths, query strings and redirect targets can hold secrets. */
  sourceOrigin: Schema.optionalKey(
    HttpUrl.check(Schema.makeFilter((url) => parseUrl(url)?.origin === url)),
  ),
  sourceProblem: Schema.optionalKey(Schema.Literals(["redirect", "redirect_limit", "too_large"])),
  status: Schema.optional(Schema.Number),
  /** Absent only when the definition itself could not be read. */
  operation: Schema.optional(OpenapiFailedOperation),
  contentType: Schema.optional(OpenapiMediaType),
  /** The response's `content-length`, when it declared one. */
  bytes: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  /** The error the service stated in a 4xx JSON body, bounded. Account secrets are replaced later. */
  stated: Schema.optionalKey(StatedError),
  /** Why a call stopped at a redirect: one Executor does not follow, or one past the limit. */
  redirect: Schema.optionalKey(Schema.Literals(["not_followed", "limit"])),
}) {}

/** An ordinary native tool bound to one selected account. */
export interface OpenapiTool {
  readonly description: string;
  readonly readOnly: boolean;
  readonly outputSchema?: JsonObject;
  readonly input: Schema.Decoder<Schema.Json>;
  readonly run: (
    context: unknown,
    input: Schema.Json,
  ) => Effect.Effect<unknown, OpenapiError | OpenapiResponseError | ProviderError | NetworkRefused>;
}
/** Executable operations keyed by their generated names. */
export type OpenapiTools = Readonly<Record<string, OpenapiTool>>;

/** Limits for downloading a public definition, independent of the operations it declares. */
export const openapiDocumentLimits = { maxRedirects: 3, maxBodyBytes: 40_000_000 } as const;

/** Tool calls buffer one bounded result; live event streams require an authored subscription. */
export const defaultOpenapiResponseLimits = {
  maxBodyBytes: 16_777_216,
  readTimeoutMs: 30_000,
  maxRedirects: 5,
} as const;
/**
 * A sequence of JSON values, one per line or record: NDJSON, JSON Lines and `json-seq`, whose
 * items OpenAPI 3.2 describes with `itemSchema`. The body is not one JSON value.
 */
export const isOpenapiJsonSequence = (type: string): boolean =>
  /^application\/(?:x-)?(?:ndjson|jsonl|jsonlines|json-seq)\s*(?:;|$)/i.test(type);
/** A type or subtype name, as RFC 6838 section 4.2 allows it. */
const mediaName = "[a-z0-9][a-z0-9!#$&^_.+-]*";
const jsonMedia = new RegExp(
  `^(?:(?:application|text)/(?:x-)?json|application/x-amz-json-1\\.[01]|${mediaName}/${mediaName}\\+json)\\s*(?:;|$)`,
  "i",
);
/**
 * One JSON value: `application/json`, `text/json`, `application/x-json`, AWS's
 * `application/x-amz-json-1.0` and `1.1`, or a structured `+json` type under any top-level type
 * (RFC 6839). Not every type that contains "json": Tailscale's `application/hujson`, JSONC and
 * JSON5 are text with comments, which encoding or parsing as JSON would break.
 */
export const isOpenapiJsonMedia = (type: string): boolean => jsonMedia.test(type);
const yamlMedia = new RegExp(`^application/(?:(?:x-)?yaml|${mediaName}\\+yaml)\\s*(?:;|$)`, "i");
/** YAML (RFC 9512) and JSON sequences are plain text, preserving comments and record boundaries. */
export const isOpenapiTextMedia = (type: string): boolean =>
  isOpenapiJsonSequence(type) ||
  yamlMedia.test(type) ||
  /^(?:text\/|application\/(?:[\w.-]+\+)?(?:json|xml)|application\/(?:hujson|javascript|x-www-form-urlencoded))/i.test(
    type,
  );
/** A form field that carries raw file bytes: OpenAPI 3.1 `contentMediaType` without an
 * encoding, or the `format: binary` string that 3.1 documents still commonly use. */
export const isOpenapiFileSchema = (shape: Readonly<Record<string, unknown>>): boolean =>
  (shape.contentMediaType !== undefined && shape.contentEncoding === undefined) ||
  (shape.type === "string" && shape.format === "binary");
/** JSON-safe binary result, independent of the host's file storage. */
export const openapiBinaryResultSchema: JsonObject = {
  type: "object",
  properties: {
    base64: { type: "string", contentEncoding: "base64" },
    contentType: { type: "string" },
  },
  required: ["base64", "contentType"],
  additionalProperties: false,
};

/** Classify request media for JSON-safe tool arguments; Swagger owns wire serialization. */
export const openapiMediaKind = (type: string) =>
  isOpenapiJsonMedia(type)
    ? "json"
    : type === "application/x-www-form-urlencoded"
      ? "form"
      : type === "multipart/form-data"
        ? "multipart"
        : isOpenapiTextMedia(type)
          ? "text"
          : "binary";
