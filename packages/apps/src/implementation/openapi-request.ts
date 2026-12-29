import { owned } from "@executor-js/telemetry";
import { loadSwaggerClient } from "./swagger-client.ts";
import { declaredPath, placeholderPattern } from "./openapi-path.ts";
import { httpProviderError, accountProviderError, providerErrorDetail } from "./provider-error.ts";
import { bodyStatedError, bodyUpstreamError, statedUpstream } from "./upstream-error.ts";
import { errorBody } from "./error-body.ts";
import { NetworkRefused } from "../contracts/network.ts";
import { failOnNetworkRefusal } from "./network.ts";
import { ProviderError } from "../contracts/provider-error.ts";
/** Swagger constructs requests; Effect owns HTTP policy and bounded results. */
import { Effect, Option, Schema, Stream } from "effect";
import { Base64 } from "effect/encoding";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http";
import {
  OpenapiResponseError,
  ApiErrorRecovery,
  ApiErrorResponse,
} from "../contracts/api-response-error.ts";

import {
  OpenapiError,
  OpenapiMediaType,
  defaultOpenapiResponseLimits,
  isOpenapiFileSchema,
  isOpenapiJsonMedia,
  isOpenapiTextMedia,
  openapiMediaKind,
  type CredentialBinding,
  type OpenapiOperation,
  type OpenapiAccount,
  type OpenapiErrorResponse,
} from "../contracts/openapi.ts";

type DeclaredError = OpenapiErrorResponse & { readonly decoder: Schema.Decoder<Schema.Json> };

const mediaType = Schema.decodeUnknownOption(OpenapiMediaType);
/** A response's media type and declared length. */
const responseShape = (response: HttpClientResponse.HttpClientResponse) => {
  const contentType = mediaType(
    response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase(),
  );
  const length = response.headers["content-length"];
  const bytes = length === undefined || !/^\d{1,15}$/.test(length) ? undefined : Number(length);
  return {
    status: response.status,
    ...(Option.isSome(contentType) ? { contentType: contentType.value } : {}),
    ...(bytes === undefined ? {} : { bytes }),
  };
};

const bodyRecovery = Schema.decodeUnknownOption(Schema.Struct({ recovery: ApiErrorRecovery }));

function responseError(status: number, json: Schema.Json, errors: readonly DeclaredError[]) {
  return Effect.gen(function* () {
    const candidates = errors.filter((error) => error.status === status);
    for (const candidate of candidates) {
      const parsed = yield* Schema.decodeUnknownEffect(candidate.decoder)(json).pipe(Effect.option);
      if (Option.isSome(parsed)) {
        const message =
          candidate.message.source === "schema"
            ? Option.some({ message: candidate.message.value })
            : Schema.decodeUnknownOption(
                Schema.Struct({ message: ApiErrorResponse.fields.message }),
              )(parsed.value);
        if (Option.isNone(message)) continue;
        const recovery = bodyRecovery(parsed.value);
        return new OpenapiResponseError({
          code: candidate.code,
          status,
          message: message.value.message,
          ...(Option.isSome(recovery) ? { recovery: recovery.value.recovery } : {}),
        });
      }
    }
  }).pipe(Effect.catch(() => Effect.succeed(undefined)));
}

const object = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Unknown));
function scalar(value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return String(value);
  throw new Error("This parameter requires scalar values");
}
/**
 * Swagger requests every success type with equal weight. GitHub can then return a diff
 * for a commit. Prefer one JSON representation when the caller leaves Accept unset.
 */
function answerType(responses: OpenapiOperation["request"]["responses"]) {
  const types = Object.entries(responses)
    .filter(([status]) => /^2(?:[0-9]{2}|XX)$/i.test(status))
    .flatMap(([, response]) => Object.keys(object(response.content ?? {})));
  return types.find(isOpenapiJsonMedia) ?? types[0];
}
const swaggerRequest = Schema.decodeUnknownSync(
  Schema.Struct({
    url: Schema.String,
    method: Schema.String,
    headers: Schema.Record(Schema.String, Schema.String),
    body: Schema.optional(
      Schema.Union([Schema.String, Schema.instanceOf(Blob), Schema.instanceOf(FormData)]),
    ),
  }),
);
/** Reserved characters an `allowReserved` path value keeps; `?` and `#` would end the path. */
const reservedPath = new Set([
  ":",
  "@",
  "!",
  "$",
  "&",
  "'",
  "(",
  ")",
  "*",
  "+",
  ",",
  ";",
  "=",
  "/",
]);
/**
 * Swagger escapes every path value, so `allowReserved` path values (Google's `{+name}`) are
 * expanded here. Existing escapes are kept unless they decode to a dot, a separator, `?`, `#`
 * or another escape, which could change the path later. Dot and empty segments are rejected.
 */
