import { Match, Option, Predicate, Redacted, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { CacheError, cacheLimits } from "@executor-js/app-cache/contracts";
import {
  OpenapiError,
  defaultOpenapiResponseLimits,
  openapiDocumentLimits,
} from "../contracts/openapi.ts";
import { OpenapiCompileError } from "../contracts/openapi-compile.ts";
import { ResponseStatusError } from "../contracts/http.ts";
import { defaultOpenapiErrorLimits } from "../contracts/api-response-error.ts";
import { FetchOptionUnsupported, NetworkRefused } from "../contracts/network.ts";
import {
  McpError as HostMcpError,
  SkillLoadFailed as HostSkillLoadFailed,
  type ResolvedAccounts,
} from "../contracts/host.ts";
import { McpCredentialsUnverified, McpError } from "../contracts/mcp.ts";
import { SkillLoadFailed } from "../contracts/skills.ts";
import type { ProviderError } from "../contracts/provider-error.ts";
import {
  GraphqlError,
  maxGraphqlStatedFieldLength,
  type GraphqlStatedError,
} from "../contracts/graphql.ts";
import { providerError } from "./provider-error.ts";
import { isShortenedStated } from "./upstream-error.ts";
import {
  FailureCode,
  FailureFieldName,
  maxFailureFieldLength,
  maxFailureFields,
  maxFailureMessageLength,
  maxUpstreamMessageLength,
  type FailureFields,
  type FailurePhase,
  type StatedError,
  type UpstreamError,
} from "../contracts/failure.ts";

/** Fields of `FailureDetail` as constructor input. */
export interface FailureDetail {
  readonly source?: "app" | "storage" | "service";
  readonly errorName?: string;
  readonly code?: string;
  readonly message?: string;
  readonly fields?: FailureFields;
}

/** Fixed text per reason; cache keys, values and scopes never enter the message. */
const cacheMessages = {
  capacity: "A cache key, value or batch exceeded the app cache's size limits.",
  invalid: "The app made a cache request the app cache could not accept.",
  unavailable: "The app cache was not available for this operation.",
  storage: "The app cache failed to complete the operation.",
  timeout: "The app cache did not respond in time.",
} satisfies Record<CacheError["reason"], string>;

const count = (value: number) => value.toLocaleString("en-US");
/** Fixed text per exceeded limit, with the limit's value. */
const cacheLimitMessages = {
  keyBytes: `A cache key exceeded the app cache's limit of ${count(cacheLimits.keyBytes)} bytes per key.`,
  entryBytes: `A cache value exceeded the app cache's limit of ${count(cacheLimits.entryBytes)} bytes per entry.`,
  batchBytes: `A cache read or write exceeded the app cache's limit of ${count(cacheLimits.batchBytes)} bytes per batch.`,
  batchEntries: `A cache read or write exceeded the app cache's limit of ${count(cacheLimits.batchEntries)} entries per batch.`,
  totalBytes: `The app cache is full: it holds at most ${count(cacheLimits.totalBytes)} bytes.`,
  totalEntries: `The app cache is full: it holds at most ${count(cacheLimits.totalEntries)} entries.`,
} satisfies Record<NonNullable<CacheError["limit"]>, string>;

/** What the client was doing when an MCP server failed. */
const mcpStages = {
  connect: "connecting",
  transport: "connecting",
  discover: "listing its tools",
  schema: "reading a tool's schema",
  call: "calling a tool",
} satisfies Record<McpError["phase"], string>;

/** Fixed text from the safe fields; server URLs, headers and responses never enter the message. */
const mcpMessage = ({ phase, reason, status }: McpError) => {
  const stage = mcpStages[phase];
  return Match.value(reason).pipe(
    Match.when("timeout", () => `The MCP server did not respond in time while ${stage}.`),
    Match.when("unauthorized", () => `The MCP server rejected the credentials while ${stage}.`),
    Match.when(
      "invalid_response",
      () =>
        `The MCP server returned a response Executor could not use while ${stage}, such as an unreadable message or an address on another origin.`,
    ),
    Match.when("invalid_input", () => "The MCP server URL or connection settings are invalid."),
    Match.when("request", () =>
      status !== undefined
        ? `The MCP server answered HTTP ${status} while ${stage}.`
        : phase === "transport"
          ? `Executor could not reach the MCP server while ${stage}.`
          : `The request to the MCP server failed while ${stage}.`,
    ),
    Match.exhaustive,
  );
};

/** Fixed text for an `mcpHealth` check that could not show the server needs the credentials. */
const unverifiedMessage = ({ anonymous }: McpCredentialsUnverified) =>
  anonymous === "answered"
    ? "This MCP server answers without credentials, so Executor can't check this account. A refused key will show up when a tool is called."
    : `The MCP server accepted the credentials, but the same check without them failed, so Executor can't tell whether it requires them. ${
        Schema.is(McpError)(anonymous)
          ? mcpMessage(anonymous)
          : anonymous.status === undefined
            ? "The MCP server could not answer the request."
            : `The MCP server answered HTTP ${anonymous.status}.`
      }`;

/** Non-empty account field values are replaced wherever a message contains them. */
const minimumSecretLength = 1;

const secretValues = (value: unknown, found: Set<string>): Set<string> => {
  if (typeof value === "string") {
    if (value.length >= minimumSecretLength) found.add(value);
  } else if (Array.isArray(value)) for (const item of value) secretValues(item, found);
  else if (Predicate.isObject(value))
    for (const item of Object.values(value)) secretValues(item, found);
  return found;
};

/**
 * The Basic credentials an account's fields can form: each pair, and each field alone as the
 * username or the password. Which fields an app pairs is its own choice.
 */
const basicCredentials = (fields: unknown, found: Set<string>) => {
  if (!Predicate.isObject(fields)) return;
  const values = Object.values(fields).filter(
    (value): value is string => typeof value === "string" && value !== "",
  );
  for (const username of ["", ...values])
    for (const password of ["", ...values])
      if (username !== "" || password !== "")
        found.add(Base64.encode(new TextEncoder().encode(`${username}:${password}`)));
};

/**
 * Every credential field value of an invocation's accounts by scope, and the Basic credentials they
 * form, longest first. The accounts
 * may not have been checked yet, so each scope is read only when it is a slot-to-account record;
 * each account keeps its credential values in `fields`.
 */
export const accountFieldSecrets = (accounts: unknown) => {
  const found = new Set<string>();
  if (Predicate.isObject(accounts))
    for (const scope of [accounts["app"], accounts["user"]])
      if (Predicate.isObject(scope))
        for (const slot of Object.values(scope))
          for (const account of Array.isArray(slot) ? slot : [slot])
            if (Predicate.hasProperty(account, "fields")) {
              secretValues(account.fields, found);
              basicCredentials(account.fields, found);
            }
  return [...found].sort((a, b) => b.length - a.length);
};

/** Every credential field value of an invocation's selected accounts. */
export const accountSecrets = (accounts: Redacted.Redacted<ResolvedAccounts>) =>
  accountFieldSecrets(Redacted.value(accounts));

/**
 * The spellings a secret can have in text: as is, inside a JSON string, and URL-encoded, longest
 * first. A text with a lone surrogate has no URL encoding.
 */
const secretSpellings = (secrets: readonly string[]) =>
  [
    ...new Set(
      secrets.flatMap((secret) => [
        secret,
        JSON.stringify(secret).slice(1, -1),
        ...(/\p{Cs}/u.test(secret)
          ? []
          : (() => {
              const encoded = encodeURIComponent(secret);
              const lowerHex = encoded.replace(/%[0-9A-F]{2}/g, (part) => part.toLowerCase());
              return [encoded, lowerHex, encoded.replaceAll("%20", "+")];
            })()),
      ]),
    ),
  ].sort((a, b) => b.length - a.length);

/** Replace every whole account secret in the text, in each of its spellings. */
const replaceSecrets = (text: string, secrets: readonly string[]) => {
  let redacted = text;
  for (const secret of secretSpellings(secrets))
    redacted = redacted.split(secret).join("[redacted]");
  return redacted;
};

const bound = (text: string, maximum: number) =>
  text.length <= maximum ? text : `${text.slice(0, maximum - 1)}…`;

/** Replace account secrets, then bound the text to `maximum` characters. */
const boundText = (text: string, secrets: readonly string[], maximum: number) =>
  bound(replaceSecrets(text, secrets), maximum);

/**
 * Replace the start of an account secret, in any of its spellings, that the text ends with, as text
 * cut before its secrets were known can. Every secret the cut split ends the text, so replacing the
 * longest such ending replaces them all.
 */
const replaceSecretStart = (text: string, secrets: readonly string[]) => {
  let longest = 0;
  for (const secret of secretSpellings(secrets))
    for (let length = Math.min(secret.length - 1, text.length); length > longest; length--)
      if (text.endsWith(secret.slice(0, length))) {
        longest = length;
        break;
      }
  return longest === 0 ? text : `${text.slice(0, -longest)}[redacted]`;
};

/** Replace account secrets and bound the message for the runtime boundary. */
export const boundFailureMessage = (message: string, secrets: readonly string[]) =>
  boundText(message, secrets, maxFailureMessageLength);

/**
 * Replace account secrets in the error a service stated, as it leaves the bundle. A message
 * shortened where it was read can end partway through a secret; that part is replaced too.
 */
export const redactUpstream = (
  upstream: UpstreamError | undefined,
  secrets: readonly string[],
): UpstreamError | undefined => {
  if (upstream?.message === undefined) return upstream;
  const message = redactStated(upstream.message, secrets, maxUpstreamMessageLength);
  const code =
    typeof upstream.code === "string" ? replaceSecrets(upstream.code, secrets) : upstream.code;
  return { code, message: bound(message, maxUpstreamMessageLength) };
};

/**
 * Replace account secrets in text a service stated, bounded to `maximum` where it was read. Text
 * that bound shortened can end partway through a secret; that part is replaced too.
 */
const redactStated = (text: string, secrets: readonly string[], maximum: number) =>
  isShortenedStated(text, maximum)
    ? `${replaceSecretStart(replaceSecrets(text.slice(0, -1), secrets), secrets)}…`
    : replaceSecrets(text, secrets);

/**
 * A provider failure as it leaves the bundle: in the phase it happened, unless its raiser named a
 * more precise one, with account secrets replaced in the error the service stated.
 */
export const leavingProviderError = (
  error: ProviderError,
  secrets: readonly string[],
  phase?: FailurePhase,
) =>
  providerError({
    ...error,
    phase: error.phase ?? phase,
    upstream: redactUpstream(error.upstream, secrets),
  });

/**
 * Rebuild an MCP failure's allowlisted fields, with account secrets replaced in the server's
 * error. Absent fields have no key, as catalogs cross the boundary as JSON values.
 */
export const parseMcpError = (
  error: unknown,
  secrets: readonly string[],
): Option.Option<HostMcpError> =>
  Schema.decodeUnknownOption(McpError)(error).pipe(
    Option.map(({ phase, reason, status, upstream, session }) => {
      const stated = redactUpstream(upstream, secrets);
      return new HostMcpError({
        phase,
        reason,
        ...(status === undefined ? {} : { status }),
        ...(stated === undefined ? {} : { upstream: stated }),
        ...(session === undefined ? {} : { session }),
      });
    }),
  );

/** Rebuild only the allowlisted skill loader fields from an author-visible rejection. */
export const parseSkillLoadFailed = (error: unknown): Option.Option<HostSkillLoadFailed> =>
  Schema.decodeUnknownOption(SkillLoadFailed)(error).pipe(
    Option.map(
      ({ reason, message, status, missing }) =>
        new HostSkillLoadFailed({
          reason,
          ...(message ? { message } : {}),
          ...(status === undefined ? {} : { status }),
          ...(missing === undefined ? {} : { missing }),
        }),
    ),
  );

const errorName = (error: Error) => (error.name.length > 0 ? error.name : "Error").slice(0, 128);

/** The thrown error's own `code`, when it is short text such as `ECONNRESET`. */
const ownCode = (error: Error, secrets: readonly string[]) =>
  Predicate.hasProperty(error, "code") && Schema.is(FailureCode)(error.code) && error.code !== ""
    ? boundText(error.code, secrets, 128)
    : undefined;

/**
 * The `code` of the error the thrown one wraps. `ctx.fetch` rejects with an `HttpClientError` whose
 * cause is the platform's rejection, which carries the code, as when Executor's network refuses its
 * host's API document of another revision.
 */
const causeCode = (error: Error, secrets: readonly string[]) =>
  error.cause instanceof Error ? ownCode(error.cause, secrets) : undefined;

/** Properties that are the error itself, or that it already carries in its own slot. */
const reservedFields = new Set(["name", "message", "stack", "cause", "_tag"]);

/**
 * The thrown error's own scalar fields, such as `reason` or `pointer`, in their declared order.
 * Text is bounded with account secrets replaced; objects, arrays and functions are left out.
 */
const ownFields = (error: Error, code: string | undefined, secrets: readonly string[]) => {
  const fields: Record<string, string | number | boolean> = {};
  let count = 0;
  for (const [key, value] of Object.entries(error)) {
    if (count === maxFailureFields) break;
    if (reservedFields.has(key) || (key === "code" && code !== undefined)) continue;
    if (!Schema.is(FailureFieldName)(key)) continue;
    if (typeof value === "string") fields[key] = boundText(value, secrets, maxFailureFieldLength);
    else if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)))
      fields[key] = value;
    else continue;
    count++;
  }
  return count === 0 ? undefined : fields;
};

