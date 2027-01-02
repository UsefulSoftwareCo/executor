import { CodeMode, Namespace, Tool, ToolError, toolError } from "@opencode-ai/codemode";
import { parse, tokTypes, tokenizer, type Token } from "acorn";
import {
  Json,
  AppSlug,
  JsonObject,
  RecordApprovalKind,
  routerFailure,
  approvalRequired,
  ToolListingTimedOut,
  ToolNotFound,
  ToolSearchStale,
  ToolSearchAccountsNotLinked,
  ToolSearchListPartial,
  ToolSearchPartUnavailable,
  ToolSearchUnavailable,
  resolveLinkedAccounts,
  AccountChoiceUnsupported,
  deployedFormats,
  type App,
  type AppAccounts,
  type AppId,
  type Cursor,
  ToolName,
  type VersionId,
  type SearchableTools,
  type Tool as AppTool,
  type ToolRouter,
  type ToolSearchItem,
  type ToolSearchListing,
  type ToolSearchScope,
  type ToolSearchTarget,
} from "@executor-js/sdk/core";
import { PagingStalled, pageProgress } from "@executor-js/utils/paging";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  JsonPointer,
  Option,
  Result,
  Schema,
  Semaphore,
} from "effect";
import {
  diagnostic,
  diagnosticSummary,
  executionDiagnostic,
  failureDetail,
  failureReference,
  reportFailure,
  type FailureSite,
} from "./diagnostics.ts";
import { type HeldResults, makeHeldResults } from "./held-results.ts";
import { measuredSize, type ResultSize } from "./result-room.ts";
import { bestNamed, nearest } from "./suggestions.ts";
import { builtinToolNames } from "./tool-surface.ts";
import { truncateWholeCharacters as cut } from "./truncate.ts";
import { withOperationSpan } from "./telemetry.ts";
import type { McpAppAccounts } from "../contracts/targets.ts";
import {
  ExpectedAppSlug,
  SlugHintStale,
  ToolCallRecorded,
  type AppOnly,
  type LostQuestion,
  type McpBackend,
  type PerTool,
} from "../contracts/backend.ts";
import { accountSummary, accountsKey, discoveryAccounts, requirementsToLink } from "./accounts.ts";
import {
  AppAccountRequired,
  CallInput,
  callLogNote,
  CallRequest,
  CatalogUnavailable,
  type CallLog,
  type CallOutcome,
  type ExecuteResult,
  AppDiscoveryTimedOut,
  defaultMcpRuntimeLimits,
  defaultSearchLimits,
  DescribeInput,
  DescribeResult,
  SearchInput,
  SearchResult,
  SearchItem,
  searchPageBytes,
  type McpLimits,
  type SearchNamespace,
  type McpToolCall,
  type UnavailableApp,
} from "../contracts/execute.ts";

type Catalog = Record<string, Record<string, Tool.Tool>>;

const annotations = new Set([
  "description",
  "title",
  "default",
  "examples",
  "deprecated",
  "readOnly",
  "writeOnly",
]);
const nullConstraints = new Set([
  "$ref",
  "$defs",
  "definitions",
  "const",
  "enum",
  "not",
  "allOf",
  "anyOf",
  "oneOf",
  "if",
  "then",
  "else",
]);
const isNullSchema = (schema: Tool.JsonSchema) =>
  schema.type === "null" && Object.keys(schema).length === 1;

function documentedNullable(schema: Tool.JsonSchema): Tool.JsonSchema {
  const { anyOf, oneOf, ...rest } = schema;
  const members = anyOf === undefined ? oneOf : oneOf === undefined ? anyOf : undefined;
  if (members?.length !== 2 || !members.some(isNullSchema)) return schema;
  const value = members.find((member) => !isNullSchema(member));
  if (
    value === undefined ||
    typeof value.type !== "string" ||
    value.type === "null" ||
    Object.keys(value).some((key) => nullConstraints.has(key)) ||
    !Object.keys(rest).every((key) => annotations.has(key))
  )
    return schema;
  return { ...value, ...rest, type: [value.type, "null"] };
}

function documentedAllOf(schema: Tool.JsonSchema): Tool.JsonSchema {
  const { allOf, ...rest } = schema;
  if (!allOf) return schema;
  let merged: Tool.JsonSchema = rest;
  const kept: Array<Tool.JsonSchema> = [];
  for (const member of allOf) {
    const keys = Object.keys(member);
    if (keys.length > 0 && keys.every((key) => annotations.has(key) && !Object.hasOwn(merged, key)))
      merged = { ...merged, ...member };
    else kept.push(member);
  }
  return kept.length === 0 ? merged : { ...merged, allOf: kept };
}
const documented = (schema: Tool.JsonSchema) => documentedNullable(documentedAllOf(schema));

const jsonMediaType = /^[\w.!#$&^-]+\/(?:[\w.!#$&^-]+\+)?json\s*(?:;|$)/i;

type RenderTypeScript = (schema: Tool.JsonSchema) => string | undefined;

const objectOrEmpty = <A extends object>(value: A): A | Record<string, never> =>
  typeof value === "object" && value !== null ? value : {};

function jsonTextDocumented(
  schema: Tool.JsonSchema,
  renderType: RenderTypeScript,
): Tool.JsonSchema | undefined {
  if (
    typeof schema !== "object" ||
    !("contentMediaType" in schema) ||
    ("contentEncoding" in schema && schema.contentEncoding !== "identity") ||
    typeof schema.contentMediaType !== "string" ||
    !jsonMediaType.test(schema.contentMediaType)
  )
    return undefined;
  const content =
    "contentSchema" in schema && Schema.is(JsonObject)(schema.contentSchema)
      ? renderType(renderableSchema(schema.contentSchema, renderType))
      : "unknown";
  if (content === undefined) return undefined;
  const shape = content === "unknown" ? "" : ` of ${content}`;
  const note = `JSON text${shape}. Pass JSON.stringify(value).`;
  return {
    ...schema,
    description: schema.description === undefined ? note : `${schema.description}\n${note}`,
  };
}

const decodedPointer = (pointer: string) =>
  Option.getOrElse(Option.liftThrowable(decodeURIComponent)(pointer), () => pointer);

type JsonRecord = Readonly<Record<string, unknown>>;
const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const mapValues = (value: unknown, change: (item: unknown) => unknown) =>
  isRecord(value)
    ? Object.fromEntries(Object.entries(value).map(([name, item]) => [name, change(item)]))
    : value;

const definitionKeywords = ["$defs", "definitions"] as const;
const definitionsOf = (schema: JsonRecord) =>
  definitionKeywords.flatMap((keyword) => {
    const definitions = schema[keyword];
    return isRecord(definitions)
      ? Object.entries(definitions).map(([name, definition]) => ({
          path: `#/${keyword}/${JsonPointer.escapeToken(name)}`,
          definition,
        }))
      : [];
  });
const schemasByName = new Set([
  ...definitionKeywords,
  "properties",
  "patternProperties",
  "dependentSchemas",
  "dependencies",
]);
const nestedSchemas = new Set([
  "allOf",
  "anyOf",
  "oneOf",
  "prefixItems",
  "items",
  "additionalItems",
  "unevaluatedItems",
  "contains",
  "additionalProperties",
  "unevaluatedProperties",
  "propertyNames",
  "not",
  "if",
  "then",
  "else",
]);

const separateDefinitions = (
  schema: JsonRecord,
  pointer: string,
  moved: Map<string, unknown>,
  prefix: string,
) => {
  const own = definitionsOf(schema).map((each, index) => ({
    ...each,
    name: `${prefix}${moved.size + index}`,
  }));
  const names = new Map(own.map(({ path, name }) => [`${pointer}${path.slice(1)}`, name]));
  let relocated = "$defs" in schema;
  const separate = (reference: string) => {
    const name = names.get(decodedPointer(reference));
    return name === undefined ? reference : `#/$defs/${name}`;
  };
  const embeddedReference = (reference: string, nearer: ReadonlySet<string>) => {
    if (!definitionKeywords.some((keyword) => reference.startsWith(`#/${keyword}/`)))
      return reference;
    return (
      [decodedPointer(reference), reference].find((path) => nearer.has(path)) ??
      separate(`${pointer}${reference.slice(1)}`)
    );
  };
  const rewritten = (value: unknown, outer?: ReadonlySet<string>): unknown => {
    if (Array.isArray(value)) return value.map((item) => rewritten(item, outer));
    if (!isRecord(value)) return value;
    const nearer = outer && new Set([...outer, ...definitionsOf(value).map(({ path }) => path)]);
    const rewrite = (item: unknown) => rewritten(item, nearer);
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => {
        if (key === "$ref" && typeof item === "string") {
          if (nearer) return [key, embeddedReference(item, nearer)];
          relocated ||= item.startsWith(`${pointer}/`);
          return [key, separate(item)];
        }
        if (key === "contentSchema") return [key, rewritten(item, new Set())];
        if (schemasByName.has(key)) return [key, mapValues(item, rewrite)];
        return [key, nestedSchemas.has(key) ? rewrite(item) : item];
      }),
    );
  };
  const separated = own.map(({ definition, name }) => [name, rewritten(definition)] as const);
  const { $defs: _, definitions, ...rest } = schema;
  const renamed = rewritten(rest);
  if (!relocated) return schema;
  for (const [name, definition] of separated) moved.set(name, definition);
  return isRecord(renamed) && definitions !== undefined ? { ...renamed, definitions } : renamed;
};

const AccountChoice = Schema.Union([
  Schema.Struct({ type: Schema.Literal("string"), const: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("string"),
    enum: Schema.Array(Schema.String).check(Schema.isMinLength(2)),
  }),
]);
const TakesAccount = Schema.Struct({
  type: Schema.Literal("object"),
  $defs: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Unknown).check(Schema.isMinProperties(1)),
  ),
  anyOf: Schema.NonEmptyArray(
    Schema.Struct({
      type: Schema.Literal("object"),
      properties: Schema.Struct({
        accountId: AccountChoice,
        input: Schema.Record(Schema.String, Schema.Unknown),
      }),
      required: Schema.Tuple([Schema.Literal("accountId"), Schema.Literal("input")]),
    }),
  ),
});
const decodeTakesAccount = Schema.decodeUnknownOption(TakesAccount, { onExcessProperty: "error" });
const takesAccount = (schema: Tool.JsonSchema) =>
  Option.exists(decodeTakesAccount(schema), ({ anyOf }) => {
    const ids = anyOf.flatMap(({ properties: { accountId } }) =>
      "const" in accountId ? [accountId.const] : accountId.enum,
    );
    return new Set(ids).size === ids.length;
  });

const withAccountDefinitions = (schema: Tool.JsonSchema): Tool.JsonSchema => {
  const { anyOf } = schema;
  if (!takesAccount(schema) || !Array.isArray(anyOf)) return schema;
  const moved = new Map<string, unknown>();
  let prefix: string | undefined;
  const separated = (value: unknown, pointer: string) => {
    if (!isRecord(value) || "$id" in value || "id" in value || definitionsOf(value).length === 0)
      return value;
    if (prefix === undefined) {
      const text = JSON.stringify(schema);
      for (prefix = "account_"; text.includes(prefix);) prefix += "_";
    }
    return separateDefinitions(value, pointer, moved, prefix);
  };
  const branches = anyOf.map((branch: unknown, index) =>
    isRecord(branch) && isRecord(branch.properties)
      ? {
          ...branch,
          properties: {
            ...branch.properties,
            input: separated(branch.properties.input, `#/anyOf/${index}/properties/input`),
          },
        }
      : branch,
  );
  return moved.size === 0
    ? schema
    : ({
        ...schema,
        anyOf: branches,
        $defs: { ...schema.$defs, ...Object.fromEntries(moved) },
      } as Tool.JsonSchema);
};

function renderableSchema(input: Tool.JsonSchema, renderType: RenderTypeScript): Tool.JsonSchema {
  const renderable = (schema: Tool.JsonSchema) => renderableSchema(schema, renderType);
  return documented({
    ...(jsonTextDocumented(input, renderType) ?? input),
    ...(input.type === "object" && input.additionalProperties !== false
      ? {
          additionalProperties:
            typeof input.additionalProperties === "object"
              ? renderable(objectOrEmpty(input.additionalProperties))
              : {},
        }
      : {}),
    ...(input.properties === undefined
      ? {}
      : {
          properties: Object.fromEntries(
            Object.entries(objectOrEmpty(input.properties)).map(([name, schema]) => [
              name,
              renderable(objectOrEmpty(schema)),
            ]),
          ),
        }),
    ...(input.items === undefined ? {} : { items: renderable(objectOrEmpty(input.items)) }),
    ...(!input.anyOf
      ? {}
      : { anyOf: input.anyOf.map((schema) => renderable(objectOrEmpty(schema))) }),
    ...(!input.oneOf
      ? {}
      : { oneOf: input.oneOf.map((schema) => renderable(objectOrEmpty(schema))) }),
    ...(!input.allOf
      ? {}
      : { allOf: input.allOf.map((schema) => renderable(objectOrEmpty(schema))) }),
    ...(input.$defs === undefined
      ? {}
      : {
          $defs: Object.fromEntries(
            Object.entries(objectOrEmpty(input.$defs)).map(([name, schema]) => [
              name,
              renderedDefinition(objectOrEmpty(schema), renderType),
            ]),
          ),
        }),
  });
}
const renderedDefinitions = new WeakMap<Tool.JsonSchema, Tool.JsonSchema>();
const renderedDefinition = (schema: Tool.JsonSchema, renderType: RenderTypeScript) => {
  if (typeof schema !== "object" || schema === null) return renderableSchema(schema, renderType);
  const known = renderedDefinitions.get(schema);
  if (known !== undefined) return known;
  let usesDocument = false;
  const rendered = renderableSchema(schema, (content) => {
    usesDocument = true;
    return renderType(content);
  });
  if (!usesDocument) renderedDefinitions.set(schema, rendered);
  return rendered;
};

const reserved = ["__proto__", "prototype", "constructor"];
export function toolPath(name: string): string {
  return name
    .split(".")
    .map((segment) => {
      if (segment === "") return "%00";
      if (reserved.includes(segment)) return `%${segment}`;
      return segment.replaceAll("%", "%25");
    })
    .join(".");
}
const toolName = (path: string) =>
  path
    .split(".")
    .map((segment) =>
      segment === "%00"
        ? ""
        : segment.startsWith("%") && reserved.includes(segment.slice(1))
          ? segment.slice(1)
          : segment.replaceAll("%25", "%"),
    )
    .join(".");

