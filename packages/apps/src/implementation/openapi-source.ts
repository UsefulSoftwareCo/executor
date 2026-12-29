/** Revisioned OpenAPI sources. Calls read a manifest, one operation and only its schema dependencies. */
import { Clock, Deferred, Effect, Option, Result, Schema, Duration } from "effect";
import { RouterMeta } from "../contracts/router.ts";
import { parse as parseYamlStrictly } from "yaml";
import { CORE_SCHEMA, load as loadYaml } from "js-yaml";
import type { AppCache, CacheLoadContext } from "../contracts/cache.ts";
import { cacheLimits } from "@executor-js/app-cache/contracts";
import { hostApiChangingCode } from "@executor-js/app-data/host-api";
import { parseUrl } from "@executor-js/utils/url";
import {
  OpenapiOperation,
  OpenapiError,
  openapiDocumentLimits,
  isOpenapiReadMethod,
  type OpenapiTools,
  type OpenapiToolsOptions,
} from "../contracts/openapi.ts";
import { JsonObject, JsonValue } from "../contracts/schema.ts";
import { NetworkRefused } from "../contracts/network.ts";
import {
  OpenapiCompileError,
  OpenapiSkippedOperation,
  type OpenapiToolNames,
} from "../contracts/openapi-compile.ts";
import { HostToolNotFound, type HostedTool, type HostedToolSummary } from "../contracts/host.ts";
import { OpenapiResponseError } from "../contracts/api-response-error.ts";
import { compileOpenApiDocument } from "./openapi-compile.ts";
import { yieldToRuntime } from "./runtime-yield.ts";
import { documentText } from "./document-text.ts";
import {
  openapiToolsEffect,
  references,
  bundler,
  inputBundler,
  prepareOpenapiOperation,
  parameterDefaultsInput,
  type PreparedOpenapiOperation,
} from "./openapi.ts";
import { protocolOperations, type OperationKinds } from "./protocol-operations.ts";
import { routerDeclaration, type RouterDeclaration } from "./router.ts";
import { nativeOperation } from "./operations.ts";
import { wrap } from "./schema.ts";
import { fromPromise, method, toPromise } from "./authoring.ts";
import { createRequest } from "./openapi-request.ts";

/**
 * A published revision and how many parts of each kind it stored. `skipped` holds the declared
 * operations compilation left out, by the name each would have. `meta` describes the document
 * for its router: its info and tag descriptions.
 */
const Manifest = Schema.Struct({
  revision: Schema.String,
  summaries: Schema.Number,
  operations: Schema.Number,
  definitions: Schema.Number,
  skipped: Schema.Number,
  meta: Schema.optionalKey(RouterMeta),
});

/** The fields a tool listing and its account filter read, stored apart from any schema. */
const OperationSummary = Schema.Struct({
  name: OpenapiOperation.fields.name,
  operationId: OpenapiOperation.fields.operationId,
  description: OpenapiOperation.fields.description,
  method: OpenapiOperation.fields.method,
  request: Schema.Struct({ security: OpenapiOperation.fields.request.fields.security }),
  streaming: OpenapiOperation.fields.streaming,
  tags: OpenapiOperation.fields.tags,
});
type OperationSummary = typeof OperationSummary.Type;
const summaryOf = (operation: OpenapiOperation): OperationSummary => ({
  name: operation.name,
  ...(operation.operationId === undefined ? {} : { operationId: operation.operationId }),
  description: operation.description,
  method: operation.method,
  request: { security: operation.request.security },
  ...(operation.streaming === undefined ? {} : { streaming: operation.streaming }),
  ...(operation.tags === undefined ? {} : { tags: operation.tags }),
});
const Summaries = Schema.Array(OperationSummary);
/** Operations or definitions by name. Only the value a caller uses is decoded, and validated. */
const Bucket = Schema.Record(Schema.String, Schema.Unknown);

/**
 * Operations and definitions are stored in buckets of about this many bytes, chosen by a hash of
 * their names. A large API is then a few dozen cache entries rather than one per name, and a call
 * reads only the buckets holding its operation and the definitions it reaches.
 */
const bucketBytes = 64_000;
/** A bucket stays well inside the cache's per-entry bound unless one value alone exceeds it. */
const bucketLimit = 1_500_000;
const summaryPageBytes = 1_000_000;
/** FNV-1a: stable across isolates and releases, as the stored layout requires. */
const bucketOf = (name: string, count: number) => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < name.length; index++) {
    hash ^= name.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % count;
};
/** Hash buckets of about `bucketBytes`, doubling their count while any exceeds `bucketLimit`. */
const bucketize = (entries: readonly (readonly [string, JsonValue])[]) => {
  const sized = entries.map(
    ([name, value]) => [name, value, JSON.stringify(value).length] as const,
  );
  const total = sized.reduce((sum, [, , bytes]) => sum + bytes, 0);
  for (let count = Math.max(1, Math.ceil(total / bucketBytes)); ; count *= 2) {
    const buckets = Array.from({ length: count }, () => ({
      values: {} as Record<string, JsonValue>,
      size: 0,
      bytes: 0,
    }));
    for (const [name, value, bytes] of sized) {
      const bucket = buckets[bucketOf(name, count)];
      if (bucket === undefined) continue;
      bucket.values[name] = value;
      bucket.size++;
      bucket.bytes += bytes;
    }
    if (
      count >= sized.length ||
      buckets.every((bucket) => bucket.bytes <= bucketLimit || bucket.size === 1)
    )
      return buckets.map((bucket) => bucket.values);
  }
};
/** Consecutive pages of at most `summaryPageBytes`. */
const paginate = <A>(values: readonly A[]) => {
  const pages: A[][] = [[]];
  let bytes = 0;
  for (const value of values) {
    const size = JSON.stringify(value).length;
    const page = pages[pages.length - 1];
    if (page !== undefined && page.length > 0 && bytes + size > summaryPageBytes) {
      pages.push([value]);
      bytes = size;
    } else {
      page?.push(value);
      bytes += size;
    }
  }
  return pages;
};

