/** Evaluated app declarations and tool listings are metadata, served stale-while-revalidate. */
import type { PageRoom } from "./tools.ts";
import type { Effect } from "effect";
import type { Handoff } from "../implementation/handoff.ts";

/**
 * Ages count from when the read that produced a result began, which is no earlier than the
 * inputs it evaluated. A result younger than `freshMillis` is served as is. An older one is
 * served while one background evaluation replaces it. Past `maxStaleMillis` the read evaluates
 * again first. A background evaluation that runs longer than `refreshMillis` is stopped.
 */
export const declarationFreshness = {
  freshMillis: 10_000,
  maxStaleMillis: 24 * 60 * 60_000,
  refreshMillis: 30_000,
} as const;

/**
 * How long an evaluated tool listing is reused, with the same meaning as `declarationFreshness`.
 * The app cache's `freshFor`/`staleFor` already bound how old a remote catalog behind a listing
 * can be, and a new version, account set or stored credential is a
 * different listing, so this window only bounds re-evaluation and inputs nothing else tracks,
 * such as a factory that fetches without the app cache. `maxStaleMillis` defaults to 7 days, so a
 * listing read at least once a week is served at once while it refreshes in the background.
 * `freshMillis` defaults to 30 s, so a busy catalog is re-evaluated in the background at most twice
 * a minute. Search rows, which their readers never refresh, are renewed in the background once
 * they are older than `renewMillis`, a day by default.
 *
 * `loadMillis` bounds an evaluation only while no request waits for it: a background refresh, or
 * a first listing every reader stopped waiting for. It is stopped once it has run that long with
 * no reader; a reader that waits keeps it running, so a slow app can always be listed by a caller
 * prepared to wait. It defaults to 45 s and never exceeds `maxStaleMillis`: ages count from when an
 * evaluation started, so a listing that takes longer than that could never be served. A host whose
 * background work ends sooner stops the evaluation then, and that stop is remembered as a timeout
 * too, so such a host keeps this default and a listing gets all the time the host gives it.
 *
 * A failure is remembered for `freshMillis` after it happened. In that window a read with a wait
 * bound, which only MCP search passes, reports it at once while one background evaluation retries,
 * and a success replaces it. A read past the window evaluates again and waits, so search never
 * reports a failure older than `freshMillis`, whatever became of its retries. Reads without a wait
 * bound, such as the dashboard, a description, a call or an MCP tool list, always evaluate again,
 * so a recovered upstream shows on their next read.
 *
 * After a slow failure every such read starts the retry. Slow is a listing that timed out, was
 * stopped after `loadMillis` or when the host's background work ended, or failed after at least
 * `slowFailureMillis`, waiting its turn included. After a faster failure the first read past
 * `listingRetry` starts it.
 *
 * Some fast failures are not remembered, because they can clear at any moment while the account and
 * its credentials stay the same: access its service denied (HTTP 403), a rate limit (HTTP 429) and
 * a failure of the app's data. An app's own error counts as such an answer by its `status` field.
 * A refused sign-in is remembered, because signing in again makes it a different listing. Never
 * remembered, however slow, are errors resolving the app's accounts or reading storage, a listing
 * its only reader cancelled, and Executor refusing the app a host API document of another revision,
 * whose caller is told to retry in a few seconds. A failure later than the clock now shows, because
 * the clock was set back, is expired.
 *
 * Search also remembers a failed background renewal of kept rows, when the app or its upstream
 * failed: later searches still serve those rows, and report the failure beside them until a
 * renewal succeeds. A renewal the host stopped, or one past `loadMillis`, is not such a failure.
 * Whatever became of a renewal, the next one starts with a search at least 10 minutes later.
 */
