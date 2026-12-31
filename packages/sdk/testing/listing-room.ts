import { Cause, Clock, Effect, Exit, Fiber, Option, Result, Schema } from "effect";
import { TestClock } from "effect/testing";
import {
  type BackgroundWork,
  declarationLimits,
  defaultToolListingPolicy,
  type DurableWrite,
  type ListingRoomPolicy,
  type RoomHold,
} from "../src/contracts/declarations.ts";
import { type PageRoom, type Tool, ToolPage } from "../src/contracts/tools.ts";
import { makeDeclarationCache } from "../src/implementation/declarations.ts";
import { shareListing } from "../src/implementation/listing-json.ts";
import {
  answerBytes,
  ListingAdmission,
  makeRoomHold,
  savedListingBytes,
  withListingUse,
} from "../src/implementation/listing-room.ts";
import { makeListings, type ToolListing } from "../src/implementation/listings.ts";
import { toolPageBody } from "../src/implementation/tool-page-body.ts";
import { pageStart, pageTools } from "../src/implementation/tool-pages.ts";

export const stepMs = 25;
const pass = (ms: number) =>
  Effect.gen(function* () {
    for (let left = ms; left > 0; left -= stepMs) yield* TestClock.adjust(Math.min(left, stepMs));
  });
const catalog = { version: "dpl_one", accounts: { app: {}, user: {} } };

export const testRoom: ListingRoomPolicy = {
  freeBytes: 2_000,
  ordinary: { eachBytes: 12_000, bytes: 36_000 },
  largeBytes: 60_000,
  waitMillis: 30_000,
  goneMillis: 5_000,
  refreshes: 4,
};
export const sizes = { small: 1, ordinary: 16, large: 80, huge: 220 };
export type Size = keyof typeof sizes;
const sizeOf = (list: string) => list.split("_")[1] as Size;
const listingOf = (list: string, round: number) =>
  ({
    catalog,
    routers: [],
    items: Array.from({ length: sizes[sizeOf(list)] }, (_, index) => ({
      app: list,
      version: "dpl_one",
      name: `tool_${String(index).padStart(3, "0")}`,
      description: `${list} round ${round} tool ${index} ${"described ".repeat(6)}`,
      inputSchema: { type: "object" },
    })),
  }) as unknown as ToolListing;
const textOf = (json: string | (() => Iterable<string>)) =>
  typeof json === "string" ? json : [...json()].join("");
const jsonOf = (listing: ToolListing) => Effect.sync(() => textOf(shareListing(listing).json));

export interface AppTimes {
  readonly savedMs: number;
  readonly loadMs: number;
  readonly writeMs: number;
}
interface ReadOptions {
  readonly roomWaitMillis?: number;
  readonly sends?: (page: PageRoom) => Effect.Effect<void>;
  readonly writes?: Effect.Effect<void>;
}