const DocumentInfo = Schema.Struct({
  info: Schema.optionalKey(
    Schema.Struct({
      title: Schema.optionalKey(Schema.String),
      summary: Schema.optionalKey(Schema.String),
      description: Schema.optionalKey(Schema.String),
    }),
  ),
  tags: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.NonEmptyString,
        description: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
});

/** Router metadata from a document's info and tags. A malformed section is left out. */
const documentMeta = (document: unknown): RouterMeta | undefined => {
  const parsed = Schema.decodeUnknownOption(DocumentInfo)(document);
  if (Option.isNone(parsed)) return undefined;
  const { info, tags } = parsed.value;
  const description = info?.description ?? info?.summary;
  const labels = (tags ?? []).flatMap((tag) =>
    tag.description === undefined ? [] : [[tag.name, tag.description] as const],
  );
  const meta = {
    ...(info?.title === undefined ? {} : { title: info.title }),
    ...(description === undefined ? {} : { description }),
    ...(labels.length === 0 ? {} : { tags: Object.fromEntries(labels) }),
  };
  return Object.keys(meta).length === 0 ? undefined : meta;
};
/**
 * Parts are stored as gzip-compressed JSON text, base64-encoded. The cache and its RPCs carry one
 * short string per part instead of copying and validating a tree of values, and a revision is
 * about a seventh of its JSON size, so even a large API is one or two cache writes.
 */
const partText = wrap(Schema.String, false);
const base64 = (bytes: Uint8Array) => {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
};
const gzip = (text: string) =>
  // oxlint-disable-next-line executor/authored-code-through-adapter -- Compression Streams
  Effect.tryPromise({
    try: async () =>
      base64(
        new Uint8Array(
          await new Response(
            new Blob([text]).stream().pipeThrough(new CompressionStream("gzip")),
          ).arrayBuffer(),
        ),
      ),
    catch: (error) => error,
  });
const gunzip = (stored: string) =>
  // oxlint-disable-next-line executor/authored-code-through-adapter -- Compression Streams
  Effect.tryPromise({
    try: () =>
      new Response(
        new Blob([Uint8Array.from(atob(stored), (char) => char.charCodeAt(0))])
          .stream()
          .pipeThrough(new DecompressionStream("gzip")),
      ).text(),
    catch: invalid,
  });
const decodeText =
  <A>(decoder: Schema.Decoder<A>) =>
  (text: string) =>
    Effect.try({ try: (): unknown => JSON.parse(text), catch: invalid }).pipe(
      Effect.flatMap((value) => Schema.decodeUnknownEffect(decoder)(value)),
    );
const schema = <A>(decoder: Schema.Decoder<A>) => wrap(decoder, false);
const invalid = () => new OpenapiError({ reason: "invalid_definition" });

/**
 * Stored revision format. Bump it whenever compilation changes stored operations, such as their
 * names, or the layout of their parts, so a revision cached by an earlier framework is never served.
 */
const format = "openapi-v6";
/** One write command carries as many parts as the cache accepts, with room for its envelope. */
const writeEntries = cacheLimits.batchEntries;
const writeBytes = cacheLimits.batchBytes - 500_000;
/** One read returns at most this many parts, each at most `bucketLimit` bytes. */
const readParts = Math.floor(cacheLimits.batchBytes / bucketLimit);

/** SHA-256 of a value's JSON, as lowercase hex. The JSON text exists only while it is hashed,
 * so a large document is not held twice by the effect that yielded it. */
const sha256Json = (value: JsonValue) =>
  // oxlint-disable-next-line executor/authored-code-through-adapter -- Web Crypto
  Effect.tryPromise({
    try: () => crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value))),
    catch: (error) => error,
  }).pipe(
    Effect.map((hash) =>
      Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    ),
  );
const partConcurrency = 4;

const resolved = new Map<
  string,
  {
    operation: OpenapiOperation;
    definitions: Readonly<Record<string, JsonObject>>;
    schemas: PreparedOpenapiOperation;
    bytes: number;
  }
>();
let resolvedBytes = 0;
const remember = (
  key: string,
  entry: Omit<NonNullable<ReturnType<typeof resolved.get>>, "bytes">,
) => {
  const bytes = new TextEncoder().encode(
    JSON.stringify([entry.operation, entry.definitions]),
  ).byteLength;
  if (bytes > 8_000_000) return;
  const previous = resolved.get(key);
  if (previous !== undefined) {
    resolvedBytes -= previous.bytes;
    resolved.delete(key);
  }
  while (resolved.size >= 32 || resolvedBytes + bytes > 8_000_000) {
    const oldest = resolved.keys().next().value;
    if (oldest === undefined) break;
    resolvedBytes -= resolved.get(oldest)?.bytes ?? 0;
    resolved.delete(oldest);
  }
  resolved.set(key, { ...entry, bytes });
  resolvedBytes += bytes;
};

