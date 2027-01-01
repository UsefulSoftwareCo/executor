import { maxNesting, nestsWithin } from "../nesting.ts";
import {
  Clock,
  Data,
  Deferred,
  Duration,
  Effect,
  Fiber,
  JsonPointer,
  Predicate,
  Schema,
  Stream,
} from "effect";
import {
  FetchHttpClient,
  HttpClient,
  type HttpClientError,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http";
import { KeyValueStore } from "effect/persistence";
import { CORE_SCHEMA, load as loadYaml } from "js-yaml";
import * as Provider from "../../Provider.ts";
import * as CatalogStore from "../catalog-store.ts";
import { applyPatches, type Patch } from "./patches.ts";
import * as Provided from "./provided.ts";
import { compileOpenApiDocument } from "./copied/implementation/openapi-compile.ts";
import {
  bundler,
  parameterDefaultsInput,
  references,
  requestReading,
} from "./copied/implementation/openapi.ts";
import type { OpenapiOperation } from "./copied/contracts/openapi.ts";
import { JsonObject, type JsonValue } from "./copied/contracts/schema.ts";
import { parseUrl } from "../url.ts";

class PieceMissing extends Data.TaggedError("PieceMissing") {}

export class OpenapiLoadError extends Schema.TaggedError<OpenapiLoadError>()("OpenapiLoadError", {
  message: Schema.String,
  kind: Schema.Literals([
    "unauthorized",
    "forbidden",
    "rate_limited",
    "unavailable",
    "rejected",
    "failed",
  ]),
  detail: Schema.optionalKey(Schema.String),
}) {}

/**
 * One listed tool without its schemas, as the listing pages store it: what Executor's own
 * listing needs, and the input's {@link Provided.Fields}, so a provided value is placed without
 * reading the schemas. The schemas are built from the stored operation when asked for.
 */
export interface Summary {
  readonly name: string;
  readonly source: ReadonlyArray<string>;
  readonly description: string;
  readonly readOnly: boolean;
  readonly revision: string;
  readonly fields: Provided.Fields;
}

export interface ListedTool extends Summary {
  readonly inputSchema: JsonObject;
  readonly outputSchema?: JsonObject;
}

export interface Resolved {
  readonly operation: OpenapiOperation;
  readonly definitions: Readonly<Record<string, JsonObject>>;
  readonly revision: string;
}

interface StoredOperation {
  readonly operation: OpenapiOperation;
  readonly revision: string;
}

/**
 * How many definition buckets one call reads at once. Each read may take a database connection,
 * and a self-hosted Postgres pool is small, so a wave over a large document's buckets is spread
 * over this many reads rather than all at once.
 */
const definitionReads = 16;

const referencedBy = (operation: OpenapiOperation) => [
  ...references(operation.input as JsonValue),
  ...(operation.outputSchema === undefined ? [] : references(operation.outputSchema as JsonValue)),
  ...(operation.errorResponses ?? []).flatMap((error) => [
    ...references(error.schema as JsonValue),
  ]),
];

/**
 * Each operation's revision, from one set of definitions: the digest of the operation and of
 * the name and digest of every definition it reaches, so it changes exactly when either does.
 * Each definition is digested once, however many operations reach it.
 */
const revisionsOf = (definitions: Readonly<Record<string, JsonObject>>) => {
  const digests = new Map<string, string>();
  const direct = new Map<string, ReadonlySet<string>>();
  const digestOf = (name: string, definition: JsonObject) =>
    Effect.suspend(() => {
      const known = digests.get(name);
      if (known !== undefined) return Effect.succeed(known);
      return Effect.tap(CatalogStore.revisionOf(JSON.stringify(definition)), (digest) =>
        Effect.sync(() => digests.set(name, digest)),
      );
    });
  return (operation: OpenapiOperation) =>
    Effect.gen(function* () {
      const reached = new Set<string>();
      const pending = referencedBy(operation);
      for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
        if (reached.has(next) || !Object.hasOwn(definitions, next)) continue;
        const definition = definitions[next];
        if (definition === undefined) continue;
        reached.add(next);
        let names = direct.get(next);
        if (names === undefined) direct.set(next, (names = references(definition as JsonValue)));
        pending.push(...names);
      }
      const named: Array<readonly [string, string]> = [];
      for (const name of [...reached].toSorted())
        named.push([name, yield* digestOf(name, definitions[name] as JsonObject)]);
      return yield* CatalogStore.revisionOf(JSON.stringify([operation, named]));
    });
};

/**
 * The most JSON one listed schema may take, with the definitions it reaches bundled in. An
 * operation whose bundled output schema is larger is listed without one (an output schema is
 * optional, and a call still answers `structuredContent`); one whose bundled input schema is
 * larger is listed with each definition it reaches named instead of bundled, and as an object
 * when even that is too large. A call validates against the whole schema either way. The cap
 * bounds what one tool adds to a listing, however a document's references fan out.
 */
