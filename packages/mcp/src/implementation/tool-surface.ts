import { CodeMode } from "@opencode-ai/codemode";
import {
  Array as Arr,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Option,
  Predicate,
  Result,
  Schema,
} from "effect";
import { McpSchema } from "effect/ai";
import { Base64Url } from "effect/encoding";
import {
  AppSlug,
  ToolName,
  ToolSearchListing,
  type AppId,
  type Tool as AppTool,
} from "@executor-js/sdk/core";
import type { AppOnly, McpBackend } from "../contracts/backend.ts";
import {
  defaultSearchLimits,
  ExecutionRejected,
  ExecutionResultMeta,
  SearchInput,
} from "../contracts/execute.ts";
import type { ClientFamily, ToolMode } from "../contracts/tool-mode.ts";
import { accountChoices, accountLabels, discoveryAccounts } from "./accounts.ts";
import { toolPath } from "./execute.ts";
import { truncateWholeCharacters as cut } from "./truncate.ts";

export const builtinToolNames: ReadonlyArray<string> = [
  "skills",
  "search",
  "describe",
  "call",
  "execute",
  "resume",
];
export const builtinAppSlug = "executor";
export const surfaceLimits = {
  firstLineChars: 245,
  instructionChars: 3_500,
  indexChars: 1_200,
  routerChars: 1_000,
  enumOperations: 25,
  describedOperations: 8,
  toolNameChars: 64,
  directPageTools: 2_500,
  directPageChars: 8_000_000,
  directChunk: 100,
  directReads: 2,
  directAppsAhead: 7,
  detailConcurrency: 8,
  instructionDetails: 40,
  detailWait: "4 seconds",
  accountWait: "45 seconds",
  outlineTargets: 50,
} as const;

export type CatalogRead = <A, E, R>(read: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;

export interface SurfaceApp {
  readonly id: AppId;
  readonly slug: string;
  readonly name: string;
  readonly router: string;
}

export interface AppDetail {
  readonly accounts: ReadonlyArray<string>;
  readonly choices: ReadonlyArray<string>;
  readonly unlinked: boolean;
  readonly tools: ReadonlyArray<AppTool>;
  readonly more: number;
  readonly description: string;
}

export type Layout =
  | { readonly kind: "legacy" }
  | { readonly kind: "routers"; readonly routed: number }
  | { readonly kind: "direct" };

export interface DirectTool {
  readonly name: string;
  readonly app: SurfaceApp;
  readonly tool: AppTool;
}

export type Resolved =
  | {
      readonly kind: "router";
      readonly name: string;
      readonly app: SurfaceApp;
      readonly index: number;
      readonly count: number;
    }
  | {
      readonly kind: "direct";
      readonly name: string;
      readonly app: SurfaceApp;
      readonly tool: string;
      readonly count: number;
    };

const legacy: Layout = { kind: "legacy" };

export const layoutOf = (mode: ToolMode, family: ClientFamily, apps: number): Layout => {
  if (apps === 0 || mode === "legacy") return legacy;
  if (mode === "all-tools") return { kind: "direct" };
  if (mode === "per-app") return { kind: "routers", routed: apps };
  if (family === "executor-cli") return legacy;
  return { kind: "routers", routed: apps };
};

export const exposes = (layout: Layout, resolved: Resolved) =>
  resolved.kind === "router"
    ? layout.kind === "routers" && resolved.index < layout.routed
    : layout.kind === "direct";

const sanitized = (text: string) => text.replace(/[^a-zA-Z0-9_]/gu, "_");

const shortHash = (input: string) => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
};

const hashPrefixChars = surfaceLimits.toolNameChars - 9;

const claim = (base: string, used: Set<string>, collision: string) => {
  const fit = (suffix: string) =>
    `${base.slice(0, surfaceLimits.toolNameChars - suffix.length)}${suffix}`;
  const taken = (name: string) => used.has(name) || builtinToolNames.includes(name);
  let name = fit("");
  if (taken(name)) name = fit(collision);
  for (let attempt = 2; taken(name); attempt++) name = fit(`${collision}_${attempt}`);
  used.add(name);
  return name;
};

const oneLine = (text: string) => text.replace(/\s+/gu, " ").trim();

export const operationPath = (slug: string, operation: string) =>
  CodeMode.toolExpression(`${slug}.${toolPath(operation)}`);

export const surfaceApps = <E extends Error>(backend: McpBackend<E>) =>
  backend.listApps({ toolsOnly: true }).pipe(
    Effect.map((listed): ReadonlyArray<SurfaceApp> => {
      const counts = new Map<string, number>();
      for (const app of listed) counts.set(app.slug, (counts.get(app.slug) ?? 0) + 1);
      const used = new Set<string>();
      return listed
        .filter(
          (app) =>
            app.slug !== builtinAppSlug &&
            Schema.is(AppSlug)(app.slug) &&
            counts.get(app.slug) === 1,
        )
        .toSorted((left, right) => (left.slug < right.slug ? -1 : left.slug > right.slug ? 1 : 0))
        .map((app) => ({
          id: app.id,
          slug: app.slug,
          name: oneLine(app.name),
          router: claim(sanitized(app.slug), used, "_app"),
        }));
    }),
  );