function listTools<E extends Error>(
  backend: McpBackend<E>,
  app: AppId,
  accounts: AppAccounts,
  paged: Effect.Effect<void>,
  exactly?: VersionId,
  names?: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    const list = (version?: VersionId, cursor?: Cursor) =>
      backend
        .listTools(
          { app, accounts, version, cursor, limit: 2_000 },
          { refreshStale: false, unboundedPages: true, names },
        )
        .pipe(Effect.tap(() => paged));
    const forModel = (items: ReadonlyArray<AppTool>) =>
      items.filter((tool) => (tool as AppTool & AppOnly).appOnly !== true);
    let page = yield* list(exactly);
    const version = page.version;
    const tools: AppTool[] = forModel(page.items);
    const listsNothing = page.items.length === 0 && page.withheld !== true;
    const progress = pageProgress("the app's tools");
    while (page.next !== undefined) {
      yield* progress(page.next);
      page = yield* list(version, page.next);
      tools.push(...forModel(page.items));
    }
    return {
      tools,
      listsNothing,
      routers: page.routers,
      version,
      namedOnly: page.namedOnly === true,
    };
  });
}

function listNamedTools<E extends Error>(
  backend: McpBackend<E>,
  app: AppId,
  accounts: AppAccounts,
  paged: Effect.Effect<void>,
  paths: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    const whole = listTools(backend, app, accounts, paged);
    if (paths.includes("")) return yield* whole;
    const named = yield* listTools(backend, app, accounts, paged, undefined, paths.map(toolName));
    const found = new Set(named.tools.map((tool) => toolPath(tool.name)));
    return named.namedOnly && !paths.every((path) => found.has(path)) ? yield* whole : named;
  });
}

const kindOf = (tool: AppTool) => ({
  ...(tool.readOnly === undefined ? {} : { readOnly: tool.readOnly }),
  ...(tool.kindConfirmed === undefined ? {} : { kindConfirmed: tool.kindConfirmed }),
});

const withoutDefinition = (tool: AppTool & PerTool): AppTool & PerTool => ({
  app: tool.app,
  version: tool.version,
  name: tool.name,
  description: "",
  inputSchema: {},
  ...kindOf(tool),
  ...(tool.router === undefined ? {} : { router: tool.router }),
  ...(tool.perTool === undefined ? {} : { perTool: tool.perTool }),
});

const renderableToolSchema = (schema: Tool.JsonSchema) => {
  let unrendered = false;
  const rendered = renderableSchema(schema, (content) => {
    const signature = renderedSignature(
      {
        ...content,
        $defs: { ...schema.definitions, ...schema.$defs, ...content.definitions, ...content.$defs },
      },
      undefined,
    );
    const type = signature === undefined ? undefined : inputTypeOf(signature);
    if (type === undefined) unrendered = true;
    return type;
  });
  return unrendered
    ? Effect.die("CodeMode rendered no input type for a JSON content schema")
    : Effect.succeed(rendered);
};
const renderedSchemas = new WeakMap<
  AppTool,
  { readonly input: Tool.JsonSchema; readonly output: Tool.JsonSchema | undefined }
>();
const renderSchemas = (tool: AppTool) =>
  Effect.gen(function* () {
    const known = renderedSchemas.get(tool);
    if (known !== undefined) return known;
    const input = yield* Schema.decodeUnknownEffect(JsonObject)(tool.inputSchema);
    const rendered = {
      input: yield* renderableToolSchema(withAccountDefinitions(input)),
      output:
        tool.outputSchema === undefined
          ? undefined
          : yield* renderableToolSchema(tool.outputSchema),
    };
    renderedSchemas.set(tool, rendered);
    return rendered;
  });
type RenderedSchemas = Effect.Success<ReturnType<typeof renderSchemas>>;
type Place = {
  readonly id: AppId;
  readonly slug: string;
  readonly path: string;
  readonly app: string;
  readonly accounts?: string;
  readonly root?: ToolRouter | undefined;
};
type Target = Place & {
  readonly routers: ReadonlyMap<string, ToolRouter>;
  readonly version: VersionId;
  readonly linked: McpAppAccounts;
};
type Entry = {
  readonly path: string;
  readonly tool: AppTool;
  readonly target: Target;
  readonly exact?: true;
  readonly reduced?: true;
  readonly resolvesAccounts?: true;
  readonly speculative?: true;
};

const isJsonValue = (value: unknown, seen?: Set<object>): value is Json => {
  if (value === null) return true;
  const kind = typeof value;
  if (kind === "string" || kind === "boolean") return true;
  if (kind === "number") return Number.isFinite(value);
  if (kind !== "object") return false;
  const target = value as object;
  const active = seen ?? new Set<object>();
  if (active.has(target)) return false;
  active.add(target);
  if (Array.isArray(target)) {
    for (let i = 0; i < target.length; i++) {
      if (!isJsonValue(target[i], active)) {
        active.delete(target);
        return false;
      }
    }
    active.delete(target);
    return true;
  }
  const proto = Object.getPrototypeOf(target);
  if (proto !== Object.prototype && proto !== null) {
    active.delete(target);
    return false;
  }
  for (const key in target) {
    if (
      Object.prototype.hasOwnProperty.call(target, key) &&
      !isJsonValue((target as Record<string, unknown>)[key], active)
    ) {
      active.delete(target);
      return false;
    }
  }
  active.delete(target);
  return true;
};

const hasAccountsKey = (value: unknown) =>
  Schema.is(JsonObject)(value) && Object.hasOwn(value, accountsKey);

const parseDirectPath = (path: string) => {
  const dot = path.indexOf(".");
  if (dot <= 0) return undefined;
  const slug = path.slice(0, dot);
  if (!Schema.is(AppSlug)(slug)) return undefined;
  const name = toolName(path.slice(dot + 1));
  if (!Schema.is(ToolName)(name)) return undefined;
  return { slug, name };
};
type SearchTarget = Place & {
  readonly listing: ToolSearchListing;
  readonly listed: AppAccounts;
  readonly indexedAt?: string | undefined;
};

const renderedSignature = (
  input: Tool.JsonSchema,
  output: Tool.JsonSchema | typeof Schema.Json | undefined,
) => {
  const [described] = CodeMode.make({
    tools: {
      t: Tool.make({ description: "", input, output, execute: () => Effect.die("render only") }),
    },
  }).catalog();
  return described?.signature.slice("tools.t".length);
};
const signatureOf = (
  input: Tool.JsonSchema,
  output: Tool.JsonSchema | typeof Schema.Json | undefined,
) => {
  const rendered = renderedSignature(input, output);
  return rendered === undefined
    ? Effect.die("CodeMode described no signature for a one-tool catalog")
    : Effect.succeed(rendered);
};

const singleLine = (pretty: string) => {
  const lines: Array<string> = [];
  let comment = false;
  for (const line of pretty.split("\n")) {
    const text = line.trim();
    if (comment) comment = text !== "*/";
    else if (text.startsWith("/**")) comment = !text.endsWith("*/");
    else lines.push(text);
  }
  const joined = lines.join(" ");
  let result = "";
  let quoted = false;
  for (let index = 0; index < joined.length; index++) {
    const character = joined.charAt(index);
    if (quoted) {
      if (character === "\\") {
        result += character + joined.charAt(index + 1);
        index++;
        continue;
      }
      quoted = character !== '"';
    } else if (character === '"') quoted = true;
    else if (character === "," && joined.startsWith(" }", index + 1)) continue;
    result += character;
  }
  return result;
};

const inputTypeOf = (rendered: string): string | undefined => {
  const prefix = "(input: ";
  const suffix = "): Promise<void>";
  if (rendered === "(): Promise<void>") return "{}";
  return rendered.startsWith(prefix) && rendered.endsWith(suffix)
    ? singleLine(rendered.slice(prefix.length, -suffix.length))
    : undefined;
};

const inputTypes = new WeakMap<RenderedSchemas, string>();
const inputType = (schemas: RenderedSchemas) =>
  Effect.gen(function* () {
    const known = inputTypes.get(schemas);
    if (known !== undefined) return known;
    const rendered = yield* signatureOf(schemas.input, undefined);
    const computed = inputTypeOf(rendered);
    if (computed === undefined)
      return yield* Effect.die(`Unexpected CodeMode input signature: ${rendered.slice(0, 80)}`);
    inputTypes.set(schemas, computed);
    return computed;
  });
const renderInputTypesTogether = (schemas: ReadonlyArray<RenderedSchemas>) =>
  Effect.gen(function* () {
    const missing = new Map<string, RenderedSchemas>();
    for (const [index, item] of [...new Set(schemas)].entries())
      if (!inputTypes.has(item)) missing.set(`t${index}`, item);
    if (missing.size <= 1) return;
    const described = yield* Effect.option(
      Effect.try({
        try: () =>
          CodeMode.make({
            tools: Object.fromEntries(
              [...missing].map(([key, item]) => [
                key,
                Tool.make({
                  description: "",
                  input: item.input,
                  output: undefined,
                  execute: () => Effect.die("render only"),
                }),
              ]),
            ),
          }).catalog(),
        catch: () => "unrenderable" as const,
      }),
    );
    if (Option.isNone(described)) return;
    const rendered = new Map(
      described.value.map((entry) => {
        const signature = entry.signature.slice("tools.".length);
        const open = signature.indexOf("(");
        return open === -1
          ? ([signature, undefined] as const)
          : ([signature.slice(0, open), signature.slice(open)] as const);
      }),
    );
    for (const [key, item] of missing) {
      const signature = rendered.get(key);
      const computed = signature === undefined ? undefined : inputTypeOf(signature);
      if (computed !== undefined) inputTypes.set(item, computed);
    }
  });
const signatures = new WeakMap<RenderedSchemas, string>();
const signature = (schemas: RenderedSchemas) =>
  Effect.gen(function* () {
    const known = signatures.get(schemas);
    if (known !== undefined) return known;
    const computed = yield* signatureOf(schemas.input, schemas.output ?? Schema.Json);
    signatures.set(schemas, computed);
    return computed;
  });

const summary = (description: string, fallback = "") =>
  cut(
    description
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line !== "") ?? fallback,
    defaultSearchLimits.descriptionChars,
  );
const toolSummary = (tool: AppTool) => summary(tool.description, tool.title);
const routerMetadata = (router: ToolRouter | undefined) => {
  const description = summary(router?.description ?? "");
  return {
    ...(router?.title === undefined ? {} : { router: router.title }),
    ...(description === "" ? {} : { description }),
  };
};

const namespacesOf = (
  target: Place,
  router: ToolRouter | undefined,
): ReadonlyArray<SearchNamespace> => {
  const app = {
    path: CodeMode.toolExpression(target.path),
    app: target.app,
    ...(target.accounts === undefined ? {} : { accounts: target.accounts }),
    ...routerMetadata(target.root),
  };
  if (router === undefined || router.path === "") return [app];
  const metadata = routerMetadata(router);
  if (metadata.router === undefined && metadata.description === undefined) return [app];
  return [
    app,
    {
      path: CodeMode.toolExpression(`${target.path}.${toolPath(router.path)}`),
      app: target.app,
      ...metadata,
    },
  ];
};
const routerOf = (entry: Entry) =>
  entry.tool.router === undefined ? undefined : entry.target.routers.get(entry.tool.router);
const encoder = new TextEncoder();
const jsonBytes = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength;