const stored = new Map<string, { parts: ReadonlyMap<string, string>; bytes: number }>();
let storedBytes = 0;
const storedPart = (kind: string, name: string | number) => JSON.stringify([kind, name]);
const retain = (revision: string, parts: ReadonlyMap<string, string>, bytes: number) => {
  if (bytes > 8_000_000) return;
  const previous = stored.get(revision);
  if (previous !== undefined) {
    storedBytes -= previous.bytes;
    stored.delete(revision);
  }
  while (stored.size >= 4 || storedBytes + bytes > 8_000_000) {
    const oldest = stored.keys().next().value;
    if (oldest === undefined) break;
    storedBytes -= stored.get(oldest)?.bytes ?? 0;
    stored.delete(oldest);
  }
  stored.set(revision, { parts, bytes });
  storedBytes += bytes;
};

/**
 * When this isolate last started rechecking each source's document because a route was missing,
 * by source identity, and whether that recheck still runs. Routers are made per invocation, so
 * this lives beside the module's other per-isolate state. An API that answers 404 for items that
 * do not exist would otherwise reload and compile its document on every such call.
 */
const rechecked = new Map<string, { readonly started: number; running: boolean }>();
const recheckEvery = 30_000;
/** A response that may mean the upstream no longer serves the operation's route. */
const missingRoute = (error: unknown) =>
  ((Schema.is(OpenapiError)(error) && error.reason === "request") ||
    Schema.is(OpenapiResponseError)(error)) &&
  (error.status === 404 || error.status === 405);

/** Static credential placement and destination are reviewed when the app is authored/imported. */
export interface OpenapiSourceOptions extends Omit<
  OpenapiToolsOptions,
  "operations" | "definitions"
> {
  readonly cache: AppCache;
  readonly source: { readonly url: string } | { readonly document: JsonObject };
  /**
   * The origin that may receive credentials, or several origins of one service, such as its API
   * and upload hosts. Operations on any other origin are left out.
   */
  readonly allowedOrigin: string | readonly string[];
  readonly securitySchemes: Readonly<Record<string, JsonObject>>;
  readonly baseUrl?: string;
  /**
   * A path inserted between the server and every operation's path, for a definition that omits a
   * leading segment, such as `/projects/{project}`. Each `{name}` becomes a required string path
   * parameter of every tool, unless the operation already declares it without placing it.
   */
  readonly pathPrefix?: string;
  readonly freshFor?: Duration.Input;
  readonly staleFor?: Duration.Input;
  /**
   * Query or mutation overrides keyed by the document's operationId. An operation without an
   * operationId is keyed by its generated name without the kind, such as `users.getUsers`.
   */
  readonly kinds?: OperationKinds;
  readonly fallbackSecurity?: OpenapiOperation["request"]["security"];
  readonly patches?: readonly {
    readonly op: "add" | "remove" | "replace";
    readonly path: string;
    readonly value?: JsonValue;
  }[];
}

/** JSON-object patches are static app configuration and are reapplied to every revision. */
export function patchOpenapi(
  root: JsonObject,
  patches: OpenapiSourceOptions["patches"],
): JsonObject {
  let result = root;
  for (const patch of patches ?? []) {
    if (!patch.path.startsWith("/")) throw invalid();
    const path = patch.path
      .slice(1)
      .split("/")
      .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
    if (path.some((part) => ["__proto__", "constructor", "prototype"].includes(part)))
      throw invalid();
    const update = (node: JsonObject, parts: readonly string[]): JsonObject => {
      const [head, ...rest] = parts;
      if (head === undefined) throw invalid();
      if (rest.length)
        return {
          ...node,
          [head]: update(
            Schema.decodeUnknownSync(JsonObject)(
              Object.hasOwn(node, head) ? node[head] : undefined,
            ),
            rest,
          ),
        };
      if (patch.op !== "add" && !Object.hasOwn(node, head)) throw invalid();
      if (patch.op === "remove")
        return Object.fromEntries(Object.entries(node).filter(([name]) => name !== head));
      if (patch.value === undefined) throw invalid();
      return { ...node, [head]: patch.value };
    };
    result = update(result, path);
  }
  return result;
}

/**
 * How many objects and arrays a value has once its YAML aliases are expanded, and how many distinct
 * ones it has, or undefined when the expansion exceeds `limit`. Each distinct object is sized once,
 * so a small document cannot make this slow.
 */
const expandedNodes = (root: unknown, limit: number) => {
  const sizes = new Map<object, number>();
  const size = (value: unknown): number => {
    if (typeof value !== "object" || value === null) return 0;
    const known = sizes.get(value);
    if (known !== undefined) return known;
    let total = 1;
    for (const child of Array.isArray(value) ? value : Object.values(value)) {
      total += size(child);
      if (total > limit) break;
    }
    sizes.set(value, total);
    return total;
  };
  const total = size(root);
  return total > limit ? undefined : { total, distinct: sizes.size };
};

/**
 * Read a YAML document as a tree. js-yaml builds values directly; the `yaml` package first builds a
 * node for every scalar, which needs several times the document's size in memory. Aliases are
 * expanded, since compilation needs a tree, when that at most ten-folds the document. A document
 * js-yaml rejects, or whose aliases expand further, is read by the `yaml` package, whose alias
 * limits then apply, so every document it accepted is accepted as before.
 */