const ownMessage = (error: Error) => {
  const cause = error.cause;
  const suffix =
    cause instanceof Error && cause.message.length > 0
      ? ` (caused by ${errorName(cause)}: ${cause.message})`
      : "";
  return error.message.length > 0 ? `${error.message}${suffix}` : undefined;
};

/** `Name: message` for any thrown value, before redaction. */
export const describeFailure = (error: unknown) =>
  error instanceof Error
    ? `${errorName(error)}: ${ownMessage(error) ?? "(no message)"}`
    : typeof error === "string"
      ? error
      : `A non-Error ${error === null ? "null" : typeof error} value was thrown`;

/**
 * Name the failed operation by method and templated path, and an unmatched response by its
 * status, media type and declared length. Of a refused request's body, only the error the service
 * stated enters the message, quoted, with secrets replaced before it is quoted.
 */
const openapiFailureMessage = (error: OpenapiError, secrets: readonly string[]) => {
  const operation =
    error.operation === undefined
      ? "The API request"
      : `${error.operation.method} ${error.operation.path}`;
  if (error.reason === "source_fetch") {
    const from = error.sourceOrigin === undefined ? "" : ` from ${error.sourceOrigin}`;
    const failed = `Executor could not download the OpenAPI document${from}.`;
    if (error.status === undefined) return `${failed} No response arrived.`;
    const answered = `${failed} The server returned HTTP ${error.status}.`;
    if (error.sourceProblem === "redirect")
      return `${answered} Redirects require a valid same-origin URL without credentials.`;
    if (error.sourceProblem === "redirect_limit")
      return `${answered} The document exceeded the limit of ${openapiDocumentLimits.maxRedirects} redirects.`;
    if (error.sourceProblem === "too_large")
      return `${answered} The document exceeded ${openapiDocumentLimits.maxBodyBytes / 1_000_000} MB.`;
    return error.status >= 200 && error.status < 300
      ? `${answered} The response body could not be read.`
      : answered;
  }
  if (error.reason === "invalid_definition")
    return "The API's OpenAPI definition for this operation is invalid.";
  if (error.reason === "invalid_input")
    return error.operation === undefined
      ? "The input could not be encoded as a request for this API operation."
      : `The input could not be encoded as a request for ${operation}.`;
  if (error.status === undefined) return `${operation} failed before a response arrived.`;
  if (error.redirect === "limit")
    return `${operation} redirected more than ${defaultOpenapiResponseLimits.maxRedirects} times, so Executor stopped following it.`;
  const shape = [error.contentType, error.bytes === undefined ? undefined : `${error.bytes} bytes`]
    .filter((part) => part !== undefined)
    .join(", ");
  const response = `${operation} responded with HTTP ${error.status}${shape === "" ? "" : ` (${shape})`}`;
  if (error.redirect === "not_followed")
    return `${response}, a redirect Executor does not follow: its address is not a plain http or https URL, or it leads to another origin and would carry the request body or an account secret there.`;
  return error.status >= 200 && error.status < 300
    ? `${response}, but its body could not be read within the response limits.`
    : `${response}, which matches no error with a message in the API's OpenAPI document.${
        error.stated === undefined ? "" : ` ${statedText(error.stated, secrets)}`
      }`;
};

