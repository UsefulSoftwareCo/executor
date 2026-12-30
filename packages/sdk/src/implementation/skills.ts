import { invocationOf, ownedVersion } from "./tools.ts";
import { appProviderFailure } from "./provider-error.ts";
import { AppSkills, ProviderError, SkillIndexEntry, skillFilesContent } from "apps/contracts";
import { AppEvaluationFailed, evaluationFailure } from "../contracts/tools.ts";
import { Effect, Schema } from "effect";
import type { HostCrypto } from "./host-crypto.ts";
import { Digest } from "effect/crypto";
import { Hex } from "effect/encoding";
import type { BlobStorage } from "../contracts/blobs.ts";
import type { CatalogReadOptions } from "../contracts/declarations.ts";
import { AppSkillInputs, AppSkillNotFound, SkillRevisionChanged } from "../contracts/skills.ts";
import { RequestInvalid } from "../contracts/shared.ts";
import type { Runtime } from "../contracts/runtime.ts";
import type { Query } from "./database.ts";
import type { Declarations } from "./declarations.ts";
import { readVersionSource } from "./version-source.ts";
import type { Handoff } from "./handoff.ts";
import { copyJson } from "./json-copy.ts";
import { joinWork } from "./shared-work.ts";
import { skillsReadAhead } from "./skill-prefetch.ts";
import { prepareAppSkills } from "./skill-source.ts";

const Catalog = Schema.Struct({
  skills: Schema.Unknown,
  index: Schema.optionalKey(Schema.Array(SkillIndexEntry)),
  dynamic: Schema.optionalKey(Schema.Boolean),
  cached: Schema.optionalKey(Schema.Boolean),
});
const Published = Schema.Struct({ skills: Schema.Unknown, cached: Schema.Literal(true) });
const Reusable = Schema.Union([
  Schema.Struct({ skills: Schema.Unknown, dynamic: Schema.Literal(false) }),
  Published,
]);

const jsonDigest = (crypto: HostCrypto, value: unknown) =>
  crypto.digest
    .digest(Digest.sha256, new TextEncoder().encode(JSON.stringify(value)))
    .pipe(Effect.map(Hex.encode));
const sorted = (skills: typeof AppSkills.Type) =>
  [...skills]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((skill) => ({
      ...skill,
      files: [...skill.files].sort((a, b) => a.path.localeCompare(b.path)),
    }));

const metadataOf = ({ files: _files, ...metadata }: (typeof AppSkills.Type)[number]) => metadata;

const indexed = (crypto: HostCrypto, skills: typeof AppSkills.Type) =>
  Effect.forEach(skills, (skill) =>
    Effect.map(jsonDigest(crypto, skillFilesContent(skill.files)), (digest) => ({
      ...metadataOf(skill),
      digest,
    })),
  );
const indexRevision = (crypto: HostCrypto, index: readonly SkillIndexEntry[]) =>
  jsonDigest(
    crypto,
    [...index]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((entry) =>
        Object.fromEntries(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : 1))),
      ),
  );

interface PreparedSkills {
  readonly listed: readonly ReturnType<typeof metadataOf>[];
  readonly skills: ReturnType<typeof sorted>;
  readonly revision: string;
}
const prepared = new WeakMap<object, PreparedSkills>();
const preparing = new WeakMap<object, Handoff<{ readonly value: PreparedSkills } | undefined>>();
const prepareOnce = <E, R>(value: unknown, work: Effect.Effect<PreparedSkills, E, R>) =>
  Effect.suspend(() => {
    if (typeof value !== "object" || value === null) return work;
    const known = prepared.get(value);
    if (known !== undefined) return Effect.succeed(known);
    return joinWork(
      preparing,
      value,
      work.pipe(Effect.tap((made) => Effect.sync(() => prepared.set(value, made)))),
    );
  });

const ownCopy = <A>(shared: A) => copyJson(shared) as A;

