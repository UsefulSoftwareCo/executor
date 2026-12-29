import { expect } from "@effect/vitest";
import {
  CacheAcquired,
  CacheEntry,
  cacheLimits,
  type CacheCommand,
} from "@executor-js/app-cache/contracts";
import { property, tests } from "@executor-js/lab";
import { Clock, Effect, Schema } from "effect";
import { makeDeclarationCache } from "../../sdk/src/implementation/declarations.ts";
import { nodeSupervisor } from "../testing/node-supervisor.ts";
import declarations from "./renewed-lists.verifies.ts";

const second = 1_000;
const minute = 60 * second;
const hour = 60 * minute;
const day = 24 * hour;
const catalogLife = day + 5 * minute;

const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));
const key = (index: number) => index.toString(16).padStart(64, "0");
const list = key(100);
const otherList = key(101);
const unrelated = key(102);

let versions = 0;
const entry = (value: string, staleUntil: number, freshUntil = staleUntil): CacheEntry => ({
  value,
  version: `${versions++}`,
  freshUntil,
  staleUntil,
});
const write = (key: string, stored: CacheEntry): CacheCommand => ({
  operation: "write",
  entries: [{ key, entry: stored }],
});
const acquired = Schema.decodeUnknownSync(CacheAcquired);
const entries = Schema.decodeUnknownSync(Schema.Array(Schema.NullOr(CacheEntry)));

const Key = Schema.Literals([key(0), key(1)]);
const Stored = { key: Key, value: Schema.Literals(["a", "b"]), life: Schema.Literals([-5, 5, 60]) };
const Step = Schema.Union([
  Schema.Struct({ step: Schema.Literal("pass"), seconds: Schema.Literals([0.001, 5, 16, 61]) }),
  Schema.Struct({ step: Schema.Literals(["write", "publish"]), ...Stored }),
  Schema.Struct({
    step: Schema.Literals(["acquire", "refresh", "read", "renew", "release", "invalidate"]),
    key: Key,
  }),
  Schema.Struct({
    step: Schema.Literals(["begin", "finish", "look"]),
    reader: Schema.Literals([0, 1]),
  }),
]);
const readPastExpiry = (end: ReadonlyArray<typeof Step.Type>): ReadonlyArray<typeof Step.Type> => [
  { step: "write", key: key(0), value: "a", life: 5 },
  { step: "acquire", key: key(0) },
  { step: "pass", seconds: 5 },
  { step: "pass", seconds: 5 },
  { step: "begin", reader: 0 },
  { step: "read", key: key(0) },
  { step: "finish", reader: 0 },
  ...end,
  { step: "write", key: key(1), value: "b", life: 60 },
  { step: "look", reader: 0 },
];
interface List {
  readonly at: number;
  readonly name: string;
  readonly saw: { readonly key: string; readonly value: Schema.Json }[];
}