export const listingServer = (
  times: AppTimes,
  room: ListingRoomPolicy = testRoom,
  refusesAfterMs?: number,
) =>
  Effect.gen(function* () {
    const testScope = yield* Effect.scope;
    const cache = makeDeclarationCache({ ...declarationLimits, entryBytes: 1 });
    const saved = new Map<string, { readonly at: number; readonly json: string }>();
    const inUse = new Map<string, { readonly bytes: number; users: number }>();
    const spaceOf = (bytes: number) => {
      if (bytes <= room.freeBytes) return "free";
      return bytes <= room.ordinary.eachBytes ? "ordinary" : "large";
    };
    const seen = {
      most: { free: 0, ordinary: 0, large: 0 },
      loads: [] as Array<string>,
      loading: 0,
      mostLoading: 0,
      finished: [] as Array<string>,
    };
    const using = (key: string, bytes: number) =>
      Effect.sync(() => {
        const entry = inUse.get(key) ?? { bytes, users: 0 };
        entry.users += 1;
        inUse.set(key, entry);
        const space = spaceOf(bytes);
        const beside = [...inUse.values()].filter((other) => spaceOf(other.bytes) === space);
        if (beside.length === 1) return;
        seen.most[space] = Math.max(
          seen.most[space],
          beside.reduce((sum, other) => sum + other.bytes, 0),
        );
      });
    const used = (key: string) =>
      Effect.sync(() => {
        const entry = inUse.get(key);
        if (entry === undefined) return;
        entry.users -= 1;
        if (entry.users === 0) inUse.delete(key);
      });
    const rounds = new Map<string, number>();
    const background: BackgroundWork = (work) =>
      refusesAfterMs === undefined
        ? Effect.as(Effect.forkIn(work, testScope), true)
        : Effect.as(Effect.sleep(refusesAfterMs), false);
    const listings = makeListings({
      cache,
      background,
      resolveAccount: undefined as never,
      policy: { ...defaultToolListingPolicy, room },
      search: { write: () => Effect.void } as never,
      declarations: {
        key: (_command: string, state: { readonly app: { readonly id: string } }) =>
          Effect.succeed(state.app.id),
        authorize: (state: { readonly app: { readonly id: string } }) =>
          state.app.id.endsWith("refused") ? Effect.fail({ _tag: "Refused" }) : Effect.void,
        followChanges: () => Effect.void,
        recall: (list: string) =>
          Effect.gen(function* () {
            yield* Effect.sleep(times.savedMs);
            const found = saved.get(list);
            const admit = yield* ListingAdmission;
            if (found === undefined || admit === undefined) return found;
            const came = yield* admit({
              bytes: savedListingBytes(found.json.length),
              at: found.at,
            });
            return came === "admitted" ? found : undefined;
          }),
        persist: (list: string, _key: string, entry: Effect.Effect<DurableWrite>) =>
          Effect.gen(function* () {
            const written = yield* entry;
            yield* Effect.sleep(times.writeMs);
            saved.set(list, { at: written.at, json: textOf(written.json) });
            seen.finished.push(list);
          }),
      } as unknown as Parameters<typeof makeListings>[0]["declarations"],
    });
    const load = (list: string) =>
      Effect.gen(function* () {
        const round = (rounds.get(list) ?? 0) + 1;
        rounds.set(list, round);
        seen.loads.push(list);
        seen.loading += 1;
        seen.mostLoading = Math.max(seen.mostLoading, seen.loading);
        yield* Effect.sleep(times.loadMs);
        const listing = listingOf(list, round);
        const { length } = yield* jsonOf(listing);
        const admit = yield* ListingAdmission;
        const bytes = answerBytes({ chars: length, bytes: length });
        if (admit !== undefined) yield* admit({ bytes });
        const key = `${list} answer ${round}`;
        yield* Effect.acquireUseRelease(
          using(key, bytes),
          () => Effect.sleep(1),
          () => used(key),
        );
        return listing;
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            seen.loading -= 1;
          }),
        ),
      );
    const save = (list: string, ageMs: number) =>
      Effect.gen(function* () {
        const at = (yield* Clock.currentTimeMillis) - ageMs;
        rounds.set(list, 0);
        saved.set(list, { at, json: yield* jsonOf(listingOf(list, 0)) });
      });
    const listing = (list: string, options: Parameters<typeof listings.read>[2]) =>
      listings.read(
        { app: { id: list }, version: { id: "dpl_one" } } as never,
        () => load(list) as never,
        { resolved: {} as never, ...options },
      );
    const read = (list: string, options: ReadOptions = {}) =>
      Effect.gen(function* () {
        const from = yield* Clock.currentTimeMillis;
        const answer = yield* withListingUse((use) =>
          Effect.gen(function* () {
            const found = yield* listing(list, {
              room: use,
              ...(options.roomWaitMillis === undefined
                ? {}
                : { roomWaitMillis: options.roomWaitMillis }),
            });
            const description = found.items[0]?.description ?? "";
            const key = `${list} read ${/round \d+/u.exec(description)?.[0]}`;
            const { length } = yield* jsonOf(found);
            yield* Effect.acquireUseRelease(
              using(key, savedListingBytes(length)),
              () => options.writes ?? Effect.sleep(sizeOf(list) === "small" ? 0 : times.writeMs),
              () => used(key),
            );
            const page = yield* use.written(length);
            yield* options.sends?.(page) ?? page.sent;
            return found;
          }),
        ).pipe(Effect.exit);
        const tookMs = (yield* Clock.currentTimeMillis) - from;
        if (Exit.isSuccess(answer))
          return {
            tookMs,
            whole: answer.value.items.length === sizes[sizeOf(list)],
            own: answer.value.items.every((tool: Tool) => tool.app === list),
            error: undefined,
          };
        const [reason] = answer.cause.reasons;
        const error =
          reason !== undefined && Cause.isFailReason(reason)
            ? (reason.error as { readonly _tag: string; readonly waitedMs?: number })
            : { _tag: Cause.pretty(answer.cause) };
        return { tookMs, whole: false, own: true, error };
      });
    const take = (bytes: number, hold: RoomHold, waitMillis = 0) =>
      cache.room.take({ policy: room, bytes, waitMillis, yields: () => false, hold });
    const start = (list: string, options?: ReadOptions) =>
      Effect.forkIn(read(list, options), testScope);
    const finish = <A, E>(fiber: Fiber.Fiber<A, E>) =>
      Effect.gen(function* () {
        for (let passed = 0; passed < 120_000 && fiber.pollUnsafe() === undefined; passed += stepMs)
          yield* TestClock.adjust(stepMs);
        return yield* Fiber.join(fiber);
      });
    const cancel = <A, E>(fiber: Fiber.Fiber<A, E>) =>
      Effect.flatMap(Effect.forkIn(Fiber.interrupt(fiber), testScope), finish);
    const fill = (waitMillis = 0) =>
      Effect.gen(function* () {
        const hold = makeRoomHold();
        const { eachBytes, bytes } = room.ordinary;
        let both = yield* take(room.largeBytes, hold, waitMillis);
        for (let used = 0; used + eachBytes <= bytes; used += eachBytes)
          both = (yield* take(eachBytes, hold, waitMillis)) && both;
        return { both, empty: hold.release };
      });
    const looked = (list: string, work: "whole" | "patient") =>
      Effect.gen(function* () {
        const from = yield* Clock.currentTimeMillis;
        const state = { app: { id: list }, version: { id: "dpl_one" } } as never;
        const evaluation = Effect.tap(load(list), () => Effect.sleep(times.writeMs));
        const answer = yield* (
          work === "whole" ? listings.whole(state, evaluation) : listings.patient(evaluation)
        ).pipe(Effect.result);
        return {
          tookMs: (yield* Clock.currentTimeMillis) - from,
          error: Result.isFailure(answer) ? answer.failure._tag : undefined,
        };
      });
    return {
      seen,
      cache,
      startLookup: (list: string, work: "whole" | "patient") =>
        Effect.forkIn(looked(list, work), testScope),
      save,
      saved,
      listing,
      pass,
      start,
      startAfterRefusal: (refused: string, list: string) =>
        Effect.forkIn(
          Effect.gen(function* () {
            const from = yield* Clock.currentTimeMillis;
            const found = yield* withListingUse((use) =>
              Effect.catch(listing(refused, { room: use }), () => listing(list, { room: use })),
            ).pipe(Effect.option);
            return {
              tookMs: (yield* Clock.currentTimeMillis) - from,
              own: Option.isSome(found) && found.value.items.every((tool) => tool.app === list),
            };
          }),
          testScope,
        ),
      finish,
      cancel,
      fill,
      fillInTurn: Effect.flatMap(Effect.forkIn(fill(60_000), testScope), finish),
      readUntilRefreshed: (names: ReadonlyArray<string>, rounds: number) =>
        Effect.gen(function* () {
          for (let round = 0; round < rounds; round += 1) {
            yield* pass(60_000);
            for (const list of names)
              if (!seen.finished.includes(list)) yield* finish(yield* start(list));
          }
          yield* pass(60_000);
        }),
      isEmpty: Effect.gen(function* () {
        const hold = makeRoomHold();
        let ordinary = 0;
        while (yield* take(room.ordinary.eachBytes, hold)) ordinary += 1;
        const large = yield* take(room.largeBytes, hold);
        yield* hold.release;
        return (
          ordinary === Math.floor(room.ordinary.bytes / room.ordinary.eachBytes) && large === true
        );
      }),
    };
  });