export interface ToolListingPolicy {
  readonly freshMillis: number;
  readonly renewMillis: number;
  readonly maxStaleMillis: number;
  readonly loadMillis: number;
  readonly slowFailureMillis: number;
  /** Bounds the memory listings take in this process or isolate. Omitted, none waits. */
  readonly room?: ListingRoomPolicy;
}
/**
 * How much memory, in bytes, the listings being read, evaluated and written may take together. A
 * listing's size is known before its text is unpacked, so it waits for room before it takes any.
 * Ordinary and large listings have room of their own, so an ordinary one never waits for a large
 * one. A listing larger than the room for it is admitted once nothing else is in it.
 */
export interface ListingRoomPolicy {
  /** A listing that takes no more than this never waits and is not counted. */
  readonly freeBytes: number;
  readonly ordinary: {
    /** The most one listing takes to be an ordinary one. */
    readonly eachBytes: number;
    readonly bytes: number;
  };
  readonly largeBytes: number;
  /** How long a reader waits for room before it fails with `ToolListingBusy`. */
  readonly waitMillis: number;
  /**
   * A request that holds room shows every second that it still runs. Some hosts stop a request whose
   * client left without running its finalizers, so after this long without a sign its room is free.
   */
  readonly goneMillis: number;
  /**
   * Background refreshes that run at once, of listings larger than `freeBytes`. Past this none
   * starts, and a later read of the same listing starts it.
   */
  readonly refreshes: number;
  /**
   * What takes room. Omitted, every use of a listing does. With `preparing`, only evaluating one and
   * writing it down does, and a listing that is already kept is served without waiting.
   */
  readonly counts?: "preparing";
}
const mebibyte = 1024 * 1024;
export const isolateListingRoom: ListingRoomPolicy = {
  freeBytes: 3 * mebibyte,
  ordinary: { eachBytes: 8 * mebibyte, bytes: 24 * mebibyte },
  largeBytes: 32 * mebibyte,
  waitMillis: 30_000,
  goneMillis: 5_000,
  refreshes: 4,
};
/**
 * The room of a server that runs agents' sessions, where one search prepares the listings of every
 * app an agent can use. Sessions share its memory, so the large ones take turns: two that each take
 * more than half of `largeBytes` are never prepared together. Calls use kept listings all the time,
 * so these are not counted.
 */
export const sessionListingRoom: ListingRoomPolicy = {
  ...isolateListingRoom,
  ordinary: { eachBytes: 8 * mebibyte, bytes: 16 * mebibyte },
  largeBytes: 24 * mebibyte,
  counts: "preparing",
};
/**
 * How long a tool call waits for room for a saved listing. The call only looks one tool up in it,
 * so after this it asks the app about that tool instead.
 */
export const listingRoomCallWaitMillis = 1_000;
export const defaultToolListingPolicy: ToolListingPolicy = {
  freshMillis: 30_000,
  renewMillis: 24 * 60 * 60_000,
  maxStaleMillis: 7 * 24 * 60 * 60_000,
  loadMillis: 45_000,
  slowFailureMillis: 1_000,
};
/**
 * How long after a listing failed within `slowFailureMillis` a search may start a background retry:
 * `firstMillis` after the first such failure, doubled by each further one in a row, and never more
 * than `mostMillis`.
 */
export const listingRetry = { firstMillis: 1_000, mostMillis: 30_000 } as const;

/**
 * How an in-process caller reads a kept catalog, such as a tool listing or skill catalog. Not an
 * HTTP input.
 */
export interface CatalogReadOptions {
  /**
   * Whether a kept result past its freshness starts a background evaluation that replaces it.
   * Defaults to true. A read across every app, such as MCP search or the skills index, passes
   * false: refreshing every aged result would load every app's Worker, so it serves a kept result
   * of any age below its `maxStaleMillis` as it is, and waits for the whole durable read rather
   * than evaluating beside a slow one. MCP search serves its kept rows the same way, and renews
   * rows older than `renewMillis` in the background, a few at a time, instead of evaluating every
   * app before it answers.
   * A result is still evaluated when none is kept,
   * and a version, account selection, stored credential or app cache
   * invalidation is another result or forgets the kept one, so only inputs nothing tracks, such as
   * a factory that fetches without the app cache, can be older than they would be otherwise.
   */
  readonly refreshStale?: boolean;
  /**
   * Whether an evaluation of the tool listing that this read starts is kept from readers that do
   * not set it. For a read that may use less than others, such as a page that must not ask for a
   * credential: its failure is not theirs. It still joins an evaluation another read started, and
   * a listing it completes is kept for everyone.
   */
  readonly apart?: boolean;
}