const expressionMember =
  /^(?:\.([A-Za-z0-9_$][\w$-]*)|\[("(?:[^"\\]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*")\])/;
const canonical = (name: string) => {
  const trimmed = name.trim();
  if (trimmed !== "tools" && !trimmed.startsWith("tools.") && !trimmed.startsWith("tools["))
    return trimmed;
  const segments: Array<string> = [];
  for (let rest = trimmed.slice("tools".length); rest !== "";) {
    const member = expressionMember.exec(rest);
    if (member === null) return trimmed;
    const [matched, identifier, quoted] = member;
    segments.push(identifier ?? (quoted === undefined ? "" : String(JSON.parse(quoted))));
    rest = rest.slice(matched.length);
  }
  return segments.join(".");
};
const suffixedToAvoidGeneralTool = (name: string) =>
  builtinToolNames.some((tool) => `${name}_`.startsWith(`${tool}_app_`));
const slugOfToolName = (name: string) =>
  suffixedToAvoidGeneralTool(name) ? name : name.replaceAll("_", "-");
const searchNamespace = (name: string) => canonical(name).replace(/^[^.]+/u, slugOfToolName);
const within = (path: string, namespace: string) =>
  path === namespace || path.startsWith(`${namespace}.`);

type Searchable<E> = (
  names: ReadonlyArray<string> | "all",
) => Effect.Effect<ReadonlyArray<SearchTarget>, E>;
type Report = {
  readonly lost: (targets: ReadonlyArray<SearchTarget>) => Effect.Effect<void>;
  readonly unlinked: (query: string, namespace: string) => Effect.Effect<void>;
};

type Found = { readonly target: SearchTarget; readonly path: string };

const searchTarget = (
  target: SearchTarget,
  scopes: ReadonlyArray<ToolSearchScope>,
): ToolSearchTarget => ({
  listing: target.listing,
  app: target.id,
  accounts: target.listed,
  ...(target.indexedAt === undefined ? {} : { target: target.indexedAt }),
  labels: [target.app, target.slug, target.accounts ?? ""],
  scopes,
});

const rank = <E extends Error>(
  searchable: Searchable<E>,
  report: Report,
  search: McpBackend<E>["searchTools"],
  input: {
    readonly query?: string;
    readonly namespace?: string;
    readonly offset: number;
    readonly limit: number;
  },
) =>
  Effect.gen(function* () {
    const namespace = input.namespace === undefined ? "" : searchNamespace(input.namespace);
    const { offset, limit } = input;
    const targets = (yield* searchable(namespace === "" ? "all" : [namespace])).flatMap(
      (target): ReadonlyArray<{ target: SearchTarget; below: string | undefined }> =>
        namespace === "" || within(target.path, namespace)
          ? [{ target, below: undefined }]
          : within(namespace, target.path)
            ? [{ target, below: toolName(namespace.slice(target.path.length + 1)) }]
            : [],
    );
    const searched = (
      scope: (target: SearchTarget) => ReadonlyArray<ToolSearchScope>,
    ): ReadonlyArray<ToolSearchTarget> =>
      targets.map(({ target, below }) => ({
        ...searchTarget(target, scope(target)),
        ...(below === undefined ? {} : { below }),
      }));
    const query = (input.query ?? "").trim();
    const path = canonical(query);
    const named = targets
      .filter(({ target }) => path.startsWith(`${target.path}.`))
      .reduce<SearchTarget | undefined>(
        (best, { target }) =>
          best === undefined || target.path.length > best.path.length ? target : best,
        undefined,
      );
    const name = named === undefined ? undefined : toolName(path.slice(named.path.length + 1));
    const exact = !Schema.is(ToolName)(name)
      ? undefined
      : yield* search({
          targets: searched((target) => [
            { readOnly: false, names: target === named ? [name] : [] },
          ]),
          query: "",
          offset: 0,
          limit: 1,
        });
    const ranked =
      exact !== undefined && exact.items.length > 0
        ? { items: offset === 0 ? exact.items : [], remaining: 0, missing: exact.missing }
        : yield* search({ targets: searched(() => []), query, offset, limit });
    yield* report.lost(
      ranked.missing.flatMap((index) => {
        const target = targets[index]?.target;
        return target === undefined ? [] : [target];
      }),
    );
    if (offset === 0 && (exact === undefined || exact.items.length === 0))
      yield* report.unlinked(query, namespace);
    const items = ranked.items.flatMap(
      (found): ReadonlyArray<{ found: ToolSearchItem; first: Found }> => {
        const target = targets[found.target]?.target;
        return target === undefined
          ? []
          : [{ found, first: { target, path: `${target.path}.${toolPath(found.tool.name)}` } }];
      },
    );
    return { items, remaining: ranked.remaining + ranked.items.length - items.length };
  });

const fill = <A, B, E>(
  ranked: ReadonlyArray<A>,
  budget: number,
  used: number,
  render: (ranked: A, page: ReadonlyArray<B>) => Effect.Effect<B, E>,
  cost: (item: B) => number,
) =>
  Effect.gen(function* () {
    const items: Array<B> = [];
    for (const candidate of ranked) {
      const item = yield* render(candidate, items);
      const added = cost(item);
      if (items.length > 0 && used + added > budget) break;
      used += added;
      items.push(item);
    }
    return items;
  });

const searchPage = <E extends Error>(
  searchable: Searchable<E>,
  report: Report,
  search: McpBackend<E>["searchTools"],
  input: typeof SearchInput.Type,
) =>
  Effect.gen(function* () {
    const offset = input.offset ?? 0;
    const ranked = yield* rank(searchable, report, search, {
      ...input,
      offset,
      limit: input.limit ?? defaultSearchLimits.defaultItems,
    });
    const used = jsonBytes({ items: [], namespaces: [], remaining: 0, next: { ...input, offset } });
    const mayFitPage: Array<(typeof ranked.items)[number]> = [];
    let leastBytes = used;
    for (const candidate of ranked.items) {
      leastBytes +=
        jsonBytes({
          path: CodeMode.toolExpression(candidate.first.path),
          description: toolSummary(candidate.found.tool),
          input: "",
        }) + 1;
      if (mayFitPage.length > 0 && leastBytes > searchPageBytes) break;
      mayFitPage.push(candidate);
    }
    yield* renderInputTypesTogether(
      (yield* Effect.forEach(mayFitPage, ({ found }) =>
        Effect.option(renderSchemas(found.tool)),
      )).flatMap((schemas) => (Option.isSome(schemas) ? [schemas.value] : [])),
    );
    const page = yield* fill(
      ranked.items,
      searchPageBytes,
      used,
      (
        { found, first },
        page: ReadonlyArray<{
          readonly item: typeof SearchItem.Type;
          readonly added: ReadonlyArray<SearchNamespace>;
        }>,
      ) =>
        Effect.gen(function* () {
          const type = yield* inputType(yield* renderSchemas(found.tool));
          const item = {
            path: CodeMode.toolExpression(first.path),
            description: toolSummary(found.tool),
            input: cut(type, defaultSearchLimits.inputChars),
            ...(type.length > defaultSearchLimits.inputChars
              ? { inputTruncated: true as const }
              : {}),
            ...kindOf(found.tool),
          };
          const listed = new Set(page.flatMap(({ added }) => added.map((space) => space.path)));
          const added = new Map<string, SearchNamespace>();
          for (const space of namespacesOf(first.target, found.router))
            if (!listed.has(space.path)) added.set(space.path, space);
          return { item, added: [...added.values()] };
        }),
      ({ item, added }) =>
        jsonBytes(item) + 1 + added.reduce((sum, space) => sum + jsonBytes(space) + 1, 0),
    );
    const remaining = ranked.remaining + ranked.items.length - page.length;
    if (remaining > 0 && page.length === 0)
      return yield* new PagingStalled({ listing: "search results" });
    return {
      items: page.map(({ item }) => item),
      namespaces: page.flatMap(({ added }) => added),
      remaining,
      next: remaining > 0 ? { ...input, offset: offset + page.length } : null,
    };
  });

const globalSearchPage = <E extends Error>(
  searchable: Searchable<E>,
  report: Report,
  search: McpBackend<E>["searchTools"],
  input: CodeMode.SearchRequest,
  rendered: () => void,
) =>
  Effect.gen(function* () {
    const offset = input.offset ?? 0;
    const ranked = yield* rank(searchable, report, search, {
      ...input,
      offset,
      limit: input.limit ?? defaultSearchLimits.defaultItems,
    });
    const items = yield* fill(
      ranked.items,
      searchPageBytes,
      jsonBytes({ items: [], remaining: 0, next: { offset } }),
      ({ found, first }) =>
        renderSchemas(found.tool).pipe(
          Effect.flatMap(signature),
          Effect.tap(() => Effect.sync(rendered)),
          Effect.map((typed) => {
            const path = CodeMode.toolExpression(first.path);
            return { path, description: found.tool.description, signature: `${path}${typed}` };
          }),
        ),
      (item) => jsonBytes(item) + 1,
    );
    const remaining = ranked.remaining + ranked.items.length - items.length;
    if (remaining > 0 && items.length === 0)
      return yield* new PagingStalled({ listing: "search results" });
    return { items, remaining, next: remaining > 0 ? { offset: offset + items.length } : null };
  });

const describeTools = <E>(
  described: (names: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<Entry>, E>,
  full: (entry: Entry) => Effect.Effect<Entry>,
  paths: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const named = paths.map(canonical);
    const entries = yield* described(named.filter((path) => path !== ""));
    const byPath = new Map(entries.map((entry) => [entry.path, entry]));
    const items: Array<(typeof DescribeResult.Type.items)[number]> = [];
    const namespaces = new Map<string, SearchNamespace>();
    const missing: Array<(typeof DescribeResult.Type.missing)[number]> = [];
    const requested = [...new Set(named)].flatMap((name) => {
      const entry = byPath.get(name);
      return entry === undefined ? [] : [entry];
    });
    const wholes = new Map(
      yield* Effect.forEach(
        requested,
        (entry) => Effect.map(full(entry), (whole) => [entry.path, whole] as const),
        { concurrency: 8 },
      ),
    );
    for (const [index, path] of paths.entries()) {
      const name = named[index] ?? "";
      const entry = byPath.get(name);
      if (entry === undefined) {
        const closest = nearest(
          name,
          entries
            .filter((candidate) => within(name, candidate.target.slug))
            .map((candidate) => candidate.path),
          3,
        );
        missing.push({ path, matches: closest.map((match) => CodeMode.toolExpression(match)) });
        continue;
      }
      const whole = wholes.get(entry.path) ?? entry;
      items.push({
        path: CodeMode.toolExpression(whole.path),
        description: whole.tool.description,
        signature: yield* signature(yield* renderSchemas(whole.tool)),
        ...kindOf(whole.tool),
      });
      for (const space of namespacesOf(entry.target, routerOf(entry)))
        namespaces.set(space.path, space);
    }
    return { items, namespaces: [...namespaces.values()], missing };
  });

export type Reach = {
  readonly apps: ReadonlySet<string>;
  readonly named: ReadonlyMap<string, ReadonlySet<string>>;
  readonly called: ReadonlyMap<string, ReadonlySet<string>>;
  readonly opaque: ReadonlySet<string>;
  readonly reason: "static" | "search" | "dynamic" | "parse";
};
export const programReach = (code: string, names = true) =>
  Effect.try({
    try: () =>
      Array.from(
        (parse(code, {
          ecmaVersion: "latest",
          allowReturnOutsideFunction: true,
          allowAwaitOutsideFunction: true,
        }),
        tokenizer(code, {
          ecmaVersion: "latest",
          allowReturnOutsideFunction: true,
          allowAwaitOutsideFunction: true,
        })),
        (token: Token & { readonly value?: unknown }) => ({
          type: token.type,
          value: typeof token.value === "string" ? token.value : undefined,
        }),
      ),
    catch: () => "parse" as const,
  }).pipe(
    Effect.map((tokens): Reach => {
      const at = (index: number) => tokens[index] ?? { type: tokTypes.eof, value: undefined };
      const member = (index: number) =>
        at(index).type === tokTypes.dot || at(index).type === tokTypes.questionDot;
      const apps = new Set<string>();
      const named = new Map<string, Set<string>>();
      const called = new Map<string, Set<string>>();
      const opaque = new Set<string>();
      const chainAfter = (app: string, index: number) => {
        const segments: Array<string> = [];
        let cursor = index;
        for (;;) {
          const next = at(cursor + 1);
          if (member(cursor) && (next.type === tokTypes.name || next.type.keyword !== undefined)) {
            if (next.value === undefined) break;
            segments.push(next.value);
            cursor += 2;
            continue;
          }
          if (
            at(cursor).type === tokTypes.bracketL &&
            next.type === tokTypes.string &&
            next.value !== undefined &&
            at(cursor + 2).type === tokTypes.bracketR
          ) {
            segments.push(next.value);
            cursor += 3;
            continue;
          }
          break;
        }
        if (segments.length > 0 && at(cursor).type === tokTypes.parenL)
          called.set(app, (called.get(app) ?? new Set()).add(segments.join(".")));
        else opaque.add(app);
      };
      const nameAfter = (app: string, index: number) => {
        if (!names) return;
        chainAfter(app, index);
        const dotted = at(index + 1);
        const bracketed = at(index + 2);
        const name =
          member(index) && (dotted.type === tokTypes.name || dotted.type.keyword !== undefined)
            ? dotted.value
            : at(index).type === tokTypes.bracketL &&
                bracketed.type !== tokTypes.eof &&
                at(index + 1).type === tokTypes.string &&
                bracketed.type === tokTypes.bracketR
              ? at(index + 1).value
              : undefined;
        if (name !== undefined) named.set(app, (named.get(app) ?? new Set()).add(name));
      };
      let searched = false;
      let dynamic = false;
      const aliases = new Map<string, string>();
      const aliasDefTokens = new Set<number>();
      for (const [index, token] of tokens.entries()) {
        if (token.type !== tokTypes.name || member(index - 1)) continue;
        if (token.value === "search") searched = true;
        if (token.value !== "tools") continue;
        const name = at(index + 2);
        let slug: string | undefined;
        let afterSlug: number | undefined;
        if (
          member(index + 1) &&
          name.value !== undefined &&
          (name.type === tokTypes.name || name.type.keyword !== undefined)
        ) {
          slug = name.value;
          afterSlug = index + 3;
        } else {
          const open = at(index + 1).type === tokTypes.questionDot ? index + 2 : index + 1;
          const key = at(open + 1);
          if (
            at(open).type === tokTypes.bracketL &&
            key.type === tokTypes.string &&
            key.value !== undefined &&
            at(open + 2).type === tokTypes.bracketR
          ) {
            slug = key.value;
            afterSlug = open + 3;
          }
        }
        if (slug === undefined || afterSlug === undefined) {
          dynamic = true;
          continue;
        }
        apps.add(slug);
        const eq = at(index - 1);
        const ident = at(index - 2);
        const decl = at(index - 3);
        const nextTok = at(afterSlug);
        const isSimpleDecl =
          eq.type === tokTypes.eq &&
          ident.type === tokTypes.name &&
          ident.value !== undefined &&
          (decl.type === tokTypes._const ||
            decl.type === tokTypes._var ||
            (decl.type === tokTypes.name && decl.value === "let")) &&
          (nextTok.type === tokTypes.semi ||
            nextTok.type === tokTypes.eof ||
            nextTok.type === tokTypes.comma ||
            nextTok.type === tokTypes.braceR ||
            nextTok.type === tokTypes.name ||
            nextTok.type.keyword !== undefined);
        if (isSimpleDecl && ident.value !== undefined) {
          const existing = aliases.get(ident.value);
          if (existing === undefined) {
            aliases.set(ident.value, slug);
            aliasDefTokens.add(index - 2);
            continue;
          }
          opaque.add(existing);
          opaque.add(slug);
        }
        nameAfter(slug, afterSlug);
      }
      if (aliases.size > 0) {
        for (const [index, token] of tokens.entries()) {
          if (token.type !== tokTypes.name || member(index - 1) || aliasDefTokens.has(index))
            continue;
          const slug = token.value === undefined ? undefined : aliases.get(token.value);
          if (slug === undefined) continue;
          if (at(index + 1).type === tokTypes.eq || at(index + 1).type === tokTypes.colon) {
            opaque.add(slug);
            continue;
          }
          nameAfter(slug, index + 1);
        }
      }
      return {
        apps,
        named,
        called,
        opaque,
        reason: dynamic ? "dynamic" : searched ? "search" : "static",
      };
    }),
    Effect.orElseSucceed((): Reach => ({
      apps: new Set(),
      named: new Map(),
      called: new Map(),
      opaque: new Set(),
      reason: "parse",
    })),
  );

type ListedApp = Pick<App, "id" | "name" | "slug">;
type Discovered<A> =
  | { readonly kind: "failed"; readonly error: string }
  | { readonly kind: "unlinked" }
  | { readonly kind: "loaded"; readonly linked: McpAppAccounts; readonly value: A };

const onceEach = <K, A, E, R>(make: (key: K) => Effect.Effect<A, E, R>) => {
  const made = new Map<K, Effect.Effect<A, E, R>>();
  return (key: K): Effect.Effect<A, E, R> =>
    Effect.suspend(
      () =>
        made.get(key) ??
        Effect.flatMap(Effect.cached(make(key)), (created) => {
          const once = made.get(key) ?? created;
          made.set(key, once);
          return once;
        }),
    );
};

function catalog(
  backend: McpBackend<Error>,
  progress: ExecutionProgress,
  programDeadline: Effect.Effect<void>,
  programNames: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
  onSpeculativeNotFound?: (path: string, message: string) => Effect.Effect<void>,
) {
  return Effect.gen(function* () {
    const {
      discoveryConcurrency: concurrency,
      discoveryWaitMs,
      discoveryIdleMs,
    } = defaultMcpRuntimeLimits;
    const slots = yield* Semaphore.make(concurrency);
    const site = (operation: FailureSite["operation"]): FailureSite => ({
      operation,
      reference: progress.reference,
    });
    let progressed = yield* Clock.currentTimeMillis;
    const settled = Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        progressed = now;
      }),
    );
    const running = new Map<AppId, number>();
    const started = new Map<AppId, number>();
    const stopped = new Map<AppId, number>();
    const stops = new Map<AppId, Deferred.Deferred<number>>();
    const stopOf = (app: AppId) => {
      const known = stops.get(app);
      if (known !== undefined) return known;
      const created = Deferred.makeUnsafe<number>();
      stops.set(app, created);
      return created;
    };
    const stop = (app: AppId) =>
      Effect.gen(function* () {
        if (stopped.has(app)) return;
        const now = yield* Clock.currentTimeMillis;
        stopped.set(app, now);
        yield* Deferred.succeed(stopOf(app), now);
      });
    const timedOut = (app: AppId, at: number) =>
      new AppDiscoveryTimedOut({ app, elapsedMs: at - (started.get(app) ?? at) });
    const unloaded = (error: Error) =>
      Schema.is(AppDiscoveryTimedOut)(error) ? Effect.void : recordFailure(progress, error);
    const discover = <A, E, R>(name: string, app: AppId, work: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        const queued = yield* Clock.currentTimeMillis;
        return yield* slots.withPermits(1)(
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            yield* Effect.annotateCurrentSpan("executor.discovery.wait_ms", now - queued);
            const at = stopped.get(app);
            if (at !== undefined) return yield* Effect.fail(timedOut(app, at));
            const runs = running.get(app) ?? 0;
            if (runs === 0) started.set(app, now);
            running.set(app, runs + 1);
            return yield* work.pipe(
              Effect.tap(() => settled),
              Effect.raceFirst(
                Deferred.await(stopOf(app)).pipe(
                  Effect.flatMap((at) => Effect.fail(timedOut(app, at))),
                ),
              ),
              Effect.ensuring(Effect.sync(() => running.set(app, (running.get(app) ?? 1) - 1))),
            );
          }),
        );
      }).pipe(withOperationSpan(name));
    const apps = yield* backend
      .listApps({ toolsOnly: true })
      .pipe(withOperationSpan("mcp.discovery.apps"));
    yield* Effect.annotateCurrentSpan({
      "executor.discovery.apps": apps.length,
      "executor.discovery.concurrency": concurrency,
    });
    const acceptsUnlistedTools = backend.acceptsUnlistedTools;
    const acceptsUnlisted = onceEach(
      (app: AppId) => acceptsUnlistedTools?.(app) ?? Effect.succeed(false),
    );
    const resolvesCallAccounts = backend.resolvesCallAccounts;
    const resolvesAccounts = onceEach(
      (app: AppId) => resolvesCallAccounts?.(app) ?? Effect.succeed(false),
    );
    const counts = new Map<string, number>();
    for (const app of apps) counts.set(app.slug, (counts.get(app.slug) ?? 0) + 1);
    const unique = (app: ListedApp) => Schema.is(AppSlug)(app.slug) && counts.get(app.slug) === 1;
    const tools: Catalog = Object.create(null);
    const failures = new Map<AppId, Array<typeof UnavailableApp.Type>>();
    const searchFailures = new Map<AppId, Array<typeof UnavailableApp.Type>>();
    const revealed = new Map<AppId, Array<typeof UnavailableApp.Type>>();
    const namespaces: Namespaces = new Map();
    const loadedFrom = new Map<string, VersionId>();
    const loadedWith = new Map<string, { readonly app: AppId; readonly accounts: AppAccounts }>();
    const unavailableOf = (app: AppId) => {
      const seen = new Set<string>();
      return [
        ...(failures.get(app) ?? []),
        ...(searchFailures.get(app) ?? []),
        ...(revealed.get(app) ?? []),
      ].filter((entry) => {
        const key = JSON.stringify([entry.router, entry.name, entry.reason]);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    };
    const unavailableApps = () => apps.flatMap((app) => unavailableOf(app.id));
    const reveal = (entry: typeof UnavailableApp.Type) =>
      Effect.sync(() => {
        const app = apps.find((candidate) => candidate.id === entry.app);
        if (app === undefined || (!failures.has(app.id) && !searchFailures.has(app.id))) return;
        if (unavailableOf(app.id).includes(entry)) return;
        const shown = revealed.get(app.id) ?? [];
        revealed.set(app.id, shown);
        shown.push(entry);
        progress.unavailableApps = unavailableApps();
      });
    const listed = new Map<string, ReadonlyArray<Entry>>();
    const definitions = new Map<AppId, WeakRef<ReadonlyArray<AppTool>>>();
    const readings = new Map<AppId, Semaphore.Semaphore>();
    const wanted = new Set<string>();
    const wantedTools = new Map<string, AppTool>();
    const loadedTargets = new Map<string, Target>();
    const indexed = new Map<string, ReadonlyArray<SearchTarget>>();
    const toLink = new Map<AppId, ReadonlyArray<string>>();
    const missing = (app: ListedApp) => toLink.get(app.id) ?? [];
    const unlinked = new Map<AppId, { readonly app: ListedApp; readonly target?: SearchTarget }>();
    const call =
      (entry: Entry) =>
      (input: unknown): Effect.Effect<Json, ToolError> =>
        Effect.gen(function* () {
          const recorded = yield* callRecorder(progress);
          return yield* Schema.decodeUnknownEffect(Json)(input).pipe(
            Effect.mapError(() => toolError("Tool arguments must be JSON")),
            Effect.flatMap((input) =>
              Effect.gen(function* () {
                if (hasAccountsKey(input)) {
                  const target =
                    entry.exact === true
                      ? ((yield* described([entry.path])).find(
                          (candidate) => candidate.path === entry.path,
                        ) ?? entry)
                      : entry;
                  const schemas = yield* renderSchemas((yield* definition(target)).tool);
                  if (schemas.input.properties?.[accountsKey] === undefined)
                    return yield* new AccountChoiceUnsupported({ app: entry.target.id });
                }
                const accounts: AppAccounts =
                  entry.resolvesAccounts === true
                    ? { app: {} }
                    : yield* resolveLinkedAccounts({
                        app: entry.target.id,
                        version: entry.target.version,
                        appLinks: {},
                        userLinks: entry.target.linked,
                      });
                const result = yield* backend
                  .callTool({
                    app: entry.target.id,
                    accounts,
                    tool: entry.tool.name,
                    ...(entry.exact === true
                      ? {}
                      : { kind: entry.tool.readOnly === true ? "query" : "mutation" }),
                    input,
                  })
                  .pipe(
                    Effect.provideService(ToolCallRecorded, recorded.record),
                    Effect.provideService(RecordApprovalKind, entry.exact === true),
                    Effect.tapError((error) =>
                      entry.speculative === true &&
                      Schema.is(ToolNotFound)(error) &&
                      onSpeculativeNotFound !== undefined
                        ? onSpeculativeNotFound(entry.path, diagnostic(error, site("call")))
                        : Effect.void,
                    ),
                  );
                if (result.status !== "completed") return yield* approvalRequired(result);
                if (result.toolError === true) yield* toolReportedError(progress);
                yield* noteSize(progress, result.value);
                return result.value;
              }).pipe(
                Effect.mapError((error) => {
                  const reference = recorded.reference();
                  return toolError(
                    diagnostic(error, site("call")),
                    undefined,
                    reference === undefined ? undefined : { reference },
                  );
                }),
              ),
            ),
          );
        });
    const program = (entry: Entry) =>
      Tool.make({
        description: "",
        input: { type: "object" },
        output: {},
        execute: call(entry),
      });

    const accountsOf = onceEach((app: AppId) =>
      discover("mcp.discovery.accounts", app, backend.listAccounts({ app })).pipe(
        Effect.tapError(unloaded),
      ),
    );
    const discoverApp = <A>(
      app: ListedApp,
      name: string,
      read: (accounts: AppAccounts) => Effect.Effect<A, Error>,
    ): Effect.Effect<Discovered<A>> =>
      Effect.gen(function* () {
        if (!unique(app))
          return {
            kind: "failed",
            error: !Schema.is(AppSlug)(app.slug) ? "AppSlugInvalid" : "AppSlugAmbiguous",
          } as const;
        return yield* accountsOf(app.id).pipe(
          Effect.flatMap((linked): Effect.Effect<Discovered<A>> => {
            const accounts = discoveryAccounts(linked);
            toLink.set(app.id, requirementsToLink(linked));
            if (accounts === undefined) return Effect.succeed({ kind: "unlinked" });
            return discover(name, app.id, read(accounts)).pipe(
              Effect.map((value): Discovered<A> => ({ kind: "loaded", linked, value })),
              Effect.catch((error) =>
                Effect.gen(function* () {
                  if (Schema.is(ToolListingTimedOut)(error)) yield* stop(app.id);
                  yield* unloaded(error);
                  return { kind: "failed", error: diagnostic(error, site("discover")) } as const;
                }),
              ),
            );
          }),
          Effect.catch((error) =>
            Effect.succeed({ kind: "failed", error: diagnostic(error, site("discover")) } as const),
          ),
        );
      });
    const placeOf = (app: ListedApp, linked: McpAppAccounts): Place => {
      const accounts = accountSummary(linked);
      return {
        id: app.id,
        slug: app.slug,
        path: app.slug,
        app: app.name,
        ...(accounts === "" ? {} : { accounts }),
      };
    };
    const routerFailures = (
      app: ListedApp,
      version: VersionId,
      routers: ReadonlyArray<ToolRouter>,
    ) =>
      routers.flatMap((router) =>
        router.error === undefined
          ? []
          : [
              {
                namespace: router.path === "" ? undefined : `${app.slug}.${toolPath(router.path)}`,
                entry: {
                  app: app.id,
                  name:
                    router.path === "" ? app.name : `${app.name} ${router.title ?? router.path}`,
                  router: router.path,
                  reason: diagnostic(
                    routerFailure({ app: app.id, version }, router.error),
                    site("discover"),
                  ),
                },
              },
            ],
      );
    const accountRequired = (app: ListedApp) => ({
      app: app.id,
      name: app.name,
      reason: diagnostic(
        new AppAccountRequired({ app: app.id, requirements: missing(app) }),
        site("discover"),
      ),
    });

    const project = (
      app: ListedApp,
      discovered: Discovered<Effect.Success<ReturnType<typeof listTools>>>,
    ) =>
      Effect.sync(() => {
        const failed: Array<typeof UnavailableApp.Type> = [];
        failures.set(app.id, failed);
        if (discovered.kind === "failed") {
          const entry = { app: app.id, name: app.name, reason: discovered.error };
          failed.push(entry);
          if (unique(app)) namespaces.set(app.slug, entry);
          return;
        }
        if (
          discovered.kind === "unlinked" ||
          (discovered.value.listsNothing &&
            discovered.value.routers.every((router) => router.error === undefined) &&
            missing(app).length > 0)
        ) {
          namespaces.set(app.slug, accountRequired(app));
          tools[app.slug] = {};
          return;
        }
        const { linked, value: catalog } = discovered;
        const namespace = app.slug;
        namespaces.set(namespace, "available");
        loadedFrom.set(namespace, catalog.version);
        const accounts = discoveryAccounts(linked);
        if (accounts !== undefined) loadedWith.set(namespace, { app: app.id, accounts });
        for (const { namespace, entry } of routerFailures(app, catalog.version, catalog.routers)) {
          failed.push(entry);
          if (namespace !== undefined) namespaces.set(namespace, entry);
        }
        const described: Target = {
          ...placeOf(app, linked),
          root: catalog.routers.find((router) => router.path === ""),
          routers: new Map(catalog.routers.map((router) => [router.path, router])),
          version: catalog.version,
          linked,
        };
        loadedTargets.set(app.slug, described);
        definitions.set(app.id, new WeakRef(catalog.tools));
        listed.set(
          app.slug,
          catalog.tools.map((tool) => {
            const path = `${namespace}.${toolPath(tool.name)}`;
            if (wanted.has(path)) wantedTools.set(path, tool);
            return {
              path,
              tool: withoutDefinition(tool),
              target: described,
              reduced: true as const,
            };
          }),
        );
      });

    const projectSearch = (app: ListedApp, discovered: Discovered<SearchableTools>) =>
      Effect.sync(() => {
        const failed: Array<typeof UnavailableApp.Type> = [];
        searchFailures.set(app.id, failed);
        const found: Array<SearchTarget> = [];
        if (discovered.kind === "failed")
          failed.push({ app: app.id, name: app.name, reason: discovered.error });
        else if (discovered.kind === "unlinked") {
          unlinked.set(app.id, { app });
          if (!namespaces.has(app.slug)) namespaces.set(app.slug, accountRequired(app));
        } else {
          const { linked, value: searchable } = discovered;
          for (const { entry } of routerFailures(app, searchable.version, searchable.routers))
            failed.push(entry);
          if (searchable.stale !== undefined)
            failed.push({
              app: app.id,
              name: app.name,
              reason: diagnostic(
                new ToolSearchStale({
                  app: app.id,
                  listedAt: searchable.stale.listedAt,
                  cause: searchable.stale.failure.description,
                }),
                site("discover"),
              ),
            });
          if (searchable.unlinkedAccounts !== undefined)
            failed.push({
              app: app.id,
              name: app.name,
              reason: diagnostic(
                new ToolSearchAccountsNotLinked({
                  app: app.id,
                  names: searchable.unlinkedAccounts.names,
                  url: searchable.unlinkedAccounts.url,
                }),
                site("discover"),
              ),
            });
          for (const part of searchable.unavailableParts ?? [])
            failed.push({
              app: app.id,
              name: app.name,
              reason: diagnostic(
                new ToolSearchPartUnavailable({
                  app: app.id,
                  prefix: part.prefix,
                  kind: part.kind,
                  cause: part.message,
                }),
                site("discover"),
              ),
            });
          if (searchable.partialList !== undefined)
            failed.push({
              app: app.id,
              name: app.name,
              reason: diagnostic(
                new ToolSearchListPartial({
                  app: app.id,
                  listed: searchable.partialList.listed,
                  held: searchable.partialList.held,
                }),
                site("discover"),
              ),
            });
          const target: SearchTarget = {
            ...placeOf(app, linked),
            root: searchable.routers.find((router) => router.path === ""),
            listing: searchable.listing,
            listed: searchable.accounts,
            ...(searchable.target === undefined ? {} : { indexedAt: searchable.target }),
          };
          found.push(target);
          if (failed.length === 0 && missing(app).length > 0) unlinked.set(app.id, { app, target });
        }
        const whole = failed[0];
        if (found.length === 0 && whole !== undefined && !namespaces.has(app.slug))
          namespaces.set(app.slug, whole);
        indexed.set(app.slug, found);
      });

    const reported = Effect.sync(() => {
      progress.unavailableApps = unavailableApps();
    });
    const projected = (
      app: ListedApp,
      list: (accounts: AppAccounts) => ReturnType<typeof listTools<Error>>,
    ) =>
      discoverApp(app, "mcp.discovery.tools", list).pipe(
        Effect.flatMap((result) => project(app, result)),
        Effect.andThen(reported),
      );
    const toolsOf = onceEach((app: ListedApp) =>
      projected(app, (accounts) => listTools(backend, app.id, accounts, settled)),
    );
    const withTools = (app: ListedApp) => ({ app, load: toolsOf(app) });
    const withNamedTools = (names: ReadonlyArray<string>) => (app: ListedApp) => {
      const paths = names
        .filter((name) => within(name, app.slug))
        .map((name) => name.slice(app.slug.length + 1));
      return {
        app,
        load: projected(app, (accounts) =>
          listNamedTools(backend, app.id, accounts, settled, paths),
        ),
      };
    };
    const searchBatches = new Map<AppId, ReadonlyArray<AppId>>();
    const claimSearchBatch = (selected: ReadonlyArray<{ readonly app: ListedApp }>) =>
      Effect.sync(() => {
        const batch = selected.map(({ app }) => app.id).filter((app) => !searchBatches.has(app));
        for (const app of batch) searchBatches.set(app, batch);
      });
    const searchOf = onceEach((app: ListedApp) =>
      discoverApp(app, "mcp.discovery.search", (accounts) =>
        backend.searchableTools(
          { app: app.id, accounts },
          {
            reportRunningAfterMillis: discoveryWaitMs,
            refreshStale: false,
            searchBatch: searchBatches.get(app.id) ?? [app.id],
          },
        ),
      ).pipe(
        Effect.flatMap((result) => projectSearch(app, result)),
        Effect.andThen(reported),
      ),
    );
    const load = (
      selected: ReadonlyArray<{ readonly app: ListedApp; readonly load: Effect.Effect<void> }>,
    ) =>
      Effect.gen(function* () {
        const watch: Effect.Effect<never> = Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const quiet = progressed + discoveryIdleMs;
          let next = now + discoveryWaitMs;
          const stalled: Array<AppId> = [];
          for (const { app } of selected) {
            const from = started.get(app.id);
            if (from === undefined || !running.get(app.id)) continue;
            const due = Math.max(from + discoveryWaitMs, quiet);
            if (due <= now) stalled.push(app.id);
            else next = Math.min(next, due);
          }
          if (stalled.length > 0) {
            yield* Effect.annotateCurrentSpan("executor.discovery.stopped", stalled.length);
            for (const app of stalled) yield* stop(app);
          }
          yield* Effect.sleep(Duration.millis(next - now));
          return yield* watch;
        });
        yield* Effect.raceFirst(
          Effect.forEach(selected, ({ load }) => load, { concurrency: "unbounded", discard: true }),
          watch,
        );
      });
    const loadForProgram = (
      selected: ReadonlyArray<{ readonly app: ListedApp; readonly load: Effect.Effect<void> }>,
    ) =>
      Effect.raceFirst(
        Effect.forEach(selected, ({ load }) => load, { concurrency: "unbounded", discard: true }),
        programDeadline.pipe(Effect.andThen(Effect.interrupt)),
      );
    const named = (names: ReadonlyArray<string> | "all") =>
      names === "all" ? apps : apps.filter((app) => names.some((name) => within(name, app.slug)));
    const revealNamed = (selected: ReadonlyArray<{ readonly app: ListedApp }>) =>
      Effect.forEach(
        selected,
        ({ app }) => {
          const entry = namespaces.get(app.slug);
          return unique(app) && entry !== undefined && entry !== "available"
            ? reveal(entry)
            : Effect.void;
        },
        { discard: true },
      );
    const byPath = <A extends { readonly path: string }>(left: A, right: A) =>
      left.path < right.path ? -1 : left.path > right.path ? 1 : 0;

    const described = (names: ReadonlyArray<string> | "all", loading = withTools) =>
      Effect.gen(function* () {
        const selected = named(names).map(loading);
        if (names !== "all") for (const name of names) wanted.add(name);
        yield* load(selected);
        if (names !== "all") yield* revealNamed(selected);
        const entries = selected
          .flatMap(({ app }) => (unique(app) ? (listed.get(app.slug) ?? []) : []))
          .sort(byPath);
        yield* Effect.annotateCurrentSpan({
          "executor.discovery.apps": selected.length,
          "executor.discovery.tools": entries.length,
        });
        return entries;
      }).pipe(withOperationSpan("mcp.describe.discovery"));
    const describedAlone = (names: ReadonlyArray<string>) =>
      described(names, withNamedTools(names));
    const listsTools = (targets: ReadonlyArray<SearchTarget>) =>
      targets.length === 0
        ? Effect.succeed([])
        : backend
            .searchTools({
              targets: targets.map((target) => searchTarget(target, [])),
              query: "",
              offset: 0,
              limit: 1,
              presence: true,
            })
            .pipe(
              Effect.map(({ lists = [...targets.keys()], missing }) =>
                [...lists, ...missing].map((index) => targets[index]?.id),
              ),
            );
    const reportUnlinked: Report["unlinked"] = (query, namespace) =>
      Effect.gen(function* () {
        const asked = apps.flatMap((app) => {
          const entry = unlinked.get(app.id);
          return entry === undefined || (namespace !== "" && !within(namespace, app.slug))
            ? []
            : [entry];
        });
        const noted = (
          namespace === "" ? bestNamed(query, asked, ({ app }) => [app.name, app.slug]) : asked
        ).slice(0, defaultSearchLimits.accountNotices);
        const usable = yield* listsTools(
          noted.flatMap(({ target }) => (target === undefined ? [] : [target])),
        );
        for (const { app } of noted)
          if (!usable.includes(app.id)) yield* reveal(accountRequired(app));
      }).pipe(Effect.catch((error) => recordFailure(progress, error)));
    const lost: Report["lost"] = (targets) =>
      Effect.sync(() => {
        if (targets.length === 0) return;
        for (const target of targets) {
          const app = apps.find((candidate) => candidate.id === target.id);
          if (app === undefined) continue;
          const kept = indexed.get(app.slug);
          if (kept !== undefined)
            indexed.set(
              app.slug,
              kept.filter((candidate) => candidate.listing !== target.listing),
            );
          const failed = searchFailures.get(app.id) ?? [];
          searchFailures.set(app.id, failed);
          failed.push({
            app: app.id,
            name: app.name,
            reason: diagnostic(
              new ToolSearchUnavailable({ app: app.id, reason: "removed" }),
              site("discover"),
            ),
          });
        }
        progress.unavailableApps = unavailableApps();
      });
    const searchable = (names: ReadonlyArray<string> | "all") =>
      Effect.gen(function* () {
        const selected = named(names).map((app) => ({ app, load: searchOf(app) }));
        yield* claimSearchBatch(selected);
        yield* load(selected);
        if (names !== "all") yield* revealNamed(selected);
        const targets = selected
          .flatMap(({ app }) => (unique(app) ? (indexed.get(app.slug) ?? []) : []))
          .sort(byPath);
        yield* Effect.annotateCurrentSpan({
          "executor.discovery.apps": selected.length,
          "executor.discovery.targets": targets.length,
        });
        return targets;
      }).pipe(withOperationSpan("mcp.search.discovery"));
    const reachable = (names: ReadonlySet<string>) =>
      apps.filter((app) => names.has(app.slug)).map(withTools);
    const slugs = new Set(apps.map((app) => app.slug));
    const callable = (selected: ReadonlyArray<ReturnType<typeof withTools>>) =>
      Effect.forEach(
        selected,
        ({ app }) =>
          Effect.gen(function* () {
            const listedEntries = listed.get(app.slug);
            if (!unique(app) || listedEntries === undefined || app.slug in tools) return;
            const prefix = app.slug.length + 1;
            const target = loadedTargets.get(app.slug);
            const wanted = [...(programNames.get(app.slug) ?? [])].filter(
              (name) => !listedEntries.some((entry) => entry.path === `${app.slug}.${name}`),
            );
            const unlistedEntries =
              target === undefined || wanted.length === 0 || !(yield* acceptsUnlisted(target.id))
                ? []
                : wanted.flatMap((name): Array<Entry> => {
                    const tool = toolName(name);
                    return Schema.is(ToolName)(tool)
                      ? [
                          {
                            path: `${app.slug}.${name}`,
                            tool: {
                              name: tool,
                              description: "",
                              inputSchema: {},
                              app: target.id,
                              version: target.version,
                            },
                            target,
                          },
                        ]
                      : [];
                  });
            const found = [...listedEntries, ...unlistedEntries];
            tools[app.slug] = Object.fromEntries(
              found.map((entry) => [entry.path.slice(prefix), program(entry)] as const),
            );
          }),
        { discard: true },
      );
    const open = onceEach((app: ListedApp) =>
      Effect.gen(function* () {
        const selected = [withTools(app)];
        yield* loadForProgram(selected);
        yield* callable(selected);
        const loaded = tools[app.slug];
        yield* Effect.annotateCurrentSpan(
          "executor.discovery.tools",
          loaded === undefined ? 0 : Object.keys(loaded).length,
        );
        return loaded;
      }).pipe(withOperationSpan("mcp.discovery.namespace")),
    );
    const namespacesOnUse = (provide: <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E>) =>
      Object.fromEntries(
        apps.flatMap((app) =>
          unique(app) && !(app.slug in tools)
            ? [[app.slug, Namespace.lazy({ load: provide(open(app)) })] as const]
            : [],
        ),
      );
    const exactEntry = (path: string) =>
      Effect.gen(function* () {
        const app = apps.find(
          (candidate) => unique(candidate) && path.startsWith(`${candidate.slug}.`),
        );
        if (app === undefined || app.activeVersion === null) return undefined;
        const unlisted = yield* acceptsUnlisted(app.id);
        const skipsAccounts = yield* resolvesAccounts(app.id);
        if (!unlisted && !skipsAccounts) return undefined;
        const name = toolName(path.slice(app.slug.length + 1));
        if (!Schema.is(ToolName)(name)) return undefined;
        let linked: McpAppAccounts = {};
        if (!skipsAccounts) {
          const found = yield* Effect.option(accountsOf(app.id));
          if (Option.isNone(found)) return undefined;
          linked = found.value;
        }
        const version = app.activeVersion;
        const target: Target = {
          ...placeOf(app, linked),
          routers: new Map(),
          version,
          linked,
        };
        const tool: AppTool = { name, description: "", inputSchema: {}, app: app.id, version };
        const entry: Entry = {
          path,
          tool,
          target,
          exact: true,
          ...(skipsAccounts ? { resolvesAccounts: true } : {}),
          ...(unlisted ? {} : { speculative: true }),
        };
        return entry;
      });
    const direct = (selected: ReadonlyArray<ReturnType<typeof withTools>>, reach: Reach) =>
      Effect.gen(function* () {
        if (reach.reason === "dynamic" || reach.reason === "parse") return new Set<AppId>();
        const served = new Set<AppId>();
        for (const { app } of selected) {
          const wanted = reach.called.get(app.slug);
          if (!unique(app) || reach.opaque.has(app.slug) || wanted === undefined) continue;
          if (wanted.size === 0 || app.slug in tools) continue;
          const entries: Array<Entry> = [];
          for (const name of wanted) {
            const entry = yield* exactEntry(`${app.slug}.${name}`);
            if (entry === undefined) break;
            entries.push(entry);
          }
          if (entries.length !== wanted.size) continue;
          const prefix = app.slug.length + 1;
          tools[app.slug] = Object.fromEntries(
            entries.map((entry) => [entry.path.slice(prefix), program(entry)] as const),
          );
          namespaces.set(app.slug, "available");
          served.add(app.id);
        }
        return served;
      });
    const readAgain = (entry: Entry, accounts: AppAccounts) =>
      Effect.gen(function* () {
        const tools =
          definitions.get(entry.target.id)?.deref() ??
          (yield* listTools(backend, entry.target.id, accounts, Effect.void, entry.target.version))
            .tools;
        definitions.set(entry.target.id, new WeakRef(tools));
        const tool = tools.find((candidate) => candidate.name === entry.tool.name);
        return (
          tool ?? (yield* toolError(`The definition of '${entry.path}' could not be read again`))
        );
      });
    const definition = (entry: Entry): Effect.Effect<Entry, Error> =>
      Effect.gen(function* () {
        const loaded = loadedWith.get(entry.target.slug);
        if (entry.reduced !== true || loaded === undefined) return entry;
        const reading = readings.get(entry.target.id) ?? Semaphore.makeUnsafe(1);
        readings.set(entry.target.id, reading);
        const tool =
          wantedTools.get(entry.path) ??
          (yield* reading
            .withPermits(1)(readAgain(entry, loaded.accounts))
            .pipe(
              Effect.timeoutOrElse({
                duration: discoveryWaitMs,
                orElse: () =>
                  Effect.fail(toolError(`Reading the definition of '${entry.path}' took too long`)),
              }),
            ));
        const { reduced: _reduced, ...whole } = entry;
        return { ...whole, tool };
      });
    const readable = (entry: Entry): Effect.Effect<Entry> =>
      definition(entry).pipe(
        Effect.catch((error) =>
          Effect.as(reportFailure(error), {
            ...entry,
            tool: {
              ...entry.tool,
              description:
                "This tool exists, but its definition could not be read just now, so its input and output are not shown. Describe it again in a moment.",
            },
          }),
        ),
      );
    const full = (entry: Entry): Effect.Effect<Entry> => {
      const describeTool = backend.describeTool;
      if (describeTool === undefined || (entry.tool as AppTool & PerTool).perTool !== true)
        return readable(entry);
      return describeTool({
        app: entry.tool.app,
        version: entry.tool.version,
        tool: entry.tool.name,
      }).pipe(
        Effect.flatMap((tool) =>
          tool === undefined || (tool as AppTool & AppOnly).appOnly === true
            ? readable(entry)
            : Effect.succeed({ ...entry, tool: { ...tool, app: entry.tool.app } }),
        ),
        Effect.catch(() => readable(entry)),
      );
    };
    return {
      tools,
      namespaces,
      namespacesOnUse,
      direct,
      load,
      callable,
      reachable,
      call,
      described,
      describedAlone,
      full,
      searchable,
      report: { lost, unlinked: reportUnlinked } satisfies Report,
      unavailableApps,
      unknownTool: (error: CodeMode.Diagnostic) => unknownTool(error, loadedFrom, slugs),
      exact: exactEntry,
      unlisted: (path: string) =>
        Effect.gen(function* () {
          if (backend.acceptsUnlistedTools === undefined) return undefined;
          const target = [...loadedTargets.values()].find((candidate) =>
            path.startsWith(`${candidate.path}.`),
          );
          if (target === undefined) return undefined;
          if (!(yield* acceptsUnlisted(target.id))) return undefined;
          const name = toolName(path.slice(target.path.length + 1));
          if (!Schema.is(ToolName)(name)) return undefined;
          const tool: AppTool = {
            name,
            description: "",
            inputSchema: {},
            app: target.id,
            version: target.version,
          };
          const entry: Entry = { path, tool, target };
          return entry;
        }),
      recheck: (error: CodeMode.Diagnostic) => {
        const loaded = loadedWith.get(unknownPath(error)?.split(".")[0] ?? "");
        return loaded === undefined
          ? Effect.void
          : backend
              .listTools({ app: loaded.app, accounts: loaded.accounts, limit: 1 })
              .pipe(
                Effect.timeoutOption(recheckWaitMillis),
                Effect.ignore,
                Effect.withSpan("mcp.execute.recheck"),
              );
      },
    };
  });
}

