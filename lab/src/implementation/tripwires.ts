import nodeCrypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { productFrames, testFrames } from "./call-site.ts";

export type TripwireName =
  | "product-date"
  | "product-random-uuid"
  | "test-timer"
  | "test-date"
  | "test-random";

export const tripwireModes: Readonly<Record<TripwireName, "report" | "throw">> = {
  "product-date": "report",
  "product-random-uuid": "report",
  "test-timer": "throw",
  "test-date": "throw",
  "test-random": "throw",
};

const advice: Readonly<Record<TripwireName, string>> = {
  "product-date":
    "Server code read the global Date instead of Effect's Clock, so the controlled clock cannot reach it.",
  "product-random-uuid":
    "Server code minted an id with crypto.randomUUID instead of a seeded Ids service.",
  "test-timer":
    "Test code started a wall-clock timer. Wait on a settle signal, or advance host.clock instead.",
  "test-date":
    "Test code read the wall clock. Read host.clock.now, and assert on normalised times.",
  "test-random":
    "Test code used Math.random. Take randomness from the printed run seed (labSeed) instead.",
};

export class TripwireTripped extends Error {
  readonly tripwire: TripwireName;
  readonly site: string;
  constructor(tripwire: TripwireName, site: string) {
    super(`${advice[tripwire]} (${site})`);
    this.name = "TripwireTripped";
    this.tripwire = tripwire;
    this.site = site;
  }
}

const stackOf = (limit: number) => {
  const previous = Error.stackTraceLimit;
  Error.stackTraceLimit = limit;
  const stack = new Error().stack;
  Error.stackTraceLimit = previous;
  return stack;
};

export const installTripwires = () => {
  const counts = new Map<string, number>();
  const note = (tripwire: TripwireName, site: string) => {
    if (tripwireModes[tripwire] === "throw") throw new TripwireTripped(tripwire, site);
    const key = `${tripwire} ${site}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  const inspect = (product: TripwireName, test: TripwireName | undefined) => {
    const stack = stackOf(24);
    if (test !== undefined) {
      const fromTest = testFrames((stack ?? "").split("\n").slice(0, 5).join("\n")).at(0);
      if (fromTest !== undefined) return note(test, fromTest);
    }
    const fromProduct = productFrames(stack).at(0);
    if (fromProduct !== undefined) note(product, fromProduct);
  };
  const RealDate = Date;
  const realNow = RealDate.now;
  globalThis.Date = new Proxy(RealDate, {
    construct(target, args, newTarget) {
      if (args.length === 0) inspect("product-date", "test-date");
      return Reflect.construct(target, args, newTarget);
    },
    apply(target) {
      inspect("product-date", "test-date");
      return Reflect.construct(target, []).toString();
    },
    get(target, property, receiver) {
      if (property === "now")
        return () => {
          inspect("product-date", "test-date");
          return realNow.call(target);
        };
      return Reflect.get(target, property, receiver);
    },
  });
  const realRandomUuid = globalThis.crypto.randomUUID.bind(globalThis.crypto);
  const trippedUuid = (() => {
    inspect("product-random-uuid", undefined);
    return realRandomUuid();
  }) as Crypto["randomUUID"];
  Object.defineProperty(globalThis.crypto, "randomUUID", {
    value: trippedUuid,
    configurable: true,
  });
  const realNodeUuid = nodeCrypto.randomUUID;
  nodeCrypto.randomUUID = ((options?: nodeCrypto.RandomUUIDOptions) => {
    inspect("product-random-uuid", undefined);
    return realNodeUuid(options);
  }) as typeof nodeCrypto.randomUUID;
  syncBuiltinESMExports();
  const realRandom = Math.random;
  Math.random = () => {
    const fromTest = testFrames(stackOf(4)).at(0);
    if (fromTest !== undefined) note("test-random", fromTest);
    return realRandom();
  };
  const timer = <F extends (...args: Array<never>) => unknown>(real: F) =>
    Object.assign((...args: Parameters<F>) => {
      const fromTest = testFrames(stackOf(4)).at(0);
      if (fromTest !== undefined) note("test-timer", fromTest);
      return real(...args);
    }, real) as unknown as F;
  globalThis.setTimeout = timer(globalThis.setTimeout);
  globalThis.setInterval = timer(globalThis.setInterval);
  return {
    report: () =>
      [...counts]
        .map(([key, count]) => {
          const [tripwire, ...site] = key.split(" ");
          return { tripwire: tripwire as TripwireName, site: site.join(" "), count };
        })
        .sort((left, right) => right.count - left.count || left.site.localeCompare(right.site)),
  };
};

export type Tripwires = ReturnType<typeof installTripwires>;