const parseYaml = (text: string): unknown => {
  try {
    const value = loadYaml(text, { schema: CORE_SCHEMA, maxAliases: 100 });
    const nodes = expandedNodes(value, 10_000_000);
    if (nodes !== undefined) {
      if (nodes.total === nodes.distinct) return value;
      if (nodes.total <= nodes.distinct * 10 + 100_000) return JSON.parse(JSON.stringify(value));
    }
  } catch {}
  return JSON.parse(JSON.stringify(parseYamlStrictly(text)));
};

const sourceFailure = (
  url: string,
  status?: number,
  sourceProblem?: OpenapiError["sourceProblem"],
) => {
  const source = parseUrl(url);
  return new OpenapiError({
    reason: "source_fetch",
    ...(source?.protocol === "https:" || source?.protocol === "http:"
      ? { sourceOrigin: source.origin }
      : {}),
    ...(status === undefined ? {} : { status }),
    ...(sourceProblem === undefined ? {} : { sourceProblem }),
  });
};

/** The host's deployment refusal can arrive directly or wrapped by the invocation's HTTP client. */
const apiChanging = Schema.is(Schema.Struct({ code: Schema.Literal(hostApiChangingCode) }));
const fetchFailure = (url: string, error: unknown) => {
  if (Schema.is(NetworkRefused)(error)) return error;
  if (error instanceof Error) {
    if (apiChanging(error)) return error;
    if (error.cause instanceof Error && apiChanging(error.cause)) return error.cause;
  }
  return sourceFailure(url);
};

const documentRedirects = new Set([301, 302, 303, 307, 308]);

/** Only public schema downloads follow redirects. Each hop uses the loader's fetch and lifetime. */
const fetchDocument = (
  url: string,
  context: Pick<CacheLoadContext, "fetch"> & { readonly signal?: AbortSignal },
) =>
  Effect.gen(function* () {
    let current = url;
    for (let hops = 0; ; hops++) {
      // oxlint-disable-next-line executor/authored-code-through-adapter -- fetch
      const response = yield* Effect.tryPromise({
        try: () =>
          context.fetch(current, {
            ...(context.signal === undefined ? {} : { signal: context.signal }),
            redirect: "manual",
          }),
        catch: (error) => fetchFailure(url, error),
      });
      const { status, body } = response;
      if (response.ok && body !== null) return { body, status, connectUrl: current };
      if (body !== null) {
        // oxlint-disable-next-line executor/authored-code-through-adapter -- Streams
        yield* Effect.tryPromise(() => body.cancel()).pipe(Effect.ignore);
      }
      if (!documentRedirects.has(status)) return yield* sourceFailure(url, status);
      if (hops >= openapiDocumentLimits.maxRedirects)
        return yield* sourceFailure(url, status, "redirect_limit");
      const location = response.headers.get("location");
      const target = location ? parseUrl(location, current) : null;
      if (
        !target ||
        (target.protocol !== "https:" && target.protocol !== "http:") ||
        target.origin !== parseUrl(url)?.origin ||
        target.username ||
        target.password
      )
        return yield* sourceFailure(url, status, "redirect");
      current = target.href;
    }
  });

const download = (url: string, context: Parameters<typeof fetchDocument>[1]) =>
  Effect.gen(function* () {
    const { body, status, connectUrl } = yield* fetchDocument(url, context);
    const reader = yield* Effect.try({
      try: () => body.getReader(),
      catch: () => sourceFailure(url, status),
    });
    const { text, json } = yield* Effect.acquireUseRelease(
      Effect.succeed(reader),
      (reader) =>
        Effect.gen(function* () {
          const decoder = new TextDecoder();
          const document = documentText();
          let bytes = 0;
          while (true) {
            // oxlint-disable-next-line executor/authored-code-through-adapter -- Streams
            const chunk = yield* Effect.tryPromise({
              try: () => reader.read(),
              catch: () => sourceFailure(url, status),
            });
            if (chunk.done) break;
            bytes += chunk.value.byteLength;
            if (bytes > openapiDocumentLimits.maxBodyBytes)
              return yield* sourceFailure(url, status, "too_large");
            document.add(decoder.decode(chunk.value, { stream: true }));
          }
          document.add(decoder.decode());
          return document.text() ?? (yield* invalid());
        }),
      (reader) =>
        // oxlint-disable-next-line executor/authored-code-through-adapter -- Streams
        Effect.tryPromise({ try: () => reader.cancel(), catch: (error) => error }).pipe(
          Effect.catch(() => Effect.void),
        ),
    );
    const document = yield* Effect.try({
      try: () => Schema.decodeUnknownSync(JsonObject)(json ? JSON.parse(text) : parseYaml(text)),
      catch: invalid,
    });
    return { document, connectUrl };
  });

interface LoadedSource {
  readonly document: JsonObject;
  readonly connectUrl?: string;
}

/** The patched definition, as a tree compilation can own. */
const sourceDocument = (
  options: Pick<OpenapiSourceOptions, "source" | "patches">,
  context: Parameters<typeof download>[1],
) =>
  Effect.gen(function* () {
    const source =
      "url" in options.source
        ? yield* download(options.source.url, context)
        : {
            document: Schema.decodeUnknownSync(JsonObject)(
              JSON.parse(JSON.stringify(options.source.document)),
            ),
          };
    return { ...source, document: patchOpenapi(source.document, options.patches) };
  });