export const takenAtIntervals =
  (takes: number, everyMs: number) =>
  (page: PageRoom): Effect.Effect<never> =>
    Effect.gen(function* () {
      for (let index = 0; index < takes; index += 1) {
        yield* Effect.sleep(everyMs);
        yield* page.taken;
      }
      return yield* Effect.never;
    });

export const writtenPages = (input: {
  readonly tools: number;
  readonly descriptions: number;
  readonly limit: number;
  readonly chars: number;
}) =>
  Effect.gen(function* () {
    const listing = {
      catalog,
      routers: [{ path: "", title: "Root — “quoted”" }],
      items: Array.from({ length: input.tools }, (_, index) => ({
        app: "app_one",
        version: "dpl_one",
        name: `tool_${String(index).padStart(4, "0")}`,
        description: `é\u2028"${index}" \ud83d\ude00 \ud800 `.repeat(
          1 + (index % input.descriptions),
        ),
        ...(index % 3 === 0 ? { readOnly: true } : {}),
        inputSchema: {
          type: "object",
          $defs: { Shared: { type: "string", enum: ["a", "ü"] } },
          properties: { value: { $ref: "#/$defs/Shared" } },
        },
      })),
    } as unknown as ToolListing;
    const encode = Schema.encodeEffect(ToolPage);
    const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(ToolPage));
    const names: Array<string> = [];
    let same = true;
    let cursor: string | undefined;
    do {
      const start = pageStart(listing, cursor);
      const items = yield* pageTools(listing, start, input.limit, input.chars);
      const last = items.at(-1);
      const page = {
        ...listing.catalog,
        routers: listing.routers,
        items,
        ...(last !== undefined && listing.items.length > start + items.length
          ? { next: last.name }
          : {}),
      } as unknown as ToolPage;
      const written: Array<Uint8Array> = [];
      yield* toolPageBody(page, (piece) => Effect.sync(() => written.push(piece)));
      const text = Buffer.concat(written).toString("utf8");
      same &&= text === JSON.stringify(yield* encode(page).pipe(Effect.orDie));
      const read = yield* decode(text).pipe(Effect.orDie);
      names.push(...read.items.map((tool) => tool.name));
      cursor = read.next;
    } while (cursor !== undefined);
    return { same, names, expected: listing.items.map((tool) => tool.name as string) };
  });
