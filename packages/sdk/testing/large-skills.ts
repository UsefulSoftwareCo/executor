import { gzipSync } from "node:zlib";
import { Clock, Deferred, Effect, Fiber } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { declarationLimits } from "../src/contracts/declarations.ts";
import type { AppId } from "../src/contracts/shared.ts";
import { makeDeclarationCache, makeDeclarations } from "../src/implementation/declarations.ts";
import { evaluatedDeclarations } from "../src/implementation/evaluated-declarations.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { makeSkills } from "../src/implementation/skills.ts";
import { snapshot } from "../src/implementation/tools.ts";

const apps = ["notes", "tasks"] as const;
type Slug = (typeof apps)[number];
const appId = (slug: Slug) => `app_${slug}` as AppId;
const large = declarationLimits.entryBytes / 2;

const catalog = (edition: string, skills: number) => ({
  dynamic: false,
  skills: Array.from({ length: skills }, (_, index) => ({
    name: `skill-${index}`,
    description: `Skill ${index}`,
    files: [
      {
        path: "SKILL.md",
        content: `${edition} ${index} ${"text ".repeat(Math.ceil(large / skills / 5))}`,
      },
    ],
  })),
});

export const readLargeSkills = (input: { readonly readers: number; readonly skills: number }) =>
  Effect.gen(function* () {
    const at = yield* Clock.currentTimeMillis;
    const createdAt = new Date(at);
    const version = (slug: Slug) => ({
      id: `dpl_${slug}`,
      code: "code_shared",
      owner: `owner_${slug}`,
      sourceCommit: null,
      build: "bld_notes",
      createdAt,
      fileCount: 1,
      requirements: { accounts: {}, capabilities: { skills: true } },
    });
    const row = (slug: Slug) => ({
      id: appId(slug),
      slug,
      code: "code_shared",
      repository: null,
      owner: `owner_${slug}`,
      name: slug === "notes" ? "Notes" : "Tasks",
      activeDeployment: `dpl_${slug}`,
      copiedFrom: null,
      createdAt,
      deploySequence: 1,
      activatedSequence: 1,
      deployment: version(slug),
    });
    const rows = new Map<unknown, unknown>(
      apps.flatMap((slug): ReadonlyArray<readonly [string, unknown]> => [
        [appId(slug), row(slug)],
        [`dpl_${slug}`, version(slug)],
      ]),
    );
    const findFirst = (
      _table: string,
      query: { readonly where: (builder: unknown) => unknown },
    ) => {
      let id: unknown;
      const equals = (field: string, _operator: string, value: unknown) => {
        if (field === "id") id = value;
        return true;
      };
      query.where(Object.assign(equals, { and: () => true }));
      return Effect.succeed(rows.get(id));
    };
    const count = { stored: 0, evaluated: 0, largeDigests: 0 };
    const stored = new Map(
      apps.map((slug) => [
        appId(slug) as string,
        new Uint8Array(gzipSync(JSON.stringify(catalog(slug, input.skills)))),
      ]),
    );
    let reading = yield* Deferred.make<void>();
    const answer = yield* Deferred.make<void>();
    const supervisor = { woke: false, instanceMs: 0, isolateMs: 0 };
    const durable = evaluatedDeclarations((app, command) =>
      Effect.gen(function* () {
        if (command.operation === "changed") return { changed: null, supervisor };
        if (command.operation === "write") return { kept: true, supervisor };
        count.stored += 1;
        yield* Deferred.succeed(reading, undefined);
        yield* Deferred.await(answer);
        return { at, body: stored.get(app), supervisor };
      }),
    );
    const real = yield* hostCrypto.pipe(
      Effect.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]),
    );
    const crypto = {
      ...real,
      digest: {
        ...real.digest,
        digest: (...args: Parameters<typeof real.digest.digest>) => {
          if (args[1].byteLength >= large) count.largeDigests += 1;
          return real.digest.digest(...args);
        },
      },
    };
    const declarations = makeDeclarations({
      cache: makeDeclarationCache(),
      durable,
      background: undefined,
      resolveAccount: undefined,
      accountsUsable: () => Effect.void,
      accountsUsableEach: () => Effect.succeed([]),
      crypto,
      lifecycle: undefined,
      hostApi: undefined,
    } as unknown as Parameters<typeof makeDeclarations>[0]);
    const db = { findFirst } as unknown as Parameters<typeof makeSkills>[0];
    const skills = makeSkills(
      db,
      {
        skills: () =>
          Effect.sync(() => {
            count.evaluated += 1;
            return catalog("evaluated", input.skills);
          }),
      } as unknown as Parameters<typeof makeSkills>[1],
      crypto,
      declarations,
      undefined as unknown as Parameters<typeof makeSkills>[4],
    );
    const read = (slug: Slug, index: number) =>
      skills.read({ app: appId(slug), name: `skill-${index % input.skills}` }).pipe(
        Effect.map(({ content, revision }) => ({
          text: content.split(" text", 1)[0],
          revision,
        })),
      );

    const abandoned = yield* Effect.forkChild(read("notes", 0));
    yield* Deferred.await(reading);
    const readers = yield* Effect.forEach(Array.from({ length: input.readers }), (_, index) =>
      Effect.forkChild(read("notes", index), { startImmediately: true }),
    );
    const other = yield* Effect.forkChild(read("tasks", 0), { startImmediately: true });
    yield* Effect.yieldNow;
    reading = yield* Deferred.make<void>();
    yield* Fiber.interrupt(abandoned);
    yield* Deferred.await(reading);
    yield* Deferred.succeed(answer, undefined);
    const together = yield* Effect.forEach(readers, (reader) => Fiber.join(reader));
    const { text, revision: otherRevision } = yield* Fiber.join(other);
    const { revision } = yield* skills.list({ app: appId("notes") });
    const reads = { ...count };
    const bundled = yield* skills.bundle({ app: appId("notes") });
    const untouched = JSON.stringify(bundled);
    const edited = bundled.skills as unknown as Array<{ files: Array<{ content: string }> }>;
    for (const skill of edited) for (const file of skill.files) file.content = "edited";
    edited.splice(0, 1);
    const unaffected = JSON.stringify(yield* skills.bundle({ app: appId("notes") })) === untouched;
    const state = yield* snapshot(db, { app: appId("notes") });
    const webhooks = declarations.read("webhooks", state, () => Effect.succeed({}));
    const [one, two] = (yield* Effect.all([webhooks, webhooks], {
      concurrency: "unbounded",
    })) as ReadonlyArray<{ readonly skills: object }>;
    return {
      together,
      unaffected,
      otherCommandsShare: one?.skills === two?.skills,
      revision,
      other: { text, sameRevision: otherRevision === revision },
      count: reads,
    };
  });