const recheckWaitMillis = 2_000;

type Namespaces = Map<string, typeof UnavailableApp.Type | "available">;

export type ExecutionProgress = {
  readonly calls: Array<{
    readonly name: string;
    outcome: McpToolCall["outcome"] | "running";
    durationMs?: number;
    toolError?: true;
    reference?: string;
    deployedFormat?: string;
  }>;
  readonly callFibers: Map<number, number>;
  readonly asked: Map<number, boolean>;
  phase: "discovery" | "program";
  unavailableApps: ReadonlyArray<typeof UnavailableApp.Type>;
  readonly failures: Array<Error>;
  readonly held: HeldResults;
  readonly sizes: Map<number, ResultSize>;
  reference: string | undefined;
};
export const executionProgress = (reference: string | undefined): ExecutionProgress => ({
  calls: [],
  callFibers: new Map(),
  asked: new Map(),
  phase: "discovery",
  unavailableApps: [],
  failures: [],
  held: makeHeldResults(),
  sizes: new Map(),
  reference,
});
const recordFailure = (progress: ExecutionProgress, error: Error) =>
  Effect.sync(() => {
    progress.failures.push(error);
  });
const callRecorder = (progress: ExecutionProgress) =>
  Effect.map(Effect.fiberId, (fiber) => {
    const index = progress.callFibers.get(fiber);
    let reference: string | undefined;
    return {
      record: (recorded: string) => {
        reference = recorded;
        const call = index === undefined ? undefined : progress.calls[index];
        if (call !== undefined) call.reference = recorded;
      },
      reference: () => reference,
    };
  });
