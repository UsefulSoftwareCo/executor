/** Skill files that one skills read can take later, or never, instead of with the whole catalog. */
import { Effect } from "effect";
import { Hex } from "effect/encoding";
import type { AppCache } from "../contracts/cache.ts";
import type { JsonValue } from "../contracts/schema.ts";
import { skillFilesContent, type AppSkillSource, type SkillFile } from "../contracts/skills.ts";

/** Hex SHA-256 of a value's JSON. */
export const digest = (value: unknown) =>
  // oxlint-disable-next-line executor/authored-code-through-adapter -- Web Crypto
  Effect.promise(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value))),
  ).pipe(Effect.map((bytes) => Hex.encode(new Uint8Array(bytes))));

export const skillFilesDigest = (files: readonly SkillFile[]) => digest(skillFilesContent(files));

type Skills = readonly AppSkillSource[];
/** One load of a catalog whose files were handed out unread. */
interface Handed {
  /** Reads the whole catalog and puts its files in the arrays that were handed out. */
  readonly fill: (deferral: SkillDeferral) => Effect.Effect<void>;
}
/** One skills read's leave to take stored files later. */
export interface SkillDeferral {
  /** Built-in loaders hand out unread files only while the list function first runs. */
  defers: boolean;
  /** Unread files were looked at or changed, or a stored part is missing or damaged. */
  looked: boolean;
  readonly handed: Set<Handed>;
  /** The catalogs this read loaded whole, each at most once; undefined when that failed. */
  readonly whole: Map<string, Skills | undefined>;
  /**
   * This invocation's cache for a scope; an app can keep files that an earlier one handed out.
   * Undefined for an account this invocation did not select.
   */
  cacheAt?: (scope: JsonValue) => AppCache | undefined;
}
export const skillsRead = (): SkillDeferral => ({
  defers: false,
  looked: false,
  handed: new Set(),
  whole: new Map(),
});
export interface DeferralAt {
  readonly deferral: SkillDeferral;
  readonly scope: JsonValue;
}
/** Only the cache an invocation hands its author carries it, so nothing else can defer. */
export const skillDeferral = Symbol("executor.cache.skillDeferral");

export const deferralOf = (
  cache: (AppCache & { readonly [skillDeferral]?: DeferralAt }) | undefined,
) =>
  cache !== undefined && Object.hasOwn(cache, skillDeferral) ? cache[skillDeferral] : undefined;

export interface DeferredFiles {
  readonly digest: string;
  /** False, and reported as a look, when authored code changed the array. */
  readonly unchanged: (deferral: SkillDeferral) => boolean;
  /** Undefined, and reported as a look, when a stored part is gone or damaged. */
  readonly load: (deferral: SkillDeferral) => Effect.Effect<readonly SkillFile[] | undefined>;
}
const deferred = new WeakMap<object, DeferredFiles>();
export const deferredFiles = (files: unknown) =>
  typeof files === "object" && files !== null ? deferred.get(files) : undefined;

/** Node reads this property when it prints an object, and would print the unread elements. */
const printed = Symbol.for("nodejs.util.inspect.custom");

/** The skills reads whose list function runs now. */
const reading = new Set<SkillDeferral>();

interface StoredSkill {
  readonly metadata: Omit<AppSkillSource, "files">;
  readonly files: number;
  readonly digest: string;
  readonly load: (cache: AppCache) => Effect.Effect<AppSkillSource | undefined, unknown>;
}

/**
 * The skills of a stored catalog with unread files: arrays of the right length whose elements
 * report a look, by any means including `structuredClone`, to the read that is running.
 */
export const deferSkills = (
  { deferral, scope }: DeferralAt,
  key: string,
  readWhole: (cache: AppCache) => Effect.Effect<Skills, unknown>,
  stored: readonly StoredSkill[],
): Skills => {
  const fills: Array<(skills: Skills) => void> = [];
  const handed: Handed = {
    fill: Effect.fnUntraced(function* ({ cacheAt, whole }) {
      const cache = cacheAt?.(scope);
      if (cache !== undefined && !whole.has(key))
        whole.set(key, yield* readWhole(cache).pipe(Effect.orElseSucceed(() => undefined)));
      const skills = whole.get(key);
      if (skills !== undefined) for (const fill of fills) fill(skills);
    }),
  };
  deferral.handed.add(handed);
  return stored.map(({ metadata, files: count, digest, load }, position) => {
    let known: readonly SkillFile[] | undefined;
    const report = (read: SkillDeferral) => {
      read.handed.add(handed);
      read.looked = true;
    };
    const look = () => {
      reading.forEach(report);
      throw new TypeError("These skill files are not loaded yet");
    };
    const elements = Array.from({ length: count }, (_, index) => ({
      configurable: true,
      enumerable: true,
      get: () => (known === undefined ? look() : known[index]),
      set: look,
    }));
    const files: SkillFile[] = [];
    elements.forEach((element, index) => Object.defineProperty(files, index, element));
    Object.defineProperty(files, printed, {
      configurable: true,
      get: () => (known === undefined ? look() : undefined),
    });
    deferred.set(files, {
      digest,
      unchanged: (read) => {
        const same =
          Reflect.ownKeys(files).length === count + 2 &&
          elements.every(
            ({ get }, index) => Object.getOwnPropertyDescriptor(files, index)?.get === get,
          );
        if (!same) report(read);
        return same;
      },
      load: (read) =>
        Effect.suspend(() => {
          const cache = read.cacheAt?.(scope);
          return cache === undefined ? Effect.succeed(undefined) : load(cache);
        }).pipe(
          Effect.map((skill) => skill?.files),
          Effect.orElseSucceed(() => undefined),
          Effect.tap((found) =>
            found === undefined ? Effect.sync(() => report(read)) : Effect.void,
          ),
        ),
    });
    fills.push((skills) => {
      if (known !== undefined) return;
      const at = skills[position];
      const skill =
        at?.name === metadata.name ? at : skills.find(({ name }) => name === metadata.name);
      if (skill === undefined) return;
      known = skill.files;
      deferred.delete(files);
      if (!Object.isSealed(files)) {
        files.length = 0;
        files.push(...known);
      }
    });
    return { ...metadata, files };
  });
};

/**
 * Runs a skills read, which `takesLater` lets hand out unread files. When it looked at unread
 * files it runs again with every file loaded, also in the arrays the app kept.
 */
export const readDeferring = <A, E, R>(
  deferral: SkillDeferral,
  takesLater: boolean,
  read: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    reading.add(deferral);
    deferral.defers = takesLater;
    let answer = yield* Effect.exit(read);
    const filled = new Set<Handed>();
    while (deferral.looked && filled.size < deferral.handed.size) {
      deferral.defers = false;
      for (const handed of deferral.handed) {
        if (filled.has(handed)) continue;
        filled.add(handed);
        yield* handed.fill(deferral);
      }
      answer = yield* Effect.exit(read);
    }
    return yield* answer;
  }).pipe(Effect.ensuring(Effect.sync(() => reading.delete(deferral))));