export const makeSkills = (
  db: Query,
  runtime: Runtime,
  crypto: HostCrypto,
  declarations: Declarations,
  blobs: BlobStorage,
) => {
  const snapshot = (
    input: typeof AppSkillInputs.list.Type,
    read: CatalogReadOptions = {},
    select?: { readonly name?: string },
  ) =>
    Effect.gen(function* () {
      const ahead = yield* skillsReadAhead(input);
      const found = yield* ownedVersion(db, input, ahead?.reads);
      const { app, version: retained } = found;
      const version = retained.id;
      const decode = (value: unknown) =>
        Schema.decodeUnknownEffect(AppSkills)(value).pipe(
          Effect.map(sorted),
          Effect.mapError(
            () =>
              new AppEvaluationFailed({
                app: app.id,
                version,
                reason: "Invalid skill catalog",
              }),
          ),
        );
      const capabilities = retained.requirements.capabilities;
      const selectable = capabilities?.skillSelection === true;
      const complete = (skills: ReturnType<typeof sorted>) =>
        Effect.map(jsonDigest(crypto, skills), (revision) => ({
          listed: skills.map(metadataOf),
          skills,
          revision,
        }));
      const prepare = (value: unknown) =>
        prepareOnce(
          value,
          Schema.decodeUnknownEffect(Catalog)(value).pipe(
            Effect.mapError(
              () =>
                new AppEvaluationFailed({
                  app: app.id,
                  version,
                  reason: "Invalid skill catalog",
                }),
            ),
            Effect.flatMap((catalog) =>
              Effect.gen(function* () {
                const skills = yield* decode(catalog.skills);
                if (!selectable) return yield* complete(skills);
                const index = catalog.index ?? (yield* indexed(crypto, skills));
                return {
                  listed: index
                    .map(({ digest: _digest, ...metadata }) => metadata)
                    .sort((a, b) => a.name.localeCompare(b.name)),
                  skills,
                  revision: yield* indexRevision(crypto, index),
                };
              }),
            ),
          ),
        );
      const live =
        capabilities?.skills === true
          ? yield* Effect.gen(function* () {
              const state = yield* invocationOf(db, found, input.accounts);
              const sources = capabilities.skillSources === true;
              const known = input.revision;
              const selection = selectable ? select : undefined;
              const catalog = yield* declarations.read(
                selection === undefined
                  ? "skills"
                  : selection.name === undefined
                    ? "skills:index"
                    : `skills:one:${selection.name}`,
                state,
                (context) =>
                  runtime
                    .skills({
                      app: app.id,
                      build: state.version.build,
                      hostApi: declarations.hostApi(state.version),
                      sources,
                      ...(selection === undefined ? {} : { select: selection }),
                      ...context,
                    })
                    .pipe(
                      Effect.mapError((error) =>
                        Schema.is(ProviderError)(error)
                          ? appProviderFailure(state, error)
                          : evaluationFailure(
                              { app: app.id, version },
                              error,
                              "Skill evaluation failed",
                            ),
                      ),
                    ),
                {
                  ...(read.refreshStale === undefined ? {} : { refreshStale: read.refreshStale }),
                  shareDecoded: true,
                  shareLoads: true,
                  ...(ahead === undefined ? {} : { beforeRun: ahead.check() }),
                  retain: (value) => Schema.is(Reusable)(value),
                  revalidate: (value) => known === undefined && Schema.is(Published)(value),
                  current: (value) =>
                    known === undefined
                      ? Effect.succeed(true)
                      : prepare(value).pipe(
                          Effect.map(({ revision }) => revision === known),
                          Effect.orElseSucceed(() => false),
                        ),
                },
              );
              yield* ahead?.check(state) ?? Effect.void;
              return yield* prepare(catalog);
            })
          : yield* readVersionSource(blobs, retained.id).pipe(
              Effect.flatMap(prepareAppSkills),
              Effect.flatMap(decode),
              Effect.flatMap(complete),
              Effect.tap(() => ahead?.check({ app, selections: [] }) ?? Effect.void),
            );
      const { listed, skills, revision } = live;
      if (input.revision !== undefined && input.revision !== revision)
        return yield* new SkillRevisionChanged({
          app: app.id,
          expected: input.revision,
          current: revision,
        });
      return {
        app: { id: app.id, name: app.name, slug: app.slug },
        version: retained.id,
        revision,
        listed,
        skills,
      };
    });
  return {
    bundle: (input: typeof AppSkillInputs.list.Type, options?: CatalogReadOptions) =>
      Schema.decodeUnknownEffect(AppSkillInputs.list)(input).pipe(
        Effect.mapError(() => new RequestInvalid()),
        Effect.flatMap((input) => snapshot(input, options)),
        Effect.map(({ listed: _listed, skills, ...identity }) => ({
          ...identity,
          skills: ownCopy(skills),
        })),
        Effect.withSpan("sdk.skills.bundle"),
      ),
    list: (input: typeof AppSkillInputs.list.Type, options?: CatalogReadOptions) =>
      Schema.decodeUnknownEffect(AppSkillInputs.list)(input).pipe(
        Effect.mapError(() => new RequestInvalid()),
        Effect.flatMap((input) => snapshot(input, options, {})),
        Effect.map(({ listed, skills: _skills, ...identity }) => ({
          ...identity,
          skills: listed.map(ownCopy),
        })),
        Effect.withSpan("sdk.skills.list"),
      ),
    read: (input: typeof AppSkillInputs.read.Type) =>
      Schema.decodeUnknownEffect(AppSkillInputs.read)(input).pipe(
        Effect.mapError(() => new RequestInvalid()),
        Effect.flatMap((input) =>
          Effect.gen(function* () {
            const {
              listed: _listed,
              skills,
              ...identity
            } = yield* snapshot(input, {}, { name: input.name });
            const { app } = identity;
            const skill = skills.find((skill) => skill.name === input.name);
            const file = input.file ?? "SKILL.md";
            const resource = skill?.files.find((resource) => resource.path === file);
            if (skill === undefined || resource === undefined)
              return yield* new AppSkillNotFound({ app: app.id, name: input.name, file });
            const { files, ...metadata } = skill;
            return {
              ...ownCopy(metadata),
              ...identity,
              file,
              content: resource.content,
              files: files.map((file) => file.path),
            };
          }),
        ),
        Effect.withSpan("sdk.skills.read"),
      ),
  };
};