export const callLog = (reference: string | undefined): { callLog: CallLog } | {} =>
  reference === undefined ? {} : { callLog: { reference, note: callLogNote } };
const toolReportedError = (progress: ExecutionProgress) =>
  Effect.map(Effect.fiberId, (fiber) => {
    const index = progress.callFibers.get(fiber);
    const call = index === undefined ? undefined : progress.calls[index];
    if (call !== undefined) call.toolError = true;
  });

const DeployedApp = Schema.Struct({
  format: Schema.Struct({ name: Schema.Literals(["v1", "v2"]) }),
});
const DeployAnswer = Schema.Union([Schema.Struct({ app: DeployedApp }), DeployedApp]);
export const noteDeployedFormat =
  (progress: ExecutionProgress, index: number | undefined) => (value: unknown) => {
    const call = index === undefined ? undefined : progress.calls[index];
    const answer = Option.getOrUndefined(Schema.decodeUnknownOption(DeployAnswer)(value));
    if (call === undefined || answer === undefined) return;
    call.deployedFormat =
      deployedFormats[("app" in answer ? answer.app : answer).format.name].summary;
  };

const noteSize = (progress: ExecutionProgress, value: unknown) =>
  Effect.map(Effect.fiberId, (fiber) => {
    const index = progress.callFibers.get(fiber);
    const size = measuredSize(value);
    if (index !== undefined && size !== undefined) progress.sizes.set(index, size);
  });