tests(declarations, {
  "renewals-keep-their-own-list": property(
    {
      catalogs: between(1, 3),
      visits: Schema.Array(
        Schema.Struct({
          after: between(catalogLife + minute, 40 * day),
          loads: between(0, cacheLimits.leaseMs - 1),
          changed: Schema.Boolean,
        }),
      ).check(Schema.isMinLength(1), Schema.isMaxLength(4)),
    },
    ({ catalogs, visits }) =>
      Effect.gen(function* () {
        const app = yield* nodeSupervisor;
        let tools = 0;
        const makeList = (loads: number) =>
          Effect.gen(function* () {
            const begun = yield* Clock.currentTimeMillis;
            yield* app.pass(20);
            for (const catalog of Array.from({ length: catalogs }).keys()) {
              const { entry: found, lease } = acquired(
                yield* app.cache({ operation: "acquire", key: key(catalog), refresh: false }),
              );
              expect(found).toBeNull();
              yield* app.pass(loads);
              const now = yield* Clock.currentTimeMillis;
              yield* app.cache({
                operation: "publish",
                key: key(catalog),
                lease: lease ?? "none",
                entry: entry(`tools ${tools}`, now + catalogLife, now + 5 * minute),
              });
            }
            expect(yield* app.keepList(list, begun)).toBe(true);
            yield* app.pass(minute);
            yield* app.cache({ operation: "acquire", key: unrelated, refresh: false });
            expect((yield* app.keptList(list))?.at).toBe(begun);
          });
        yield* makeList(0);
        for (const { after, loads, changed } of visits) {
          yield* app.pass(after);
          if (changed) tools += 1;
          yield* makeList(loads);
        }
      }),
  ),
  "older-lists-are-discarded": property(
    {
      lives: Schema.Array(between(2 * minute, 12 * hour)).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(4),
      ),
      begun: Schema.Union([Schema.Literal(0), between(-2 * minute, 2 * minute)]),
      idle: between(1, 40 * day),
      clearedBy: Schema.Literals(["acquire", "claim", "write"]),
    },
    ({ lives, begun, idle, clearedBy }, { reached }) =>
      Effect.gen(function* () {
        const app = yield* nodeSupervisor;
        const written = yield* Clock.currentTimeMillis;
        for (const [index, life] of lives.entries())
          yield* app.cache(write(key(index), entry("tools", written + life)));
        const lastExpiry = written + Math.max(...lives);
        const at = lastExpiry + begun;
        yield* app.pass(at - written);
        expect(yield* app.keepList(list, at)).toBe(true);
        yield* app.pass(Math.max(0, -begun) + idle);
        expect((yield* app.keptList(list))?.at).toBe(at);

        yield* app.cache(
          {
            acquire: { operation: "acquire", key: unrelated, refresh: false },
            claim: { operation: "claim", key: unrelated, version: null },
            write: write(unrelated, entry("session", lastExpiry + 365 * day)),
          }[clearedBy] as CacheCommand,
        );
        const discarded = at <= lastExpiry;
        expect((yield* app.keptList(list))?.at).toBe(discarded ? undefined : at);
        expect(yield* app.keepList(otherList, at)).toBe(!discarded);
        expect(yield* app.keepList(otherList, lastExpiry + 1)).toBe(begun <= 1);
        expect(yield* app.changed).toBe(lastExpiry);
        if (begun === 0) reached("a list begun as the last value expired");
        if (!discarded) reached("a list begun after it");
        if (discarded && at > written + Math.min(...lives))
          reached("a list begun between two expiries");
      }),
    {
      mustReach: [
        "a list begun as the last value expired",
        "a list begun after it",
        "a list begun between two expiries",
      ],
    },
  ),
  "changes-discard-every-earlier-list": property(
    {
      change: Schema.Literals(["write", "publish", "invalidate", "refresh"]),
      expired: Schema.Boolean,
      later: between(1, 4 * second),
    },
    ({ change, expired, later }) =>
      Effect.gen(function* () {
        const app = yield* nodeSupervisor;
        const written = yield* Clock.currentTimeMillis;
        yield* app.cache(write(key(0), entry("old tools", written + hour, written + second)));
        if (expired) yield* app.cache(write(key(1), entry("session", written + minute)));
        yield* app.pass(minute - 5 * second);
        const lease =
          change === "publish"
            ? acquired(yield* app.cache({ operation: "acquire", key: key(0), refresh: false }))
                .lease
            : null;
        yield* app.pass(10 * second);
        const begun = yield* Clock.currentTimeMillis;
        expect(yield* app.keepList(list, begun)).toBe(true);
        yield* app.pass(later);
        const now = yield* Clock.currentTimeMillis;
        const tools = entry("new tools", now + hour);
        yield* app.cache(
          {
            write: write(key(0), tools),
            publish: { operation: "publish", key: key(0), lease: lease ?? "none", entry: tools },
            invalidate: { operation: "invalidate", key: key(0) },
            refresh: { operation: "acquire", key: key(0), refresh: true },
          }[change] as CacheCommand,
        );
        expect(yield* app.changed).toBe(now);
        expect(yield* app.keptList(list)).toBeUndefined();
        expect(yield* app.keepList(list, now)).toBe(false);
        expect(yield* app.keepList(list, now + 1)).toBe(true);
      }),
  ),
  "leases-hold-expiry-back": property(
    {
      claimed: between(0, cacheLimits.leaseMs),
      renewals: between(0, 4),
      released: Schema.NullOr(between(0, cacheLimits.leaseMs)),
      later: between(1, day),
    },
    ({ claimed, renewals, released, later }, { reached }) =>
      Effect.gen(function* () {
        const app = yield* nodeSupervisor;
        const written = yield* Clock.currentTimeMillis;
        const expiry = written + minute;
        yield* app.cache(write(key(0), entry("tools", expiry, written + second)));
        yield* app.pass(minute - claimed);
        const { lease } = acquired(
          yield* app.cache({ operation: "acquire", key: key(0), refresh: false }),
        );
        yield* Effect.forEach(
          Array.from({ length: renewals }),
          () =>
            Effect.gen(function* () {
              yield* app.pass(cacheLimits.renewMs);
              const renewed = yield* app.cache({
                operation: "renew",
                key: key(0),
                lease: lease ?? "none",
              });
              expect(renewed).toBe(true);
            }),
          { discard: true },
        );
        const held = yield* Clock.currentTimeMillis;
        const ended = held + (released ?? cacheLimits.leaseMs);
        const lastReadable = Math.max(expiry, ended);
        const readable = Effect.map(
          app.cache({ operation: "read", keys: [key(0)] }),
          (reply) => entries(reply)[0] !== null,
        );
        yield* app.pass(ended - held);
        const release = app.cache({ operation: "release", key: key(0), lease: lease ?? "none" });
        if (released !== null && ended <= expiry) yield* release;
        yield* app.pass(lastReadable - ended);
        expect(yield* readable).toBe(true);
        expect(yield* app.keepList(list, lastReadable)).toBe(true);
        if (released !== null && ended > expiry) yield* release;
        yield* app.pass(later);
        expect(yield* readable).toBe(false);

        yield* app.cache(write(unrelated, entry("session", lastReadable + 2 * day)));
        expect(yield* app.changed).toBe(lastReadable);
        expect(yield* app.keptList(list)).toBeUndefined();
        expect(yield* app.keepList(list, lastReadable + 1)).toBe(true);
        reached(
          ended <= expiry
            ? "a lease that ended before the expiry"
            : released === null
              ? "a lease that lapsed past the expiry"
              : "a lease released past the expiry",
        );
      }),
    {
      mustReach: [
        "a lease that ended before the expiry",
        "a lease that lapsed past the expiry",
        "a lease released past the expiry",
      ],
    },
  ),
  "no-list-outlives-its-values": property(
    { steps: Schema.Array(Step).check(Schema.isMinLength(30), Schema.isMaxLength(60)) },
    ({ steps }, { reached, trace }) =>
      Effect.gen(function* () {
        const app = yield* nodeSupervisor;
        const leases = new Map<string, string>();
        const made = new Map<string, List>();
        const readers = [0, 1].map(() => ({
          memory: makeDeclarationCache(),
          making: undefined as List | undefined,
          looked: -Infinity,
        }));
        const discardAll = { changed: -Infinity, kept: undefined as List | undefined };
        const seen = (key: string, value: Schema.Json) => {
          for (const { making } of readers) making?.saw.push({ key, value });
        };
        const commandOf = (
          step: Exclude<typeof Step.Type, { step: "pass" | "begin" | "finish" | "look" }>,
          now: number,
        ): CacheCommand => {
          const lease = leases.get(step.key) ?? "none";
          switch (step.step) {
            case "write":
              return write(
                step.key,
                entry(step.value, now + step.life * second, now - 10 * second),
              );
            case "publish":
              return {
                operation: "publish",
                key: step.key,
                lease,
                entry: entry(step.value, now + step.life * second, now - 10 * second),
              };
            case "acquire":
            case "refresh":
              return { operation: "acquire", key: step.key, refresh: step.step === "refresh" };
            case "read":
              return { operation: "read", keys: [step.key] };
            case "renew":
            case "release":
              return { operation: step.step, key: step.key, lease };
            case "invalidate":
              return { operation: "invalidate", key: step.key };
          }
        };
        const dropped = (list: List) => {
          const values = new Map(app.values().map(({ key, value }) => [key, value]));
          return list.saw.filter(({ key, value }) => values.get(key) !== value);
        };
        const keptList = Effect.map(app.keptList(list), (kept) =>
          kept === undefined ? undefined : made.get(kept.name),
        );
        for (const [index, step] of steps.entries()) {
          const now = yield* Clock.currentTimeMillis;
          trace({ now, ...step });
          switch (step.step) {
            case "pass":
              yield* app.pass(step.seconds * second);
              break;
            case "begin": {
              const reader = readers[step.reader];
              if (reader !== undefined) reader.making = { at: now, name: `${index}`, saw: [] };
              break;
            }
            case "finish": {
              const reader = readers[step.reader];
              const making = reader?.making;
              if (reader === undefined || making === undefined) break;
              reader.making = undefined;
              made.set(making.name, making);
              if (!(yield* app.keepList(list, making.at, making.name)))
                reached("a list refused when it was done");
              yield* reader.memory.set(list, {
                kind: "value",
                app: "app",
                at: making.at,
                value: making,
                bytes: 0,
              });
              if (making.at > discardAll.changed && making.at >= (discardAll.kept?.at ?? -Infinity))
                discardAll.kept = making;
              break;
            }
            case "look": {
              const reader = readers[step.reader];
              if (reader === undefined) break;
              const changed = yield* app.changed;
              if (changed !== null) {
                if (changed < reader.looked && !reader.memory.outdated("app", changed))
                  reached("a reader told of a change older than its last look");
                reader.memory.changed("app", changed);
              }
              reader.looked = now;
              const held = yield* reader.memory.get(list);
              if (held?.kind === "value") expect(dropped(held.value as List)).toEqual([]);
              break;
            }
            default: {
              const before = app.values();
              const command = commandOf(step, now);
              const reply = yield* app.cache(command);
              const answered =
                command.operation === "read"
                  ? entries(reply)[0]
                  : command.operation === "acquire"
                    ? acquired(reply).entry
                    : null;
              if (answered !== null && answered !== undefined) {
                seen(step.key, answered.value);
                if (answered.staleUntil < now) reached("a value read past its expiry");
              }
              if (command.operation === "acquire") {
                const { lease } = acquired(reply);
                if (lease !== null) leases.set(step.key, lease);
              }
              if (step.step === "publish" && reply === true) seen(step.key, step.value);
              const after = new Map(app.values().map((stored) => [stored.key, stored]));
              const cleared = before.filter(({ key, value, version, until }) => {
                const left = after.get(key);
                return left?.value !== value || (until < now && left.version !== version);
              });
              if (
                cleared.length > 0 ||
                step.step === "refresh" ||
                step.step === "invalidate" ||
                (step.step === "publish" && reply === true && !after.has(step.key))
              ) {
                discardAll.changed = now;
                discardAll.kept = undefined;
              }
            }
          }
          const kept = yield* keptList;
          if (kept !== undefined) expect(dropped(kept)).toEqual([]);
          if (discardAll.kept !== undefined)
            expect(kept?.at).toBeGreaterThanOrEqual(discardAll.kept.at);
          if (kept !== undefined && kept !== discardAll.kept)
            reached("a list only the older rule discards");
        }
      }),
    {
      runs: 400,
      regressions: {
        "a list from a value whose lease then lapsed": {
          steps: readPastExpiry([{ step: "pass", seconds: 16 }]),
        },
        "a list from a value whose lease was then released": {
          steps: readPastExpiry([
            { step: "release", key: key(0) },
            { step: "pass", seconds: 5 },
          ]),
        },
      },
      mustReach: [
        "a list only the older rule discards",
        "a list refused when it was done",
        "a value read past its expiry",
        "a reader told of a change older than its last look",
      ],
    },
  ),
});
