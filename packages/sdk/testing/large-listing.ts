import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { Clock, Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { changeCheckMillis, declarationLimits } from "../src/contracts/declarations.ts";
import { AppId, CredentialsError, VersionId } from "../src/contracts/shared.ts";
import { AppEvaluationFailed, type Tool } from "../src/contracts/tools.ts";
import { makeDeclarationCache } from "../src/implementation/declarations.ts";
import { shareListing } from "../src/implementation/listing-json.ts";
import { makeListings, type ToolListing } from "../src/implementation/listings.ts";
import { pageStart, pageTools } from "../src/implementation/tool-pages.ts";

setFlagsFromString("--expose-gc");
const runCollector = runInNewContext("gc") as () => void;
const collect = Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve))).pipe(
  Effect.andThen(Effect.sync(runCollector)),
);

const watch = (registry: FinalizationRegistry<undefined>, value: unknown) => {
  if (typeof value === "object" && value !== null) registry.register(value, undefined);
};

const released = (read: () => unknown) =>
  Effect.suspend(() => {
    const state = { freed: false };
    const registry = new FinalizationRegistry<undefined>(() => {
      state.freed = true;
    });
    watch(registry, read());
    const attempt = (left: number): Effect.Effect<boolean> =>
      Effect.andThen(
        collect,
        Effect.suspend(() =>
          state.freed || left === 0
            ? Effect.succeed(registry !== undefined && state.freed)
            : attempt(left - 1),
        ),
      );
    return attempt(20);
  });

export type Selection = "first" | "second";

const listingOf = (selection: string, tools: number) =>
  ({
    catalog: { version: "dpl_one", accounts: { app: {}, user: {} } },
    routers: [],
    items: Array.from({ length: tools }, (_, index) => ({
      app: "app_one",
      version: "dpl_one",
      name: `tool_${String(index).padStart(3, "0")}`,
      description: `${selection} ${index}`,
      readOnly: true,
      inputSchema: { type: "object" },
      outputSchema: { type: "object" },
    })),
  }) as unknown as ToolListing;

export const readLargeListing = (input: {
  readonly tools: number;
  readonly page: number;
  readonly readers: number;
}) =>
  Effect.gen(function* () {
    const at = yield* Clock.currentTimeMillis;
    const cache = makeDeclarationCache({ ...declarationLimits, entryBytes: 1 });
    const loads = { first: 0, second: 0 };
    let storedAt = at;
    const listings = makeListings({
      cache,
      background: undefined,
      resolveAccount: undefined as never,
      search: undefined as never,
      declarations: {
        key: (_command: string, state: { readonly selection: Selection }) =>
          Effect.succeed(state.selection),
        authorize: () => Effect.void,
        followChanges: () => Effect.void,
        recall: (_app: string, selection: Selection) =>
          Effect.suspend(() => {
            loads[selection] += 1;
            return Effect.succeed(
              [...shareListing(listingOf(selection, input.tools)).json()].join(""),
            );
          }).pipe(Effect.map((json) => ({ at: storedAt, json }))),
      } as unknown as Parameters<typeof makeListings>[0]["declarations"],
    });
    const readFrom = (
      selection: Selection,
      cursor: string | undefined,
    ): Effect.Effect<ReadonlyArray<Tool>, unknown> =>
      Effect.gen(function* () {
        const listing = yield* listings.read(
          { app: { id: "app_one" }, version: { id: "dpl_one" }, selection } as never,
          undefined as never,
          { refreshStale: false },
        );
        const start = pageStart(listing, cursor);
        const items = yield* pageTools(listing, start, input.page, undefined);
        const last = items.at(-1);
        return last === undefined || start + items.length >= listing.items.length
          ? items
          : [...items, ...(yield* readFrom(selection, last.name))];
      });

    const inUse: Array<ReadonlyArray<Tool>> = [yield* readFrom("first", undefined)];
    const inMemory = [cache.shared("first", at)];
    yield* Effect.forEach(
      Array.from({ length: input.readers }),
      () =>
        collect.pipe(
          Effect.andThen(readFrom("first", undefined)),
          Effect.tap((items) => Effect.sync(() => inUse.push(items))),
        ),
      { discard: true },
    );
    const whileHeld = loads.first;
    const oneCopy = inUse.every((items) => items[0] === inUse[0]?.[0]);
    const retained = cache.usage();
    const other = (yield* readFrom("second", undefined)).map((tool) => tool.description);
    const decodedFrom = (yield* readFrom("first", undefined))[0];
    yield* TestClock.adjust(changeCheckMillis);
    const checkedAgain = (yield* readFrom("first", undefined))[0];
    const afterWindow = { loads: loads.first, sameCopy: checkedAgain === decodedFrom };
    storedAt = at + 1;
    yield* TestClock.adjust(changeCheckMillis);
    const newerCopy = (yield* readFrom("first", undefined))[0];
    inMemory.push(cache.shared("first", at + 1));
    const older = { kind: "value", app: "app_one", at, value: {}, bytes: 2 } as const;
    yield* cache.set("first", older);
    const afterNewer = {
      loads: loads.first,
      replaced: newerCopy !== decodedFrom,
      kept: cache.shared("first", at + 1) !== undefined,
    };
    cache.changed("app_one", at + 1);
    storedAt = at + 2;
    yield* readFrom("first", undefined);
    const afterChange = loads.first;
    inMemory.length = 0;
    const freed = yield* released(() => cache.shared("first", at + 2));
    return {
      whileHeld,
      oneCopy,
      retained,
      other,
      otherLoads: loads.second,
      afterWindow,
      afterNewer,
      afterChange,
      freed,
    };
  }).pipe(Effect.provide(TestClock.layer()));