const statedText = ({ code, message }: StatedError, secrets: readonly string[]) =>
  `It stated: ${JSON.stringify(redactStated(message, secrets, maxUpstreamMessageLength))}${
    code === undefined
      ? ""
      : ` (code: ${JSON.stringify(typeof code === "string" ? replaceSecrets(code, secrets) : code)})`
  }.`;

/** What the client was doing when a GraphQL server failed. */
const graphqlStages = {
  discover: "while Executor read its schema",
  call: "to this tool call",
} satisfies Record<GraphqlError["phase"], string>;

/**
 * A response path such as `projectCreate.input.items[0]`, bounded; unusual names are quoted.
 * Secrets are replaced in each segment the server stated before it is quoted.
 */
const graphqlPathText = (
  path: NonNullable<GraphqlStatedError["path"]>,
  secrets: readonly string[],
) =>
  bound(
    path
      .map((segment, index) => {
        if (typeof segment === "number") return `[${segment}]`;
        const name = redactStated(segment, secrets, maxGraphqlStatedFieldLength);
        return /^[_A-Za-z][_0-9A-Za-z]*$/u.test(name)
          ? index === 0
            ? name
            : `.${name}`
          : `[${JSON.stringify(name)}]`;
      })
      .join(""),
    maxGraphqlStatedFieldLength,
  );