/** Relative servers resolve against the address that served the definition. */
const compileSource = (options: OpenapiCompileSettings, { document, ...address }: LoadedSource) =>
  compileOpenApiDocument({ name: "API", ...address }, document, {
    allowedOrigin: options.allowedOrigin,
    securitySchemes: options.securitySchemes,
    ...(options.fallbackSecurity === undefined
      ? {}
      : { fallbackSecurity: options.fallbackSecurity }),
    ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
    ...(options.pathPrefix === undefined ? {} : { pathPrefix: options.pathPrefix }),
  });
type OpenapiCompileSettings = Pick<
  OpenapiSourceOptions,
  "allowedOrigin" | "securitySchemes" | "fallbackSecurity" | "baseUrl" | "pathPrefix"
>;

/** A tool's kind: `kinds` keyed by operationId, or by name without one, else its method's. */
const operationKind = (
  kinds: OperationKinds | undefined,
  op: {
    readonly name: string;
    readonly operationId?: string;
    readonly method: OpenapiOperation["method"];
  },
) => {
  const key = op.operationId ?? op.name;
  return Object.hasOwn(kinds ?? {}, key)
    ? (kinds?.[key] ?? "mutation")
    : isOpenapiReadMethod(op.method)
      ? "query"
      : "mutation";
};

