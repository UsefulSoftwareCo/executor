import type { AccountId, AppId, Tool, ToolSearchListing, VersionId } from "@executor-js/sdk/core";
import { Clock, Effect, Fiber, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import type { McpBackend } from "../src/index.ts";
import {
  decodeDirectCursor,
  directPage,
  resolveDirect,
  type DirectCursor,
  type SurfaceApp,
} from "../src/implementation/tool-surface.ts";

export const pageLimits = { tools: 2_500, chars: 8_000_000, read: 100, waitMs: 4_000 };

export interface AppShape {
  readonly slug: string;
  readonly tools: number;
  readonly appOnlyEvery?: number;
  readonly schemaChars?: number;
  readonly linked?: boolean;
  readonly newFormat?: boolean;
  readonly refuses?: boolean;
  readonly evaluateMs?: number;
  readonly pageReadMs?: number;
  readonly failsAt?: number;
  readonly emptyAt?: number;
  readonly slowAt?: number;
}

export interface Timing {
  readonly sharedReadMs?: number;
  readonly pageReadMs?: number;
  readonly connections?: number;
}

export type Position = Pick<DirectCursor, "app" | "offset">;

export interface Listed {
  readonly shown: ReadonlyArray<readonly [app: string, tool: string]>;
  readonly next: Position | undefined;
  readonly millis: number;
}

const evaluatedTogether = 2;
const connectionsPerSession = 4;
const ownReadMs = 100;
const slowReadMs = 1_000;
const appOf = (slug: string) => `app_${slug}` as AppId;
const toolName = (index: number) =>
  index % 3 === 0 ? `box_x${index + 1}` : index % 7 === 5 ? `x.${index}` : `x${index}`;
const schemaChars = (tool: Tool) => JSON.stringify(tool.inputSchema).length;
const schemaOf = (chars: number) => {
  const empty = JSON.stringify({ type: "object", description: "" }).length;
  return { type: "object", description: "x".repeat(Math.max(0, chars - empty)) };
};

export const allToolsCatalog = (shapes: ReadonlyArray<AppShape>, timing: Timing = {}) => {
  const catalog = new Map(
    shapes.map((shape) => {
      const app = appOf(shape.slug);
      const inputSchema = schemaOf(shape.schemaChars ?? 60);
      const tools = Array.from({ length: shape.tools }, (_, index): Tool => ({
        app,
        version: `dpl_${shape.slug}` as VersionId,
        name: toolName(index) as Tool["name"],
        description: "",
        inputSchema,
        ...(shape.appOnlyEvery !== undefined && index % shape.appOnlyEvery === 0
          ? { appOnly: true }
          : {}),
      }));
      return [app, { shape, tools }] as const;
    }),
  );
  const apps = shapes
    .map(({ slug }): SurfaceApp => ({
      id: appOf(slug),
      slug,
      name: slug,
      router: slug,
    }))
    .toSorted((left, right) => (left.slug < right.slug ? -1 : 1));
  const found = (app: string) =>
    Effect.fromNullishOr(catalog.get(app as AppId)).pipe(
      Effect.mapError(() => new Error(`No app ${app}`)),
    );
  const seen = {
    batches: [] as Array<ReadonlyArray<AppId> | undefined>,
    waitBounds: new Set<number | undefined>(),
    reads: [] as Array<readonly [app: string, offset: number, limit: number]>,
    chars: 0,
    opening: { now: 0, peak: 0 },
    reading: { now: 0, peak: 0 },
  };
  const connections = Semaphore.makeUnsafe(timing.connections ?? connectionsPerSession);
  const statement = (millis: number) => connections.withPermits(1)(Effect.sleep(millis));
  const during = <A, E>(count: { now: number; peak: number }, work: Effect.Effect<A, E>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        count.now += 1;
        count.peak = Math.max(count.peak, count.now);
      }),
      () => work,
      () => Effect.sync(() => (count.now -= 1)),
    );
  const evaluations = Semaphore.makeUnsafe(evaluatedTogether);
  const evaluated = new Map<string, Fiber.Fiber<void>>();
  const evaluate = (app: string, millis: number) =>
    Effect.gen(function* () {
      const running =
        evaluated.get(app) ??
        (yield* Effect.forkDetach(evaluations.withPermits(1)(Effect.sleep(millis))));
      evaluated.set(app, running);
      yield* Fiber.join(running);
    });
  const batches = new Map<ReadonlyArray<AppId>, Effect.Effect<void>>();
  const stateOf = (batch: ReadonlyArray<AppId> | undefined) =>
    Effect.gen(function* () {
      if (batch === undefined) return yield* statement(ownReadMs);
      const read =
        batches.get(batch) ?? (yield* Effect.cached(statement(timing.sharedReadMs ?? ownReadMs)));
      batches.set(batch, read);
      yield* read;
    });
  const unused = Effect.die("not used by these tests");
  const backend = {
    listApps: () => unused,
    listAccounts: ({ app }) =>
      Effect.map(found(app), ({ shape }) => ({
        main: {
          cardinality: "one" as const,
          accounts:
            shape.linked === false
              ? []
              : [{ id: `acc_${shape.slug}` as AccountId, label: shape.slug, description: null }],
        },
      })),
    searchableTools: ({ app, accounts }, options) =>
      during(
        seen.opening,
        Effect.gen(function* () {
          const { shape } = yield* found(app);
          seen.batches.push(options?.searchBatch);
          seen.waitBounds.add(options?.reportRunningAfterMillis);
          if (shape.newFormat !== true) yield* stateOf(options?.searchBatch);
          if (shape.evaluateMs !== undefined) yield* evaluate(app, shape.evaluateMs);
          if (shape.refuses === true)
            return yield* Effect.fail(new Error("The app is unavailable"));
          return {
            listing: `listing_${shape.slug}` as ToolSearchListing,
            version: `dpl_${shape.slug}` as VersionId,
            accounts: accounts ?? { app: {} },
            routers: [],
          };
        }),
      ),
    searchTools: ({ targets, offset, limit }) =>
      during(
        seen.reading,
        Effect.gen(function* () {
          const { shape, tools } = yield* found(targets[0]?.app ?? "");
          seen.reads.push([shape.slug, offset, limit]);
          const readMs = shape.pageReadMs ?? timing.pageReadMs ?? 0;
          yield* statement(offset === shape.slowAt ? readMs + slowReadMs : readMs);
          const items = tools.slice(offset, offset + limit);
          seen.chars += items.reduce((sum, tool) => sum + schemaChars(tool), 0);
          const at = (shape.failsAt ?? Number.POSITIVE_INFINITY) - offset;
          if (at >= 0 && at < limit)
            return yield* Effect.fail(new Error("The page is unavailable"));
          if (offset === shape.emptyAt) return { items: [], remaining: tools.length, missing: [] };
          return {
            items: items.map((tool) => ({ target: 0, also: [], tool })),
            remaining: Math.max(0, tools.length - offset - items.length),
            missing: [],
          };
        }),
      ),
  } as Partial<McpBackend<Error>> as McpBackend<Error>;

  const onTheClock = <A, E>(work: Effect.Effect<A, E>) =>
    Effect.gen(function* () {
      const running = yield* Effect.forkChild(work);
      yield* TestClock.adjust("1 hour");
      return yield* Fiber.join(running);
    });
  const list = (from?: Position) =>
    onTheClock(
      Effect.gen(function* () {
        const started = yield* Clock.currentTimeMillis;
        const page = yield* directPage(
          backend,
          (read) => read,
          apps,
          from === undefined ? undefined : { v: 1, ...from },
        );
        const next = decodeDirectCursor(page.next);
        return {
          names: page.shown.map(({ name }) => name),
          shown: page.shown.map(({ app, tool }) => [app.slug, tool.name] as const),
          next: next === undefined ? undefined : { app: next.app, offset: next.offset },
          millis: (yield* Clock.currentTimeMillis) - started,
          stillRunning: seen.opening.now + seen.reading.now,
        };
      }),
    );
  const resolve = (name: string) =>
    onTheClock(resolveDirect(backend, (read) => read, apps, name)).pipe(
      Effect.map((resolved) =>
        resolved?.kind === "direct" ? ([resolved.app.slug, resolved.tool] as const) : undefined,
      ),
    );

  const inTime = <A, E>(work: Effect.Effect<A, E>) =>
    work.pipe(
      Effect.timeout(pageLimits.waitMs),
      Effect.orElseSucceed(() => undefined),
    );
  const oneByOne = (from?: Position) =>
    onTheClock(
      Effect.gen(function* () {
        const started = yield* Clock.currentTimeMillis;
        const shown: Array<readonly [app: string, tool: string]> = [];
        let chars = 0;
        const page = (next?: Position) =>
          Effect.map(Clock.currentTimeMillis, (now): Listed => ({
            shown,
            next,
            millis: now - started,
          }));
        for (const { id, slug } of apps) {
          if (from !== undefined && slug < from.app) continue;
          let offset = from?.app === slug ? from.offset : 0;
          if (shown.length === pageLimits.tools) return yield* page({ app: slug, offset });
          if (catalog.get(id)?.shape.linked === false) continue;
          const opened = yield* inTime(backend.searchableTools({ app: id, accounts: { app: {} } }));
          if (opened === undefined) continue;
          for (;;) {
            const room = pageLimits.tools - shown.length;
            if (room === 0) return yield* page({ app: slug, offset });
            const read = yield* inTime(
              backend.searchTools({
                targets: [
                  {
                    listing: opened.listing,
                    app: id,
                    accounts: opened.accounts,
                    labels: [],
                    scopes: [],
                  },
                ],
                query: "",
                offset,
                limit: Math.min(pageLimits.read, room),
              }),
            );
            if (read === undefined) break;
            for (const [index, { tool }] of read.items.entries()) {
              if ("appOnly" in tool) continue;
              if (shown.length > 0 && chars + schemaChars(tool) > pageLimits.chars)
                return yield* page({ app: slug, offset: offset + index });
              shown.push([slug, tool.name]);
              chars += schemaChars(tool);
            }
            offset += read.items.length;
            if (read.items.length === 0 || read.remaining === 0) break;
          }
        }
        return yield* page();
      }),
    );
  const hidden = ({ shown, next }: Listed, reference: Listed) => {
    const listed = new Set(shown.map(String));
    return reference.shown.filter(([app, tool]) => {
      if (listed.has(String([app, tool]))) return false;
      if (next === undefined || app < next.app) return true;
      const at = catalog.get(appOf(app))?.tools.findIndex(({ name }) => name === tool) ?? -1;
      return app === next.app && at < next.offset;
    });
  };
  return { apps, seen, list, resolve, oneByOne, hidden };
};
