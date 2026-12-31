import { invocationOf, ownedVersion } from "./tools.ts";
import { appProviderFailure } from "./provider-error.ts";
import { AppSkills, ProviderError } from "apps/contracts";
import { AppEvaluationFailed, evaluationFailure } from "../contracts/tools.ts";
import { Effect, Schema } from "effect";
import type { HostCrypto } from "./host-crypto.ts";
import { Digest } from "effect/crypto";
import { Hex } from "effect/encoding";
import type { BlobStorage } from "../contracts/blobs.ts";
import type { CatalogReadOptions } from "../contracts/declarations.ts";
import {
  AppSkillInputs,
  AppSkillNotFound,
  SkillRevisionChanged,
  isSkillRevision,
  type ChooseSkillPage,
} from "../contracts/skills.ts";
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
  dynamic: Schema.optionalKey(Schema.Boolean),
  cached: Schema.optionalKey(Schema.Boolean),
});
const Published = Schema.Struct({ skills: Schema.Unknown, cached: Schema.Literal(true) });
const Reusable = Schema.Union([
  Schema.Struct({ skills: Schema.Unknown, dynamic: Schema.Literal(false) }),
  Published,
]);

const catalogRevision = (crypto: HostCrypto, skills: typeof AppSkills.Type) =>
  crypto.digest
    .digest(Digest.sha256, new TextEncoder().encode(JSON.stringify(skills)))
    .pipe(Effect.map(Hex.encode));
const sorted = (skills: typeof AppSkills.Type) =>
  [...skills]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((skill) => ({
      ...skill,
      files: [...skill.files].sort((a, b) => a.path.localeCompare(b.path)),
    }));

interface PreparedSkills {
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
  const snapshot = (input: typeof AppSkillInputs.list.Type, read: CatalogReadOptions = {}) =>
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
            Effect.flatMap((catalog) => decode(catalog.skills)),
            Effect.flatMap((skills) =>
              Effect.map(catalogRevision(crypto, skills), (revision) => ({ skills, revision })),
            ),
          ),
        );
      const capabilities = retained.requirements.capabilities;
      const live =
        capabilities?.skills === true
          ? yield* Effect.gen(function* () {
              const state = yield* invocationOf(db, found, input.accounts);
              const sources = capabilities.skillSources === true;
              const known = input.revision;
              const catalog = yield* declarations.read(
                "skills",
                state,
                (context) =>
                  runtime
                    .skills({
                      app: app.id,
                      build: state.version.build,
                      hostApi: declarations.hostApi(state.version),
                      sources,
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
                          Effect.map(({ revision }) => isSkillRevision(known, revision)),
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
              Effect.flatMap((skills) =>
                Effect.map(catalogRevision(crypto, skills), (revision) => ({ skills, revision })),
              ),
              Effect.tap(() => ahead?.check({ app, selections: [] }) ?? Effect.void),
            );
      const { skills, revision } = live;
      if (input.revision !== undefined && !isSkillRevision(input.revision, revision))
        return yield* new SkillRevisionChanged({
          app: app.id,
          expected: input.revision,
          current: revision,
        });
      return {
        app: { id: app.id, name: app.name, slug: app.slug },
        version: retained.id,
        revision,
        skills,
      };
    });
  type Snapshot = Effect.Success<ReturnType<typeof snapshot>>;
  const documentOf = ({ skills, ...identity }: Snapshot, name: string, file: string) => {
    const skill = skills.find((skill) => skill.name === name);
    const resource = skill?.files.find((resource) => resource.path === file);
    if (skill === undefined || resource === undefined) return undefined;
    const { files, ...metadata } = skill;
    return {
      ...ownCopy(metadata),
      ...identity,
      file: resource.path,
      content: resource.content,
      files: files.map((file) => file.path),
    };
  };
  return {
    open: (input: typeof AppSkillInputs.list.Type, choose: ChooseSkillPage) =>
      Schema.decodeUnknownEffect(AppSkillInputs.list)(input).pipe(
        Effect.mapError(() => new RequestInvalid()),
        Effect.flatMap((input) => snapshot(input)),
        Effect.map((found) => {
          const page = choose({
            version: found.version,
            revision: found.revision,
            skills: found.skills.map(({ name, files }) => ({
              name,
              paths: files.map(({ path }) => path),
            })),
          });
          return page === undefined ? undefined : documentOf(found, page.name, page.file);
        }),
        Effect.withSpan("sdk.skills.open"),
      ),
    bundle: (input: typeof AppSkillInputs.list.Type, options?: CatalogReadOptions) =>
      Schema.decodeUnknownEffect(AppSkillInputs.list)(input).pipe(
        Effect.mapError(() => new RequestInvalid()),
        Effect.flatMap((input) => snapshot(input, options)),
        Effect.map((snapshot) => ({ ...snapshot, skills: ownCopy(snapshot.skills) })),
        Effect.withSpan("sdk.skills.bundle"),
      ),
    list: (input: typeof AppSkillInputs.list.Type, options?: CatalogReadOptions) =>
      Schema.decodeUnknownEffect(AppSkillInputs.list)(input).pipe(
        Effect.mapError(() => new RequestInvalid()),
        Effect.flatMap((input) => snapshot(input, options)),
        Effect.map((snapshot) => ({
          ...snapshot,
          skills: snapshot.skills.map(({ files: _files, ...metadata }) => ownCopy(metadata)),
        })),
        Effect.withSpan("sdk.skills.list"),
      ),
    read: (input: typeof AppSkillInputs.read.Type) =>
      Schema.decodeUnknownEffect(AppSkillInputs.read)(input).pipe(
        Effect.mapError(() => new RequestInvalid()),
        Effect.flatMap((input) =>
          Effect.gen(function* () {
            const found = yield* snapshot(input);
            const file = input.file ?? "SKILL.md";
            const document = documentOf(found, input.name, file);
            if (document === undefined)
              return yield* new AppSkillNotFound({ app: found.app.id, name: input.name, file });
            return document;
          }),
        ),
        Effect.withSpan("sdk.skills.read"),
      ),
  };
};