/** No I/O during app construction. All accounts share credential-free compilation. */
export const liveOpenapiRouter = (options: OpenapiSourceOptions): RouterDeclaration => {
  const freshFor = options.freshFor ?? "5 minutes";
  const staleFor = options.staleFor ?? "1 day";
  const retention =
    Duration.toMillis(Duration.fromInputUnsafe(freshFor)) +
    Duration.toMillis(Duration.fromInputUnsafe(staleFor)) +
    300_000;
  const identity = Effect.cached(
    // oxlint-disable-next-line executor/authored-code-through-adapter -- Web Crypto
    Effect.tryPromise({
      try: async () => {
        const bytes = new TextEncoder().encode(
          JSON.stringify({
            source: options.source,
            allowedOrigin: options.allowedOrigin,
            baseUrl: options.baseUrl,
            pathPrefix: options.pathPrefix,
            securitySchemes: options.securitySchemes,
            patches: options.patches,
            fallbackSecurity: options.fallbackSecurity,
          }),
        );
        const hash = await crypto.subtle.digest("SHA-256", bytes);
        return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join(
          "",
        );
      },
      catch: invalid,
    }),
  );
  const sourceId = Effect.runSync(identity);
  const pointer = sourceId.pipe(Effect.map((id) => [format, id, "current"]));
  const partKey = (revision: string, kind: string, name: string | number): JsonValue => [
    format,
    revision,
    kind,
    name,
  ];
  const compile = (context: CacheLoadContext) =>
    Effect.gen(function* () {
      let source: LoadedSource | undefined = yield* sourceDocument(options, context);
      // oxlint-disable-next-line executor/authored-code-through-adapter -- scheduler yield
      yield* Effect.promise(yieldToRuntime);
      const revision = yield* sha256Json([
        format,
        yield* sourceId,
        source.connectUrl ?? null,
        source.document,
      ]);
      const meta = documentMeta(source.document);
      const handOver = () => {
        const owned = source;
        source = undefined;
        if (owned === undefined) throw new Error("The document was already handed over.");
        return owned;
      };
      const compiled = yield* compileSource(options, handOver());
      return { revision, meta, compiled };
    });
  const serialize = (context: CacheLoadContext) =>
    Effect.gen(function* () {
      const { revision, meta, compiled } = yield* compile(context);
      // oxlint-disable-next-line executor/authored-code-through-adapter -- scheduler yield
      yield* Effect.promise(yieldToRuntime);
      const summaries = paginate(compiled.operations.map(summaryOf));
      const operations = bucketize(
        compiled.operations.map((operation) => [operation.name, operation] as const),
      );
      const definitions = bucketize(Object.entries(compiled.definitions));
      const skipped =
        compiled.skipped.length === 0
          ? []
          : bucketize(compiled.skipped.map((operation) => [operation.name, operation] as const));
      const parts: { kind: string; name: number; value: JsonValue }[] = [
        ...summaries.map((value, name) => ({ kind: "summaries", name, value })),
        ...operations.map((value, name) => ({ kind: "operations", name, value })),
        ...definitions.map((value, name) => ({ kind: "definitions", name, value })),
        ...skipped.map((value, name) => ({ kind: "skipped", name, value })),
      ];
      const batches: { entries: { key: JsonValue; value: string }[]; bytes: number }[] = [];
      let batch: { key: JsonValue; value: string }[] = [];
      let size = 0;
      const retained = new Map<string, string>();
      let retainedBytes = 0;
      for (const [index, part] of parts.entries()) {
        // oxlint-disable-next-line executor/authored-code-through-adapter -- scheduler yield
        if (index % 32 === 31) yield* Effect.promise(yieldToRuntime);
        const text = JSON.stringify(part.value);
        const entry = { key: partKey(revision, part.kind, part.name), value: yield* gzip(text) };
        const bytes = new TextEncoder().encode(JSON.stringify(entry)).byteLength;
        if (batch.length && (batch.length >= writeEntries || size + bytes > writeBytes)) {
          batches.push({ entries: batch, bytes: size });
          batch = [];
          size = 0;
        }
        batch.push(entry);
        size += bytes;
        retainedBytes += text.length;
        if (retainedBytes <= 8_000_000) retained.set(storedPart(part.kind, part.name), text);
      }
      if (batch.length) batches.push({ entries: batch, bytes: size });
      return {
        manifest: {
          revision,
          summaries: summaries.length,
          operations: operations.length,
          definitions: definitions.length,
          skipped: skipped.length,
          ...(meta === undefined ? {} : { meta }),
        },
        batches,
        retained,
        retainedBytes,
      };
    });
  const refresh = (context: CacheLoadContext) =>
    Effect.gen(function* () {
      const { manifest, batches, retained, retainedBytes } = yield* serialize(context);
      yield* Effect.forEach(
        batches,
        ({ entries, bytes }, index) =>
          fromPromise(method(context.cache, "write"), "cache")(entries, retention).pipe(
            Effect.withSpan("app.cache.flush", {
              attributes: {
                "cache.flush.index": index,
                "cache.flush.count": batches.length,
                "cache.flush.entries": entries.length,
                "cache.flush.bytes": bytes,
              },
            }),
          ),
        {
          concurrency: partConcurrency,
          discard: true,
        },
      );
      retain(manifest.revision, retained, retainedBytes);
      return manifest;
    });
  let reading: Deferred.Deferred<typeof Manifest.Type, unknown> | undefined;
  const current = Effect.suspend(() => {
    const shared = reading;
    if (shared !== undefined) return Deferred.await(shared);
    const deferred = Deferred.makeUnsafe<typeof Manifest.Type, unknown>();
    reading = deferred;
    return pointer.pipe(
      Effect.flatMap((key) =>
        fromPromise(
          method(options.cache, "get"),
          "cache",
        )({
          key,
          schema: schema(Manifest),
          freshFor,
          staleFor,
          load: toPromise(refresh, (context: CacheLoadContext) => context.signal),
        }),
      ),
      Effect.onExit((exit) =>
        Effect.sync(() => {
          if (reading === deferred) reading = undefined;
        }).pipe(Effect.andThen(Deferred.done(deferred, exit))),
      ),
    );
  });
  const recheck = Effect.gen(function* () {
    const id = yield* sourceId;
    const now = yield* Clock.currentTimeMillis;
    const last = rechecked.get(id);
    if (last !== undefined && !last.running && now - last.started < recheckEvery)
      return yield* current;
    const owned = last === undefined || !last.running ? { started: now, running: true } : undefined;
    if (owned !== undefined) {
      rechecked.delete(id);
      rechecked.set(id, owned);
      if (rechecked.size > 64) rechecked.delete(rechecked.keys().next().value ?? id);
    }
    return yield* pointer.pipe(
      Effect.flatMap((key) =>
        fromPromise(
          method(options.cache, "revalidate"),
          "cache",
        )({
          key,
          schema: schema(Manifest),
          freshFor,
          staleFor,
          load: toPromise(refresh, (context: CacheLoadContext) => context.signal),
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (owned !== undefined) owned.running = false;
        }),
      ),
    );
  });
  /**
   * A missing route's failure: the unknown-tool error when the rechecked document no longer has
   * the operation, otherwise the upstream's own. A recheck that fails keeps the upstream's.
   */
  const removedOr = (name: string, error: unknown) =>
    recheck.pipe(
      Effect.flatMap((manifest) => operationFor(manifest, name)),
      Effect.catch(() => Effect.succeed(undefined)),
      Effect.flatMap((found) =>
        Effect.fail(
          found !== undefined && found.value === undefined ? new HostToolNotFound() : error,
        ),
      ),
    );
  const read = <A>(
    revision: string,
    kind: string,
    names: readonly number[],
    decoder: Schema.Decoder<A>,
  ) => {
    const retained = stored.get(revision);
    const decode = decodeText(decoder);
    if (retained !== undefined)
      return Effect.forEach(names, (name) => {
        const text = retained.parts.get(storedPart(kind, name));
        return text === undefined ? Effect.succeed(undefined) : decode(text);
      });
    const groups = Array.from({ length: Math.ceil(names.length / readParts) }, (_, group) =>
      names.slice(group * readParts, (group + 1) * readParts),
    );
    return Effect.forEach(
      groups,
      (group) =>
        fromPromise(method(options.cache, "readMany"), "cache")(
          group.map((name) => partKey(revision, kind, name)),
          partText,
        ).pipe(
          Effect.flatMap((stored) =>
            Effect.forEach(stored, (value) =>
              value === undefined
                ? Effect.succeed(undefined)
                : gunzip(value).pipe(Effect.flatMap(decode)),
            ),
          ),
        ),
      { concurrency: partConcurrency },
    ).pipe(Effect.map((values) => values.flat()));
  };
  const range = (count: number) => Array.from({ length: count }, (_, index) => index);
  const summariesFor = (manifest: typeof Manifest.Type) =>
    Effect.gen(function* () {
      const pages = yield* read(
        manifest.revision,
        "summaries",
        range(manifest.summaries),
        Summaries,
      );
      const summaries: OperationSummary[] = [];
      for (const page of pages) {
        if (page === undefined) return undefined;
        summaries.push(...page);
      }
      return summaries;
    });
  const operationFor = (manifest: typeof Manifest.Type, name: string) =>
    Effect.gen(function* () {
      const [bucket] = yield* read(
        manifest.revision,
        "operations",
        [bucketOf(name, manifest.operations)],
        Bucket,
      );
      if (bucket === undefined) return undefined;
      const value = Object.hasOwn(bucket, name) ? bucket[name] : undefined;
      return {
        value:
          value === undefined
            ? undefined
            : yield* Schema.decodeUnknownEffect(OpenapiOperation)(value),
      };
    });
  /**
   * `undefined` when a stored part is missing and `{ value: undefined }` when compilation did not
   * leave out an operation of that name. A left-out operation fails with why, so reading or calling
   * a tool the definition declares but the importer could not represent explains its absence.
   */
  const leftOutFor = (manifest: typeof Manifest.Type, name: string) =>
    Effect.gen(function* () {
      if (manifest.skipped === 0) return { value: undefined };
      const [bucket] = yield* read(
        manifest.revision,
        "skipped",
        [bucketOf(name, manifest.skipped)],
        Bucket,
      );
      if (bucket === undefined) return undefined;
      const value = Object.hasOwn(bucket, name) ? bucket[name] : undefined;
      if (value === undefined) return { value: undefined };
      const operation = yield* Schema.decodeUnknownEffect(OpenapiSkippedOperation)(value);
      return yield* new OpenapiCompileError({
        code: operation.code,
        reason: operation.reason,
        skipped: [operation],
      });
    });
  const operationsFor = (manifest: typeof Manifest.Type) =>
    Effect.gen(function* () {
      const [listed, stored] = yield* Effect.all(
        [
          Effect.result(summariesFor(manifest)),
          Effect.result(read(manifest.revision, "operations", range(manifest.operations), Bucket)),
        ],
        { concurrency: "unbounded" },
      );
      if (Result.isFailure(listed)) return yield* Effect.fail(listed.failure);
      const summaries = listed.success;
      if (summaries === undefined) return undefined;
      if (Result.isFailure(stored)) return yield* Effect.fail(stored.failure);
      const buckets = stored.success;
      const all: OpenapiOperation[] = [];
      for (const { name } of summaries) {
        const bucket = buckets[bucketOf(name, manifest.operations)];
        const value =
          bucket !== undefined && Object.hasOwn(bucket, name) ? bucket[name] : undefined;
        if (value === undefined) return undefined;
        all.push(yield* Schema.decodeUnknownEffect(OpenapiOperation)(value));
      }
      return all;
    });
  const definitionsFor = (manifest: typeof Manifest.Type, root: JsonValue) =>
    Effect.gen(function* () {
      const definitions: Record<string, JsonObject> = {};
      const buckets = new Map<number, Readonly<Record<string, unknown>>>();
      let pending = [...references(root)];
      while (pending.length) {
        const names = [...new Set(pending)].filter((name) => !Object.hasOwn(definitions, name));
        pending = [];
        const missing = [
          ...new Set(names.map((name) => bucketOf(name, manifest.definitions))),
        ].filter((bucket) => !buckets.has(bucket));
        const values = yield* read(manifest.revision, "definitions", missing, Bucket);
        for (const [index, bucket] of missing.entries()) {
          const value = values[index];
          if (value === undefined) return undefined;
          buckets.set(bucket, value);
        }
        for (const name of names) {
          const bucket = buckets.get(bucketOf(name, manifest.definitions));
          const value =
            bucket !== undefined && Object.hasOwn(bucket, name) ? bucket[name] : undefined;
          if (value === undefined) return undefined;
          const definition = yield* Schema.decodeUnknownEffect(JsonObject)(value);
          definitions[name] = definition;
          pending.push(...references(definition));
        }
      }
      return definitions;
    });
  const defaultedNames = JSON.stringify(
    Object.entries(options.parameterDefaults ?? {}).map(([group, values]) => [
      group,
      Object.keys(values ?? {}).sort(),
    ]),
  );
  const kindOf = (op: OperationSummary) => operationKind(options.kinds, op);
  const readOnly = (op: OperationSummary) => kindOf(op) === "query";
  const summarize = (operation: OperationSummary): HostedToolSummary => ({
    name: operation.name,
    description: operation.description,
    readOnly: readOnly(operation),
    kindConfirmed: true,
    ...(operation.tags === undefined ? {} : { tags: operation.tags }),
  });
  const describe = (
    operation: OpenapiOperation,
    bundle: ReturnType<typeof bundler>,
    bundleInput: ReturnType<typeof inputBundler>,
  ): HostedTool => ({
    ...summarize(operation),
    inputSchema: bundleInput(parameterDefaultsInput(operation, options.parameterDefaults, true)),
    ...(operation.outputSchema === undefined
      ? {}
      : { outputSchema: bundle(operation.outputSchema) }),
  });
  const withRevision = <A>(
    work: (manifest: typeof Manifest.Type) => Effect.Effect<{ value: A } | undefined, unknown>,
  ) =>
    Effect.gen(function* () {
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = yield* work(yield* current);
        if (result !== undefined) return result.value;
        yield* fromPromise(method(options.cache, "invalidate"), "cache")(yield* pointer);
      }
      return yield* invalid();
    });
  const recheckMissing = (tools: OpenapiTools, name: string) =>
    Object.fromEntries(
      Object.entries(tools).map(([key, tool]) => {
        const guarded = {
          description: tool.description,
          readOnly: tool.readOnly,
          input: tool.input,
          run: (context: unknown, input: Schema.Json) =>
            tool
              .run(context, input)
              .pipe(Effect.catchIf(missingRoute, (error) => removedOr(name, error))),
        };
        return [
          key,
          "outputSchema" in tool
            ? Object.defineProperty(guarded, "outputSchema", {
                enumerable: true,
                get: () => tool.outputSchema,
              })
            : guarded,
        ];
      }),
    );
  return routerDeclaration({
    kind: "dynamic",
    meta: () => current.pipe(Effect.map((manifest) => manifest.meta ?? {})),
    resolve: (name) =>
      withRevision((manifest) =>
        Effect.gen(function* () {
          const memoKey = `${manifest.revision}/${defaultedNames}/${name}`;
          const memo = resolved.get(memoKey);
          let operation = memo?.operation;
          if (operation === undefined) {
            const found = yield* operationFor(manifest, name);
            if (found === undefined) return undefined;
            if (found.value === undefined) return yield* leftOutFor(manifest, name);
            operation = found.value;
          }
          const definitions = memo?.definitions ?? (yield* definitionsFor(manifest, operation));
          if (definitions === undefined) return undefined;
          const schemas =
            memo?.schemas ??
            (yield* prepareOpenapiOperation(operation, definitions, options.parameterDefaults));
          if (memo === undefined) remember(memoKey, { operation, definitions, schemas });
          const tools = yield* openapiToolsEffect(
            { ...options, operations: [operation], definitions },
            new Map([[operation.name, schemas]]),
          );
          const declarations = protocolOperations(recheckMissing(tools, name), {
            [operation.name]: kindOf(operation),
          });
          const declaration = Object.hasOwn(declarations, name) ? declarations[name] : undefined;
          return { value: declaration === undefined ? undefined : nativeOperation(declaration) };
        }),
      ),
    list: () =>
      withRevision((manifest) =>
        Effect.gen(function* () {
          const all = yield* operationsFor(manifest);
          if (all === undefined) return undefined;
          const definitions = yield* definitionsFor(manifest, all);
          if (definitions === undefined) return undefined;
          const bundle = bundler(definitions);
          const bundleInput = inputBundler(definitions);
          const request = createRequest(options);
          return {
            value: all
              .filter((op) => request.available(op, options.account))
              .map((operation) => describe(operation, bundle, bundleInput)),
          };
        }),
      ),
    summaries: () =>
      withRevision((manifest) =>
        Effect.gen(function* () {
          const all = yield* summariesFor(manifest);
          if (all === undefined) return undefined;
          const request = createRequest(options);
          return {
            value: all
              .filter((op) => request.available(op, options.account))
              .map((operation) => summarize(operation)),
          };
        }),
      ),
    describe: (name) =>
      withRevision((manifest) =>
        Effect.gen(function* () {
          const found = yield* operationFor(manifest, name);
          if (found === undefined) return undefined;
          if (found.value === undefined) return yield* leftOutFor(manifest, name);
          const operation = found.value;
          if (!createRequest(options).available(operation, options.account))
            return { value: undefined };
          const definitions = yield* definitionsFor(manifest, operation);
          if (definitions === undefined) return undefined;
          return { value: describe(operation, bundler(definitions), inputBundler(definitions)) };
        }),
      ),
  });
};

