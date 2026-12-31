import { ProviderError } from "apps/contracts";
import { Clock, Effect, Exit, Fiber, Result, Scope } from "effect";
import { SecureRandom } from "effect/crypto";
import { TestClock } from "effect/testing";
import {
  defaultToolListingPolicy,
  type BackgroundWork,
  type ToolListingPolicy,
} from "../src/contracts/declarations.ts";
import type { ResourceLifecycle } from "../src/contracts/executor.ts";
import { hostApiChangingCode } from "../src/contracts/host-api.ts";
import { OwnerId, StorageError } from "../src/contracts/shared.ts";
import {
  AppEvaluationFailed,
  AppProviderFailed,
  routerFailure,
  type AppFailure,
} from "../src/contracts/tools.ts";
import { makeDeclarationCache, makeDeclarations } from "../src/implementation/declarations.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import type { OwnListing } from "../src/implementation/listing-json.ts";
import { makeListings, type ToolListing } from "../src/implementation/listings.ts";
import { digestWithinTheTurn, turns } from "./turns.ts";

type Options = Parameters<typeof makeListings>[0];
type State = Parameters<ReturnType<typeof makeListings>["searchable"]>[0];
type Evaluate = Parameters<ReturnType<typeof makeListings>["searchable"]>[1];

const waitMs = 10_000;
const idleStepMs = 1_000;
const giveUpSteps = 200;

export interface Target {
  readonly app?: string;
  readonly deploy?: string;
  readonly account?: string;
  readonly credential?: number;
}

const stateOf = ({ app = "mail", deploy = "one", account = "team", credential = 1 }: Target) => {
  const definition = { name: "Mail", auth: {} };
  const required = { scope: "app", provider: "prv_mail", definition, cardinality: "one" };
  return {
    app: { id: `app_${app}`, owner: "owner_acme" },
    version: {
      id: `dpl_${deploy}`,
      build: `bld_${deploy}`,
      requirements: { accounts: { mail: required } },
    },
    scope: "app",
    accounts: { app: { mail: `acc_${account}` } },
    selections: [
      {
        slot: "mail",
        required,
        accounts: [
          {
            id: `acc_${account}`,
            provider: "prv_mail",
            method: "token",
            credentialGeneration: credential,
          },
        ],
      },
    ],
  } as unknown as State;
};

const listingOf = (state: State): OwnListing => ({
  catalog: { version: state.version.id, accounts: { app: {} } },
  routers: [],
  items: [
    {
      app: state.app.id,
      version: state.version.id,
      name: "find" as ToolListing["items"][number]["name"],
      description: "Find mail",
      inputSchema: { type: "object" },
    },
  ],
});

const identityOf = (state: State) => ({ app: state.app.id, version: state.version.id });
const threw = (state: State, failure: AppFailure) =>
  new AppEvaluationFailed({ ...identityOf(state), reason: "App evaluation failed", failure });
const refusedBy = (state: State, reason: ProviderError["reason"], status: number) =>
  new AppProviderFailed({ ...identityOf(state), reason, status, phase: "discover" });
const statedLimit = new ProviderError({
  reason: "rejected",
  status: 403,
  upstream: { code: 403, message: "Rate Limit Exceeded" },
});

const answers = {
  lists: (state: State) => Effect.succeed(listingOf(state)),
  "service down": (state: State) => Effect.fail(refusedBy(state, "unavailable", 503)),
  "sign-in refused": (state: State) => Effect.fail(refusedBy(state, "unauthorized", 401)),
  "scope missing": (state: State) => Effect.fail(refusedBy(state, "forbidden", 403)),
  "access denied": (state: State) => Effect.fail(refusedBy(state, "rejected", 403)),
  "MCP server denies access": (state: State) =>
    Effect.fail(
      new AppEvaluationFailed({
        ...identityOf(state),
        reason: "App evaluation failed",
        mcp: { phase: "discover", reason: "request", status: 403 },
      }),
    ),
  "app reports denied access": (state: State) =>
    Effect.fail(
      threw(state, {
        source: "app",
        errorName: "HttpError",
        message: "Not allowed",
        fields: { status: 403 },
      }),
    ),
  "app throws": (state: State) =>
    Effect.fail(threw(state, { source: "app", errorName: "Error", message: "No catalog" })),
  "service limits requests": (state: State) => Effect.fail(refusedBy(state, "rate_limited", 429)),
  "service states a limit": (state: State) =>
    Effect.fail(routerFailure(identityOf(state), statedLimit)),
  "MCP server limits requests": (state: State) =>
    Effect.fail(
      new AppEvaluationFailed({
        ...identityOf(state),
        reason: "App evaluation failed",
        mcp: { phase: "discover", reason: "request", status: 429 },
      }),
    ),
  "skill source limits requests": (state: State) =>
    Effect.fail(
      new AppEvaluationFailed({
        ...identityOf(state),
        reason: "App evaluation failed",
        skills: { reason: "rate_limited", message: "Too many requests" },
      }),
    ),
  "app data fails": (state: State) =>
    Effect.fail(
      threw(state, { source: "storage", errorName: "CacheError", message: "Not available" }),
    ),
  "API is changing": (state: State) =>
    Effect.fail(
      threw(state, {
        source: "app",
        errorName: "Error",
        code: hostApiChangingCode,
        message: "Executor's API is changing",
      }),
    ),
  "storage fails": () => Effect.fail(new StorageError()),
  "never answers": () => Effect.never,
} satisfies Record<string, (state: State) => ReturnType<Evaluate>>;
export type Answer = keyof typeof answers;
const answered = (answer: Answer, state: State): ReturnType<Evaluate> => answers[answer](state);

