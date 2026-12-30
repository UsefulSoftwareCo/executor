import { createCipheriv } from "node:crypto";
import type { CacheTransport } from "@executor-js/app-cache/contracts";
import { createAppHandler, hostContext } from "apps/host";
import { defineApp, dynamicSkills, router } from "apps";
import { wellKnownSkills } from "apps/skills";
import { Effect } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { nodeSqliteCache } from "../../app-cache/testing/node-sqlite.ts";
import type { AppId } from "../src/contracts/shared.ts";
import { makeDeclarationCache, makeDeclarations } from "../src/implementation/declarations.ts";
import { evaluatedDeclarations } from "../src/implementation/evaluated-declarations.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { makeSkills } from "../src/implementation/skills.ts";

const app = "app_skills" as AppId;
const url = "https://skills.invalid/index.json";

export type PublishedSkill = {
  readonly name: string;
  readonly files: ReadonlyMap<string, string>;
};

const text = (seed: number, bytes: number) =>
  createCipheriv("aes-256-ctr", Buffer.alloc(32, seed % 251), Buffer.alloc(16, seed >> 8))
    .update(Buffer.alloc(Math.floor((bytes * 3) / 4)))
    .toString("base64");

export const publishedSkill = (
  name: string,
  seed: number,
  bytes: number,
  more = 0,
): PublishedSkill => ({
  name,
  files: new Map([
    ["SKILL.md", `---\nname: ${name}\ndescription: About ${name}.\n---\n\nRead the reference.\n`],
    ["references/body.txt", text(seed, bytes)],
    ...Array.from(
      { length: more },
      (_, index) => [`references/more-${index}.txt`, text(seed + index + 1, bytes)] as const,
    ),
  ]),
});

export const publishedSkillsApp = Effect.gen(function* () {
  return yield* publishedSkillsAppOn(yield* nodeSqliteCache);
});

type Reply = Effect.Success<ReturnType<CacheTransport>>;
type Store = Effect.Success<typeof nodeSqliteCache>;
type LoadedSkills = Awaited<ReturnType<typeof wellKnownSkills>>;
type LoadSkills = () => Promise<LoadedSkills>;