/** The settings `openapiToolNames` reads: the router's, without an account or cache. */
export type OpenapiToolNamesOptions = Omit<
  OpenapiSourceOptions,
  "cache" | "account" | "parameterDefaults" | "freshFor" | "staleFor"
>;

/**
 * The tools `liveOpenapiRouter` with the same options exposes, from the definition alone: no
 * account, cache or deployed version. Each tool says which `methods` and `oauth` entries expose it, so
 * an author can check the names a `withApprovals` policy matches before any account connects.
 * `skipped` lists only the operations the compiler left out and why. An operation no configured
 * `methods` or `oauth` entry can authorize is missing from `tools` and not listed in `skipped`.
 * `fetch` defaults to the global fetch.
 */
export const openapiToolNames = (options: OpenapiToolNamesOptions): Promise<OpenapiToolNames> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const source = yield* sourceDocument(options, {
        fetch: options.fetch ?? globalThis.fetch,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
      const compiled = yield* compileSource(options, source);
      const request = createRequest(options);
      const accounts = [
        ...Object.entries(options.methods).map(([method, bindings]) => ({
          method,
          fields: Object.fromEntries(bindings.map(({ field }) => [field, "placeholder"])),
        })),
        ...options.oauth.map((method) => ({ method, fields: { access_token: "placeholder" } })),
      ];
      const tools = compiled.operations.flatMap((op) => {
        const methods = accounts
          .filter((account) => request.available(op, account))
          .map((account) => account.method);
        const anonymous = request.available(op, undefined);
        return methods.length === 0 && !anonymous
          ? []
          : [
              {
                name: op.name,
                method: op.method,
                path: op.path,
                ...(op.operationId === undefined ? {} : { operationId: op.operationId }),
                kind: operationKind(options.kinds, op),
                public: anonymous,
                methods,
              },
            ];
      });
      return { tools, skipped: compiled.skipped };
    }),
    options.signal === undefined ? {} : { signal: options.signal },
  );