const forModel = (tool: AppTool) => (tool as AppTool & AppOnly).appOnly !== true;

type SearchTarget = Parameters<McpBackend<Error>["searchTools"]>[0]["targets"][number];

const searchTargetOf = (
  app: AppId,
  searchable: Effect.Success<ReturnType<McpBackend<Error>["searchableTools"]>>,
): SearchTarget => ({
  listing: searchable.listing,
  app,
  accounts: searchable.accounts,
  ...(searchable.target === undefined ? {} : { target: searchable.target }),
  labels: [],
  scopes: [],
});

interface ListedApp {
  readonly app: AppId;
  readonly accounts: ReadonlyArray<string>;
  readonly choices: ReadonlyArray<string>;
  readonly unlinked: boolean;
  readonly target: SearchTarget | undefined;
}

const listedApp = <E extends Error>(
  backend: McpBackend<E>,
  app: AppId,
  searchBatch: ReadonlyArray<AppId> | undefined,
): Effect.Effect<ListedApp | undefined> =>
  Effect.gen(function* () {
    const linked = yield* backend.listAccounts({ app });
    const accounts = discoveryAccounts(linked);
    const listed = {
      app,
      accounts: accountLabels(linked),
      choices: accountChoices(linked),
      unlinked: accounts === undefined,
    };
    if (accounts === undefined || searchBatch === undefined)
      return { ...listed, target: undefined };
    const searchable = yield* backend.searchableTools(
      { app, accounts },
      { refreshStale: false, searchBatch },
    );
    return { ...listed, target: searchTargetOf(app, searchable) };
  }).pipe(
    Effect.timeout(surfaceLimits.detailWait),
    Effect.orElseSucceed(() => undefined),
  );

const listedOperations = <E extends Error>(
  backend: McpBackend<E>,
  targets: ReadonlyArray<SearchTarget>,
  limit: number,
): Effect.Effect<
  ReadonlyArray<readonly [AppId, Pick<AppDetail, "tools" | "more" | "description">]>
> =>
  backend
    .searchTools({
      targets,
      query: "",
      offset: 0,
      limit,
      outline: {
        tools: limit,
        described: surfaceLimits.describedOperations,
        appDescription: surfaceLimits.routerChars,
      },
    })
    .pipe(
      Effect.map((page) => {
        const tools = targets.map((): Array<AppTool> => []);
        for (const { target, tool } of page.items) if (forModel(tool)) tools[target]?.push(tool);
        return targets.map(
          ({ app }, index) =>
            [
              app,
              {
                tools: tools[index] ?? [],
                more: page.unlisted?.[index] ?? 0,
                description: page.appDescriptions?.[index] ?? "",
              },
            ] as const,
        );
      }),
      Effect.timeout(surfaceLimits.detailWait),
      Effect.orElseSucceed(() => []),
    );

export const appDetails = <E extends Error>(
  backend: McpBackend<E>,
  read: CatalogRead,
  apps: ReadonlyArray<SurfaceApp>,
  limit: number,
) =>
  Effect.gen(function* () {
    const searchBatch = limit === 0 ? undefined : apps.map((app) => app.id);
    const listed = (yield* Effect.forEach(
      apps,
      (app) => read(listedApp(backend, app.id, searchBatch)),
      { concurrency: surfaceLimits.detailConcurrency },
    )).filter(Predicate.isNotUndefined);
    const targets = listed.flatMap(({ target }) => (target === undefined ? [] : [target]));
    const operations = new Map(
      (yield* Effect.forEach(
        Arr.chunksOf(targets, surfaceLimits.outlineTargets),
        (chunk) => read(listedOperations(backend, chunk, limit)),
        { concurrency: surfaceLimits.detailConcurrency },
      )).flat(),
    );
    return new Map(
      listed.flatMap(({ target, ...detail }): ReadonlyArray<[AppId, AppDetail]> => {
        const found =
          target === undefined
            ? { tools: [], more: 0, description: "" }
            : operations.get(detail.app);
        return found === undefined ? [] : [[detail.app, { ...detail, ...found }]];
      }),
    );
  });

const ambiguousAppIds = (apps: ReadonlyArray<SurfaceApp>): ReadonlySet<AppId> => {
  const slugs = apps.map((app) => ({ id: app.id, slug: sanitized(app.slug) }));
  const ambiguous = new Set<AppId>();
  for (let leftIndex = 0; leftIndex < slugs.length; leftIndex++) {
    const left = slugs[leftIndex];
    if (left === undefined) continue;
    for (let rightIndex = leftIndex + 1; rightIndex < slugs.length; rightIndex++) {
      const right = slugs[rightIndex];
      if (right === undefined) continue;
      if (
        left.slug === right.slug ||
        left.slug.startsWith(`${right.slug}_`) ||
        right.slug.startsWith(`${left.slug}_`)
      ) {
        ambiguous.add(left.id);
        ambiguous.add(right.id);
      }
    }
  }
  return ambiguous;
};

