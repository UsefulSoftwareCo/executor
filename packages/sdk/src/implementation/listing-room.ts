import { Clock, Context, Effect, Exit, Scope } from "effect";
import type { HeldRoom, ListingRoom, LoadRoom, RoomHold } from "../contracts/declarations.ts";
import type { ListingUse, PageRoom } from "../contracts/tools.ts";
import { type Handoff, makeHandoff } from "./handoff.ts";

export type Admit = (load: {
  readonly bytes: number;
  readonly at?: number;
  readonly wait?: false;
}) => Effect.Effect<"admitted" | "later" | "unwanted">;
export const ListingAdmission = Context.Reference<Admit | undefined>(
  "@executor-js/sdk/ListingAdmission",
  { defaultValue: () => undefined },
);

export const savedListingBytes = (chars: number) => chars * 2;
export const answerBytes = (answer: { readonly chars: number; readonly bytes: number }) =>
  answer.bytes + answer.chars * 2;

const pollMillis = 250;
const seenMillis = 1_000;
const refreshMillis = 120_000;

interface Waiting {
  readonly bytes: number;
  readonly yields: () => boolean;
  readonly granted: (now: number) => HeldRoom | undefined;
  came: boolean;
  seen: number;
  woken: Handoff<void> | undefined;
}
class Space {
  readonly held = new Set<HeldRoom>();
  queue: Array<Waiting> = [];
}

export const makeRoomHold = (): RoomHold => {
  let ends: Array<Effect.Effect<void>> = [];
  let released = false;
  return {
    keep: (end) => {
      if (released) return false;
      ends.push(end);
      return true;
    },
    release: Effect.suspend(() => {
      released = true;
      const ending = ends;
      ends = [];
      return Effect.forEach(ending, (end) => end, { discard: true });
    }),
  };
};

const noRoom: PageRoom = { taken: Effect.void, shrunk: () => Effect.void, sent: Effect.void };
export const withListingUse = <A, E, R>(use: (room: ListingUse) => Effect.Effect<A, E, R>) =>
  Effect.scopedWith((outer) =>
    Effect.gen(function* () {
      const scope = yield* Scope.fork(outer);
      const room: ListingUse = {
        scope,
        page: undefined,
        written: (bytes) =>
          Effect.gen(function* () {
            const page = room.page === undefined ? noRoom : yield* room.page(bytes);
            yield* Scope.close(scope, Exit.void);
            return page;
          }),
      };
      return yield* use(room);
    }),
  );

export const makeLoadRoom = (): LoadRoom => {
  const hold = makeRoomHold();
  let users = 0;
  let ended = false;
  return {
    readers: 0,
    waiting: false,
    waited: 0,
    hold,
    share: () => {
      if (ended) return undefined;
      users += 1;
      let using = true;
      return Effect.suspend(() => {
        if (!using) return Effect.void;
        using = false;
        users -= 1;
        if (users > 0) return Effect.void;
        ended = true;
        return hold.release;
      });
    },
  };
};

export const makeListingRoom = (): ListingRoom => {
  const ordinary = new Space();
  const large = new Space();
  const refreshes = new Set<{ readonly until: number }>();
  const admit = (space: Space, capacity: number, goneMillis: number) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) => {
      for (const held of space.held) if (now - held.seen > goneMillis) space.held.delete(held);
      space.queue = space.queue.filter((waiting) => now - waiting.seen <= goneMillis);
      const readers = space.queue.filter((waiting) => !waiting.yields());
      const elsewhere = space === large ? ordinary : large;
      const others = elsewhere.queue.some(
        (waiting) => !waiting.yields() && now - waiting.seen <= goneMillis,
      )
        ? []
        : space.queue.filter((waiting) => waiting.yields());
      const woken: Array<Handoff<void>> = [];
      let used = 0;
      for (const held of space.held) used += held.bytes;
      for (const waiting of [...readers, ...others]) {
        if (used > 0 && used + waiting.bytes > capacity) break;
        space.queue = space.queue.filter((other) => other !== waiting);
        waiting.came = true;
        const held = waiting.granted(now);
        if (held !== undefined) {
          space.held.add(held);
          used += held.bytes;
        }
        if (waiting.woken !== undefined) woken.push(waiting.woken);
      }
      return Effect.forEach(woken, (handoff) => handoff.settle(undefined), { discard: true });
    });
  const stillThere = (space: Space, held: HeldRoom): Effect.Effect<void> =>
    Effect.gen(function* () {
      while (space.held.has(held)) {
        held.seen = yield* Clock.currentTimeMillis;
        yield* Effect.sleep(seenMillis);
      }
    });
  return {
    refreshing: (policy, now) => {
      for (const refresh of refreshes) if (refresh.until <= now) refreshes.delete(refresh);
      if (refreshes.size >= policy.refreshes) return undefined;
      const refresh = { until: now + refreshMillis };
      refreshes.add(refresh);
      return Effect.sync(() => {
        refreshes.delete(refresh);
      });
    },
    page: (policy, bytes) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        const held: HeldRoom = { bytes, seen: now };
        ordinary.held.add(held);
        return {
          taken: Effect.map(Clock.currentTimeMillis, (at) => {
            held.seen = at;
          }),
          shrunk: (bytes) =>
            Effect.suspend(() => {
              held.bytes = bytes;
              return admit(ordinary, policy.ordinary.bytes, policy.goneMillis);
            }),
          sent: Effect.suspend(() =>
            ordinary.held.delete(held)
              ? admit(ordinary, policy.ordinary.bytes, policy.goneMillis)
              : Effect.void,
          ),
        };
      }),
    take: ({ policy, bytes, waitMillis, yields, hold }) =>
      Effect.gen(function* () {
        if (bytes <= policy.freeBytes) return true;
        const small = bytes <= policy.ordinary.eachBytes;
        const space = small ? ordinary : large;
        const capacity = small ? policy.ordinary.bytes : policy.largeBytes;
        const from = yield* Clock.currentTimeMillis;
        let kept: HeldRoom | undefined;
        const own: Waiting = {
          bytes,
          yields,
          came: false,
          seen: from,
          woken: undefined,
          granted: (now) => {
            const held: HeldRoom = {
              bytes,
              seen: now,
            };
            const end = Effect.suspend(() =>
              space.held.delete(held) ? admit(space, capacity, policy.goneMillis) : Effect.void,
            );
            if (!hold.keep(end)) return undefined;
            kept = held;
            return held;
          },
        };
        const attempt: Effect.Effect<boolean> = Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          own.seen = now;
          if (!own.came && !space.queue.includes(own)) space.queue.push(own);
          yield* admit(space, capacity, policy.goneMillis);
          if (own.came) {
            if (kept !== undefined) yield* Effect.forkDetach(stillThere(space, kept));
            return true;
          }
          const left = from + waitMillis - now;
          if (left <= 0) return false;
          own.woken = makeHandoff();
          yield* Effect.timeoutOption(own.woken.await, Math.min(left, pollMillis));
          return yield* attempt;
        });
        return yield* attempt.pipe(
          Effect.ensuring(
            Effect.suspend(() => {
              if (own.came) return Effect.void;
              space.queue = space.queue.filter((waiting) => waiting !== own);
              return admit(space, capacity, policy.goneMillis);
            }),
          ),
        );
      }),
  };
};
