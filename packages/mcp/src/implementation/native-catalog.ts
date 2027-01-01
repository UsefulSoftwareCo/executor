import { Context, Effect, Layer, Option, Schema } from "effect";
import { McpSchema, McpServer } from "effect/ai";
import type {
  NativeAnswer,
  NativeApps,
  NativeListing,
  NativeObject,
} from "../contracts/backend.ts";
import { carriesLinks, linkAsText } from "../contracts/media.ts";

const APP_SCHEME = "app://";

export const appResourceUri = (slug: string, uri: string) => `${APP_SCHEME}${slug}/${uri}`;

export const appResourceOf = (uri: string) => {
  const match = /^app:\/\/([^/]+)\/(.+)$/su.exec(uri);
  return match === null ? undefined : { slug: match[1] ?? "", uri: match[2] ?? "" };
};

export const appPromptName = (slug: string, name: string) => `${slug}.${name}`;

export const appPromptOf = (name: string) => {
  const dot = name.indexOf(".");
  return dot <= 0 || dot === name.length - 1
    ? undefined
    : { slug: name.slice(0, dot), name: name.slice(dot + 1) };
};

const servedApart = (uri: string) => uri.startsWith("ui://") || uri.startsWith("skill://");

const ANY_APP_RESOURCE = "app://{slug}/{+uri}";
const PROMPTS_CAPABILITY_PLACEHOLDER = "executor.app-prompts";

const LISTED_TEMPLATE_NEVER_ROUTED = "executor/listed-template";

export interface CatalogListing {
  readonly resources?: ReadonlySet<string> | undefined;
  readonly templates?: ReadonlySet<string> | undefined;
  readonly prompts?: ReadonlySet<string> | undefined;
}

export const CurrentCatalogListing = Context.Reference<CatalogListing | undefined>(
  "@executor-js/mcp/CurrentCatalogListing",
  { defaultValue: () => undefined },
);

const fieldOf = (item: NativeObject, key: string) =>
  typeof item[key] === "string" ? (item[key] as string) : undefined;

const withoutResultFields = (result: NativeObject) => {
  const { resultType: _type, ttlMs: _ttl, cacheScope: _scope, ...rest } = result;
  return rest;
};

const answered = <A, I>(
  schema: Schema.Codec<A, I>,
  answer: NativeAnswer | undefined,
  missing: string,
): Effect.Effect<A, McpSchema.InternalError | McpSchema.InvalidParams> => {
  if (answer === undefined) return Effect.fail(new McpSchema.InvalidParams({ message: missing }));
  if ("error" in answer)
    return Effect.fail(new McpSchema.InternalError({ message: answer.error.message }));
  return Schema.decodeUnknownEffect(schema)(withoutResultFields(answer.result)).pipe(
    Effect.mapError(
      () => new McpSchema.InternalError({ message: "The app's answer could not be read" }),
    ),
  );
};