/**
 * Memory bounds for one host process or isolate, in UTF-16 string bytes of each result's JSON
 * text. A host creates one store per process or isolate and shares it with every executor there.
 * A larger result is never retained, but one still in memory is shared until it is
 * collected. These defaults fit a 128 MB Cloud isolate; a server process
 * can hold a whole large catalog's listings with `processDeclarationLimits`.
 */
export interface DeclarationLimits {
  readonly entries: number;
  readonly bytes: number;
  readonly entryBytes: number;
  /**
   * Background renewals of search rows that run at once in the process or isolate. Each holds an
   * app's whole listing while it writes its rows, and nobody waits for it, so one past the limit
   * is not started: a later search tries it again.
   */
  readonly renewals: number;
}
export const declarationLimits: DeclarationLimits = {
  entries: 2_000,
  bytes: 16 * 1024 * 1024,
  entryBytes: 2 * 1024 * 1024,
  renewals: 2,
};
/**
 * Local and self-host servers. A 7,000-tool catalog with 46 MB of JSON Schema counts 92 MB, and
 * its largest app (2,100 tools) 29 MB; objects in memory are larger than their text.
 */
export const processDeclarationLimits: DeclarationLimits = {
  entries: 2_000,
  bytes: 256 * 1024 * 1024,
  entryBytes: 64 * 1024 * 1024,
  renewals: 4,
};

/**
 * One kept result. Declarations are kept as JSON text and decoded per read; one
 * too large to retain is shared decoded while a reader still holds it. A tool listing, or
 * the failure of one, is kept as the evaluated value and shared by reference: readers never
 * mutate it, and anything derived from it can live exactly as long as it does. `at` is when the
 * evaluation that produced it started. `app` lets an app cache change forget every result of that
 * app.
 */
export type KeptEntry =
  | { readonly kind: "json"; readonly app: string; readonly at: number; readonly json: string }
  | {
      readonly kind: "value";
      readonly app: string;
      readonly at: number;
      readonly value: unknown;
      readonly bytes: number;
    };

/**
 * An evaluation of one key that later readers join instead of starting another. Declaration
 * refreshes and tool listings both register here, so a key has at most one evaluation running.
 */
export interface PendingLoad {
  readonly started: number;
  /** Readers waiting for it now. While any waits, `loadMillis` does not stop it. */
  waiters: number;
  /**
   * A reader with its own wait bound gave up on it after it had run for at least half that
   * bound; later readers with a bound are told at once rather than wait for it again.
   */
  overdue: boolean;
  /**
   * Settles when the last reader stops waiting, for an evaluation that may then be stopped.
   * Readers and the evaluation may belong to different requests, so these are handoffs, which
   * resume each waiter in its own request, never Effect Deferreds.
   */
  readonly unwatched: Handoff<void>;
  /** Settles with what the evaluation left for its readers, however it ended. */
  readonly done: Handoff<unknown>;
  readonly room?: LoadRoom;
}

/** The room of one listing in memory, evaluated or read from its saved copy. */
export interface LoadRoom {
  /** Waiters other than background work. While there is none, the evaluation waits behind readers. */
  readers: number;
  /** Whether its answer waits for room now, and how long it has waited. Neither is the app's time. */
  waiting: boolean;
  waited: number;
  readonly hold: RoomHold;
  /**
   * Keep the hold for one more user of the listing, until the returned effect runs. It ends with
   * its last user, so everyone who uses the same listing does so within it. Once it ended, there is
   * nothing to share.
   */
  readonly share: () => Effect.Effect<void> | undefined;
}