/**
 * One error a GraphQL server stated: its quoted message, path and scalar `extensions`. Secrets are
 * replaced in the text the server stated before it is quoted.
 */
const graphqlStatedText = (
  { message, path, extensions }: GraphqlStatedError,
  secrets: readonly string[],
) => {
  const field = (text: string) => redactStated(text, secrets, maxGraphqlStatedFieldLength);
  const entries = Object.entries(extensions ?? {}).map(
    ([name, value]) =>
      `${name}: ${JSON.stringify(typeof value === "string" ? field(value) : value)}`,
  );
  return `${JSON.stringify(redactStated(message, secrets, maxUpstreamMessageLength))}${
    path === undefined ? "" : ` at ${graphqlPathText(path, secrets)}`
  }${entries.length === 0 ? "" : ` (${entries.join(", ")})`}`;
};

/** Why Executor did not read a refused request's body. */
const unreadBodies = {
  too_large: `Executor did not read its response body, which was larger than ${defaultOpenapiErrorLimits.maxBodyBytes / 1024} KiB.`,
  incomplete: "Executor did not read its response body, which did not arrive in time.",
} satisfies Record<NonNullable<GraphqlError["unreadBody"]>, string>;

/**
 * Fixed text from the safe fields, then the errors the server stated in its response's `errors`
 * list, quoted as its statement. Server URLs, headers and other response content never enter the
 * message.
 */