interface Fetched {
  readonly tool: AppTool;
  readonly position: number;
}

interface Chunk {
  readonly items: ReadonlyArray<Fetched>;
  readonly end: number;
  readonly remaining: number;
}

const openApp = <E extends Error>(
  backend: McpBackend<E>,
  app: AppId,
  searchBatch?: ReadonlyArray<AppId>,
) =>
  Effect.gen(function* () {
    const accounts = discoveryAccounts(yield* backend.listAccounts({ app }));
    if (accounts === undefined) return undefined;
    const searchable = yield* backend.searchableTools(
      { app, accounts },
      { refreshStale: false, ...(searchBatch === undefined ? {} : { searchBatch }) },
    );
    return searchTargetOf(app, searchable);
  });

const readChunk = <E extends Error>(
  backend: McpBackend<E>,
  target: SearchTarget,
  offset: number,
  limit: number,
) =>
  Effect.map(
    backend.searchTools({ targets: [target], query: "", offset, limit, omitOutput: true }),
    (page): Chunk => ({
      items: page.items
        .map((item, index) => ({ tool: item.tool, position: offset + index }))
        .filter((item) => forModel(item.tool)),
      end: offset + page.items.length,
      remaining: page.items.length === 0 ? 0 : page.remaining,
    }),
  );

const hashedName = (app: SurfaceApp, tool: AppTool, raw: string) =>
  `${raw.slice(0, hashPrefixChars)}_${shortHash(`${app.slug}\0${tool.name}`)}`;

const looksHashed = /_[0-9a-f]{8}$/u;

const directName = (app: SurfaceApp, tool: AppTool, ambiguous: boolean) => {
  const raw = sanitized(`${app.slug}_${tool.name}`);
  return !ambiguous &&
    sanitized(tool.name) === tool.name &&
    !looksHashed.test(raw) &&
    raw.length <= surfaceLimits.toolNameChars &&
    !builtinToolNames.includes(raw)
    ? raw
    : hashedName(app, tool, raw);
};

const schemaChars = (tool: AppTool) => JSON.stringify(tool.inputSchema).length;

const couldMatchApp = (app: SurfaceApp, name: string) => {
  const prefix = sanitized(app.slug);
  return (
    name.startsWith(`${prefix}_`) ||
    (prefix.length > hashPrefixChars && name.startsWith(prefix.slice(0, hashPrefixChars)))
  );
};