export const churnLargeListings = (listings: number) =>
  Effect.gen(function* () {
    const cache = makeDeclarationCache({ ...declarationLimits, entryBytes: 1 });
    const values = Array.from({ length: listings }, (_, index) => ({ index }));
    yield* Effect.forEach(values, (value, index) =>
      cache.set(`listing:${index}`, { kind: "value", app: "app_one", at: 1, value, bytes: 2 }),
    );
    return values.filter((value, index) => cache.shared(`listing:${index}`, 1) === value).length;
  });

export const recallOlderLargeListing = (older: number, newer: number) =>
  Effect.gen(function* () {
    const cache = makeDeclarationCache({ ...declarationLimits, entryBytes: 10 });
    const small = { kind: "value", app: "app_one", at: newer, value: {}, bytes: 1 } as const;
    yield* cache.set("listing", small);
    yield* cache.set("listing", { ...small, at: older, value: {}, bytes: 11 });
    return (yield* cache.get("listing"))?.at;
  });

const readsOf = (reportRunningAfterMillis?: number) => {
  const evaluated: Array<string> = [];
  const listings = makeListings({
    cache: makeDeclarationCache(declarationLimits),
    background: undefined,
    resolveAccount: undefined as never,
    search: { write: () => Effect.void } as never,
    declarations: {
      key: () => Effect.succeed("listing"),
      authorize: () => Effect.void,
      followChanges: () => Effect.void,
      recall: () => Effect.succeed(undefined),
      persist: () => Effect.void,
    } as unknown as Parameters<typeof makeListings>[0]["declarations"],
  });
  const read = (reader: string, apart: boolean, answer: Effect.Effect<ToolListing, unknown>) =>
    listings
      .read(
        { app: { id: "app_one" }, version: { id: "dpl_one" } } as never,
        (() =>
          Effect.suspend(() => {
            evaluated.push(reader);
            return answer;
          })) as never,
        {
          refreshStale: false,
          apart,
          resolved: {} as never,
          ...(reportRunningAfterMillis === undefined ? {} : { reportRunningAfterMillis }),
        },
      )
      .pipe(
        Effect.match({
          onFailure: (error) => error._tag,
          onSuccess: ({ items }) => items.length,
        }),
      );
  return { evaluated, read };
};

export const joinedReads = (first: { readonly apart: boolean }) =>
  Effect.gen(function* () {
    const release = yield* Deferred.make<void>();
    const { evaluated, read } = readsOf();
    const page = yield* read(
      "first",
      first.apart,
      Effect.andThen(Deferred.await(release), Effect.fail(new CredentialsError())),
    ).pipe(Effect.forkChild({ startImmediately: true }));
    yield* Effect.yieldNow;
    const other = yield* read("second", false, Effect.succeed(listingOf("second", 3))).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    yield* Effect.yieldNow;
    yield* Deferred.succeed(release, undefined);
    return { first: yield* Fiber.join(page), second: yield* Fiber.join(other), evaluated };
  });

export const readsAfterAFailure = (failing: { readonly apart: boolean }) =>
  Effect.gen(function* () {
    const { evaluated, read } = readsOf(1_000);
    const first = yield* read(
      "first",
      failing.apart,
      Effect.fail(
        new AppEvaluationFailed({
          app: AppId.make("app_one"),
          version: VersionId.make("dpl_one"),
          reason: "The app could not list its tools.",
        }),
      ),
    );
    const second = yield* read("second", false, Effect.succeed(listingOf("second", 3)));
    return { first, second, evaluated };
  });