const graphqlFailureMessage = (error: GraphqlError, secrets: readonly string[]) => {
  const stage = graphqlStages[error.phase];
  const answered = error.status === undefined ? "answered" : `answered HTTP ${error.status}`;
  const explanation = Match.value(error.reason).pipe(
    Match.when("timeout", () => `The GraphQL server did not respond in time ${stage}.`),
    Match.when("unauthorized", () => `The GraphQL server rejected the credentials ${stage}.`),
    Match.when(
      "invalid_response",
      () => `The GraphQL server returned a response Executor could not use ${stage}.`,
    ),
    Match.when("invalid_input", () =>
      error.phase === "call"
        ? "The input could not be encoded as a GraphQL request for this tool."
        : "The GraphQL endpoint URL or connection settings are invalid.",
    ),
    Match.when("request", () =>
      error.status === undefined
        ? `The request to the GraphQL server failed ${stage}.`
        : `The GraphQL server ${answered} ${stage}.`,
    ),
    Match.when("execution", () => `The GraphQL server ${answered} with errors ${stage}.`),
    Match.exhaustive,
  );
  if (error.unreadBody !== undefined) return `${explanation} ${unreadBodies[error.unreadBody]}`;
  const errors = error.errors ?? [];
  if (errors.length === 0) return explanation;
  const total = error.stated ?? errors.length;
  const more = total - errors.length;
  return `${explanation} It stated${total === 1 ? "" : ` ${total} errors`}: ${errors
    .map((stated) => graphqlStatedText(stated, secrets))
    .join("; ")}.${
    more === 0 ? "" : ` ${more} more ${more === 1 ? "error is" : "errors are"} not shown.`
  }`;
};