function reservedPathValue(value: unknown): string {
  const text = Array.isArray(value) ? value.map(scalar).join(",") : scalar(value);
  if (/[?#\\]/.test(text)) throw new Error("This path value contains a forbidden character");
  const encoded = text.replace(/%[0-9A-Fa-f]{2}|[^]/gu, (part) => {
    if (part.length === 3 && part.startsWith("%")) {
      if ("./\\?#%".includes(String.fromCharCode(Number.parseInt(part.slice(1), 16))))
        throw new Error("This path value contains a forbidden escape");
      return part;
    }
    return reservedPath.has(part) ? part : encodeURIComponent(part);
  });
  if (encoded.split("/").some((segment) => segment === "" || segment === "." || segment === ".."))
    throw new Error("This path value would change the request path");
  return encoded;
}
/** Match the whole operation after serialization, including nonempty parameter expansions.
 * A prefix check alone permits an empty item ID to reach a collection endpoint.
 * Reserved resource names may span segments; ordinary values must stay in one segment.
 */
function operationPath(op: OpenapiOperation): RegExp {
  const template = op.baseUrl.replace(/\/$/, "") + declaredPath(op.path).route;
  let marker = "executorPathParameter";
  while (template.includes(marker)) marker += "_";
  const expansions: { token: string; pattern: string }[] = [];
  const address = template.replace(placeholderPattern, (placeholder) => {
    const parameter = op.request.parameters.find(
      (p) => p.in === "path" && p.name === placeholder.slice(1, -1),
    );
    if (parameter === undefined) throw new Error("A path parameter is not declared");
    const token = `${marker}_${expansions.length}_`;
    expansions.push({
      token,
      pattern: parameter.allowReserved === true && parameter.content === undefined ? ".+" : "[^/]+",
    });
    return token;
  });
  let pattern = new URL(address).pathname.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const expansion of expansions)
    pattern = pattern.replaceAll(expansion.token, expansion.pattern);
  return new RegExp("^" + pattern + "$");
}
const bytes = (value: unknown) =>
  Uint8Array.from(atob(scalar(value)), (char) => char.charCodeAt(0));
/**
 * Serialize an OpenAPI 3.2 `querystring` parameter, which is the whole query string. A form
 * value is an object of fields, each a scalar or a list of them; any other media type is the
 * percent-encoded text of its JSON or text value. Compilation admits only these media types.
 */
function querystringValue(
  parameter: OpenapiOperation["request"]["parameters"][number],
  value: unknown,
) {
  const [media] = Object.keys(parameter.content ?? {});
  if (media === undefined) throw new Error("A querystring parameter declares no media type");
  const kind = openapiMediaKind(media);
  if (kind === "form") {
    const form = new URLSearchParams();
    for (const [name, field] of Object.entries(object(value)))
      for (const item of Array.isArray(field) ? field : [field]) form.append(name, scalar(item));
    return form.toString();
  }
  return encodeURIComponent(kind === "json" ? JSON.stringify(value) : scalar(value));
}
/** Whether a `deepObject` value holds a list or object that Swagger would write as JSON or repeat. */
const nestsDeeper = (style: unknown, value: unknown): value is object =>
  style === "deepObject" &&
  typeof value === "object" &&
  value !== null &&
  (Array.isArray(value) ||
    Object.values(value).some((item) => typeof item === "object" && item !== null));
/**
 * Every scalar of a nested `deepObject` value under its full name, such as `items[0][price]`.
 * OpenAPI leaves nesting undefined; this is how Stripe's own SDKs send it.
 */
function deepObjectPairs(name: string, value: unknown): (readonly [string, string])[] {
  if (value === null) return [[name, ""]];
  if (typeof value !== "object") return [[name, scalar(value)]];
  return Object.entries(value).flatMap(([key, item]) => deepObjectPairs(`${name}[${key}]`, item));
}
const encodedPairs = (pairs: readonly (readonly [string, string])[]) =>
  pairs.map((pair) => pair.map(encodeURIComponent).join("=")).join("&");
/** Adds nested fields to the form Swagger built. Other bodies have none. */
function withFields(
  body: string | Blob | FormData | undefined,
  pairs: readonly (readonly [string, string])[],
) {
  if (body instanceof FormData) for (const [name, value] of pairs) body.append(name, value);
  return typeof body === "string"
    ? [body, encodedPairs(pairs)].filter((part) => part !== "").join("&")
    : body;
}
/** What decides whether an account can call an operation: its transport and security. */
export interface OpenapiOperationAccess {
  readonly streaming?: true;
  readonly request: { readonly security: OpenapiOperation["request"]["security"] };
}

/** Create request helpers from credential-free generated authentication metadata. */
export function createRequest(config: {
  readonly methods: Readonly<Record<string, readonly CredentialBinding[]>>;
  readonly oauth: readonly string[];
}) {
  const { methods, oauth } = config;
  function selectedCredentials(op: OpenapiOperationAccess, account: OpenapiAccount | undefined) {
    if (op.streaming === true) return undefined;
    const authorized: Record<string, unknown> = {};
    if (account !== undefined) {
      if (oauth.includes(account.method)) {
        const token = account.fields.access_token;
        if (typeof token === "string" && token.length > 0)
          authorized[account.method] = { token: { access_token: token } };
      } else if (Object.hasOwn(methods, account.method)) {
        const bindings = methods[account.method] ?? [];
        for (const scheme of new Set(bindings.map((binding) => binding.scheme))) {
          const parts = bindings.filter((binding) => binding.scheme === scheme);
          if (
            parts.some(
              ({ field }) =>
                typeof account.fields[field] !== "string" || account.fields[field] === "",
            )
          )
            continue;
          for (const { part, field, prefix } of parts) {
            const value = scalar(account.fields[field]);
            authorized[scheme] =
              part === "value"
                ? prefix + value
                : { ...object(authorized[scheme] ?? {}), [part]: value };
          }
        }
      }
    }
    const security = op.request.security;
    const met = security
      .map(Object.keys)
      .filter((keys) => keys.every((key) => Object.hasOwn(authorized, key)));
    const credentialed = met.find((keys) => keys.length > 0);
    const keys = security.length === 0 ? [] : (credentialed ?? met[0]);
    return keys === undefined
      ? undefined
      : Object.fromEntries(keys.map((key) => [key, authorized[key]]));
  }
  const call = (
    op: OpenapiOperation,
    input: unknown,
    account: OpenapiAccount | undefined,
    errors: readonly DeclaredError[],
  ) => {
    const operation = { method: op.method, path: op.path };
    return Effect.scoped(
      Effect.gen(function* () {
        // oxlint-disable-next-line executor/authored-code-through-adapter -- dynamic import
        const swagger = yield* Effect.promise(loadSwaggerClient);
        const prepared = yield* Effect.try({
          try: () => {
            const args = object(input);
            const authorized = selectedCredentials(op, account);
            if (authorized === undefined)
              throw new Error("The selected account cannot call this tool");
            const parameters: Record<string, unknown> = {};
            const declared = declaredPath(op.path);
            let path = declared.route;
            let fixedQuery = declared.query;
            const querystrings: string[] = [];
            let accept: string | undefined;
            const swaggerParameters = op.request.parameters.filter((p) => {
              const group = args[p.in === "header" ? "headers" : p.in];
              const value = group === undefined ? undefined : object(group)[p.name];
              if (p.in === "header" && p.name.toLowerCase() === "accept") {
                if (value !== undefined && value !== "") accept = scalar(value);
                return false;
              }
              if (p.in === "path" && value !== undefined && fixedQuery.includes(`{${p.name}}`))
                fixedQuery = fixedQuery.replaceAll(
                  `{${p.name}}`,
                  encodeURIComponent(scalar(value)),
                );
              if (p.in === "path" && p.allowReserved === true && p.content === undefined) {
                if (value === undefined) throw new Error("A required path parameter is missing");
                path = path.replaceAll(`{${p.name}}`, reservedPathValue(value));
                return false;
              }
              if (p.in === "querystring") {
                if (value !== undefined) querystrings.push(querystringValue(p, value));
                else if (p.required === true)
                  throw new Error("A required querystring parameter is missing");
                return false;
              }
              if (p.in === "query" && nestsDeeper(p.style, value)) {
                querystrings.push(encodedPairs(deepObjectPairs(p.name, value)));
                return false;
              }
              if (group !== undefined) parameters[`${p.in}.${p.name}`] = value;
              return true;
            });
            const content = op.request.requestBody?.content ?? {};
            const contentType =
              args.contentType === undefined ? Object.keys(content)[0] : scalar(args.contentType);
            const media = contentType === undefined ? undefined : content[contentType];
            let body: unknown = args.body;
            const nestedFields: (readonly [string, string])[] = [];
            if (body !== undefined && media !== undefined && contentType !== undefined) {
              const kind = openapiMediaKind(contentType);
              if ((kind === "form" || kind === "multipart") && media.encoding !== undefined) {
                const { encoding } = media;
                body = Object.fromEntries(
                  Object.entries(object(body)).filter(([name, field]) => {
                    if (!nestsDeeper(object(encoding[name] ?? {}).style, field)) return true;
                    nestedFields.push(...deepObjectPairs(name, field));
                    return false;
                  }),
                );
              }
              if (kind === "json") body = JSON.stringify(body);
              else if (kind === "binary") body = new Blob([bytes(body)]);
              else if (kind === "multipart") {
                const fields = { ...object(body) };
                for (const [name, property] of Object.entries(
                  object(media.schema?.properties ?? {}),
                )) {
                  if (isOpenapiFileSchema(object(property)) && fields[name] !== undefined)
                    fields[name] = new File([bytes(fields[name])], name);
                }
                body = fields;
              }
            }
            const responseContentType = accept ?? answerType(op.request.responses);
            const prepared = swaggerRequest(
              swagger.buildRequest({
                spec: {
                  openapi: op.openapi,
                  servers: [{ url: op.baseUrl }],
                  components: { securitySchemes: op.securitySchemes },
                  paths: {
                    [path]: {
                      [op.method.toLowerCase()]: {
                        ...op.request,
                        parameters: swaggerParameters,
                        operationId: op.name,
                      },
                    },
                  },
                },
                operationId: op.name,
                pathName: path,
                method: op.method.toLowerCase(),
                parameters,
                securities: { authorized },
                ...(contentType === undefined ? {} : { requestContentType: contentType }),
                ...(responseContentType === undefined ? {} : { responseContentType }),
                ...(body === undefined ? {} : { requestBody: body }),
              }),
            );
            const pathname = prepared.url.replace(/^[^:]+:\/\/[^/]*/, "").split(/[?#]/)[0] ?? "";
            if (pathname.split("/").some((segment) => /^(?:\.|%2e){1,2}$/i.test(segment)))
              throw new Error("This path value would change the request path");
            if (prepared.url.includes("#"))
              throw new Error("A query value contains #, which would end the query");
            const url = new URL(prepared.url);
            if (fixedQuery !== "" || querystrings.length > 0)
              url.search = [fixedQuery, url.search.slice(1), ...querystrings]
                .filter((part) => part !== "")
                .join("&");
            const origin = new URL(op.baseUrl).origin;
            if (
              url.origin !== origin ||
              !operationPath(op).test(url.pathname) ||
              url.username ||
              url.password
            )
              throw new Error("The request escaped its API operation");
            const headers = new Headers(prepared.headers);
            if (!headers.has("user-agent")) headers.set("user-agent", "Executor");
            if (prepared.body instanceof FormData) headers.delete("content-type");
            return { ...prepared, body: withFields(prepared.body, nestedFields), url, headers };
          },
          catch: () => new OpenapiError({ reason: "invalid_input", operation }),
        });
        const client = yield* HttpClient.HttpClient;
        const request = yield* Effect.try({
          try: () => {
            const url = new URL(prepared.url);
            const query = url.search.replace(
              /%(?![0-9A-Fa-f]{2})|[[\]{}|^`\\]/g,
              encodeURIComponent,
            );
            url.search = "";
            return HttpClientRequest.fromWeb(
              new Request(url, {
                method: prepared.method,
                headers: prepared.headers,
                ...(prepared.body === undefined ? {} : { body: prepared.body }),
              }),
            ).pipe(HttpClientRequest.setUrl(url.href + query));
          },
          catch: () => new OpenapiError({ reason: "invalid_input", operation }),
        });
        const response = yield* HttpClient.withScope(client).execute(request);
        yield* failOnNetworkRefusal(response);
        if (response.status < 200 || response.status >= 300) {
          const provider = httpProviderError(response.status, response.headers);
          const declares = errors.some((error) => error.status === response.status);
          if (
            provider !== undefined &&
            provider.reason !== "rejected" &&
            (!declares || provider.upstream !== undefined)
          )
            return yield* provider;
          const refused = response.status >= 400;
          const json =
            provider !== undefined || declares || refused ? yield* errorBody(response) : undefined;
          const declared =
            json === undefined ? undefined : yield* responseError(response.status, json, errors);
          if (provider !== undefined && provider.reason !== "rejected")
            return yield* declared === undefined
              ? provider
              : providerErrorDetail(provider, {
                  upstream: statedUpstream(declared.code, declared.message),
                });
          const stated = json === undefined || !refused ? undefined : bodyStatedError(json);
          const upstream =
            (json === undefined ? undefined : bodyUpstreamError(json)) ??
            (stated === undefined
              ? undefined
              : statedUpstream(stated.code ?? response.status, stated.message));
          return yield* (
            declared ??
              (provider === undefined || upstream === undefined
                ? provider
                : providerErrorDetail(provider, { upstream })) ??
              new OpenapiError({
                reason: "request",
                operation,
                ...responseShape(response),
                ...(stated === undefined ? {} : { stated }),
              })
          );
        }
        if (response.status === 204 || prepared.method === "HEAD") return null;
        const unreadable = new OpenapiError({
          reason: "request",
          operation,
          ...responseShape(response),
        });
        const contentType = response.headers["content-type"] ?? "text/plain";
        const chunks = yield* response.stream.pipe(
          Stream.mapError(() => unreadable),
          Stream.limitBytes(defaultOpenapiResponseLimits.maxBodyBytes, () =>
            Stream.fail(unreadable),
          ),
          Stream.runCollect,
          Effect.timeoutOrElse({
            duration: defaultOpenapiResponseLimits.readTimeoutMs,
            orElse: () => Effect.fail(unreadable),
          }),
          owned("upstream", "provider.http.response.read"),
        );
        const data = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
        let offset = 0;
        for (const chunk of chunks) {
          data.set(chunk, offset);
          offset += chunk.length;
        }
        if (isOpenapiJsonMedia(contentType))
          return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
            new TextDecoder().decode(data),
          ).pipe(Effect.mapError(() => unreadable));
        if (!isOpenapiTextMedia(contentType)) return { base64: Base64.encode(data), contentType };
        return new TextDecoder().decode(data);
      }),
    ).pipe(
      owned("upstream", "provider.openapi.call", {
        attributes: { "executor.tool.name": op.name, "http.request.method": op.method },
      }),
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      Effect.provide(FetchHttpClient.layer),
      Effect.mapError((error) =>
        error instanceof ProviderError && account?.id !== undefined
          ? accountProviderError(error, account.id)
          : error instanceof OpenapiError ||
              error instanceof OpenapiResponseError ||
              error instanceof ProviderError ||
              error instanceof NetworkRefused
            ? error
            : new OpenapiError({ reason: "request", operation }),
      ),
    );
  };
  return {
    available: (op: OpenapiOperationAccess, account: OpenapiAccount | undefined) =>
      selectedCredentials(op, account) !== undefined,
    call,
  };
}