export const maxListedSchemaBytes = 256 * 1024;

const tooLargeNote = `Its schema is larger than ${maxListedSchemaBytes / 1024} KB, so it is not listed in full; the API's documentation describes it.`;

/**
 * The bundler and sizer for one set of definitions, shared by every tool built from it: each
 * definition's size and direct references are worked out once.
 */
const schemasOf = (definitions: Readonly<Record<string, JsonObject>>) => {
  const bundle = bundler(definitions);
  const request = requestReading(definitions);
  const bundleInput = bundler(definitions, request.definition);
  const sizes = new Map<string, number>();
  const direct = new Map<string, ReadonlySet<string>>();
  const sizeOf = (name: string, definition: JsonObject) => {
    let size = sizes.get(name);
    if (size === undefined) sizes.set(name, (size = JSON.stringify(definition).length));
    return size;
  };
  const bundledBytes = (schema: JsonObject) => {
    let total = JSON.stringify(schema).length;
    const reached = new Set<string>();
    const pending = [...references(schema as JsonValue)];
    for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
      if (reached.has(name) || !Object.hasOwn(definitions, name)) continue;
      const definition = definitions[name];
      if (definition === undefined) continue;
      reached.add(name);
      total += name.length + 4 + sizeOf(name, definition);
      if (total > maxListedSchemaBytes) return total;
      let names = direct.get(name);
      if (names === undefined) direct.set(name, (names = references(definition as JsonValue)));
      pending.push(...names);
    }
    return total;
  };
  const named = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(named);
    if (!isRecord(value)) return value;
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value))
      if (key !== "$ref" && key !== "$defs") out[key] = named(child);
    const ref = value["$ref"];
    if (typeof ref === "string" && ref.startsWith("#/$defs/")) {
      const name = referencePath(ref)?.[1] ?? ref;
      if (out["title"] === undefined) out["title"] = name;
      out["description"] =
        typeof out["description"] === "string"
          ? `${out["description"]} ${tooLargeNote}`
          : tooLargeNote;
    }
    return out;
  };
  return {
    /** The input schema, bundled within the cap, or with its definitions named, or an object. */
    input: (declared: JsonObject): JsonObject => {
      const schema = request.input(declared);
      if (bundledBytes(schema) <= maxListedSchemaBytes) return bundleInput(schema);
      const shallow = named(schema) as JsonObject;
      return JSON.stringify(shallow).length <= maxListedSchemaBytes
        ? shallow
        : { type: "object", description: tooLargeNote };
    },
    /** The output schema, bundled, or `undefined` past the cap. */
    output: (schema: JsonObject): JsonObject | undefined =>
      bundledBytes(schema) <= maxListedSchemaBytes ? bundle(schema) : undefined,
  };
};

/** A declared operation the compiler left out, and why: what a call to it by name answers. */
export interface LeftOut {
  readonly leftOut: {
    readonly method: string;
    readonly path: string;
    readonly code: string;
    readonly reason: string;
  };
}

export interface Config {
  readonly namespace: string;
  readonly source: { readonly url: string } | { readonly document: unknown };
  readonly allowedOrigin: string | ReadonlyArray<string>;
  readonly patches: ReadonlyArray<Patch>;
  readonly pathPrefix?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly freshFor: Duration.Duration;
  readonly staleFor: Duration.Duration;
  readonly listedName: (operation: OpenapiOperation) => string;
  readonly nameFor: (operationId: string | undefined, generated: string) => string;
  readonly sourceNames: (operation: OpenapiOperation) => ReadonlyArray<string>;
  readonly readOnly: (method: string) => boolean;
}

const maxDocumentBytes = 40_000_000;

const documentDeadline = Duration.seconds(60);

const followedStatuses = new Set([301, 302, 303, 307, 308]);

const maxDocumentRedirects = 3;

const recheckEvery = Duration.seconds(30);

const methods = ["get", "put", "post", "delete", "options", "head", "patch", "trace", "query"];

const objectOutput = (schema: JsonObject): JsonObject | undefined => {
  const defs = schema["$defs"];
  const resolved = (branch: unknown) => {
    if (!Predicate.isObject(branch) || Array.isArray(branch)) return undefined;
    const ref = (branch as JsonObject)["$ref"];
    if (typeof ref !== "string" || !ref.startsWith("#/$defs/")) return branch as JsonObject;
    const found =
      Predicate.isObject(defs) && !Array.isArray(defs)
        ? (defs as JsonObject)[ref.slice("#/$defs/".length)]
        : undefined;
    return Predicate.isObject(found) && !Array.isArray(found) ? (found as JsonObject) : undefined;
  };
  const anyOf = schema["anyOf"];
  const branches = Array.isArray(anyOf) ? anyOf : [schema];
  return branches.length > 0 && branches.every((branch) => resolved(branch)?.["type"] === "object")
    ? { ...schema, type: "object" }
    : undefined;
};