export interface SharedLoad {
  readonly started: number;
  readonly done: Handoff<{ readonly value: unknown } | "failed" | undefined>;
}

/**
 * Work that others wait for. Whoever does it shows every second that it still runs, because some
 * hosts stop a request without running its finalizers. `done` settles with whether it succeeded.
 */
export interface LiveWork {
  readonly done: Handoff<boolean>;
  seen: number;
}

/**
 * Process or isolate memory of evaluated declarations and tool listings. Keys digest every
 * evaluation input. `pending`, `begin` and `end` track the one evaluation of each key running in
 * this process.
 */
export interface DeclarationCache {
  readonly get: (key: string) => Effect.Effect<KeptEntry | undefined>;
  readonly set: (key: string, entry: KeptEntry) => Effect.Effect<void>;
  readonly forget: (key: string) => void;
  /**
   * A value too large to retain that some reader still holds, evaluated at exactly `at`. `get`
   * returns such a value only within `changeCheckMillis` of its last durable read; past that a
   * reader reads the durable copy again and uses this only to avoid decoding the same one twice.
   */
  readonly shared: (key: string, at: number) => unknown;
  /** Whether a result with this JSON text is small enough to retain. */
  readonly retains: (json: string) => boolean;
  /** Durable reads running now, by key, so readers of one key share its text and decoded value. */
  readonly recalls: Map<string, Handoff<{ readonly value: KeptEntry | undefined } | undefined>>;
  /**
   * Evaluations running now whose result overlapping readers of the same key may take, by key.
   * Settles with the value, `failed` when the evaluation failed, or undefined when it was stopped.
   */
  readonly sharedLoads: Map<string, SharedLoad>;
  /**
   * Writes of a listing's search rows running now, by listing and evaluation. Whoever needs the
   * same rows waits for that write instead of preparing them again.
   */
  readonly indexing: Map<string, LiveWork>;
  /** When the rows of a listing's evaluation were last written here, by the same key. */
  readonly indexed: Map<string, number>;
  /** The evaluation of a key that is running now, if any. */
  readonly pending: (key: string) => PendingLoad | undefined;
  readonly begin: (key: string, load: PendingLoad) => void;
  readonly end: (key: string, load: PendingLoad) => void;
  /**
   * The app's cached upstream data was invalidated or explicitly refreshed at `at`, for example
   * after an MCP server announced a changed tool list. Results of
   * that app whose evaluation started no later than then are forgotten, including remembered
   * failures, and evaluations already running are not kept.
   */
  readonly changed: (app: string, at: number) => void;
  /** Whether a result of the app evaluated from `at` predates an invalidation seen here. */
  readonly outdated: (app: string, at: number) => boolean;
  /**
   * When this process last started reading the app's durable change marker
   * (`DurableDeclarations.changed`). Readers start another once it is `changeCheckMillis` old.
   */
  readonly checked: (app: string) => number | undefined;
  readonly check: (app: string, started: number) => void;
  /** What the store holds now, measured as its limits are. */
  readonly usage: () => { readonly entries: number; readonly bytes: number };
  /**
   * Admit one background renewal of search rows, or refuse at once when `renewals` already run
   * here. Nothing waits for a slot, so readers of different requests never wait on each other.
   * Every admitted renewal ends with `renewed`.
   */
  readonly renewing: () => boolean;
  readonly renewed: () => void;
  readonly room: ListingRoom;
}

