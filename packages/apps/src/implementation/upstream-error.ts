/**
 * The error a service stated in its own documented error format: a nested error object (JSON-RPC
 * and many REST APIs), an OAuth error body, or a Bearer challenge. Undocumented bodies, such as a bare `message`, are never read.
 */
import { Option, Schema } from "effect";
import { maxUpstreamMessageLength, type StatedError, UpstreamError } from "../contracts/failure.ts";

/** An OAuth or Bearer error code: a short token such as `invalid_token`, never prose. */
const ErrorToken = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._-]{1,128}$/u));

/**
 * A nested `error` object with a code and a message: a JSON-RPC 2.0 error response, as an MCP
 * server answers a request it refuses, or the same shape many REST APIs answer with, whose code
 * may be a token.
 */
const NestedError = Schema.Struct({
  error: Schema.Struct({ code: Schema.Union([Schema.Int, ErrorToken]), message: Schema.String }),
});
/** An OAuth 2.0 error response body (RFC 6749, section 5.2). */
const OAuthError = Schema.Struct({
  error: ErrorToken,
  error_description: Schema.optional(Schema.String),
});

/**
 * A stated message is bounded where it is read, before the invocation's account secrets are known,
 * so a cut can split a secret. Leaving the bundle replaces the part of one a shortened message
 * ends with; see `isShortenedStated`.
 */
export const boundStated = (text: string, maximum: number) =>
  text.length <= maximum ? text : `${text.slice(0, maximum - 1)}…`;

/** Whether `boundStated` shortened this text, so it may end partway through a secret. */
export const isShortenedStated = (text: string, maximum: number) =>
  text.length === maximum && text.endsWith("…");

const bounded = (message: string) => boundStated(message, maxUpstreamMessageLength);

/** Whether a stated message was shortened where it was read. */
export const isShortenedUpstream = (message: string) =>
  isShortenedStated(message, maxUpstreamMessageLength);

/** A service's stated error code and message, the message bounded. */
export const statedUpstream = (
  code: number | string,
  message: string | undefined,
): UpstreamError => ({
  code,
  ...(message === undefined || message === "" ? {} : { message: bounded(message) }),
});

/** The error a JSON error body states, if it uses a nested error object or OAuth's format. */
export const bodyUpstreamError = (json: unknown): UpstreamError | undefined => {
  const nested = Schema.decodeUnknownOption(NestedError)(json);
  if (Option.isSome(nested))
    return statedUpstream(nested.value.error.code, nested.value.error.message);
  const oauth = Schema.decodeUnknownOption(OAuthError)(json);
  if (Option.isSome(oauth)) return statedUpstream(oauth.value.error, oauth.value.error_description);
  return undefined;
};

/** A code beside a message: a token or an integer. Anything else is left out. */
const StatedCode = Schema.Union([Schema.Int, ErrorToken]);
const StatedMessage = Schema.String.check(Schema.isPattern(/\S/u));
const Stated = Schema.Struct({
  message: StatedMessage,
  code: Schema.optionalKey(Schema.Unknown),
  type: Schema.optionalKey(Schema.Unknown),
});
const StatedBody = Schema.Union([
  /** `{ "error": { "message" } }`, as Stripe answers. */
  Schema.Struct({ error: Stated }),
  /** `{ "message" }` at the top level. */
  Stated,
  /** Problem details (RFC 9457). Its `type` is a URI, not a code. */
  Schema.Struct({ detail: StatedMessage }),
  /** `{ "error": "<message>" }`. */
  Schema.Struct({ error: StatedMessage }),
]);

/**
 * The message a refused request's JSON body states, from the few places services put one. No other
 * part of the body is read, so a body in another shape states nothing.
 */
export const bodyStatedError = (json: unknown): StatedError | undefined => {
  const oauth = Schema.decodeUnknownOption(OAuthError)(json);
  if (Option.isSome(oauth) && oauth.value.error_description?.trim())
    return { code: oauth.value.error, message: bounded(oauth.value.error_description) };
  const body = Schema.decodeUnknownOption(StatedBody)(json);
  if (Option.isNone(body)) return undefined;
  const stated: typeof Stated.Type =
    "detail" in body.value
      ? { message: body.value.detail }
      : "message" in body.value
        ? body.value
        : typeof body.value.error === "string"
          ? { message: body.value.error }
          : body.value.error;
  const code = [stated.code, stated.type].find(Schema.is(StatedCode));
  return { ...(code === undefined ? {} : { code }), message: bounded(stated.message) };
};

/**
 * The auth-params of a challenge, first of each name: a token, `=`, then a token or a quoted string
 * with backslash escapes. Each part is read from where the one before it ended.
 */
const authParams = (text: string): ReadonlyMap<string, string> => {
  const params = new Map<string, string>();
  const names = /[A-Za-z0-9_-]+/g;
  for (let found = names.exec(text); found !== null; found = names.exec(text)) {
    const equals = /\s*=\s*/y;
    equals.lastIndex = names.lastIndex;
    const start = found[0].search(/[A-Za-z]/);
    if (start === -1 || !equals.test(text)) continue;
    const value = /"((?:[^"\\]|\\.)*)"|([^\s,"]+)/y;
    value.lastIndex = equals.lastIndex;
    const read = value.exec(text);
    if (read === null) continue;
    names.lastIndex = value.lastIndex;
    const name = found[0].slice(start).toLowerCase();
    if (!params.has(name)) params.set(name, read[1]?.replace(/\\(.)/g, "$1") ?? read[2] ?? "");
  }
  return params;
};

/** The `error` and `error_description` of a Bearer challenge (RFC 6750, section 3). */
export const challengeUpstreamError = (header: string | undefined): UpstreamError | undefined => {
  const bearer = header === undefined ? -1 : header.search(/\bBearer\b/i);
  if (header === undefined || bearer === -1) return undefined;
  const params = authParams(header.slice(bearer + "Bearer".length));
  const code = Schema.decodeUnknownOption(ErrorToken)(params.get("error"));
  return Option.isNone(code)
    ? undefined
    : statedUpstream(code.value, params.get("error_description"));
};