const streamingReason =
  "This operation streams its response as server-sent events, which one tool call cannot return.";

const maxOperations = 10_000;

const pathItemOf = (document: JsonObject, item: unknown) => {
  let current = item;
  for (let hop = 0; hop < 8 && isRecord(current) && typeof current["$ref"] === "string"; hop++) {
    const path = referencePath(current["$ref"]);
    if (path === undefined) return current;
    let node: unknown = document;
    for (const part of path) node = isRecord(node) ? node[part] : undefined;
    current = node;
  }
  return current;
};

const operationCount = (document: JsonObject) => {
  const paths = document["paths"];
  if (!isRecord(paths)) return 0;
  let count = 0;
  for (const raw of Object.values(paths)) {
    const item = pathItemOf(document, raw);
    if (!isRecord(item)) continue;
    for (const method of methods) if (isRecord(item[method])) count++;
    const additional = item["additionalOperations"];
    if (isRecord(additional))
      for (const operation of Object.values(additional)) if (isRecord(operation)) count++;
  }
  return count;
};

const maxReferenceSteps = 2_000_000;

const maxReferenceDepth = 256;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const referencePath = (ref: string): ReadonlyArray<string> | undefined => {
  if (!ref.startsWith("#")) return undefined;
  const strict = JsonPointer.parseUriFragment(ref);
  if (strict !== undefined) return strict;
  const pointer = ref.slice(1);
  if (pointer === "") return [];
  return pointer.startsWith("/")
    ? pointer.slice(1).split("/").map(JsonPointer.unescapeToken)
    : undefined;
};

const referenceExpansion = (document: JsonObject): string | undefined => {
  const components = isRecord(document["components"]) ? document["components"] : {};
  const scope: Record<string, unknown> = {
    ...document,
    components: { ...components, schemas: {} },
  };
  const target = (ref: string) => {
    const path = referencePath(ref);
    if (path === undefined) return undefined;
    let node: unknown = scope;
    for (const part of path) {
      node = isRecord(node)
        ? Object.hasOwn(node, part)
          ? node[part]
          : undefined
        : Array.isArray(node)
          ? node[Number(part)]
          : undefined;
      if (node === undefined) return undefined;
    }
    return isRecord(node) ? node : undefined;
  };
  const active = new Set<string>();
  let steps = 0;
  const walk = (value: unknown, depth: number): string | undefined => {
    steps++;
    if (steps > maxReferenceSteps)
      return `the document's references expand past ${maxReferenceSteps.toLocaleString("en-US")} objects`;
    if (depth > maxReferenceDepth)
      return `the document's references expand past ${maxReferenceDepth} levels of nesting`;
    if (Array.isArray(value)) {
      for (const item of value) {
        const refused = walk(item, depth + 1);
        if (refused !== undefined) return refused;
      }
      return undefined;
    }
    if (!isRecord(value)) return undefined;
    const ref = value["$ref"];
    const found = typeof ref === "string" && !active.has(ref) ? target(ref) : undefined;
    if (typeof ref === "string" && found !== undefined) {
      active.add(ref);
      const refused = walk(found, depth + 1);
      active.delete(ref);
      if (refused !== undefined) return refused;
    }
    for (const [key, child] of Object.entries(value)) {
      if (key === "$ref" || key === "schema" || key === "example" || key.startsWith("x-")) continue;
      const refused = walk(child, depth + 1);
      if (refused !== undefined) return refused;
    }
    return undefined;
  };
  return walk(scope, 0);
};

const operationIds = (document: JsonObject) => {
  const found = new Map<string, string>();
  const paths = document["paths"];
  if (!Predicate.isObject(paths) || Array.isArray(paths)) return found;
  for (const [path, item] of Object.entries(paths)) {
    if (!Predicate.isObject(item) || Array.isArray(item)) continue;
    for (const method of methods) {
      const operation = (item as Record<string, unknown>)[method];
      if (
        Predicate.isObject(operation) &&
        !Array.isArray(operation) &&
        typeof (operation as Record<string, unknown>)["operationId"] === "string"
      )
        found.set(
          `${method.toUpperCase()} ${path}`,
          (operation as Record<string, unknown>)["operationId"] as string,
        );
    }
  }
  return found;
};