const unknownPath = (error: CodeMode.Diagnostic) =>
  error.kind === "UnknownTool"
    ? /^(?:Unknown tool(?: namespace)? |Tool )'([^']*)'/.exec(error.message)?.[1]
    : undefined;

const unknownTool = (
  error: CodeMode.Diagnostic,
  loadedFrom: ReadonlyMap<string, VersionId>,
  slugs: ReadonlySet<string>,
) => {
  const path = unknownPath(error);
  if (path === undefined) return undefined;
  const segments = path.split(".");
  const slug = segments[0] ?? "";
  for (let length = segments.length; length > 0; length--) {
    const version = loadedFrom.get(segments.slice(0, length).join("."));
    if (version !== undefined)
      return `This execute loaded '${slug}' from version ${version} when it first reached the app. If the app was deployed after that, call its new tools in a new execute. If the tool was added to the service behind the app, Executor is checking the app for new tools now; they appear within a few minutes, so call it again in a new execute. Otherwise use search to find the app's tools.`;
  }
  if (!slugs.has(slug))
    return `No app '${slug}' existed when this execute started. If it was created or deployed during this execute, call it in a new execute. Otherwise use search to find available tools.`;
  return undefined;
};

const unavailableTarget = (error: CodeMode.Diagnostic, namespaces: Namespaces) => {
  const path = unknownPath(error);
  return path === undefined ? undefined : unavailableAt(path, namespaces);
};
const unavailableAt = (path: string, namespaces: Namespaces) => {
  const segments = path.split(".");
  for (let length = segments.length; length > 0; length--) {
    const found = namespaces.get(segments.slice(0, length).join("."));
    if (found === "available") return undefined;
    if (found !== undefined) return found;
  }
  return undefined;
};

const unavailableMessage = (unavailable: typeof UnavailableApp.Type) =>
  unavailable.reason.startsWith("{")
    ? unavailable.reason
    : `${unavailable.name} could not be loaded in this execution (${unavailable.reason}); its tools cannot be called until it loads.`;

export const reportedCalls = (progress: ExecutionProgress): Array<McpToolCall> =>
  progress.calls.flatMap((call) => {
    if (call === undefined) return [];
    const outcome =
      call.outcome === "running"
        ? "interrupted"
        : call.outcome === "success" && call.toolError === true
          ? "failure"
          : call.outcome;
    return [
      {
        name: call.name,
        outcome,
        ...(call.durationMs === undefined ? {} : { durationMs: call.durationMs }),
        ...(call.reference === undefined || outcome === "success"
          ? {}
          : { reference: call.reference }),
        ...(call.deployedFormat === undefined || outcome !== "success"
          ? {}
          : { deployedFormat: call.deployedFormat }),
      },
    ];
  });

const interruptedSiblingsNote =
  "Other tool calls were still running when the program stopped and were interrupted. toolCalls lists every call with its outcome: calls marked success did run.";

const settleSiblingsAdvice =
  "To keep the results of the calls that succeed when one fails, use Promise.allSettled or a .catch on each call.";

const interruptedNote = (kind: CodeMode.DiagnosticKind) =>
  kind === "ToolFailure"
    ? `${interruptedSiblingsNote} ${settleSiblingsAdvice}`
    : interruptedSiblingsNote;

const namedCalls = 5;

const callNames = (calls: ReadonlyArray<McpToolCall>) => {
  const names = new Map<string, number>();
  for (const { name } of calls) names.set(name, (names.get(name) ?? 0) + 1);
  const listed = [...names]
    .slice(0, namedCalls)
    .map(([name, times]) => (times === 1 ? name : `${name} (${times} times)`));
  const more = names.size > namedCalls ? ` and ${names.size - namedCalls} more` : "";
  return `${listed.join(", ")}${more}`;
};

const failedLast = (
  { kind, properties }: CodeMode.Diagnostic,
  failed: ReadonlyArray<McpToolCall>,
) => {
  if (kind !== "ToolFailure") return undefined;
  if (failed.length === 1) return failed[0];
  const reference = properties?.["reference"];
  return reference === undefined ? undefined : failed.find((call) => call.reference === reference);
};

const endedNote = (error: CodeMode.Diagnostic, toolCalls: ReadonlyArray<McpToolCall>) => {
  const finished = toolCalls.filter(({ outcome }) => outcome === "success");
  const failures = toolCalls.filter(({ outcome }) => outcome === "failure");
  const last = failedLast(error, failures);
  const failed = failures.filter((call) => call !== last);
  const ended = [
    ...(finished.length === 0 ? [] : [`${callNames(finished)} had finished`]),
    ...(failed.length === 0 ? [] : [`${callNames(failed)} had failed`]),
  ];
  return ended.length === 0
    ? undefined
    : `Before the program stopped, ${ended.join(" and ")}. Nothing was rolled back, so check what those calls did before running them again. toolCalls lists every call with its outcome.`;
};

export const timeoutMessage = (timeoutMs: number, phase: "discovery" | "program") =>
  phase === "discovery"
    ? `Execution timed out after ${timeoutMs}ms while loading app tools; no program code ran.`
    : `Execution timed out after ${timeoutMs}ms; earlier tool calls may have completed.`;

export const timeoutDeliveryMs = 1_000;

const deadlineClock = (
  clock: Clock.Clock,
  timeoutMs: number,
  deadline: Effect.Effect<void>,
): Clock.Clock => ({
  currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
  currentTimeMillis: clock.currentTimeMillis,
  currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
  currentTimeNanos: clock.currentTimeNanos,
  monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
  monotonicTimeNanos: clock.monotonicTimeNanos,
  sleep: (duration) =>
    Duration.toMillis(duration) === timeoutMs ? deadline : clock.sleep(duration),
});

export type Program = (
  backend: McpBackend<Error>,
  limits: McpLimits,
  deadline: Effect.Effect<void>,
  progress: ExecutionProgress,
) => Effect.Effect<typeof ExecuteResult.Type>;

export const executeProgram =
  (code: string): Program =>
  (backend, limits, deadline, progress) =>
    runProgram(backend, limits, code, deadline, progress);

