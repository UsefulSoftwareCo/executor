import { Cause, Clock, Effect, Exit, Fiber, Schema } from "effect";
import type { Scope } from "effect";
import { TestClock } from "effect/testing";
import {
  declarationLimits,
  defaultToolListingPolicy,
  isolateLargeListings,
} from "../src/contracts/declarations.ts";
import { type Tool, ToolPage } from "../src/contracts/tools.ts";
import { makeDeclarationCache } from "../src/implementation/declarations.ts";
import { shareListing } from "../src/implementation/listing-json.ts";
import { makeListings, type ToolListing } from "../src/implementation/listings.ts";
import { toolPageBody } from "../src/implementation/tool-page-body.ts";
import { pageStart, pageTools } from "../src/implementation/tool-pages.ts";

const largeChars = 4_000;
export const stepMs = 25;
const pass = (ms: number) =>
  Effect.gen(function* () {
    for (let left = ms; left > 0; left -= stepMs) yield* TestClock.adjust(Math.min(left, stepMs));
  });
const catalog = { version: "dpl_one", accounts: { app: {}, user: {} } };

const listingOf = (list: string, round: number) =>
  ({
    catalog,
    routers: [],
    items: Array.from({ length: list.startsWith("app_small") ? 1 : 60 }, (_, index) => ({
      app: list,
      version: "dpl_one",
      name: `tool_${String(index).padStart(3, "0")}`,
      description: `${list} round ${round} tool ${index} ${"described ".repeat(6)}`,
      inputSchema: { type: "object" },
    })),
  }) as unknown as ToolListing;

export interface AppTimes {
  readonly savedMs: number;
  readonly loadMs: number;
  readonly writeMs: number;
}