const compiledSummary: Readonly<Record<string, string>> = {
  openapi_version:
    "the document's OpenAPI version is not one Executor imports (Swagger 2.0, or OpenAPI 3.0, 3.1 or 3.2)",
  invalid_document: "the document is not a valid OpenAPI document",
  no_operations: "the document declares no operations",
  no_supported_operations:
    "none of the document's operations can be imported, on allowedOrigin or at all",
  external_reference: "the document has a reference Executor cannot follow",
  missing_component: "the document has a reference Executor cannot follow",
  schema_reference: "the document has a reference Executor cannot follow",
  circular_reference: "the document has a reference Executor cannot follow",
};

const compiledFailure = (error: { readonly code?: unknown; readonly message?: unknown }) => {
  const code = typeof error.code === "string" ? error.code : "unknown";
  return new OpenapiLoadError({
    kind: "failed",
    message: compiledSummary[code] ?? `the document could not be compiled (${code})`,
    detail: String(error.message),
  });
};

const describeError = (error: unknown) =>
  error instanceof OpenapiLoadError
    ? error
    : Predicate.isTagged(error, "OpenapiCompileError")
      ? compiledFailure(error as { readonly code?: unknown; readonly message?: unknown })
      : new OpenapiLoadError({
          kind: Predicate.isTagged(error, "KeyValueStoreError") ? "unavailable" : "failed",
          message: Predicate.isTagged(error, "KeyValueStoreError")
            ? "the app's key-value store failed"
            : "the document is not a JSON or YAML object",
        });

const tooDeep = () =>
  new OpenapiLoadError({
    message: `the document nests deeper than ${maxNesting} levels`,
    kind: "failed",
  });

const maxExpandedBytes = 100_000_000;

const expandedBytes = (root: unknown) => {
  const sizes = new Map<object, number>();
  const strings = new Map<string, number>();
  const size = (value: unknown): number => {
    if (typeof value === "string") {
      const known = strings.get(value);
      if (known !== undefined) return known;
      const written = new Blob([JSON.stringify(value)]).size;
      strings.set(value, written);
      return written;
    }
    if (typeof value !== "object" || value === null) return 8;
    const known = sizes.get(value);
    if (known !== undefined) return known;
    let total = 2;
    for (const [key, child] of Array.isArray(value)
      ? value.map((item) => ["", item] as const)
      : Object.entries(value)) {
      total += key.length + 4 + size(child);
      if (total > maxExpandedBytes) break;
    }
    sizes.set(value, total);
    return total;
  };
  return size(root);
};

const yamlTree = (text: string) => {
  const value: unknown = loadYaml(text, { schema: CORE_SCHEMA });
  if (!nestsWithin(value)) throw tooDeep();
  if (expandedBytes(value) > maxExpandedBytes)
    throw new OpenapiLoadError({
      message: "the YAML document expands past 100 MB through its aliases",
      kind: "failed",
    });
  return JSON.parse(JSON.stringify(value));
};

const jsonTree = (text: string): unknown => {
  const value: unknown = JSON.parse(text);
  if (!nestsWithin(value)) throw tooDeep();
  return value;
};

const parsed = (text: string) =>
  Effect.try({
    try: () =>
      Schema.decodeUnknownSync(JsonObject)(
        text.trimStart().startsWith("{") ? jsonTree(text) : yamlTree(text),
      ),
    catch: describeError,
  });

/**
 * The compiled document of one part, kept in the app's `KeyValueStore`: summary pages for a
 * listing, schema-free ({@link Summary}), and operations and definitions in hash buckets, so a
 * call or a describe reads only its own operation and the definitions it reaches, and builds
 * its schemas then. A `{ document }` source is compiled once per document and kept until the
 * document or the compile's settings change. A `{ url }` source follows `CatalogStore.kept`: a
 * listing past `freshFor` answers the stored copy and reloads it in the background, and serves
 * that copy for `staleFor` while reloading fails, backing off between attempts. A call uses
 * whatever is stored.
 */
const CATALOG_LAYOUT =
  "names resolved across every operation, relative servers against the document, operation revisions, schema-free summaries, callable operations, bodies left out of GET, 7";

/** One load several requests wait on, run apart from all of them. */
interface SharedLoad {
  readonly done: Deferred.Deferred<CatalogStore.Pointer, OpenapiLoadError>;
  waiting: number;
  fiber?: Fiber.Fiber<CatalogStore.Pointer, OpenapiLoadError>;
}