/** A `decodeJson` refusal with the error the service stated, quoted once secrets are replaced. */
const statusMessage = (error: Error, secrets: readonly string[]) => {
  const refused = Schema.decodeUnknownOption(ResponseStatusError)(error);
  return Option.isNone(refused) || refused.value.stated === undefined
    ? undefined
    : `${error.message}. ${statedText(refused.value.stated, secrets)}`;
};

/**
 * Describe what an operation raised for the app's own caller. App data failures keep their
 * reason as a code, as do app cache failures and OpenAPI, GraphQL and MCP service failures, such as an
 * `mcpHealth` check that cannot reach its server or cannot verify the credentials; any other thrown
 * value is the app's own error, with its own code and scalar fields. Account secrets are replaced.
 */
export const failureDetail = (error: unknown, secrets: readonly string[]): FailureDetail => {
  if (Schema.is(CacheError)(error))
    return {
      source: "storage",
      errorName: "CacheError",
      code: error.reason,
      message:
        error.limit === undefined ? cacheMessages[error.reason] : cacheLimitMessages[error.limit],
    };
  if (Schema.is(OpenapiError)(error))
    return {
      source: "service",
      errorName: "OpenapiError",
      code: error.reason,
      message: boundFailureMessage(openapiFailureMessage(error, secrets), secrets),
    };
  if (Schema.is(GraphqlError)(error))
    return {
      source: "service",
      errorName: "GraphqlError",
      code: error.reason,
      message: boundFailureMessage(graphqlFailureMessage(error, secrets), secrets),
    };
  if (Schema.is(McpError)(error))
    return {
      source: "service",
      errorName: "McpError",
      code: error.reason,
      message: mcpMessage(error),
    };
  if (Schema.is(McpCredentialsUnverified)(error))
    return {
      source: "service",
      errorName: "McpCredentialsUnverified",
      code: error.anonymous === "answered" ? "anonymous_access" : error.anonymous.reason,
      message: unverifiedMessage(error),
    };
  if (Schema.is(OpenapiCompileError)(error))
    return {
      source: "app",
      errorName: "OpenapiCompileError",
      code: error.code,
      message: boundFailureMessage(error.message, secrets),
    };
  if (Schema.is(NetworkRefused)(error))
    return {
      source: "app",
      errorName: "NetworkRefused",
      code: error.refusal.reason,
      message: boundFailureMessage(error.message, secrets),
    };
  if (Schema.is(FetchOptionUnsupported)(error))
    return {
      source: "app",
      errorName: "FetchOptionUnsupported",
      code: error.option,
      message: boundFailureMessage(error.message, secrets),
    };
  if (error instanceof Error) {
    const own = ownCode(error, secrets);
    const code = own ?? causeCode(error, secrets);
    const fields = ownFields(error, own, secrets);
    return {
      source: "app",
      errorName: errorName(error),
      ...(code === undefined ? {} : { code }),
      message: boundFailureMessage(
        statusMessage(error, secrets) ??
          ownMessage(error) ??
          `${errorName(error)} was thrown without a message.`,
        secrets,
      ),
      ...(fields === undefined ? {} : { fields }),
    };
  }
  if (typeof error === "string")
    return { source: "app", errorName: "string", message: boundFailureMessage(error, secrets) };
  return {
    source: "app",
    errorName: typeof error,
    message: `A non-Error ${error === null ? "null" : typeof error} value was thrown.`,
  };
};