/** The room of `ListingRoomPolicy`, shared by every request of the process or isolate. */
export interface ListingRoom {
  /**
   * Wait for room, first come first served and at most `waitMillis`, and return whether it came. `hold` gets it in the step that
   * grants it, so an interrupted wait never leaves any behind. While `yields` holds, nobody waits
   * for this work, so readers go first.
   */
  readonly take: (input: {
    readonly policy: ListingRoomPolicy;
    readonly bytes: number;
    readonly waitMillis: number;
    readonly yields: () => boolean;
    readonly hold: RoomHold;
  }) => Effect.Effect<boolean>;
  /** Take room at once for a page that is being sent. The listing it came from had more. */
  readonly page: (policy: ListingRoomPolicy, bytes: number) => Effect.Effect<PageRoom>;
  /**
   * Count one more background refresh of a listing larger than `freeBytes`, until the returned
   * effect runs, or return undefined when `refreshes` run already.
   */
  readonly refreshing: (policy: ListingRoomPolicy, now: number) => Effect.Effect<void> | undefined;
}
export interface HeldRoom {
  bytes: number;
  seen: number;
}
export interface RoomHold {
  /** Run `end` when this hold ends, or return false because it already has. */
  readonly keep: (end: Effect.Effect<void>) => boolean;
  readonly release: Effect.Effect<void>;
}

/**
 * How long a process serves an app's results without asking the app's durable store whether its
 * cached data changed since. Data changes in work no reader here sees, such as an app's
 * background refresh of an MCP tool list after a call replied, or a call in another isolate, so
 * a result kept in memory is served at most this long after such a change, and by the reads that
 * overlap the supervisor round trip that learns of it. A read past it starts that round trip
 * beside itself, at most once per app per process in this window, and does not wait for it.
 */
export const changeCheckMillis = 10_000;

/**
 * How long a read that missed this process's store waits for the durable copy before it also
 * starts evaluating, unless it passes `refreshStale: false`. A warm durable store answers well inside it, so a hit never evaluates; a slow
 * one, such as a Durable Object waking up, delays a miss by at most this much.
 */
export const durableHeadStartMillis = 100;

/**
 * How much longer such a read waits when another read already evaluates the same key. Past it the
 * read evaluates too, so a slow durable store costs it at most this much.
 */
export const durablePatienceMillis = 400;

/** A result kept beyond this process: its JSON text and when the read that produced it began. */
export interface DurableEntry {
  readonly at: number;
  readonly json: string;
}

/** A result to keep. Its JSON text can come in pieces, so that a large one never exists whole. */
export interface DurableWrite {
  readonly at: number;
  readonly json: string | (() => Iterable<string>);
  readonly until: number;
}

/**
 * Evaluated results kept where every process or isolate of a host reads them, under the same keys
 * as `DeclarationCache`. Values can include text derived from credentials, so a host keeps them
 * only where it already keeps the app's account-scoped cache, never in a store shared across
 * owners. An app cache invalidation must make the host forget the app's results evaluated no
 * later than then. `get` has no expected failure: a store failure or a slow store is a miss.
 * `set` may drop a result, and keeps it at most until `until`. Defects and interruption still
 * propagate from both.
 */
export interface DurableDeclarations {
  readonly get: (app: string, key: string) => Effect.Effect<DurableEntry | undefined>;
  /**
   * When the app's cached data last changed, on the store's clock: results evaluated no later than
   * then are outdated. Undefined when it never changed or the store could not say.
   */
  readonly changed: (app: string) => Effect.Effect<number | undefined>;
  readonly set: (app: string, key: string, entry: DurableWrite) => Effect.Effect<void>;
}

/**
 * Starts work beside the current request and keeps it alive after the response, within the
 * host's lifetime for that request or server. It can share the request's resources, such as a
 * database connection. Succeeds with false when the host no longer accepts work, so the caller
 * can release what it reserved. Failures are the work's own responsibility. The host interrupts
 * accepted work only when that lifetime ends, never because the request that started it no
 * longer waits for it.
 */
export type BackgroundWork = (work: Effect.Effect<void>) => Effect.Effect<boolean>;
