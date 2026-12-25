import { createHash } from "node:crypto";
import { Clock, Deferred, Effect, Exit, Fiber, Layer } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { Hex } from "effect/encoding";
import { TestClock } from "effect/testing";
import { StorageError } from "../src/contracts/shared.ts";
import { RuntimeProtocolFailed } from "../src/contracts/runtime.ts";
import { makeDeclarationCache, makeDeclarations } from "../src/implementation/declarations.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { makeSkills } from "../src/implementation/skills.ts";

export type FirstLoad = "answers" | "fails" | "is cancelled" | "never ends";
type Target = "one" | "another version" | "another organization";

const targets = {
  one: { app: "app_notes", version: "dpl_one" },
  "another version": { app: "app_notes", version: "dpl_two" },
  "another organization": { app: "app_tasks", version: "dpl_tasks" },
} as const;

const hashWithinTheTurn = (algorithm: Digest.Algorithm, data: Uint8Array) =>
  Effect.sync(() => new Uint8Array(createHash(algorithm.name).update(data).digest()));
const digestWithinTheTurn = Layer.succeed(Digest.Digest, {
  digest: hashWithinTheTurn,
  digestHex: (algorithm, data) => Effect.map(hashWithinTheTurn(algorithm, data), Hex.encode),
});

const turns = Effect.forEach(Array.from({ length: 20 }), () => Effect.yieldNow, { discard: true });

export const readTogether = (input: {
  readonly first: FirstLoad;
  readonly readers: number;
  readonly refused: ReadonlySet<number>;
  readonly changed: boolean;
  readonly leaves: number;
  readonly otherRevision: number;
}) =>
  Effect.gen(function* () {
    const createdAt = new Date(yield* Clock.currentTimeMillis);
    const version = (id: string, owner: string, code: string) => ({
      id,
      code,
      owner,
      sourceCommit: null,
      build: "bld_shared",
      createdAt,
      fileCount: 1,
      requirements: { accounts: {}, capabilities: { skills: true } },
    });
    const versions = [
      version("dpl_one", "owner_notes", "code_notes"),
      version("dpl_two", "owner_notes", "code_notes"),
      version("dpl_tasks", "owner_tasks", "code_tasks"),
    ];
    const app = (slug: "notes" | "tasks", active: (typeof versions)[number]) => ({
      id: `app_${slug}`,
      slug,
      code: active.code,
      repository: null,
      owner: active.owner,
      name: slug === "notes" ? "Notes" : "Tasks",
      activeDeployment: active.id,
      copiedFrom: null,
      createdAt,
      deploySequence: 1,
      activatedSequence: 1,
      deployment: active,
    });
    const rows = new Map<unknown, unknown>([
      ["app_notes", app("notes", versions[0]!)],
      ["app_tasks", app("tasks", versions[2]!)],
      ...versions.map((each) => [each.id, each] as const),
    ]);
    const db = {
      findFirst: (_table: string, query: { readonly where: (builder: unknown) => unknown }) => {
        let id: unknown;
        const equals = (field: string, _operator: string, value: unknown) => {
          if (field === "id") id = value;
          return true;
        };
        query.where(Object.assign(equals, { and: () => true }));
        return Effect.succeed(rows.get(id));
      },
    } as unknown as Parameters<typeof makeSkills>[0];
    const crypto = yield* hostCrypto.pipe(
      Effect.provide([SecureRandom.layerWebCrypto, digestWithinTheTurn]),
    );
    const cache = makeDeclarationCache();
    const loads: Array<string> = [];
    const checks: Array<number> = [];
    const loading = yield* Deferred.make<void>();
    const answer = yield* Deferred.make<void>();
    const later = yield* Deferred.make<void>();
    const reader = (index: number, target: Target) => {
      const check = Effect.suspend(() => {
        checks.push(index);
        return input.refused.has(index) ? Effect.fail(new StorageError()) : Effect.succeed([]);
      });
      const declarations = makeDeclarations({
        cache,
        durable: undefined,
        background: undefined,
        resolveAccount: () => check,
        accountsUsable: () => Effect.void,
        accountsUsableEach: () => Effect.succeed([]),
        crypto,
        lifecycle: undefined,
        hostApi: undefined,
      } as unknown as Parameters<typeof makeDeclarations>[0]);
      const { app, version } = targets[target];
      const load = Effect.suspend(() => {
        const number = loads.push(`${target}`);
        const catalog = {
          dynamic: true,
          skills: [
            {
              name: "guide",
              description: "A guide",
              files: [{ path: "SKILL.md", content: `${target}, load ${number}` }],
            },
          ],
        };
        if (target !== "one") return Effect.succeed(catalog);
        if (loads.filter((each) => each === "one").length > 1)
          return Effect.as(Deferred.await(later), catalog);
        return Deferred.succeed(loading, undefined).pipe(
          Effect.andThen(input.first === "never ends" ? Effect.never : Deferred.await(answer)),
          Effect.andThen(
            input.first === "fails"
              ? Effect.fail(new RuntimeProtocolFailed({ reason: "internal" }))
              : Effect.succeed(catalog),
          ),
        );
      });
      return makeSkills(
        db,
        { skills: () => load } as unknown as Parameters<typeof makeSkills>[1],
        crypto,
        declarations,
        undefined as unknown as Parameters<typeof makeSkills>[4],
      )
        .read({
          app,
          version,
          name: "guide",
          ...(input.otherRevision === index ? { revision: "0".repeat(64) } : {}),
        } as never)
        .pipe(Effect.map(({ content }) => content));
    };

    const first = yield* Effect.forkChild(reader(0, "one"));
    yield* Deferred.await(loading);
    const others = yield* Effect.forEach(Array.from({ length: input.readers }), (_, index) =>
      Effect.forkChild(reader(index + 1, "one"), { startImmediately: true }),
    );
    const apart = yield* Effect.forEach(
      ["another version", "another organization"] as const,
      (target) => reader(100, target),
    );
    yield* turns;
    const waiting = loads.filter((target) => target === "one").length;
    const checkedEarly = checks.filter((index) => index > 0 && index < 100).length;
    const leaving = others[input.leaves - 1];
    if (leaving !== undefined) yield* Fiber.interrupt(leaving);
    if (input.changed) {
      yield* TestClock.adjust("1 second");
      cache.changed("app_notes", yield* Clock.currentTimeMillis);
      yield* TestClock.adjust("1 second");
    }
    if (input.first === "is cancelled") yield* Fiber.interrupt(first);
    if (input.first === "never ends") yield* TestClock.adjust("31 seconds");
    yield* Deferred.succeed(answer, undefined);
    yield* turns;
    yield* Deferred.succeed(later, undefined);
    const outcomes = yield* Effect.forEach(others, (each) => Fiber.await(each));
    yield* Fiber.interrupt(first);
    return {
      others: outcomes.map((exit) => (Exit.isSuccess(exit) ? exit.value : "refused")),
      apart,
      loadsWhileWaiting: waiting,
      checkedEarly,
      checked: new Set(checks.filter((index) => index > 0 && index < 100)),
      loads: loads.filter((target) => target === "one").length,
      left: cache.sharedLoads.size,
    };
  });