export const make = (config: Config) => {
  const state: {
    revision?: string;
    /** Loads in flight, apart for each `KeyValueStore`, as each copy of the app has its own. */
    readonly running: WeakMap<object, Map<string, SharedLoad>>;
    rechecked?: { readonly started: number; running: boolean };
  } = { running: new WeakMap() };
  /**
   * `work` run once for every request that asks for `key` of `store` while it runs. It runs in
   * its own fiber, so a request that stops waiting (its caller went away) never ends it for the
   * others; only when every request waiting on it has stopped is it interrupted.
   */
  const once = <R>(
    store: KeyValueStore.KeyValueStore,
    key: string,
    work: Effect.Effect<CatalogStore.Pointer, OpenapiLoadError, R>,
  ): Effect.Effect<CatalogStore.Pointer, OpenapiLoadError, R> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        let running = state.running.get(store);
        if (running === undefined) state.running.set(store, (running = new Map()));
        const loads = running;
        let load = loads.get(key);
        if (load === undefined) {
          const started: SharedLoad = {
            done: Deferred.makeUnsafe<CatalogStore.Pointer, OpenapiLoadError>(),
            waiting: 0,
          };
          load = started;
          loads.set(key, started);
          started.fiber = yield* work.pipe(
            Effect.onExit((exit) =>
              Effect.andThen(
                Effect.sync(() => {
                  if (loads.get(key) === started) loads.delete(key);
                }),
                Deferred.done(started.done, exit),
              ),
            ),
            Effect.forkDetach({ startImmediately: false }),
          );
        }
        const joined = load;
        joined.waiting++;
        return yield* restore(Deferred.await(joined.done)).pipe(
          Effect.onExit(() =>
            Effect.suspend(() => {
              joined.waiting--;
              if (
                joined.waiting > 0 ||
                joined.fiber === undefined ||
                Deferred.isDoneUnsafe(joined.done)
              )
                return Effect.void;
              if (loads.get(key) === joined) loads.delete(key);
              return Effect.asVoid(Effect.forkDetach(Fiber.interrupt(joined.fiber)));
            }),
          ),
        );
      }),
    );
  const documentRevision = Effect.suspend(() =>
    state.revision !== undefined
      ? Effect.succeed(state.revision)
      : "document" in config.source && !nestsWithin(config.source.document)
        ? Effect.fail(tooDeep())
        : Effect.suspend(() => {
            const text = JSON.stringify(
              "document" in config.source ? config.source.document : null,
            );
            if (new Blob([text]).size > maxDocumentBytes)
              return Effect.fail(
                new OpenapiLoadError({
                  message: "the document is larger than 40 MB",
                  kind: "failed",
                }),
              );
            return Effect.map(revisionOf(text), (revision) => {
              state.revision = revision;
              return revision;
            });
          }),
  );
  const settings = JSON.stringify([
    CATALOG_LAYOUT,
    config.allowedOrigin,
    config.patches,
    config.pathPrefix ?? null,
    config.baseUrl ?? null,
  ]);
  const revisionOf = (text: string) => CatalogStore.revisionOf(`${settings}\n${text}`);
  const identity = JSON.stringify([settings, "url" in config.source ? config.source.url : null]);
  const publicNames = (
    entries: ReadonlyArray<{
      readonly operationId: string | undefined;
      readonly generated: string;
    }>,
  ) => {
    const own = entries.map((entry) => config.nameFor(entry.operationId, entry.generated));
    const claims = new Map<string, number>();
    for (const name of own) claims.set(name, (claims.get(name) ?? 0) + 1);
    const taken = new Set<string>();
    return entries.map((entry, index) => {
      const wanted =
        (claims.get(own[index] ?? "") ?? 0) > 1
          ? config.nameFor(undefined, entry.generated)
          : (own[index] ?? entry.generated);
      let name = wanted;
      for (let suffix = 2; taken.has(name); suffix++) name = `${wanted}_${suffix}`;
      taken.add(name);
      return name;
    });
  };
  const summaryOf = (
    operation: OpenapiOperation,
    definitions: Readonly<Record<string, JsonObject>>,
    name: string,
    revision: string,
  ): Summary => ({
    name,
    source: config.sourceNames(operation),
    description: operation.description || name,
    readOnly: config.readOnly(operation.method),
    revision,
    fields: Provided.fieldsOf(parameterDefaultsInput(operation, undefined, true), definitions),
  });
  /** Builds tools whole from their operations, sharing the work on `definitions` between them. */
  const builderOf = (definitions: Readonly<Record<string, JsonObject>>) => {
    const schemas = schemasOf(definitions);
    return (operation: OpenapiOperation, summary: Summary): ListedTool => {
      const bundledOutput =
        operation.outputSchema === undefined ? undefined : schemas.output(operation.outputSchema);
      const output = bundledOutput === undefined ? undefined : objectOutput(bundledOutput);
      return {
        ...summary,
        inputSchema: schemas.input(parameterDefaultsInput(operation, undefined, true)),
        ...(output === undefined ? {} : { outputSchema: output }),
      };
    };
  };
  /** One tool whole, from its operation and the definitions it reaches. */
  const listedOf = (
    operation: OpenapiOperation,
    definitions: Readonly<Record<string, JsonObject>>,
    name: string,
    revision: string,
  ): ListedTool =>
    builderOf(definitions)(operation, summaryOf(operation, definitions, name, revision));
  const compile = (input: JsonObject, documentUrl: string | undefined) =>
    Effect.gen(function* () {
      const patched = applyPatches(input, config.patches);
      if ("refused" in patched)
        return yield* new OpenapiLoadError({
          message: `the patch ${patched.refused.op} ${patched.refused.path} does not apply to the document`,
          kind: "failed",
        });
      const declaredCount = operationCount(patched.document);
      if (declaredCount > maxOperations)
        return yield* new OpenapiLoadError({
          message: `the document declares ${declaredCount.toLocaleString("en-US")} operations, more than the ${maxOperations.toLocaleString("en-US")} one part may list`,
          kind: "failed",
        });
      const expansion = referenceExpansion(patched.document);
      if (expansion !== undefined)
        return yield* new OpenapiLoadError({ message: expansion, kind: "failed" });
      const declared = operationIds(patched.document);
      const output = yield* compileOpenApiDocument(
        {
          name: "API",
          ...(documentUrl === undefined ? {} : { connectUrl: documentUrl }),
        },
        patched.document,
        {
          allowedOrigin: config.allowedOrigin,
          ...(config.pathPrefix === undefined ? {} : { pathPrefix: config.pathPrefix }),
          ...(config.baseUrl === undefined ? {} : { baseUrl: config.baseUrl }),
        },
      );
      const callable = output.operations.filter((operation) => operation.streaming !== true);
      const streaming = output.operations.filter((operation) => operation.streaming === true);
      const names = publicNames([
        ...callable.map((operation) => ({
          operationId: operation.operationId,
          generated: operation.name,
        })),
        ...streaming.map((operation) => ({
          operationId: operation.operationId,
          generated: operation.name,
        })),
        ...output.skipped.map((operation) => ({
          operationId: declared.get(`${operation.method.toUpperCase()} ${operation.path}`),
          generated: operation.name,
        })),
      ]);
      const nameAt = (index: number) => names[index] ?? "";
      const revisions = yield* Effect.forEach(callable, revisionsOf(output.definitions));
      const revisionAt = (index: number) => revisions[index] ?? "";
      const listed: Array<Summary> = callable.map((operation, index) =>
        summaryOf(operation, output.definitions, nameAt(index), revisionAt(index)),
      );
      const skipped = [
        ...streaming.map(
          (operation, index) =>
            [
              nameAt(callable.length + index),
              {
                method: operation.method,
                path: operation.path,
                code: "event_stream",
                reason: streamingReason,
              },
            ] as const,
        ),
        ...output.skipped.map(
          (operation, index) =>
            [
              nameAt(callable.length + streaming.length + index),
              {
                method: operation.method,
                path: operation.path,
                code: operation.code,
                reason: operation.reason,
              },
            ] as const,
        ),
      ];
      return {
        summaries: CatalogStore.paginate(listed),
        operations: CatalogStore.bucketize(
          callable.map(
            (operation, index) =>
              [
                nameAt(index),
                { operation, revision: revisionAt(index) } satisfies StoredOperation,
              ] as const,
          ),
        ),
        definitions: CatalogStore.bucketize(Object.entries(output.definitions)),
        skipped: skipped.length === 0 ? [] : CatalogStore.bucketize(skipped),
      };
    });
  const answered = (
    url: string,
    hops: number,
  ): Effect.Effect<
    {
      readonly response: HttpClientResponse.HttpClientResponse;
      readonly url: string;
    },
    OpenapiLoadError | HttpClientError.HttpClientError,
    HttpClient.HttpClient
  > =>
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const response = yield* client.execute(HttpClientRequest.get(url)).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, {
          redirect: "manual",
        }),
      );
      const location = response.headers["location"];
      if (!followedStatuses.has(response.status) || location === undefined)
        return { response, url };
      const target = parseUrl(location, url);
      if (target === null || target.origin !== new URL(url).origin)
        return yield* new OpenapiLoadError({
          message: "the document's address redirected to another origin, which is not followed",
          detail: `it redirected to ${target?.origin ?? "an invalid address"}`,
          kind: "failed",
        });
      if (hops >= maxDocumentRedirects)
        return yield* new OpenapiLoadError({
          message: `the document's address redirected more than ${maxDocumentRedirects} times`,
          kind: "failed",
        });
      return yield* answered(target.href, hops + 1);
    });
  const download = (url: string) =>
    Effect.gen(function* () {
      const found = yield* answered(url, 0);
      const { response } = found;
      if (response.status < 200 || response.status >= 300)
        return yield* new OpenapiLoadError({
          message: `the document's address answered ${response.status}`,
          kind: Provider.statusKind(response) ?? "failed",
        });
      const chunks = yield* response.stream.pipe(
        Stream.mapError(
          () =>
            new OpenapiLoadError({
              message: "the document could not be read",
              kind: "unavailable",
            }),
        ),
        Stream.limitBytes(maxDocumentBytes, () =>
          Stream.fail(
            new OpenapiLoadError({
              message: "the document is larger than 40 MB",
              kind: "failed",
            }),
          ),
        ),
        Stream.runCollect,
      );
      const decoder = new TextDecoder();
      return {
        url: found.url,
        text:
          chunks.map((chunk) => decoder.decode(chunk, { stream: true })).join("") +
          decoder.decode(),
      };
    }).pipe(
      Effect.timeoutOrElse({
        duration: documentDeadline,
        orElse: () =>
          Effect.fail(
            new OpenapiLoadError({
              message: `the document's address did not finish answering within ${Duration.format(documentDeadline)}`,
              kind: "unavailable",
            }),
          ),
      }),
      Effect.mapError((error) =>
        error instanceof OpenapiLoadError
          ? error
          : new OpenapiLoadError({
              message: "the document's address could not be reached",
              kind: "unavailable",
            }),
      ),
    );
  return Effect.gen(function* () {
    const kv = yield* KeyValueStore.KeyValueStore;
    const store = yield* CatalogStore.make(config.namespace);
    const publish = (revision: string, document: JsonObject, documentUrl?: string) =>
      Effect.flatMap(compile(document, documentUrl), (pieces) =>
        store.publish(revision, pieces, identity),
      );
    const reload = (stored: CatalogStore.Pointer | undefined, url: string) =>
      once(
        kv,
        `url:${url}`,
        Effect.gen(function* () {
          const found = yield* download(url);
          const revision = yield* revisionOf(`${found.url}\n${found.text}`);
          if (stored?.revision === revision && stored.meta === identity)
            return yield* store.touch(stored);
          return yield* publish(revision, yield* parsed(found.text), found.url);
        }).pipe(Effect.mapError(describeError)),
      );
    const current = (waits: boolean) =>
      Effect.gen(function* () {
        const stored = yield* store.pointer;
        if ("document" in config.source) {
          const revision = yield* documentRevision;
          if (stored?.revision === revision) return stored;
          const document = config.source.document;
          return yield* once(
            kv,
            `document:${revision}`,
            Schema.decodeUnknownEffect(JsonObject)(JSON.parse(JSON.stringify(document))).pipe(
              Effect.flatMap((decoded) => publish(revision, decoded)),
              Effect.mapError(describeError),
            ),
          );
        }
        const { url } = config.source;
        return yield* CatalogStore.kept(stored?.meta === identity ? stored : undefined, {
          freshFor: config.freshFor,
          staleFor: config.staleFor,
          waits,
          background: true,
          refresh: (kept) => reload(kept, url),
          failed: (error) =>
            `OpenApi.tools: reloading ${url} failed, so the stored copy is used: ${error.message}`,
          noteFailure: (kept, failure) => store.failed(kept, failure),
          begin: (kept, failure) => store.begin(kept, failure),
        });
      }).pipe(Effect.mapError(describeError));
    const piece = <A>(pointer: CatalogStore.Pointer, kind: string, index: number) =>
      Effect.flatMap(store.piece(pointer.revision, kind, index), (value) =>
        value === undefined ? Effect.fail(new PieceMissing()) : Effect.succeed(value as A),
      );
    const readAt = <A, E>(
      pointer: CatalogStore.Pointer,
      read: (pointer: CatalogStore.Pointer) => Effect.Effect<A, E | PieceMissing>,
    ) =>
      read(pointer).pipe(
        Effect.catchTag("PieceMissing", () =>
          Effect.flatMap(store.pointer, (now) =>
            now !== undefined && now.revision !== pointer.revision && now.meta === identity
              ? read(now)
              : Effect.fail(new PieceMissing()),
          ),
        ),
        Effect.catchTag("PieceMissing", () =>
          Effect.fail(
            new OpenapiLoadError({
              message: "the app's stored copy of the document is missing a piece",
              kind: "unavailable",
            }),
          ),
        ),
      );
    const every = <A>(held: CatalogStore.Pointer, kind: string) =>
      Effect.gen(function* () {
        const pieces: Array<A> = [];
        for (let index = 0; index < (held.pieces[kind] ?? 0); index++)
          pieces.push(yield* piece<A>(held, kind, index));
        return pieces;
      });
    const summariesIn = (held: CatalogStore.Pointer) =>
      Effect.map(every<ReadonlyArray<Summary>>(held, "summaries"), (pages) => pages.flat());
    /** Every listed tool without its schemas: the summary pages alone. */
    const summaries = Effect.flatMap(current(true), (pointer) => readAt(pointer, summariesIn)).pipe(
      Effect.mapError(describeError),
    );
    /**
     * Every listed tool whole: the summary pages, every operation and every definition read
     * once, and each tool's schemas built from them within {@link maxListedSchemaBytes}.
     */
    const listed = Effect.flatMap(current(true), (pointer) =>
      readAt(pointer, (held) =>
        Effect.gen(function* () {
          const listing = yield* summariesIn(held);
          const operations: Record<string, StoredOperation> = Object.assign(
            {},
            ...(yield* every<Record<string, StoredOperation>>(held, "operations")),
          );
          const definitions: Record<string, JsonObject> = Object.assign(
            {},
            ...(yield* every<Record<string, JsonObject>>(held, "definitions")),
          );
          const build = builderOf(definitions);
          return listing.flatMap((summary) => {
            const stored = Object.hasOwn(operations, summary.name)
              ? operations[summary.name]
              : undefined;
            return stored === undefined ? [] : [build(stored.operation, summary)];
          });
        }),
      ),
    ).pipe(Effect.mapError(describeError));
    const named = <A>(pointer: CatalogStore.Pointer, kind: string, name: string) =>
      Effect.gen(function* () {
        const count = pointer.pieces[kind] ?? 0;
        if (count === 0) return undefined;
        const bucket: Record<string, A> | undefined = yield* piece<Record<string, A>>(
          pointer,
          kind,
          CatalogStore.bucketOf(name, count),
        );
        return bucket !== undefined && Object.hasOwn(bucket, name) ? bucket[name] : undefined;
      });
    const resolveIn = (pointer: CatalogStore.Pointer, name: string) =>
      Effect.gen(function* (): Effect.fn.Return<
        Resolved | LeftOut | undefined,
        KeyValueStore.KeyValueStoreError | PieceMissing
      > {
        const count = (kind: string) => pointer.pieces[kind] ?? 0;
        const stored = yield* named<StoredOperation>(pointer, "operations", name);
        if (stored === undefined) {
          const leftOut = yield* named<LeftOut["leftOut"]>(pointer, "skipped", name);
          return leftOut === undefined ? undefined : { leftOut };
        }
        const found = stored.operation;
        const definitions: Record<string, JsonObject> = {};
        const buckets = count("definitions");
        if (buckets > 0) {
          const visited = new Set<string>();
          let frontier = referencedBy(found);
          while (frontier.length > 0) {
            const wanted = new Map<number, string[]>();
            for (const name of frontier) {
              if (visited.has(name)) continue;
              visited.add(name);
              const bucket = CatalogStore.bucketOf(name, buckets);
              const names = wanted.get(bucket);
              if (names === undefined) wanted.set(bucket, [name]);
              else names.push(name);
            }
            frontier = [];
            if (wanted.size === 0) break;
            const read = yield* Effect.forEach(
              [...wanted],
              ([bucket, names]) =>
                Effect.map(
                  piece<Record<string, JsonObject>>(pointer, "definitions", bucket),
                  (held) => [names, held] as const,
                ),
              { concurrency: definitionReads },
            );
            for (const [names, held] of read)
              for (const name of names) {
                const definition =
                  held !== undefined && Object.hasOwn(held, name) ? held[name] : undefined;
                if (definition === undefined) continue;
                definitions[name] = definition;
                frontier.push(...references(definition as JsonValue));
              }
          }
        }
        return { operation: found, definitions, revision: stored.revision } satisfies Resolved;
      });
    const operation = (name: string) =>
      Effect.flatMap(current(false), (pointer) =>
        readAt(pointer, (held) => resolveIn(held, name)),
      ).pipe(Effect.mapError(describeError));
    const recheck = (name: string) =>
      Effect.gen(function* () {
        if (!("url" in config.source)) return true;
        const { url } = config.source;
        const now = yield* Clock.currentTimeMillis;
        const last = state.rechecked;
        if (
          last !== undefined &&
          (last.running || now - last.started < Duration.toMillis(recheckEvery))
        )
          return true;
        const owned = { started: now, running: true };
        state.rechecked = owned;
        return yield* Effect.flatMap(store.pointer, (stored) => reload(stored, url)).pipe(
          Effect.flatMap((pointer) => readAt(pointer, (held) => resolveIn(held, name))),
          Effect.map((resolved) => resolved !== undefined && !("leftOut" in resolved)),
          Effect.orElseSucceed(() => true),
          Effect.ensuring(
            Effect.sync(() => {
              owned.running = false;
            }),
          ),
        );
      });
    return { summaries, listed, operation, recheck, listedOf };
  });
};

export type Stored = Effect.Success<ReturnType<typeof make>>;
export type StoredRequirements = KeyValueStore.KeyValueStore | HttpClient.HttpClient;