const DirectCursor = Schema.Struct({
  v: Schema.Literal(1),
  app: Schema.String,
  offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type DirectCursor = typeof DirectCursor.Type;
const decodeCursorJson = Schema.decodeUnknownOption(Schema.fromJsonString(DirectCursor));

export const encodeDirectCursor = (cursor: Omit<DirectCursor, "v">) =>
  Base64Url.encode(JSON.stringify({ v: 1, app: cursor.app, offset: cursor.offset }));

export const decodeDirectCursor = (cursor: unknown): DirectCursor | undefined => {
  if (typeof cursor !== "string" || cursor === "") return undefined;
  const text = Base64Url.decodeString(cursor);
  if (Result.isFailure(text)) return undefined;
  return Option.getOrUndefined(decodeCursorJson(text.success));
};

export interface DirectPage {
  readonly shown: ReadonlyArray<DirectTool>;
  readonly next: string | undefined;
}

const guarded = <A, E, R>(effect: Effect.Effect<A | undefined, E, R>) =>
  effect.pipe(
    Effect.timeout(surfaceLimits.detailWait),
    Effect.orElseSucceed(() => undefined),
  );

interface SizedChunk extends Chunk {
  readonly items: ReadonlyArray<Fetched & { readonly chars: number }>;
  readonly chars: number;
}

const readSized = <E extends Error>(
  backend: McpBackend<E>,
  target: SearchTarget,
  offset: number,
  limit: number,
) =>
  Effect.map(readChunk(backend, target, offset, limit), (chunk): SizedChunk => {
    const items = chunk.items.map((item) => ({ ...item, chars: schemaChars(item.tool) }));
    return { ...chunk, items, chars: items.reduce((sum, item) => sum + item.chars, 0) };
  });

interface PagePlace {
  readonly app: number;
  readonly offset: number;
  readonly tools: number;
  readonly chars: number;
}

interface PlannedChunk {
  readonly target: SearchTarget;
  readonly offset: number;
  readonly limit: number;
  readonly needed: boolean;
  readonly certain: boolean;
}

const chunkKey = (target: SearchTarget, offset: number) => `${target.app}:${offset}`;

const isRunning = (fiber: Fiber.Fiber<unknown, unknown> | undefined) =>
  fiber !== undefined && fiber.pollUnsafe() === undefined;

const answerOf = <A, E>(fiber: Fiber.Fiber<A, E> | undefined) => {
  const exit = fiber?.pollUnsafe();
  return exit !== undefined && Exit.isSuccess(exit) ? exit.value : undefined;
};

const makeReadAhead = <E extends Error>(
  backend: McpBackend<E>,
  read: CatalogRead,
  apps: ReadonlyArray<AppId>,
) =>
  Effect.gen(function* () {
    const fibers = yield* FiberSet.make<SearchTarget | SizedChunk | undefined, E>();
    const run = yield* FiberSet.runtime(fibers)();
    const opens: Array<Fiber.Fiber<SearchTarget | undefined>> = [];
    const chunks = new Map<
      string,
      { readonly limit: number; readonly fiber: Fiber.Fiber<SizedChunk, E> }
    >();
    const ends = new Map<AppId, number>();
    let place: PagePlace = { app: 0, offset: 0, tools: 0, chars: 0 };
    let charsPerTool: number | undefined;
    let stopped = false;
    yield* Effect.addFinalizer(() => Effect.sync(() => (stopped = true)));

    const startOpen = (app: AppId) => {
      const fiber = run(
        read(openApp(backend, app, apps).pipe(Effect.orElseSucceed(() => undefined))),
      );
      opens.push(fiber);
      return fiber;
    };
    const startChunk = ({ target, offset, limit }: PlannedChunk) => {
      const fiber = run(
        Effect.tap(read(readSized(backend, target, offset, limit)), (chunk) =>
          Effect.sync(() => {
            ends.set(target.app, chunk.end + chunk.remaining);
            if (chunk.items.length > 0)
              charsPerTool = Math.max(charsPerTool ?? 0, chunk.chars / chunk.items.length);
          }),
        ),
      );
      chunks.set(chunkKey(target, offset), { limit, fiber });
      return fiber;
    };
    const plan = () => {
      let { tools, chars } = place;
      let counted = true;
      let next: PlannedChunk | undefined;
      for (let at = place.app; at < opens.length; at++) {
        const target = answerOf(opens[at]);
        if (target === undefined) continue;
        let offset = at === place.app ? place.offset : 0;
        const end = ends.get(target.app) ?? offset + 1;
        while (offset < end && tools < surfaceLimits.directPageTools) {
          const ahead = chunks.get(chunkKey(target, offset));
          const chunk = answerOf(ahead?.fiber);
          if (chunk !== undefined) {
            tools += chunk.items.length;
            chars += chunk.chars;
            offset = chunk.end;
            if (chunk.remaining === 0) break;
            continue;
          }
          const limit =
            ahead?.limit ??
            Math.min(surfaceLimits.directChunk, surfaceLimits.directPageTools - tools);
          if (ahead === undefined)
            next ??= {
              target,
              offset,
              limit,
              needed: at === place.app && offset === place.offset,
              certain: counted || limit === surfaceLimits.directChunk,
            };
          counted = false;
          tools += limit;
          offset += limit;
        }
      }
      return { next, tools, chars };
    };
    const startNext = (): Fiber.Fiber<unknown, unknown> | undefined => {
      const { next, tools, chars } = plan();
      const reading = [...chunks.values()].filter(({ fiber }) => isRunning(fiber)).length;
      const charsAhead =
        (reading + 1) * surfaceLimits.directChunk * (charsPerTool ?? Number.POSITIVE_INFINITY);
      if (
        next !== undefined &&
        reading < surfaceLimits.directReads &&
        (next.needed || (next.certain && chars + charsAhead <= surfaceLimits.directPageChars))
      )
        return startChunk(next);
      const app = apps[opens.length];
      return app !== undefined &&
        opens.length <= place.app + surfaceLimits.directAppsAhead &&
        tools < surfaceLimits.directPageTools &&
        chars <= surfaceLimits.directPageChars &&
        !isRunning(opens.at(-1))
        ? startOpen(app)
        : undefined;
    };
    const advance = () => {
      while (!stopped) {
        const started = startNext();
        if (started === undefined) return;
        started.addObserver(advance);
      }
    };
    const orAlone = <A>(ahead: Fiber.Fiber<A, E> | undefined, alone: Effect.Effect<A, E>) =>
      Effect.gen(function* () {
        if (ahead !== undefined) {
          const ended = yield* Effect.timeoutOption(Fiber.await(ahead), surfaceLimits.detailWait);
          if (Option.isSome(ended) && Exit.isSuccess(ended.value)) return ended.value.value;
        }
        if (!stopped) yield* Effect.annotateCurrentSpan("executor.tools_list.read_alone", true);
        stopped = true;
        yield* FiberSet.clear(fibers);
        chunks.clear();
        return yield* read(guarded(alone));
      });

    return {
      open: (app: AppId, at: PagePlace) =>
        Effect.suspend(() => {
          place = at;
          advance();
          return orAlone(opens[at.app], openApp(backend, app));
        }),
      chunk: (target: SearchTarget, at: PagePlace) =>
        Effect.gen(function* () {
          place = at;
          advance();
          const key = chunkKey(target, at.offset);
          const room = surfaceLimits.directPageTools - at.tools;
          const chunk = yield* orAlone(
            chunks.get(key)?.fiber,
            readSized(backend, target, at.offset, Math.min(surfaceLimits.directChunk, room)),
          );
          if (chunk === undefined) return undefined;
          chunks.delete(key);
          place = {
            app: at.app,
            offset: chunk.end,
            tools: at.tools + chunk.items.length,
            chars: at.chars + chunk.chars,
          };
          return chunk;
        }),
    };
  });

export const directPage = <E extends Error>(
  backend: McpBackend<E>,
  read: CatalogRead,
  apps: ReadonlyArray<SurfaceApp>,
  cursor: DirectCursor | undefined,
): Effect.Effect<DirectPage> =>
  Effect.gen(function* () {
    const ambiguous = ambiguousAppIds(apps);
    const shown: Array<DirectTool> = [];
    let chars = 0;
    const first = cursor === undefined ? 0 : apps.findIndex((app) => app.slug >= cursor.app);
    const stop = (app: SurfaceApp, offset: number): DirectPage => ({
      shown,
      next: encodeDirectCursor({ app: app.slug, offset }),
    });
    const listed = first < 0 ? [] : apps.slice(first);
    const ahead = yield* makeReadAhead(
      backend,
      read,
      listed.map((app) => app.id),
    );
    for (const [index, app] of listed.entries()) {
      let offset = cursor !== undefined && app.slug === cursor.app ? cursor.offset : 0;
      const place = (): PagePlace => ({ app: index, offset, tools: shown.length, chars });
      if (shown.length >= surfaceLimits.directPageTools) return stop(app, offset);
      const target = yield* ahead.open(app.id, place());
      if (target === undefined) continue;
      const appAmbiguous = ambiguous.has(app.id);
      for (;;) {
        const chunk = yield* ahead.chunk(target, place());
        if (chunk === undefined) break;
        const end = chunk.end + chunk.remaining;
        for (const item of chunk.items) {
          if (shown.length > 0 && chars + item.chars > surfaceLimits.directPageChars)
            return stop(app, item.position);
          chars += item.chars;
          shown.push({ name: directName(app, item.tool, appAmbiguous), app, tool: item.tool });
          if (shown.length >= surfaceLimits.directPageTools && item.position + 1 < end)
            return stop(app, item.position + 1);
        }
        offset = chunk.end;
        if (chunk.remaining === 0) break;
      }
    }
    return { shown, next: undefined };
  }).pipe(
    Effect.scoped,
    Effect.orElseSucceed((): DirectPage => ({ shown: [], next: undefined })),
  );

const findDirect = <E extends Error>(
  backend: McpBackend<E>,
  read: CatalogRead,
  app: SurfaceApp,
  ambiguous: boolean,
  name: string,
) =>
  Effect.gen(function* () {
    const target = yield* read(openApp(backend, app.id));
    if (target === undefined) return undefined;
    for (let offset = 0; ;) {
      const chunk = yield* read(readChunk(backend, target, offset, surfaceLimits.directChunk));
      const found = chunk.items.find((item) => directName(app, item.tool, ambiguous) === name);
      if (found !== undefined) return found.tool;
      offset = chunk.end;
      if (chunk.remaining === 0) return undefined;
    }
  });

export const resolveRouter = (
  apps: ReadonlyArray<SurfaceApp>,
  name: string,
): Resolved | undefined => {
  const index = apps.findIndex((app) => app.router === name);
  const app = apps[index];
  return app === undefined ? undefined : { kind: "router", name, app, index, count: apps.length };
};

export const resolveDirect = <E extends Error>(
  backend: McpBackend<E>,
  read: CatalogRead,
  apps: ReadonlyArray<SurfaceApp>,
  name: string,
): Effect.Effect<Resolved | undefined, E> =>
  Effect.gen(function* () {
    const ambiguous = ambiguousAppIds(apps);
    for (const app of apps.filter((candidate) => couldMatchApp(candidate, name))) {
      const tool = yield* findDirect(backend, read, app, ambiguous.has(app.id), name);
      if (tool !== undefined)
        return { kind: "direct" as const, name, app, tool: tool.name, count: apps.length };
    }
    return undefined;
  });

const propertiesOf = (schema: Readonly<Record<string, unknown>>) => {
  const properties = schema["properties"];
  const required = schema["required"];
  const names = Predicate.isReadonlyObject(properties) ? Object.keys(properties) : [];
  const needed = new Set(
    Array.isArray(required) ? required.filter((item) => typeof item === "string") : [],
  );
  return names.map((name) => (needed.has(name) ? name : `${name}?`));
};

type InputSchema = AppTool["inputSchema"];

const accountInput = ({ anyOf }: InputSchema): InputSchema | undefined => {
  const branch: unknown = Array.isArray(anyOf) ? anyOf[0] : undefined;
  const properties = Predicate.isReadonlyObject(branch) ? branch["properties"] : undefined;
  if (!Predicate.isReadonlyObject(properties) || properties["accountId"] === undefined)
    return undefined;
  const input = properties["input"];
  return Predicate.isReadonlyObject(input) ? (input as InputSchema) : undefined;
};

const fieldsHint = (schema: InputSchema) => {
  const names = propertiesOf(schema);
  const shown = names.slice(0, 4);
  return [...shown, ...(names.length > shown.length ? ["…"] : [])].join(", ");
};

const operationHint = (tool: AppTool) => {
  return `${tool.name}(${fieldsHint(accountInput(tool.inputSchema) ?? tool.inputSchema)})`;
};

const accountFields = (choices: ReadonlyArray<string>) => ({
  accountId: {
    type: "string",
    description: `The linked account to use. Pass it here, beside operation, on every call that runs one.${choices.length === 0 ? "" : ` Linked: ${withMore(fitList(choices, 600))}.`}${choices.length > 1 ? " Use the one the request points to. Only if nothing in it does, ask the user before creating, changing or sending anything. Name the account you used in your reply." : ""}`,
  },
});

const accountConflict = new ExecutionRejected({
  message:
    "This call names two different accounts, so nothing ran. Name one: pass accountId beside operation and only the operation's own fields in input.",
});

const takesAccount = <E extends Error>(backend: McpBackend<E>, app: AppId, operation: ToolName) =>
  backend
    .searchTools({
      targets: [
        {
          listing: ToolSearchListing.make(""),
          app,
          accounts: { app: {} },
          labels: [],
          scopes: [{ readOnly: false, names: [operation] }],
        },
      ],
      query: "",
      offset: 0,
      limit: 1,
      takesAccount: true,
    })
    .pipe(
      Effect.map(({ lists }) => lists?.includes(0) === true),
      Effect.tap((takes) => Effect.annotateCurrentSpan("executor.tool.takes_account", takes)),
      Effect.withSpan("mcp.tool.account"),
      Effect.timeout(surfaceLimits.accountWait),
      Effect.orElseSucceed(() => false),
    );

export const withChosenAccount = <E extends Error>(
  backend: McpBackend<E>,
  app: AppId,
  operation: string,
  given: Readonly<Record<string, unknown>>,
): Effect.Effect<unknown, ExecutionRejected> => {
  const input = given["input"] ?? {};
  const accountId = given["accountId"];
  if (typeof accountId !== "string" || !Schema.is(ToolName)(operation))
    return Effect.succeed(input);
  const { accountId: named, ...own } = Predicate.isReadonlyObject(input)
    ? input
    : { accountId: undefined };
  const namesAccount = typeof named === "string" && named.startsWith("acc_");
  if (namesAccount && named !== accountId) return Effect.fail(accountConflict);
  if (namesAccount && "input" in own) return Effect.succeed(input);
  return Effect.map(takesAccount(backend, app, operation), (takes) =>
    takes ? { accountId, input: namesAccount ? own : input } : input,
  );
};

const RouterPage = Schema.Struct({
  namespace: Schema.optionalKey(Schema.String),
  limit: SearchInput.fields.limit,
  offset: SearchInput.fields.offset,
});
const decodeRouterPage = Schema.decodeUnknownOption(RouterPage, { onExcessProperty: "error" });

export const routerPage = (
  slug: string,
  { operation: _operation, input, ...rest }: Readonly<Record<string, unknown>>,
) => {
  const given = input ?? {};
  const page = Predicate.isReadonlyObject(given)
    ? Option.getOrUndefined(decodeRouterPage({ ...rest, ...given }))
    : undefined;
  const namespace = page?.namespace ?? slug;
  return page === undefined || (namespace !== slug && !namespace.startsWith(`${slug}.`))
    ? Effect.fail(
        new ExecutionRejected({
          message:
            "Without an operation, this tool lists the app's tools and accepts only a page of them. To read the next page, pass the returned next object as input, or call search with it. To run a tool, pass its name as operation. Do not repeat this call unchanged.",
        }),
      )
    : Effect.succeed({ ...page, namespace });
};

const accountsText = (accounts: ReadonlyArray<string>) =>
  accounts.length === 0
    ? ""
    : cut(
        accounts.slice(0, 3).join(", ") + (accounts.length > 3 ? ` +${accounts.length - 3}` : ""),
        120,
      );

const summary = (description: string) =>
  cut(
    description
      .split(/[\r\n]+/u)
      .map((line) => line.trim())
      .find((line) => line !== "") ?? "",
    defaultSearchLimits.descriptionChars,
  );

export const routerTool = (app: SurfaceApp, detail: AppDetail | undefined) => {
  const tools = detail?.tools ?? [];
  const shown = tools.slice(0, surfaceLimits.describedOperations).map(operationHint);
  const accounts = accountsText(detail?.accounts ?? []);
  const intro = `Live ${app.name}${accounts === "" ? "" : ` (${accounts})`}: `;
  const choosesAccount = tools.some((tool) => accountInput(tool.inputSchema) !== undefined);
  const usage = `. Pass { operation, ${choosesAccount ? "accountId, " : ""}input }, or {} to list tools. For the next page, pass the returned next as input.`;
  const about = summary(detail?.description ?? "");
  const prefix = about === "" ? "" : `${about}${/[.!?:…]["'”’)\]]*$/u.test(about) ? "" : "."} `;
  const fitted = fitList(
    shown,
    surfaceLimits.routerChars - intro.length - prefix.length - usage.length - 16,
  );
  const more = tools.length - shown.length + fitted.more + (detail?.more ?? 0);
  const operations =
    shown.length > 0
      ? `${fitted.text}${more > 0 ? `${fitted.text === "" ? "" : ", "}+${more} more` : ""}`
      : detail?.unlinked === true
        ? "link an account in Executor to use it"
        : "operations listed on demand";
  const names = tools.map((tool) => tool.name);
  const enumerable =
    detail !== undefined &&
    detail.more === 0 &&
    names.length > 0 &&
    names.length <= surfaceLimits.enumOperations;
  return new McpSchema.Tool({
    name: app.router,
    title: app.name,
    description: cut(`${intro}${prefix}${operations}${usage}`, surfaceLimits.routerChars),
    inputSchema: {
      type: "object",
      properties: {
        operation: {
          type: "string",
          ...(enumerable ? { enum: names } : {}),
          description: `A tool name of the ${app.slug} app. Omit to list its tools with their input types.`,
        },
        ...(choosesAccount ? accountFields(detail?.choices ?? []) : {}),
        input: {
          type: "object",
          description: choosesAccount
            ? "The operation's own fields, {} when it has none. Without an operation, the next object of the previous page of tools."
            : "The operation's input, matching its input type. Without an operation, the next object of the previous page of tools.",
        },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    _meta: ExecutionResultMeta,
  });
};

const schemaMapKeys = new Set(["properties", "patternProperties", "$defs", "definitions"]);
const schemaListKeys = new Set(["anyOf", "oneOf", "allOf", "prefixItems"]);
const schemaNodeKeys = new Set([
  "additionalProperties",
  "items",
  "not",
  "if",
  "then",
  "else",
  "contains",
  "propertyNames",
]);

const sanitizeSchemaNode = (value: unknown): unknown => {
  if (value === true) return {};
  if (value === false) return { not: {} };
  if (!Predicate.isReadonlyObject(value)) return value;
  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === "x-mcp-header") continue;
    if (schemaMapKeys.has(key) && Predicate.isReadonlyObject(entry)) {
      const mapped: Record<string, unknown> = {};
      for (const [memberKey, memberValue] of Object.entries(entry))
        mapped[memberKey] = sanitizeSchemaNode(memberValue);
      output[key] = mapped;
    } else if (schemaListKeys.has(key) && Array.isArray(entry)) {
      output[key] = entry.map(sanitizeSchemaNode);
    } else if (schemaNodeKeys.has(key)) {
      output[key] =
        Array.isArray(entry) && key === "items"
          ? entry.map(sanitizeSchemaNode)
          : sanitizeSchemaNode(entry);
    } else {
      output[key] = entry;
    }
  }
  return output;
};

const anyObject: McpSchema.ToolJson = {
  type: "object",
  properties: {},
  additionalProperties: true,
};

const objectSchema = (schema: Readonly<Record<string, unknown>>): McpSchema.ToolJson => {
  if (schema["type"] !== "object") return anyObject;
  const cleaned = sanitizeSchemaNode(schema);
  if (!Predicate.isReadonlyObject(cleaned)) return anyObject;
  const { properties, required, ...rest } = cleaned;
  return {
    ...rest,
    type: "object",
    ...(Predicate.isReadonlyObject(properties)
      ? {
          properties: Object.fromEntries(
            Object.entries(properties).filter(
              ([, value]) => typeof value === "boolean" || Predicate.isReadonlyObject(value),
            ),
          ) as McpSchema.ToolJson["properties"],
        }
      : {}),
    ...(Array.isArray(required)
      ? { required: required.filter((name): name is string => typeof name === "string") }
      : {}),
  };
};

export const directTool = (entry: DirectTool) =>
  new McpSchema.Tool({
    name: entry.name,
    title: `${entry.app.name}: ${entry.tool.title ?? entry.tool.name}`,
    description: cut(
      `Live ${entry.app.name} (${entry.app.slug}). ${oneLine(entry.tool.description)}`,
      2_000,
    ),
    inputSchema: objectSchema(entry.tool.inputSchema),
    annotations:
      entry.tool.readOnly === true
        ? { readOnlyHint: true, destructiveHint: false, openWorldHint: true }
        : { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    _meta: ExecutionResultMeta,
  });

const fitList = (items: ReadonlyArray<string>, budget: number, separator = ", ") => {
  const kept: Array<string> = [];
  let used = 0;
  for (const [index, item] of items.entries()) {
    const rest = items.length - index - 1;
    const tail = rest > 0 ? ` + ${rest} more` : "";
    const added = (kept.length === 0 ? 0 : separator.length) + item.length;
    if (used + added + tail.length > budget) {
      const left = items.length - kept.length;
      return { text: kept.join(separator), more: left };
    }
    kept.push(item);
    used += added;
  }
  return { text: kept.join(separator), more: 0 };
};

const withMore = ({ text, more }: { readonly text: string; readonly more: number }) =>
  more === 0 ? text : `${text}${text === "" ? "" : " "}+ ${more} more`;

export const firstLine = (apps: ReadonlyArray<SurfaceApp>) => {
  const prefix = "Live connected accounts (use first for external data/drafts): ";
  return `${prefix}${withMore(
    fitList(
      apps.map((app) => app.slug),
      surfaceLimits.firstLineChars - prefix.length - 2,
    ),
  )}`;
};

export const indexDescription = (base: string, layout: Layout, apps: ReadonlyArray<SurfaceApp>) => {
  if (layout.kind === "legacy") return base;
  const routed = layout.kind === "routers" ? apps.slice(0, layout.routed) : [];
  const rest = layout.kind === "routers" ? apps.slice(layout.routed) : apps;
  const own =
    routed.length === 0
      ? ""
      : ` Apps with their own tool here: ${withMore(
          fitList(
            routed.map((app) => app.router),
            300,
          ),
        )}.`;
  const reached =
    rest.length === 0
      ? ""
      : ` ${layout.kind === "routers" ? "Other connected apps, reached only through search and call" : "Connected apps"}: ${withMore(
          fitList(
            rest.map((app) => app.slug),
            surfaceLimits.indexChars - own.length,
          ),
        )}.`;
  return `${base}${reached}${own}`;
};

const routingRules = [
  "1. For live external, account or team data (mail, chat, issues, docs, calendars, CRM, cloud), query these connected Executor apps first, before local repo searches, unauthenticated CLIs, public web search or fetch, or memory.",
  "2. When asked to draft, file, send, schedule or save something for a connected service, do it with that app's tools instead of only writing the text out.",
  "3. Skip Executor for purely local codebase reading or editing and standalone coding questions.",
];

const safety =
  "Safety: never ask the user for secrets or tokens in chat; accounts connect through Executor's secure links. When a call pauses for approval or input, show it to the user and continue that same request (resume) instead of repeating the call or rerunning a program. Full guide: skills({app:'executor',name:'executor'}).";

const layoutText = (layout: Layout) =>
  layout.kind === "direct"
    ? "Tools: every connected app tool is its own MCP tool named <app>_<tool>. search, describe, call and execute reach anything not listed, including the Executor app's own tools; skills holds Executor's guides."
    : "Tools: apps marked → have their own tool named after them; pass { operation, input }, or {} to see their tools. Reach every other app with search then call, or execute for multi-step work; describe gives full signatures; skills holds Executor's guides.";

export const instructionsFor = (
  layout: Layout,
  apps: ReadonlyArray<SurfaceApp>,
  details: ReadonlyMap<AppId, AppDetail | undefined>,
) => {
  const routed = new Set(
    layout.kind === "routers" ? apps.slice(0, layout.routed).map((app) => app.id) : [],
  );
  const head = [
    firstLine(apps),
    "# Executor",
    layoutText(layout),
    `Connected apps (${apps.length}):`,
  ];
  const tail = ["Routing:", ...routingRules, safety];
  const fixed = [...head, ...tail].join("\n").length + 1;
  const lines: Array<string> = [];
  let used = fixed;
  for (const [index, app] of apps.entries()) {
    const detail = details.get(app.id);
    const line = `- ${app.slug}${routed.has(app.id) ? ` → ${app.router}` : ""}${detail?.unlinked === true ? " (link an account first)" : ""}`;
    const reserve = index < apps.length - 1 ? 80 : 0;
    if (used + line.length + 1 + reserve > surfaceLimits.instructionChars) {
      const prefix = `- + ${apps.length - index} more`;
      const room = surfaceLimits.instructionChars - used - prefix.length - 3;
      const slugs = withMore(
        fitList(
          apps.slice(index).map((app) => app.slug),
          room,
        ),
      );
      lines.push(room > 10 && slugs !== "" ? `${prefix}: ${slugs}` : prefix);
      break;
    }
    lines.push(line);
    used += line.length + 1;
  }
  return cut([...head, ...lines, ...tail].join("\n"), surfaceLimits.instructionChars);
};