export const largeLists = (times: AppTimes) =>
  Effect.gen(function* () {
    const testScope = yield* Effect.scope;
    const cache = makeDeclarationCache({ ...declarationLimits, entryBytes: 1 });
    const saved = new Map<string, { readonly at: number; readonly json: string }>();
    const active = new Map<string, number>();
    const seen = { together: 0, loads: [] as Array<string>, finished: [] as Array<string> };
    const preparing = <A, E, R>(list: string, work: Effect.Effect<A, E, R>) =>
      list.startsWith("app_small")
        ? work
        : Effect.acquireUseRelease(
            Effect.sync(() => {
              active.set(list, (active.get(list) ?? 0) + 1);
              seen.together = Math.max(seen.together, active.size);
            }),
            () => work,
            () =>
              Effect.sync(() => {
                const left = active.get(list)! - 1;
                if (left === 0) active.delete(list);
                else active.set(list, left);
              }),
          );
    const rounds = new Map<string, number>();
    const listings = makeListings({
      cache,
      background: (work) => Effect.as(Effect.forkIn(work, testScope), true),
      resolveAccount: undefined as never,
      policy: {
        ...defaultToolListingPolicy,
        large: { ...isolateLargeListings, chars: largeChars },
      },
      search: { write: () => Effect.void } as never,
      declarations: {
        key: (_command: string, state: { readonly app: { readonly id: string } }) =>
          Effect.succeed(state.app.id),
        authorize: (state: { readonly app: { readonly id: string } }) =>
          state.app.id.endsWith("refused") ? Effect.fail({ _tag: "Refused" }) : Effect.void,
        followChanges: () => Effect.void,
        recall: (list: string) =>
          Effect.sleep(times.savedMs).pipe(Effect.andThen(Effect.sync(() => saved.get(list)))),
        persist: (
          list: string,
          _key: string,
          entry: Effect.Effect<{ readonly at: number; readonly json: string }>,
        ) =>
          preparing(
            list,
            Effect.gen(function* () {
              const written = yield* entry;
              yield* Effect.sleep(times.writeMs);
              saved.set(list, written);
              seen.finished.push(list);
            }),
          ),
      } as unknown as Parameters<typeof makeListings>[0]["declarations"],
    });
    const load = (list: string) =>
      preparing(
        list,
        Effect.gen(function* () {
          const round = (rounds.get(list) ?? 0) + 1;
          rounds.set(list, round);
          seen.loads.push(list);
          yield* Effect.sleep(times.loadMs);
          return listingOf(list, round);
        }),
      );
    const save = (list: string, ageMs: number) =>
      Effect.gen(function* () {
        const at = (yield* Clock.currentTimeMillis) - ageMs;
        rounds.set(list, 0);
        saved.set(list, {
          at,
          json: yield* shareListing(listingOf(list, 0)).json.pipe(Effect.orDie),
        });
      });
    const read = (
      list: string,
      options: { readonly writes?: boolean; readonly turnWaitMillis?: number } = {},
    ) =>
      Effect.gen(function* () {
        const from = yield* Clock.currentTimeMillis;
        const answer = yield* Effect.scopedWith((turn: Scope.Scope) =>
          Effect.gen(function* () {
            const listing = yield* listings.read(
              { app: { id: list }, version: { id: "dpl_one" } } as never,
              () => load(list) as never,
              {
                resolved: {} as never,
                turn,
                ...(options.turnWaitMillis === undefined
                  ? {}
                  : { turnWaitMillis: options.turnWaitMillis }),
              },
            );
            if (options.writes !== false)
              yield* preparing(
                list,
                Effect.sleep(list.startsWith("app_small") ? 0 : times.writeMs),
              );
            return listing;
          }),
        ).pipe(Effect.exit);
        const tookMs = (yield* Clock.currentTimeMillis) - from;
        if (Exit.isSuccess(answer))
          return {
            tookMs,
            tools: answer.value.items.length,
            own: answer.value.items.every((tool: Tool) => tool.app === list),
            error: undefined,
          };
        const [reason] = answer.cause.reasons;
        const error = Cause.isFailReason(reason!)
          ? (reason.error as { readonly _tag: string; readonly waitedMs?: number })
          : undefined;
        return {
          tookMs,
          tools: 0,
          own: true,
          error: error ?? { _tag: Cause.pretty(answer.cause) },
        };
      });
    const readAfterRefusal = (refused: string, list: string) =>
      Effect.gen(function* () {
        const from = yield* Clock.currentTimeMillis;
        const listing = yield* Effect.scopedWith((turn) => {
          const one = (id: string) =>
            listings.read(
              { app: { id }, version: { id: "dpl_one" } } as never,
              () => load(id) as never,
              { resolved: {} as never, turn },
            );
          return Effect.catch(one(refused), () => one(list));
        });
        return {
          tookMs: (yield* Clock.currentTimeMillis) - from,
          own: listing.items.every((tool) => tool.app === list),
        };
      });
    return {
      seen,
      startAfterRefusal: (refused: string, list: string) =>
        Effect.forkIn(readAfterRefusal(refused, list), testScope),
      startWhole: (list: string) =>
        Effect.forkIn(
          listings
            .whole(
              { app: { id: list }, version: { id: "dpl_one" } } as never,
              preparing(
                list,
                Effect.as(Effect.sleep(times.loadMs), { tools: listingOf(list, 0).items }),
              ),
            )
            .pipe(Effect.orDie),
          testScope,
        ),
      cache,
      save,
      read,
      saved,
      know: (list: string) => cache.listingSized(list, largeChars),
      knowSmall: (list: string) => cache.listingSized(list, 1),
      start: (list: string, options?: Parameters<typeof read>[1]) =>
        Effect.forkIn(read(list, options), testScope),
      pass,
      finish: <A, E>(fiber: Fiber.Fiber<A, E>) =>
        Effect.gen(function* () {
          for (
            let passed = 0;
            passed < 120_000 && fiber.pollUnsafe() === undefined;
            passed += stepMs
          )
            yield* TestClock.adjust(stepMs);
          return yield* Fiber.join(fiber);
        }),
      occupy: (turnMillis: number) =>
        cache.largeListings.take({
          waitMillis: 0,
          turnMillis,
          yields: () => false,
          taken: () => undefined,
        }),
    };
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
      const written = yield* toolPageBody(page);
      const text = Buffer.concat(written).toString("utf8");
      same &&= text === JSON.stringify(yield* encode(page).pipe(Effect.orDie));
      const read = yield* decode(text).pipe(Effect.orDie);
      names.push(...read.items.map((tool) => tool.name));
      cursor = read.next;
    } while (cursor !== undefined);
    return { same, names, expected: listing.items.map((tool) => tool.name as string) };
  });