function runProgram(
  backend: McpBackend<Error>,
  limits: McpLimits,
  code: string,
  deadline: Effect.Effect<void>,
  progress: ExecutionProgress,
) {
  return Effect.suspend(() => {
    const failure = (kind: CodeMode.DiagnosticKind, message: string) => ({
      execution: executionDiagnostic({
        ok: false as const,
        error: { kind, message },
        toolCalls: reportedCalls(progress),
      }),
      unavailableApps: progress.unavailableApps,
    });
    return Effect.gen(function* () {
      const clock = yield* Clock.Clock;
      const tools: McpBackend<Error> = {
        ...backend,
        callTool: (input, options) =>
          backend.callTool(input, options).pipe(Effect.provideService(Clock.Clock, clock)),
      };
      const reach = yield* programReach(code, true);
      const speculativeMissing = new Map<
        string,
        { readonly index: number | undefined; readonly path: string }
      >();
      const markSpeculativeMissing = (path: string, message: string) =>
        Effect.map(Effect.fiberId, (fiber) => {
          speculativeMissing.set(message, { index: progress.callFibers.get(fiber), path });
        });
      const tryHinted =
        reach.reason === "static" &&
        reach.apps.size > 0 &&
        reach.opaque.size === 0 &&
        tools.hintAppBySlug !== undefined
          ? yield* Effect.gen(function* () {
              const hints = new Map<string, Pick<App, "id" | "name" | "slug" | "activeVersion">>();
              for (const slug of reach.apps) {
                const wanted = reach.called.get(slug);
                if (wanted === undefined || wanted.size === 0) return undefined;
                for (const name of wanted) {
                  if (!Schema.is(ToolName)(toolName(name))) return undefined;
                }
                const hinted = yield* tools.hintAppBySlug!(slug);
                if (hinted === undefined || hinted.activeVersion === null) return undefined;
                hints.set(slug, hinted);
              }
              return hints;
            })
          : undefined;
      const fallbackCatalog = yield* Effect.cached(
        catalog(tools, progress, deadline, reach.named, markSpeculativeMissing).pipe(
          Effect.tapError((error) => recordFailure(progress, error)),
        ),
      );
      let loadedFallback = false;
      const getFallback = fallbackCatalog.pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            loadedFallback = true;
          }),
        ),
      );
      const unread = new Map<string, Error>();
      const unreadCalls = new Set<number>();
      const failUnread = (error: Error) =>
        Effect.gen(function* () {
          const index = progress.callFibers.get(yield* Effect.fiberId);
          if (index !== undefined) unreadCalls.add(index);
          const message = diagnostic(error, { operation: "call", reference: progress.reference });
          unread.set(message, error);
          return yield* toolError(message);
        });
      const prepared =
        tryHinted !== undefined
          ? yield* Effect.gen(function* () {
              const hintedCatalog: Catalog = Object.create(null);
              const site = (operation: FailureSite["operation"]): FailureSite => ({
                operation,
                reference: progress.reference,
              });
              for (const [slug, hint] of tryHinted) {
                const wanted = reach.called.get(slug)!;
                const entries: Array<readonly [string, Tool.Tool]> = [];
                for (const name of wanted) {
                  const fullPath = `${slug}.${name}`;
                  const resolvedName = toolName(name) as ToolName;
                  entries.push([
                    name,
                    Tool.make({
                      description: "",
                      input: { type: "object" },
                      output: Schema.Json,
                      execute: (rawInput) =>
                        Effect.gen(function* () {
                          const recorded = yield* callRecorder(progress);
                          const input = yield* Schema.decodeUnknownEffect(Json)(rawInput).pipe(
                            Effect.mapError(() => toolError("Tool arguments must be JSON")),
                          );
                          if (hasAccountsKey(input)) {
                            const fb = yield* getFallback.pipe(Effect.catch(failUnread));
                            const found = (yield* fb.described([fullPath])).find(
                              (c) => c.path === fullPath,
                            );
                            if (found === undefined) {
                              const message = `Tool '${fullPath}' is not available`;
                              yield* markSpeculativeMissing(fullPath, message);
                              return yield* toolError(message);
                            }
                            return yield* fb.call(found)(input);
                          }
                          const attempt = yield* Effect.result(
                            tools
                              .callTool({
                                app: hint.id,
                                accounts: { app: {} },
                                tool: resolvedName,
                                input,
                              })
                              .pipe(
                                Effect.provideService(ExpectedAppSlug, slug),
                                Effect.provideService(RecordApprovalKind, true),
                                Effect.provideService(ToolCallRecorded, recorded.record),
                              ),
                          );
                          if (attempt._tag === "Success") {
                            const result = attempt.success;
                            if (result.status !== "completed")
                              return yield* approvalRequired(result).pipe(
                                Effect.mapError((error) => {
                                  const reference = recorded.reference();
                                  return toolError(
                                    diagnostic(error, site("call")),
                                    undefined,
                                    reference === undefined ? undefined : { reference },
                                  );
                                }),
                              );
                            if (result.toolError === true) yield* toolReportedError(progress);
                            yield* noteSize(progress, result.value);
                            return result.value;
                          }
                          const error = attempt.failure;
                          if (Schema.is(SlugHintStale)(error)) {
                            const fb = yield* getFallback.pipe(Effect.catch(failUnread));
                            const found =
                              (yield* fb.exact(fullPath)) ??
                              (yield* fb.described([fullPath])).find((c) => c.path === fullPath);
                            if (found === undefined) {
                              const message = `Tool '${fullPath}' is not available`;
                              yield* markSpeculativeMissing(fullPath, message);
                              return yield* toolError(message);
                            }
                            return yield* fb.call(found)(input);
                          }
                          const errorMessage = diagnostic(error, site("call"));
                          if (Schema.is(ToolNotFound)(error)) {
                            const unlisted =
                              tools.acceptsUnlistedTools === undefined
                                ? false
                                : yield* tools
                                    .acceptsUnlistedTools(hint.id)
                                    .pipe(Effect.orElseSucceed(() => false));
                            if (!unlisted) yield* markSpeculativeMissing(fullPath, errorMessage);
                          }
                          const reference = recorded.reference();
                          return yield* toolError(
                            errorMessage,
                            undefined,
                            reference === undefined ? undefined : { reference },
                          );
                        }),
                    }),
                  ]);
                }
                hintedCatalog[slug] = Object.fromEntries(entries);
              }
              return {
                hinted: true as const,
                tools: hintedCatalog,
                namespaces: new Map() as Namespaces,
                namespacesOnUse: () => ({}) as Catalog,
                searchable: (names: ReadonlyArray<string> | "all") =>
                  getFallback.pipe(
                    Effect.flatMap((fb) => fb.searchable(names)),
                    Effect.orElseSucceed(() => []),
                  ),
                described: (names: ReadonlyArray<string> | "all") =>
                  getFallback.pipe(
                    Effect.flatMap((fb) => fb.described(names)),
                    Effect.orElseSucceed(() => []),
                  ),
                full: (entry: Entry) =>
                  getFallback.pipe(
                    Effect.flatMap((fb) => fb.full(entry)),
                    Effect.orElseSucceed(() => entry),
                  ),
                report: {
                  lost: (targets) =>
                    getFallback.pipe(
                      Effect.flatMap((fb) => fb.report.lost(targets)),
                      Effect.ignore,
                    ),
                  unlinked: (query, namespace) =>
                    getFallback.pipe(
                      Effect.flatMap((fb) => fb.report.unlinked(query, namespace)),
                      Effect.ignore,
                    ),
                } satisfies Report,
                unavailableApps: () => progress.unavailableApps,
                unknownTool: () => undefined as string | undefined,
                recheck: (_error: CodeMode.Diagnostic) => Effect.void,
              };
            })
          : yield* Effect.gen(function* () {
              const loaded = yield* Effect.gen(function* () {
                const discovered = yield* catalog(
                  tools,
                  progress,
                  deadline,
                  reach.named,
                  markSpeculativeMissing,
                );
                const reached = discovered.reachable(reach.apps);
                const served = yield* discovered.direct(reached, reach);
                const reachable = reached.filter(({ app }) => !served.has(app.id));
                yield* Effect.annotateCurrentSpan({
                  "executor.discovery.reachable": reachable.length,
                  "executor.discovery.reach_reason": reach.reason,
                });
                yield* discovered.load(reachable);
                yield* discovered.callable(reachable);
                yield* Effect.annotateCurrentSpan({
                  "executor.discovery.tools": Object.values(discovered.tools).reduce(
                    (sum, entries) => sum + Object.keys(entries).length,
                    0,
                  ),
                  "executor.discovery.unavailable": progress.unavailableApps.length,
                });
                return discovered;
              }).pipe(
                withOperationSpan("mcp.catalog"),
                Effect.map(Option.some),
                Effect.raceFirst(deadline.pipe(Effect.as(Option.none()))),
              );
              return Option.isNone(loaded)
                ? undefined
                : { ...loaded.value, hinted: false as const };
            });
      if (prepared === undefined) {
        yield* Effect.annotateCurrentSpan("executor.timeout.phase", "discovery");
        return failure("TimeoutExceeded", timeoutMessage(limits.timeoutMs, "discovery"));
      }
      progress.phase = "program";
      const real = <A, E>(effect: Effect.Effect<A, E>) =>
        effect.pipe(Effect.provideService(Clock.Clock, clock));
      let searchSignatures = 0;
      const search = Tool.make({
        description:
          "Find app tools by words in their paths, descriptions and labels. Returns exact callable paths, one-line descriptions and input types, with each app and its linked accounts listed once. Use tools.search.describe for output types and whole descriptions.",
        input: SearchInput,
        output: SearchResult,
        execute: (input) =>
          real(searchPage(prepared.searchable, prepared.report, tools.searchTools, input)),
      });
      const describe = Tool.make({
        description:
          "Read the whole description and TypeScript signature, with input and output types, of tools at exact paths from tools.search.",
        input: DescribeInput,
        output: DescribeResult,
        execute: ({ paths }) => real(describeTools(prepared.described, prepared.full, paths)),
      });
      const runtime = CodeMode.make({
        tools: {
          ...prepared.namespacesOnUse(<A, E>(effect: Effect.Effect<A, E>) => effect),
          ...prepared.tools,
          search,
          "search.describe": describe,
        },
        search: (input) =>
          real(
            globalSearchPage(prepared.searchable, prepared.report, tools.searchTools, input, () => {
              searchSignatures += 1;
            }),
          ),
        limits: { timeoutMs: limits.timeoutMs, maxToolCalls: limits.maxToolCalls },
        onToolCallStart: ({ index, name }) =>
          Effect.map(Effect.fiberId, (fiber) => {
            progress.calls[index] = { name, outcome: "running" };
            progress.callFibers.set(fiber, index);
          }),
        onToolCallEnd: ({ index, outcome, durationMs, result }) =>
          Effect.map(Effect.fiberId, (fiber) => {
            const size = progress.sizes.get(index);
            progress.sizes.delete(index);
            if (outcome === "success" && size !== undefined) progress.held.add(result, size);
            progress.callFibers.delete(fiber);
            const call = progress.calls[index];
            if (call === undefined) return;
            if (!(outcome === "interrupted" && call.outcome === "awaiting-approval"))
              call.outcome = outcome;
            call.durationMs = durationMs;
          }),
      });
      const result = yield* runtime
        .execute(code)
        .pipe(
          Effect.provideService(Clock.Clock, deadlineClock(clock, limits.timeoutMs, deadline)),
          Effect.flatMap(Schema.decodeUnknownEffect(CodeMode.Result)),
        );
      result.toolCalls.forEach(({ name }, index) => {
        progress.calls[index] ??= { name, outcome: "interrupted" };
      });
      let resolvedResult = result;
      let diagTarget: {
        readonly namespaces: Namespaces;
        readonly unknownTool: (error: CodeMode.Diagnostic) => string | undefined;
        readonly recheck: (error: CodeMode.Diagnostic) => Effect.Effect<void>;
        readonly unavailableApps: () => ReadonlyArray<typeof UnavailableApp.Type>;
      } = prepared;
      const failedAs = (error: Error, operation: FailureSite["operation"]) => ({
        kind: "ToolFailure" as const,
        message: diagnostic(error, {
          operation,
          reference: progress.reference,
          othersMayHaveRun: progress.calls.some(() => true),
        }),
      });
      const matchedUnread =
        !resolvedResult.ok && resolvedResult.error.kind === "ToolFailure"
          ? unread.get(resolvedResult.error.message)
          : undefined;
      const matchedMissing =
        !resolvedResult.ok && resolvedResult.error.kind === "ToolFailure"
          ? speculativeMissing.get(resolvedResult.error.message)
          : undefined;
      if (
        matchedUnread !== undefined &&
        progress.calls.every((_, index) => unreadCalls.has(index))
      ) {
        progress.calls.length = 0;
        return failure(
          "ExecutionFailure",
          diagnostic(matchedUnread, { operation: "discover", reference: progress.reference }),
        );
      }
      if (!resolvedResult.ok && matchedUnread !== undefined) {
        resolvedResult = { ...resolvedResult, error: failedAs(matchedUnread, "call") };
      } else if (!resolvedResult.ok && matchedMissing !== undefined) {
        if (matchedMissing.index !== undefined) delete progress.calls[matchedMissing.index];
        const listed = prepared.hinted
          ? yield* Effect.result(getFallback)
          : Result.succeed(prepared);
        if (Result.isFailure(listed)) {
          resolvedResult = { ...resolvedResult, error: failedAs(listed.failure, "discover") };
        } else {
          const fb = listed.success;
          yield* fb.described([matchedMissing.path]).pipe(Effect.ignore);
          diagTarget = fb;
          resolvedResult = {
            ...resolvedResult,
            error: {
              kind: "UnknownTool" as const,
              message: fb.namespaces.has(matchedMissing.path.split(".")[0] ?? "")
                ? `Tool '${matchedMissing.path}' is not available`
                : `Unknown tool '${matchedMissing.path}'.`,
            },
          };
        }
      } else if (prepared.hinted && loadedFallback) {
        diagTarget = yield* getFallback;
      }
      const timedOut = !resolvedResult.ok && resolvedResult.error.kind === "TimeoutExceeded";
      const unavailable = resolvedResult.ok
        ? undefined
        : unavailableTarget(resolvedResult.error, diagTarget.namespaces);
      if (unavailable !== undefined)
        yield* Effect.annotateCurrentSpan("executor.unavailable_app.called", true);
      const unknown =
        resolvedResult.ok || unavailable !== undefined
          ? undefined
          : diagTarget.unknownTool(resolvedResult.error);
      if (unknown !== undefined && !resolvedResult.ok)
        yield* diagTarget.recheck(resolvedResult.error);
      const toolCalls = reportedCalls(progress);
      const reported = executionDiagnostic({
        ...resolvedResult,
        ...(resolvedResult.ok ? {} : { error: programFailure(resolvedResult.error) }),
        ...(unknown === undefined || resolvedResult.ok
          ? {}
          : { error: { ...programFailure(resolvedResult.error), suggestions: [unknown] } }),
        ...(unavailable === undefined
          ? {}
          : {
              error: {
                kind: "ToolFailure" as const,
                message: unavailableMessage(unavailable),
              },
            }),
        ...(timedOut
          ? {
              error: {
                kind: "TimeoutExceeded" as const,
                message: timeoutMessage(limits.timeoutMs, "program"),
              },
            }
          : {}),
        toolCalls,
      });
      const note =
        resolvedResult.ok || timedOut
          ? undefined
          : toolCalls.some(({ outcome }) => outcome === "interrupted")
            ? interruptedNote(unavailable === undefined ? resolvedResult.error.kind : "ToolFailure")
            : endedNote(resolvedResult.error, toolCalls);
      const execution =
        reported.ok || note === undefined
          ? reported
          : {
              ...reported,
              error: { ...reported.error, message: `${reported.error.message} ${note}` },
            };
      if (timedOut) yield* Effect.annotateCurrentSpan("executor.timeout.phase", "program");
      yield* Effect.annotateCurrentSpan(
        "executor.codemode.signatures_rendered",
        runtime.signaturesRendered() + searchSignatures,
      );
      yield* Effect.annotateCurrentSpan("executor.outcome", execution.ok ? "completed" : "failed");
      return { execution, unavailableApps: diagTarget.unavailableApps() };
    }).pipe(
      Effect.catch((error) =>
        recordFailure(progress, error).pipe(
          Effect.as(
            failure(
              "ExecutionFailure",
              diagnostic(error, { operation: "discover", reference: progress.reference }),
            ),
          ),
        ),
      ),
    );
  });
}

const programFailure = ({ properties, ...error }: CodeMode.Diagnostic) => ({
  ...error,
  ...(error.kind === "ToolFailure" ? callLog(properties?.["reference"]) : {}),
});

const callFailure = (
  path: string,
  kind: CodeMode.DiagnosticKind,
  message: string,
  matches?: ReadonlyArray<string>,
  reference?: string,
): CallOutcome => ({
  path,
  ok: false,
  error: failureDetail({ kind, message }),
  ...(matches === undefined ? {} : { matches }),
  ...callLog(reference),
});

export const continuedCall =
  ({ path, call, readOnly }: Extract<LostQuestion, { readonly status: "call" }>): Program =>
  (backend, limits, deadline, progress) =>
    Effect.gen(function* () {
      progress.asked.set(0, readOnly);
      progress.phase = "program";
      const outcome = yield* Effect.gen(function* () {
        const fiber = yield* Effect.fiberId;
        const started = yield* Clock.currentTimeMillis;
        const current: ExecutionProgress["calls"][number] = { name: path, outcome: "running" };
        progress.calls[0] = current;
        progress.callFibers.set(fiber, 0);
        const recorded = yield* callRecorder(progress);
        const attempt = yield* backend.callTool({ ...call, accounts: { app: {} } }).pipe(
          Effect.provideService(RecordApprovalKind, true),
          Effect.provideService(ToolCallRecorded, recorded.record),
          Effect.flatMap((result) =>
            result.status === "completed" ? Effect.succeed(result) : approvalRequired(result),
          ),
          Effect.result,
          Effect.ensuring(Effect.sync(() => progress.callFibers.delete(fiber))),
        );
        current.outcome = Result.isSuccess(attempt) ? "success" : "failure";
        current.durationMs = (yield* Clock.currentTimeMillis) - started;
        if (Result.isFailure(attempt))
          return callFailure(
            path,
            "ToolFailure",
            diagnostic(attempt.failure, { operation: "call", reference: progress.reference }),
            undefined,
            recorded.reference(),
          );
        const { value, toolError: reported } = attempt.success;
        if (reported === true) current.toolError = true;
        return {
          path,
          ok: true as const,
          value,
          ...(reported === true ? callLog(recorded.reference()) : {}),
        };
      }).pipe(
        Effect.map(Option.some<CallOutcome>),
        Effect.raceFirst(deadline.pipe(Effect.as(Option.none<CallOutcome>()))),
      );
      yield* Effect.annotateCurrentSpan(
        Option.isNone(outcome)
          ? { "executor.timeout.phase": "program" }
          : { "executor.call.count": 1, "executor.outcome": "completed" },
      );
      return {
        execution: Option.isNone(outcome)
          ? executionDiagnostic({
              ok: false as const,
              error: {
                kind: "TimeoutExceeded" as const,
                message: timeoutMessage(limits.timeoutMs, "program"),
              },
              toolCalls: reportedCalls(progress),
            })
          : { ok: true as const, value: outcome.value, toolCalls: reportedCalls(progress) },
        unavailableApps: progress.unavailableApps,
      };
    });