export type Reader =
  | "search"
  | "batched search"
  | "MCP tool list"
  | "dashboard"
  | "describe"
  | "call";

export interface Reading {
  readonly waitedMs: number;
  readonly found: boolean;
  readonly notice: string | undefined;
  readonly error: { readonly _tag: string; readonly message?: string } | undefined;
}

const noticeOf = (value: unknown) =>
  (value as { readonly stale?: { readonly failure: { readonly _tag: string } } }).stale?.failure
    ._tag;

export const failingLists = (input: {
  readonly answer: Answer;
  readonly loadMs: number;
  readonly policy?: Partial<ToolListingPolicy>;
}) =>
  Effect.gen(function* () {
    const crypto = yield* hostCrypto.pipe(
      Effect.provide([SecureRandom.layerWebCrypto, digestWithinTheTurn]),
    );
    const scope = yield* Scope.Scope;
    const clock = yield* Effect.clockWith(Effect.succeed);
    const host = {
      answer: input.answer,
      loadMs: input.loadMs,
      accounts: "resolve" as "resolve" | "fail",
      background: "takes work" as "takes work" | "refuses work",
      mayUse: true,
    };
    const requests: Array<{ readonly app: string; readonly at: number }> = [];
    const due = new Set<{ readonly at: number }>();
    const asking = { peak: 0 };
    const works = new Set<Fiber.Fiber<void>>();
    const background: BackgroundWork = (work) =>
      Effect.gen(function* () {
        if (host.background === "refuses work") return false;
        const fiber = yield* Effect.forkIn(work, scope, { startImmediately: true });
        works.add(fiber);
        fiber.addObserver(() => works.delete(fiber));
        return true;
      });
    const cache = makeDeclarationCache();
    const resolveAccount = ((_use: unknown, selected: ReadonlyArray<unknown>) =>
      Effect.suspend(() =>
        host.accounts === "fail"
          ? Effect.fail(new StorageError())
          : Effect.succeed(selected.map(() => () => ({}))),
      )) as unknown as Options["resolveAccount"];
    const allowed = (
      linked: Parameters<ResourceLifecycle["appResolving"]>[1],
      uses: Parameters<ResourceLifecycle["appResolving"]>[2],
    ) =>
      new Set(
        host.mayUse ? [...linked, ...uses.map(({ account }) => account)].map(({ id }) => id) : [],
      );
    const usable: ResourceLifecycle["appResolving"] = (_app, linked, uses) =>
      Effect.sync(() => allowed(linked, uses));
    const usableOfEach: ResourceLifecycle["appsResolving"] = (_owner, apps) =>
      Effect.sync(() =>
        apps.map(({ accounts, appUses }) => Result.succeed(allowed(accounts, appUses))),
      );
    const declarations = makeDeclarations({
      cache,
      durable: undefined,
      background,
      resolveAccount,
      accountsUsable: () => Effect.void,
      accountsUsableEach: (each: ReadonlyArray<unknown>) =>
        Effect.succeed(each.map(() => Result.succeed(undefined))),
      crypto,
      lifecycle: { appResolving: usable, appsResolving: usableOfEach },
      hostApi: undefined,
    } as unknown as Parameters<typeof makeDeclarations>[0]);
    const rows = new Map<string, { readonly at: number; readonly routers: unknown }>();
    const kept = (listing: string) => {
      const found = rows.get(listing);
      return found === undefined ? undefined : { ...found, superseded: null };
    };
    const listings = makeListings({
      cache,
      background,
      declarations,
      resolveAccount,
      policy: { ...defaultToolListingPolicy, ...input.policy },
      search: {
        listing: (_state: State, listing: string) => Effect.sync(() => kept(listing)),
        listings: (wanted: ReadonlyArray<{ readonly listing: string }>) =>
          Effect.sync(() => wanted.map(({ listing }) => kept(listing))),
        revive: () => Effect.succeed(true),
        write: (_state: State, listing: string, { routers }: ToolListing, at: number) =>
          Effect.sync(() => rows.set(listing, { at, routers })),
      } as unknown as Options["search"],
    });
    const evaluate =
      (state: State): Evaluate =>
      () =>
        Effect.gen(function* () {
          const at = yield* Clock.currentTimeMillis;
          requests.push({ app: state.app.id, at });
          const load = { at: at + host.loadMs };
          due.add(load);
          asking.peak = Math.max(asking.peak, due.size);
          return yield* Effect.sleep(host.loadMs).pipe(
            Effect.andThen(Effect.suspend(() => answered(host.answer, state))),
            Effect.ensuring(Effect.sync(() => due.delete(load))),
          );
        });
    const read = (reader: Reader, target: Target): Effect.Effect<unknown, unknown> => {
      const state = stateOf(target);
      const load = evaluate(state);
      const search = { reportRunningAfterMillis: waitMs, refreshStale: false };
      switch (reader) {
        case "search":
          return listings.searchable(state, load, search);
        case "batched search":
          return listings
            .searchablePrefetch(OwnerId.make("owner_acme"), [state])
            .pipe(Effect.flatMap(([ahead]) => listings.searchable(state, load, search, ahead)));
        case "MCP tool list":
          return listings.searchable(state, load, { refreshStale: false });
        case "dashboard":
          return listings.read(state, load);
        case "describe":
          return listings.read(state, load, { refreshStale: false, unboundedPages: true });
        case "call":
          return listings.read(state, load, {
            refreshStale: false,
            followChanges: false,
            resolved: { accounts: undefined } as never,
            authorized: true,
          });
      }
    };
    const start = (reader: Reader, target: Target = {}) =>
      Effect.gen(function* () {
        const from = yield* Clock.currentTimeMillis;
        return yield* Effect.forkChild(
          Effect.exit(read(reader, target)).pipe(
            Effect.flatMap((exit) =>
              Effect.map(Clock.currentTimeMillis, (now): Reading => ({
                waitedMs: now - from,
                found: Exit.isSuccess(exit),
                notice: Exit.isSuccess(exit) ? noticeOf(exit.value) : undefined,
                error: Exit.isFailure(exit)
                  ? (Exit.findErrorOption(exit).pipe((found) =>
                      found._tag === "Some" ? found.value : { _tag: "Interrupted" },
                    ) as Reading["error"])
                  : undefined,
              })),
            ),
          ),
          { startImmediately: true },
        );
      });
    const pass = (millis: number) =>
      Effect.gen(function* () {
        yield* turns;
        const until = (yield* Clock.currentTimeMillis) + millis;
        for (;;) {
          const now = yield* Clock.currentTimeMillis;
          if (now >= until) return;
          const next = Math.min(...[...due].map(({ at }) => at).filter((at) => at > now), until);
          yield* TestClock.adjust(next - now);
          yield* turns;
        }
      });
    const finish = (reading: Fiber.Fiber<Reading>) =>
      Effect.gen(function* () {
        yield* turns;
        for (let spent = 0; reading.pollUnsafe() === undefined && spent < giveUpSteps; spent++) {
          const now = yield* Clock.currentTimeMillis;
          yield* pass(
            Math.min(...[...due].map(({ at }) => at - now).filter((left) => left > 0), idleStepMs),
          );
        }
        return yield* Fiber.join(reading);
      });
    return {
      host,
      cache,
      requests,
      asking,
      start,
      finish,
      pass,
      now: () => clock.currentTimeMillisUnsafe(),
      setClockBack: (millis: number) =>
        Effect.flatMap(Clock.currentTimeMillis, (now) => TestClock.setTime(now - millis)),
      read: (reader: Reader, target?: Target) => Effect.flatMap(start(reader, target), finish),
      stopBackground: Effect.suspend(() =>
        Effect.forEach([...works], (fiber) => Fiber.interrupt(fiber), { discard: true }),
      ),
      loseRows: Effect.sync(() => rows.clear()),
      changed: (app = "mail") =>
        Effect.map(Clock.currentTimeMillis, (now) => cache.changed(`app_${app}`, now)),
    };
  });