export const publishedSkillsAppOn = Effect.fnUntraced(function* (store: Store) {
  const refreshes: Array<Effect.Effect<void, unknown>> = [];
  const selects: Array<unknown> = [];
  const harm = { skip: 0, kind: undefined as "missing" | "cut" | undefined };
  const capabilities: Record<string, boolean> = {
    skills: true,
    skillSources: true,
    skillSelection: true,
  };
  const published = { version: "first", skills: [] as ReadonlyArray<PublishedSkill> };
  const count = { entries: 0, bytes: 0, requests: 0 };
  const fetch = (async (input) => {
    count.requests += 1;
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    const [, name, ...path] = pathname.split("/");
    const body =
      pathname === "/index.json"
        ? JSON.stringify({
            skills: published.skills.map((skill) => ({
              name: skill.name,
              version: published.version,
              files: [...skill.files.keys()],
            })),
          })
        : published.skills.find((skill) => skill.name === name)?.files.get(path.join("/"));
    return new Response(body, { status: body === undefined ? 404 : 200 });
  }) satisfies typeof globalThis.fetch;
  const seen = (entry: unknown) => {
    if (entry === null || entry === undefined) return;
    count.entries += 1;
    count.bytes += JSON.stringify(entry).length;
  };
  const cut = (value: unknown): unknown =>
    typeof value === "string"
      ? value.slice(0, Math.floor(value.length / 2))
      : Array.isArray(value)
        ? value.map(cut)
        : value !== null && typeof value === "object"
          ? Object.fromEntries(Object.entries(value).map(([key, part]) => [key, cut(part)]))
          : value;
  const harmed = (entries: ReadonlyArray<unknown>) =>
    entries.map((entry) => {
      if (harm.kind === undefined || entry === null || harm.skip-- > 0) return entry;
      const { kind } = harm;
      harm.kind = undefined;
      return kind === "missing"
        ? null
        : { ...(entry as object), value: cut((entry as { value: unknown }).value) };
    });
  const transport: CacheTransport = (command) =>
    store.execute("test", command).pipe(
      Effect.map(({ reply: stored }) => {
        const reply =
          command.operation === "read"
            ? (harmed(stored as ReadonlyArray<unknown>) as Reply)
            : stored;
        if (command.operation === "read") (reply as ReadonlyArray<unknown>).forEach(seen);
        if (command.operation === "acquire") {
          const acquired = reply as { entry: unknown; reads?: ReadonlyArray<unknown> };
          seen(acquired.entry);
          acquired.reads?.forEach(seen);
        }
        return reply;
      }),
    );
  const author = {
    runs: 0,
    evaluate: async (load: LoadSkills): Promise<LoadSkills> => load,
    list: (skills: LoadedSkills): LoadedSkills => skills,
  };
  const definition = defineApp({}, async ({ cache }) => {
    const load = await author.evaluate(() => wellKnownSkills({ url, cache, fetch }));
    return {
      tools: router({}),
      dynamicSkills: dynamicSkills({
        list: async () => {
          author.runs += 1;
          return author.list(await load());
        },
      }),
    };
  });
  const handler = createAppHandler(definition);
  const version = {
    id: "dpl_skills",
    code: "code_skills",
    owner: "owner",
    sourceCommit: null,
    build: "bld_skills",
    createdAt: new Date(0),
    fileCount: 1,
    requirements: { accounts: {}, capabilities },
  };
  const rows = new Map<unknown, unknown>([
    [version.id, version],
    [
      app,
      {
        id: app,
        slug: "skills",
        code: version.code,
        repository: null,
        owner: version.owner,
        name: "Skills",
        activeDeployment: version.id,
        copiedFrom: null,
        createdAt: version.createdAt,
        deploySequence: 1,
        activatedSequence: 1,
        deployment: version,
      },
    ],
  ]);
  const findFirst = (_table: string, query: { readonly where: (builder: unknown) => unknown }) => {
    let id: unknown;
    const equals = (field: string, _operator: string, value: unknown) => {
      if (field === "id") id = value;
      return true;
    };
    query.where(Object.assign(equals, { and: () => true }));
    return Effect.succeed(rows.get(id));
  };
  const supervisor = { woke: false, instanceMs: 0, isolateMs: 0 };
  const crypto = yield* hostCrypto.pipe(
    Effect.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]),
  );
  const runtime = {
    skills: ({ sources, ...input }: { sources?: boolean; select?: { readonly name?: string } }) =>
      Effect.promise(async () => {
        selects.push(input.select);
        const response = await handler(
          new Request("https://app.invalid", {
            method: "POST",
            body: JSON.stringify({
              operation: "skills",
              ...(sources === true ? { sources } : {}),
              ...(input.select === undefined ? {} : { select: input.select }),
            }),
          }),
          {
            ...hostContext({ app: {} }),
            cache: {
              transport,
              background: (task: Effect.Effect<void, unknown>) =>
                Effect.sync(() => void refreshes.push(task)),
            },
          },
        );
        return (await response.json()) as { ok: boolean; value?: unknown; error?: unknown };
      }).pipe(
        Effect.flatMap((answer) =>
          answer.ok ? Effect.succeed(answer.value) : Effect.fail(answer.error),
        ),
      ),
  };
  const host = () =>
    makeSkills(
      { findFirst } as unknown as Parameters<typeof makeSkills>[0],
      runtime as unknown as Parameters<typeof makeSkills>[1],
      crypto,
      makeDeclarations({
        cache: makeDeclarationCache(),
        durable: evaluatedDeclarations((_app, command) =>
          Effect.succeed(
            command.operation === "changed"
              ? { changed: null, supervisor }
              : command.operation === "write"
                ? { kept: false, supervisor }
                : null,
          ),
        ),
        background: undefined,
        resolveAccount: () => Effect.succeed([]),
        accountsUsable: () => Effect.void,
        accountsUsableEach: () => Effect.succeed([]),
        crypto,
        lifecycle: undefined,
        hostApi: undefined,
      } as unknown as Parameters<typeof makeDeclarations>[0]),
      undefined as unknown as Parameters<typeof makeSkills>[4],
    );
  const counted = <A, E, R>(work: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const before = { ...count };
      const value = yield* work;
      return {
        value,
        entries: count.entries - before.entries,
        bytes: count.bytes - before.bytes,
        requests: count.requests - before.requests,
      };
    });
  return {
    app,
    author,
    counted,
    host,
    capabilities,
    selects,
    harm,
    refresh: Effect.suspend(() => Effect.all(refreshes.splice(0), { discard: true })),
    publish: (version: string, skills: ReadonlyArray<PublishedSkill>) =>
      Object.assign(published, { version, skills }),
    store,
  };
});