export function callTools(input: typeof CallInput.Type): Program {
  return (backend, limits, deadline, progress) =>
    Effect.suspend(() => {
      const single = "path" in input.calls;
      const requests: ReadonlyArray<typeof CallRequest.Type> =
        "path" in input.calls ? [input.calls] : input.calls;
      const failure = (kind: CodeMode.DiagnosticKind, message: string) => ({
        execution: executionDiagnostic({
          ok: false as const,
          error: { kind, message },
          toolCalls: reportedCalls(progress),
        }),
        unavailableApps: progress.unavailableApps,
      });
      if (requests.length > limits.maxToolCalls)
        return Effect.succeed(
          failure(
            "ToolCallLimitExceeded",
            `One call accepts at most ${limits.maxToolCalls} tool calls; this one has ${requests.length}.`,
          ),
        );
      const named = requests.map(({ path }) => canonical(path));
      return Effect.gen(function* () {
        const site = (operation: FailureSite["operation"]): FailureSite => ({
          operation,
          reference: progress.reference,
        });
        const hintedCalls =
          backend.hintAppBySlug !== undefined &&
          requests.length > 0 &&
          requests.every(
            (request, index) =>
              !hasAccountsKey(request.input) && parseDirectPath(named[index] ?? "") !== undefined,
          )
            ? yield* Effect.gen(function* () {
                const parsed = named.map((path) => parseDirectPath(path)!);
                const uniqueSlugs = [...new Set(parsed.map((p) => p.slug))];
                const bySlug = new Map<
                  string,
                  Pick<App, "id" | "name" | "slug" | "activeVersion">
                >();
                for (const slug of uniqueSlugs) {
                  const found = yield* backend.hintAppBySlug!(slug);
                  if (found === undefined || found.activeVersion === null) return undefined;
                  bySlug.set(slug, found);
                }
                return parsed.map((p) => ({ ...p, hint: bySlug.get(p.slug)! }));
              })
            : undefined;

        const unknownOutcome = (
          discovered: Effect.Success<ReturnType<typeof catalog>>,
          request: typeof CallRequest.Type,
          path: string,
          entries: ReadonlyArray<Entry>,
        ) => {
          const unavailable = unavailableAt(path, discovered.namespaces);
          if (unavailable !== undefined)
            return callFailure(request.path, "ToolFailure", unavailableMessage(unavailable));
          const closest = nearest(
            path,
            entries
              .filter((candidate) => within(path, candidate.target.slug))
              .map((candidate) => candidate.path),
            3,
          );
          return callFailure(
            request.path,
            "UnknownTool",
            `No tool at ${request.path}. Use search to find exact paths.`,
            closest.map((match) => CodeMode.toolExpression(match)),
          );
        };

        if (hintedCalls !== undefined) {
          progress.phase = "program";
          const fallbackSpeculativeNotFound = new Set<number>();
          const fallbackCatalog = yield* Effect.cached(
            catalog(backend, progress, deadline, new Map(), () =>
              Effect.map(Effect.fiberId, (fiber) => {
                const idx = progress.callFibers.get(fiber);
                if (idx !== undefined) fallbackSpeculativeNotFound.add(idx);
              }),
            ).pipe(Effect.tapError((error) => recordFailure(progress, error))),
          );
          const unread = new Map<number, Error>();
          let usedFallback = false;
          const getFallback = fallbackCatalog.pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                usedFallback = true;
              }),
            ),
          );
          const runHinted = (
            request: typeof CallRequest.Type,
            index: number,
          ): Effect.Effect<CallOutcome> =>
            Effect.gen(function* () {
              const path = named[index] ?? "";
              const { slug, name: tool, hint } = hintedCalls[index]!;
              const expr = CodeMode.toolExpression(path);
              const fiber = yield* Effect.fiberId;
              const started = yield* Clock.currentTimeMillis;
              progress.calls[index] = { name: expr, outcome: "running" };
              progress.callFibers.set(fiber, index);
              const finish = (outcome: "success" | "failure") =>
                Effect.gen(function* () {
                  const recorded = progress.calls[index];
                  if (recorded === undefined) return;
                  recorded.outcome = outcome;
                  recorded.durationMs = (yield* Clock.currentTimeMillis) - started;
                });
              return yield* Effect.gen(function* () {
                const recorded = yield* callRecorder(progress);
                if (!isJsonValue(request.input)) {
                  yield* finish("failure");
                  return callFailure(expr, "ToolFailure", "Tool arguments must be JSON");
                }
                const attempt = yield* Effect.result(
                  backend
                    .callTool({
                      app: hint.id,
                      accounts: { app: {} },
                      tool,
                      input: request.input,
                    })
                    .pipe(
                      Effect.provideService(ExpectedAppSlug, slug),
                      Effect.provideService(RecordApprovalKind, true),
                      Effect.provideService(ToolCallRecorded, recorded.record),
                    ),
                );
                if (attempt._tag === "Success") {
                  const result = attempt.success;
                  if (result.status !== "completed") {
                    const err = yield* Effect.flip(approvalRequired(result));
                    yield* finish("failure");
                    return callFailure(
                      expr,
                      "ToolFailure",
                      diagnostic(err, site("call")),
                      undefined,
                      recorded.reference(),
                    );
                  }
                  if (result.toolError === true) yield* toolReportedError(progress);
                  yield* finish("success");
                  return {
                    path: expr,
                    ok: true as const,
                    value: result.value,
                    ...(progress.calls[index]?.toolError === true
                      ? callLog(progress.calls[index]?.reference)
                      : {}),
                  };
                }
                const error = attempt.failure;
                if (Schema.is(SlugHintStale)(error)) {
                  const listed = yield* Effect.result(getFallback);
                  if (Result.isFailure(listed)) {
                    unread.set(index, listed.failure);
                    yield* finish("failure");
                    return callFailure(
                      expr,
                      "ToolFailure",
                      diagnostic(listed.failure, site("call")),
                    );
                  }
                  const discovered = listed.success;
                  const exactEntry = yield* discovered.exact(path);
                  const fallbackEntries =
                    exactEntry === undefined ? yield* discovered.described([path]) : [];
                  const entry =
                    exactEntry ??
                    fallbackEntries.find((candidate) => candidate.path === path) ??
                    (yield* discovered.unlisted(path));
                  if (entry === undefined) {
                    delete progress.calls[index];
                    return unknownOutcome(discovered, request, path, fallbackEntries);
                  }
                  return yield* discovered
                    .call(entry)(request.input)
                    .pipe(
                      Effect.matchEffect({
                        onSuccess: (value) =>
                          finish("success").pipe(
                            Effect.as<CallOutcome>({
                              path: expr,
                              ok: true,
                              value,
                              ...(progress.calls[index]?.toolError === true
                                ? callLog(progress.calls[index]?.reference)
                                : {}),
                            }),
                          ),
                        onFailure: (callErr) =>
                          Effect.gen(function* () {
                            if (fallbackSpeculativeNotFound.delete(index)) {
                              const fallbackEntries = yield* discovered.described([path]);
                              delete progress.calls[index];
                              return unknownOutcome(discovered, request, path, fallbackEntries);
                            }
                            yield* finish("failure");
                            return callFailure(
                              expr,
                              "ToolFailure",
                              callErr.message,
                              undefined,
                              progress.calls[index]?.reference,
                            );
                          }),
                      }),
                    );
                }
                if (Schema.is(ToolNotFound)(error)) {
                  const unlisted =
                    backend.acceptsUnlistedTools === undefined
                      ? false
                      : yield* backend
                          .acceptsUnlistedTools(hint.id)
                          .pipe(Effect.orElseSucceed(() => false));
                  if (!unlisted) {
                    const listed = yield* Effect.result(getFallback);
                    if (Result.isFailure(listed)) {
                      delete progress.calls[index];
                      return callFailure(
                        request.path,
                        "ToolFailure",
                        diagnostic(listed.failure, site("discover")),
                      );
                    }
                    const discovered = listed.success;
                    const fallbackEntries = yield* discovered.described([path]);
                    delete progress.calls[index];
                    return unknownOutcome(discovered, request, path, fallbackEntries);
                  }
                }
                yield* finish("failure");
                return callFailure(
                  expr,
                  "ToolFailure",
                  diagnostic(error, site("call")),
                  undefined,
                  recorded.reference(),
                );
              }).pipe(Effect.ensuring(Effect.sync(() => progress.callFibers.delete(fiber))));
            });
          const outcomes = yield* Effect.forEach(requests, runHinted, {
            concurrency: "unbounded",
          }).pipe(
            Effect.map(Option.some),
            Effect.raceFirst(deadline.pipe(Effect.as(Option.none()))),
          );
          if (Option.isNone(outcomes)) {
            yield* Effect.annotateCurrentSpan("executor.timeout.phase", "program");
            return failure("TimeoutExceeded", timeoutMessage(limits.timeoutMs, "program"));
          }
          const [firstUnread] = unread.values();
          if (firstUnread !== undefined && unread.size === requests.length) {
            progress.calls.length = 0;
            return failure("ExecutionFailure", diagnostic(firstUnread, site("discover")));
          }
          yield* Effect.annotateCurrentSpan({
            "executor.call.count": requests.length,
            "executor.outcome": "completed",
          });
          const unavailable = usedFallback
            ? (yield* getFallback).unavailableApps()
            : progress.unavailableApps;
          return {
            execution: {
              ok: true as const,
              value: single ? (outcomes.value[0] ?? null) : outcomes.value,
              toolCalls: reportedCalls(progress),
            },
            unavailableApps: unavailable,
          };
        }

        const speculativeNotFound = new Set<number>();
        const loaded = yield* Effect.gen(function* () {
          const discovered = yield* catalog(backend, progress, deadline, new Map(), () =>
            Effect.map(Effect.fiberId, (fiber) => {
              const idx = progress.callFibers.get(fiber);
              if (idx !== undefined) speculativeNotFound.add(idx);
            }),
          );
          const exact = yield* Effect.forEach(
            named,
            (path, index) =>
              path === "" || hasAccountsKey(requests[index]?.input)
                ? Effect.succeed(undefined)
                : discovered.exact(path),
            { concurrency: "unbounded" },
          );
          const listedNames = named.filter(
            (path, index) => path !== "" && exact[index] === undefined,
          );
          const entries =
            listedNames.length === 0 && named.some((path) => path !== "")
              ? []
              : yield* discovered.described(listedNames);
          return { discovered, entries, exact };
        }).pipe(
          withOperationSpan("mcp.catalog"),
          Effect.map(Option.some),
          Effect.raceFirst(deadline.pipe(Effect.as(Option.none()))),
        );
        if (Option.isNone(loaded)) {
          yield* Effect.annotateCurrentSpan("executor.timeout.phase", "discovery");
          return failure("TimeoutExceeded", timeoutMessage(limits.timeoutMs, "discovery"));
        }
        const { discovered, entries, exact } = loaded.value;
        const byPath = new Map(entries.map((entry) => [entry.path, entry]));
        progress.phase = "program";
        const run = (request: typeof CallRequest.Type, index: number) =>
          Effect.gen(function* () {
            const path = named[index] ?? "";
            const entry = exact[index] ?? byPath.get(path) ?? (yield* discovered.unlisted(path));
            if (entry === undefined) return unknownOutcome(discovered, request, path, entries);
            const name = CodeMode.toolExpression(entry.path);
            const fiber = yield* Effect.fiberId;
            const started = yield* Clock.currentTimeMillis;
            progress.calls[index] = { name, outcome: "running" };
            progress.callFibers.set(fiber, index);
            const finish = (outcome: "success" | "failure") =>
              Effect.gen(function* () {
                const recorded = progress.calls[index];
                if (recorded === undefined) return;
                recorded.outcome = outcome;
                recorded.durationMs = (yield* Clock.currentTimeMillis) - started;
              });
            return yield* discovered
              .call(entry)(request.input)
              .pipe(
                Effect.matchEffect({
                  onSuccess: (value) =>
                    finish("success").pipe(
                      Effect.as<CallOutcome>({
                        path: name,
                        ok: true,
                        value,
                        ...(progress.calls[index]?.toolError === true
                          ? callLog(progress.calls[index]?.reference)
                          : {}),
                      }),
                    ),
                  onFailure: (error) =>
                    Effect.gen(function* () {
                      if (speculativeNotFound.has(index)) {
                        const fallbackEntries = yield* discovered.described([path]);
                        delete progress.calls[index];
                        return unknownOutcome(discovered, request, path, fallbackEntries);
                      }
                      yield* finish("failure");
                      return callFailure(
                        name,
                        "ToolFailure",
                        error.message,
                        undefined,
                        progress.calls[index]?.reference,
                      );
                    }),
                }),
                Effect.ensuring(Effect.sync(() => progress.callFibers.delete(fiber))),
              );
          });
        const outcomes = yield* Effect.forEach(requests, run, { concurrency: "unbounded" }).pipe(
          Effect.map(Option.some),
          Effect.raceFirst(deadline.pipe(Effect.as(Option.none()))),
        );
        if (Option.isNone(outcomes)) {
          yield* Effect.annotateCurrentSpan("executor.timeout.phase", "program");
          return failure("TimeoutExceeded", timeoutMessage(limits.timeoutMs, "program"));
        }
        yield* Effect.annotateCurrentSpan({
          "executor.call.count": requests.length,
          "executor.outcome": "completed",
        });
        return {
          execution: {
            ok: true as const,
            value: single ? (outcomes.value[0] ?? null) : outcomes.value,
            toolCalls: reportedCalls(progress),
          },
          unavailableApps: discovered.unavailableApps(),
        };
      }).pipe(
        Effect.catch((error) =>
          recordFailure(progress, error).pipe(
            Effect.as(
              failure(
                "ExecutionFailure",
                diagnostic(error, { operation: "discover", reference: progress.reference }),
              ),
            ),
          ),
        ),
      );
    });
}

const readCatalog = <A>(
  backend: McpBackend<Error>,
  read: (discovered: Effect.Success<ReturnType<typeof catalog>>) => Effect.Effect<A, Error>,
) =>
  Effect.gen(function* () {
    const progress = executionProgress(yield* failureReference);
    return yield* catalog(backend, progress, Effect.never).pipe(
      Effect.flatMap((discovered) =>
        read(discovered).pipe(Effect.map((value) => ({ value, discovered }))),
      ),
      Effect.ensuring(
        Effect.suspend(() =>
          Effect.forEach(progress.failures.splice(0), reportFailure, { discard: true }),
        ),
      ),
      Effect.catch((error) =>
        reportFailure(error).pipe(
          Effect.andThen(
            Effect.fail(
              new CatalogUnavailable({
                message: diagnosticSummary(error, {
                  operation: "discover",
                  reference: progress.reference,
                }),
              }),
            ),
          ),
        ),
      ),
    );
  });

export const searchCatalog = (backend: McpBackend<Error>, input: typeof SearchInput.Type) =>
  readCatalog(backend, (discovered) =>
    searchPage(discovered.searchable, discovered.report, backend.searchTools, input),
  ).pipe(
    Effect.map(({ value, discovered }) => ({
      ...value,
      unavailableApps: discovered.unavailableApps(),
    })),
  );

export const describeCatalog = (backend: McpBackend<Error>, input: typeof DescribeInput.Type) =>
  readCatalog(backend, (discovered) =>
    describeTools(discovered.describedAlone, discovered.full, input.paths),
  ).pipe(
    Effect.map(({ value, discovered }) => {
      const unavailableApps = discovered.unavailableApps();
      return unavailableApps.length === 0 ? value : { ...value, unavailableApps };
    }),
  );