export const makeNativeCatalog = <E extends Error>(native: NativeApps<E>) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const check: McpServer.visibility.Check<never, never> = (request) =>
      Effect.map(CurrentCatalogListing, (listing) => {
        switch (request.method) {
          case "resources/list":
            return listing?.resources?.has(request.target) === true;
          case "resources/templates/list":
            return listing?.templates?.has(request.target) === true;
          case "prompts/list":
            return listing?.prompts?.has(request.target) === true;
          case "resources/read":
            return appResourceOf(request.target) !== undefined;
          case "prompts/get":
          case "completion/complete":
            return request.target !== PROMPTS_CAPABILITY_PLACEHOLDER;
          default:
            return false;
        }
      });
    const gated = (yield* Layer.build(
      McpServer.visibility(Effect.succeed(check)).layer,
    )) as Context.Context<never>;

    const read = (uri: string) =>
      Effect.gen(function* () {
        const found = appResourceOf(uri);
        const answer =
          found === undefined || servedApart(found.uri)
            ? undefined
            : yield* native.readResource(found).pipe(Effect.orElseSucceed(() => undefined));
        const result = yield* answered(
          McpSchema.ReadResourceResult,
          answer,
          `Resource '${uri}' not found`,
        );
        const read: McpSchema.ReadResourceResult = {
          ...result,
          contents: result.contents.map((content) => ({ ...content, uri })),
        };
        return read;
      }).pipe(
        Effect.mapError((error) =>
          error._tag === "InvalidParams"
            ? new McpSchema.InternalError({ message: error.message })
            : error,
        ),
      );
    const complete = (name: string, argument: string) => (value: string, context: unknown) =>
      Effect.gen(function* () {
        const found = appPromptOf(name);
        const given = Option.getOrUndefined(
          Schema.decodeUnknownOption(
            Schema.Struct({
              arguments: Schema.optional(Schema.Record(Schema.String, Schema.String)),
            }),
          )(context),
        );
        const answer =
          found === undefined
            ? undefined
            : yield* native
                .complete({
                  ...found,
                  argument: { name: argument, value },
                  ...(given?.arguments === undefined
                    ? {}
                    : { context: { arguments: given.arguments } }),
                })
                .pipe(Effect.orElseSucceed(() => undefined));
        return yield* answered(McpSchema.CompleteResult, answer, `Prompt '${name}' not found`).pipe(
          Effect.mapError((error) => new McpSchema.InternalError({ message: error.message })),
        );
      });
    const build = (name: string) => (args: Record<string, string>) =>
      Effect.gen(function* () {
        const found = appPromptOf(name);
        const answer =
          found === undefined
            ? undefined
            : yield* native
                .getPrompt({ ...found, arguments: args })
                .pipe(Effect.orElseSucceed(() => undefined));
        const prompt = yield* answered(
          McpSchema.GetPromptResult,
          answer,
          `Prompt '${name}' not found`,
        );
        const { protocolVersion } = yield* McpSchema.McpRequestContext;
        return carriesLinks(protocolVersion)
          ? prompt
          : new McpSchema.GetPromptResult({
              ...prompt,
              messages: prompt.messages.map((message) => ({
                ...message,
                content: linkAsText(message.content),
              })),
            });
      });

    // external: Effect's McpServer declares resources and prompts on 2026-07-28 only once one is registered, and keeps every registration for the server's life; these two are never listed.
    yield* server.addResourceTemplate({
      template: new McpSchema.ResourceTemplate({
        uriTemplate: ANY_APP_RESOURCE,
        name: "App resources",
      }),
      routerPath: "app:://*",
      completions: {},
      annotations: Context.empty(),
      services: gated,
      handle: (uri) => read(uri),
    });
    yield* server.addPrompt({
      prompt: new McpSchema.Prompt({ name: PROMPTS_CAPABILITY_PLACEHOLDER }),
      completions: {},
      annotations: Context.empty(),
      services: gated,
      handle: () =>
        Effect.fail(
          new McpSchema.InvalidParams({
            message: `Prompt '${PROMPTS_CAPABILITY_PLACEHOLDER}' not found`,
          }),
        ),
    });

    const registered = {
      resources: new Map<string, string>(),
      templates: new Map<string, string>(),
      prompts: new Map<string, string>(),
      arguments: new Map<string, ReadonlySet<string>>(),
    };
    const listed = (
      listing: Effect.Effect<ReadonlyArray<NativeListing>, E>,
      what: string,
      each: (slug: string, item: NativeObject) => Effect.Effect<string | undefined>,
    ) =>
      Effect.gen(function* () {
        const apps = yield* listing.pipe(
          Effect.tapError((error) =>
            Effect.logWarning(`Executor could not list the apps' ${what}`, {
              reason: error.message,
            }),
          ),
          Effect.orElseSucceed((): ReadonlyArray<NativeListing> => []),
        );
        const names = new Set<string>();
        for (const app of apps)
          for (const item of app.items) {
            const name = yield* each(app.slug, item);
            if (name !== undefined) names.add(name);
          }
        return names as ReadonlySet<string>;
      });

    const resources = listed(native.resources, "resources", (slug, item) =>
      Effect.gen(function* () {
        const own = fieldOf(item, "uri");
        if (own === undefined || servedApart(own)) return undefined;
        const uri = appResourceUri(slug, own);
        const decoded = Schema.decodeUnknownOption(McpSchema.Resource)({ ...item, uri });
        if (Option.isNone(decoded)) return undefined;
        const kept = JSON.stringify(decoded.value);
        if (registered.resources.get(uri) !== kept) {
          yield* server.addResource({
            resource: decoded.value,
            annotations: Context.empty(),
            services: gated,
            handle: read(uri),
          });
          registered.resources.set(uri, kept);
        }
        return uri;
      }),
    );
    const templates = listed(native.resourceTemplates, "resource templates", (slug, item) =>
      Effect.gen(function* () {
        const own = fieldOf(item, "uriTemplate");
        if (own === undefined || servedApart(own)) return undefined;
        const uriTemplate = appResourceUri(slug, own);
        const decoded = Schema.decodeUnknownOption(McpSchema.ResourceTemplate)({
          ...item,
          uriTemplate,
        });
        if (Option.isNone(decoded)) return undefined;
        const kept = JSON.stringify(decoded.value);
        if (registered.templates.get(uriTemplate) !== kept) {
          yield* server.addResourceTemplate({
            template: decoded.value,
            routerPath: LISTED_TEMPLATE_NEVER_ROUTED,
            completions: {},
            annotations: Context.empty(),
            services: gated,
            handle: (uri) => read(uri),
          });
          registered.templates.set(uriTemplate, kept);
        }
        return uriTemplate;
      }),
    );
    const registerPrompt = (prompt: McpSchema.Prompt, more: ReadonlyArray<string> = []) =>
      Effect.gen(function* () {
        const argumentNames = [
          ...new Set([...(prompt.arguments ?? []).map((argument) => argument.name), ...more]),
        ];
        const kept = JSON.stringify([prompt, argumentNames]);
        if (registered.prompts.get(prompt.name) === kept) return;
        yield* server.addPrompt({
          prompt,
          completions: Object.fromEntries(
            argumentNames.map((argument) => [argument, complete(prompt.name, argument)]),
          ),
          annotations: Context.empty(),
          services: gated,
          handle: build(prompt.name),
        });
        registered.prompts.set(prompt.name, kept);
        registered.arguments.set(prompt.name, new Set(argumentNames));
      });
    const prompts = listed(native.prompts, "prompts", (slug, item) =>
      Effect.gen(function* () {
        const own = fieldOf(item, "name");
        if (own === undefined) return undefined;
        const decoded = Schema.decodeUnknownOption(McpSchema.Prompt)({
          ...item,
          name: appPromptName(slug, own),
        });
        if (Option.isNone(decoded)) return undefined;
        yield* registerPrompt(decoded.value);
        return decoded.value.name;
      }),
    );

    const prepare = (
      method: string,
      params: Readonly<Record<string, unknown>>,
    ): Effect.Effect<CatalogListing | undefined> =>
      Effect.gen(function* () {
        switch (method) {
          case "resources/list":
            return { resources: yield* resources };
          case "resources/templates/list":
            return { templates: yield* templates };
          case "prompts/list":
            return { prompts: yield* prompts };
          case "prompts/get":
          case "completion/complete": {
            const reference = (method === "prompts/get" ? params : params["ref"]) as
              | Readonly<Record<string, unknown>>
              | undefined;
            const name = typeof reference?.["name"] === "string" ? reference["name"] : undefined;
            const argument = (params["argument"] ?? {}) as Readonly<Record<string, unknown>>;
            if (
              name === undefined ||
              name === PROMPTS_CAPABILITY_PLACEHOLDER ||
              appPromptOf(name) === undefined
            )
              return undefined;
            if (method === "completion/complete" && reference?.["type"] !== "ref/prompt")
              return undefined;
            const asked = typeof argument["name"] === "string" ? [argument["name"]] : [];
            const completes = registered.arguments.get(name);
            if (completes === undefined || asked.some((one) => !completes.has(one)))
              yield* registerPrompt(
                server.prompts.find((entry) => entry.prompt.name === name)?.prompt ??
                  new McpSchema.Prompt({ name }),
                [...(completes ?? []), ...asked],
              );
            return undefined;
          }
          default:
            return undefined;
        }
      });
    return { prepare };
  });
