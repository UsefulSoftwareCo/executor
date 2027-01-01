import { Effect, Option, Schema } from "effect";
import {
  AccountChoiceUnsupported,
  AccountRequired,
  AppEvaluationFailed,
  AppNotFound,
  AppSlug,
  SkillRevisionChanged,
  SourceFilePath,
  VersionId,
  VersionNotFound,
  RequestedSkillRevision,
  isSkillRevision,
  resolveLinkedAccounts,
  shortSkillRevision,
  type App,
  type AppSkillCatalog,
  type SkillListing,
  type SkillPage,
} from "@executor-js/sdk/core";
import type { McpBackend } from "../contracts/backend.ts";
import { defaultMcpRuntimeLimits } from "../contracts/execute.ts";
import {
  SkillAccessFailed,
  SkillAccountRequired,
  SkillAppNotFound,
  SkillAppSlugAmbiguous,
  SkillPageNotFound,
  type SkillsInput,
  SkillsInputInvalid,
  type SkillsFailure,
  type SkillsResult,
  SkillSummary,
  skillsInputNeeds,
} from "../contracts/skills.ts";
import { explainedFailure, failureReference, reportFailure } from "./diagnostics.ts";
import { choosePage, quoted, skillsCall, type SkillsCall } from "./skill-pages.ts";

const checkSummaries = Schema.decodeUnknownEffect(Schema.toType(Schema.Array(SkillSummary)));
const summaries = (catalog: AppSkillCatalog) =>
  checkSummaries(
    catalog.skills.map((skill) => ({
      ...skill,
      app: catalog.app,
      version: catalog.version,
      revision: shortSkillRevision(catalog.revision),
    })),
  );

const explained = (error: Error, call: SkillsCall, reference: string | undefined): string => {
  const { app, name, file } = call;
  const current = skillsCall({ app, name, file });
  if (Schema.is(SkillRevisionChanged)(error))
    return `SkillRevisionChanged (HTTP 409): The app's skills changed since the revision you gave. Retryable (unchanged call): no. Next call: ${current}, which gives the current copy.`;
  if (Schema.is(VersionNotFound)(error))
    return `VersionNotFound (HTTP 404): The app has no version ${quoted(call.version ?? "")}. Retryable (unchanged call): no. Next call: ${current}, which reads the running version.`;
  if (
    Schema.is(AppEvaluationFailed)(error) &&
    error.failure?.errorName === "SkillCatalogFailed" &&
    error.failure.code === undefined
  )
    return `${error.failure.message.replace(/\.$/u, "")}. Retryable (unchanged call): yes.${reference === undefined ? "" : ` Reference: ${reference}.`} Next call: ${skillsCall(call)}.`;
  const { text, retryable, recovers } = explainedFailure(error, {
    operation: "discover",
    reference,
  });
  if (Schema.is(AppNotFound)(error)) return `${text} Next call: skills({}).`;
  if (Schema.is(AccountChoiceUnsupported)(error) || retryable)
    return `${text} Next call: ${skillsCall(call)}.`;
  if (recovers) return `${text} Next call, once that is done: ${skillsCall(call)}.`;
  return `${text} Next call: ${name === undefined ? "skills({})" : skillsCall({ app })}.`;
};
const explain = (error: Error, call: SkillsCall) =>
  reportFailure(error).pipe(
    Effect.andThen(failureReference),
    Effect.map((reference) => explained(error, call, reference)),
  );
const failure = (call: SkillsCall) => (error: Error) =>
  Effect.flatMap(explain(error, call), (reason) => Effect.fail(new SkillAccessFailed({ reason })));

type ListedApp = Pick<App, "id" | "name" | "slug" | "activeVersion">;

export const skillAccounts = <E extends Error>(
  backend: McpBackend<E>,
  app: ListedApp,
  version: ListedApp["activeVersion"],
  accessCheckedNext?: boolean,
) =>
  backend
    .listAccounts({
      app: app.id,
      ...(version === null || version === app.activeVersion ? {} : { version }),
      accessCheckedNext,
    })
    .pipe(
      Effect.flatMap((linked) =>
        resolveLinkedAccounts({ app: app.id, version, appLinks: {}, userLinks: linked }),
      ),
    );

const inputFields = ["app", "name", "file", "version"] as const;
const inputShapes = {
  app: "an app's slug, such as executor",
  name: "a skill's name or a page of one, such as deploy.md",
  file: "a path that the skill lists under files, such as deploy.md",
  version: "a version an earlier answer gave; none is needed to read",
};
const valueOf = <A>(schema: Schema.Codec<A, unknown>, value: unknown) =>
  Option.getOrUndefined(Schema.decodeUnknownOption(schema)(value));

export const decodeSkillsInput = (
  input: unknown,
): Effect.Effect<typeof SkillsInput.Type, SkillsInputInvalid> =>
  Effect.gen(function* () {
    const given = valueOf(Schema.Record(Schema.String, Schema.Unknown), input ?? {});
    if (given === undefined)
      return yield* new SkillsInputInvalid({
        reason: "The input is not an object. Next call: skills({}), which lists every skill.",
      });
    const app = valueOf(AppSlug, given["app"]);
    const name = valueOf(Schema.NonEmptyString, given["name"]);
    const file = valueOf(SourceFilePath, given["file"]);
    const version = valueOf(VersionId, given["version"]);
    const valid = { app, name, file, version };
    const next =
      app === undefined
        ? "skills({}), which lists every skill with its app's slug"
        : skillsCall({ app, version, name, ...(name === undefined ? {} : { file }) });
    const wrong = inputFields.find(
      (field) => Object.hasOwn(given, field) && valid[field] === undefined,
    );
    if (wrong !== undefined)
      return yield* new SkillsInputInvalid({
        reason: `${quoted(valueOf(Schema.String, given[wrong]) ?? String(JSON.stringify(given[wrong])))} is not a valid ${wrong}, which is ${inputShapes[wrong]}. Next call: ${next}.`,
      });
    const alone = Object.keys(given).find((field) => Object.hasOwn(skillsInputNeeds, field));
    if (app === undefined && alone !== undefined)
      return yield* new SkillsInputInvalid({
        reason: `${alone} needs app, the slug of the app that ships the skill. Next call: ${next}.`,
      });
    return {
      ...(app === undefined ? {} : { app }),
      ...(name === undefined ? {} : { name }),
      ...(file === undefined ? {} : { file }),
      ...(version === undefined ? {} : { version }),
      ...(Object.hasOwn(given, "revision")
        ? { revision: valueOf(Schema.String, given["revision"]) ?? "" }
        : {}),
      ...(Object.hasOwn(given, "accounts") ? { accounts: given["accounts"] } : {}),
    };
  });

export const skills = <E extends Error>(
  input: typeof SkillsInput.Type,
  backend: McpBackend<E>,
): Effect.Effect<typeof SkillsResult.Type, SkillsFailure> =>
  Effect.gen(function* () {
    const revision = valueOf(RequestedSkillRevision, input.revision);
    const call = { app: input.app, name: input.name, file: input.file, version: input.version };
    const asked = { ...call, revision };
    const apps = yield* backend.listApps().pipe(Effect.catch(failure(asked)));
    if (input.app === undefined) {
      const listed = yield* Effect.forEach(
        apps,
        (app) =>
          skillAccounts(backend, app, app.activeVersion).pipe(
            Effect.flatMap((accounts) =>
              backend.listSkills({ app: app.id, accounts }, { refreshStale: false }),
            ),
            Effect.flatMap((catalog) =>
              Effect.map(summaries(catalog), (skills) => ({
                skills,
                unavailable:
                  catalog.unavailable === undefined
                    ? []
                    : [{ app: app.id, name: app.name, reason: catalog.unavailable.reason }],
              })),
            ),
            Effect.catchIf(Schema.is(AccountRequired), () =>
              Effect.succeed({ skills: [], unavailable: [] }),
            ),
            Effect.catch((error) =>
              explain(error, { app: app.slug }).pipe(
                Effect.map((reason) => ({
                  skills: [],
                  unavailable: [{ app: app.id, name: app.name, reason }],
                })),
              ),
            ),
          ),
        { concurrency: defaultMcpRuntimeLimits.discoveryConcurrency },
      );
      return {
        skills: listed.flatMap((result) => result.skills),
        unavailableApps: listed.flatMap((result) => result.unavailable),
      };
    }
    const matches = apps.filter((app) => app.slug === input.app);
    const app = matches[0];
    if (app === undefined) return yield* new SkillAppNotFound({ app: input.app });
    if (matches.length !== 1) return yield* new SkillAppSlugAmbiguous({ app: input.app });
    const slug = input.app;
    if (Object.hasOwn(input, "accounts"))
      return yield* failure(asked)(new AccountChoiceUnsupported({ app: app.id }));
    const accounts = yield* skillAccounts(backend, app, input.version ?? app.activeVersion).pipe(
      Effect.catch((error): Effect.Effect<never, SkillAccountRequired | SkillAccessFailed> =>
        Schema.is(AccountRequired)(error)
          ? Effect.fail(
              new SkillAccountRequired({ app: slug, scope: error.scope, next: skillsCall(asked) }),
            )
          : failure(asked)(error),
      ),
    );
    const selection = { app: app.id, accounts, version: input.version, revision };
    const changed = (current: string, unlisted: boolean | undefined) =>
      revision === undefined || isSkillRevision(revision, current)
        ? undefined
        : unlisted === true
          ? new SkillAccessFailed({
              reason: `Executor could not read all of the app's skills, so it cannot tell whether they are still those of the revision you gave. Retryable (unchanged call): yes. Next call: ${skillsCall(call)}, which reads without that check.`,
            })
          : new SkillRevisionChanged({ app: app.id, expected: revision, current });
    const reportUnread = (version: VersionId, reason: string | undefined) =>
      reason === undefined
        ? Effect.void
        : reportFailure(
            new AppEvaluationFailed({
              app: app.id,
              version,
              reason,
              failure: { source: "app", errorName: "SkillCatalogFailed", message: reason },
            }),
          );
    const failed = (error: Error) =>
      Schema.is(SkillAccessFailed)(error) || Schema.is(SkillPageNotFound)(error)
        ? Effect.fail(error)
        : failure(asked)(error);
    const noted = (
      subject: string,
      answer: Pick<AppSkillCatalog, "version" | "revision">,
      also?: string,
    ) => {
      const unchecked =
        input.revision === undefined || revision !== undefined
          ? undefined
          : `The revision you gave is not complete or not valid, so ${subject}${input.version === undefined ? "" : ` of version ${answer.version}`}, at revision ${shortSkillRevision(answer.revision)}.`;
      const notes = [unchecked, also].filter((note) => note !== undefined);
      return notes.length === 0 ? {} : { notice: notes.join(" ") };
    };
    if (input.name === undefined && input.file === undefined) {
      const catalog = yield* backend.listSkills(selection).pipe(Effect.catch(failure(asked)));
      const refusal = changed(catalog.revision, catalog.unavailable?.retryable);
      if (refusal !== undefined) {
        const { unavailable } = catalog;
        if (unavailable?.retryable === true)
          yield* reportUnread(catalog.version, unavailable.reason);
        return yield* failed(refusal);
      }
      const listed = yield* summaries(catalog).pipe(Effect.catch(failure(asked)));
      return {
        ...noted("these are the current skills", catalog),
        skills: listed,
        ...(catalog.unavailable === undefined
          ? {}
          : {
              unavailableApps: [
                { app: app.id, name: app.name, reason: catalog.unavailable.reason },
              ],
            }),
      };
    }
    const reached: {
      page?: SkillPage | undefined;
      notice?: string | undefined;
      refusal?: Error;
      listing?: SkillListing;
    } = {};
    const document = yield* backend
      .openSkill(selection, (listing) => {
        const refusal = changed(listing.revision, listing.incomplete?.retryable);
        const chosen =
          refusal === undefined ? choosePage(listing, { ...call, app: slug }) : undefined;
        const opens = chosen !== undefined && "page" in chosen ? chosen : undefined;
        reached.listing = listing;
        reached.page = opens?.page;
        reached.notice = opens?.notice;
        if (chosen !== undefined && "refusal" in chosen)
          reached.refusal = new SkillPageNotFound({ app: slug, reason: chosen.refusal });
        else if (refusal !== undefined) reached.refusal = refusal;
        return opens?.page;
      })
      .pipe(
        Effect.catch((error) => {
          const { page } = reached;
          if (page === undefined) return failure(asked)(error);
          return Effect.flatMap(explain(error, { ...asked, ...page }), (reason) =>
            Effect.fail(
              new SkillAccessFailed({
                reason: `The skill ${quoted(page.name)} of the app ${slug} lists ${quoted(page.file)}, but Executor could not read it. ${reason}`,
              }),
            ),
          );
        }),
      );
    if (document !== undefined)
      return {
        ...noted("this is the current page", document, reached.notice),
        ...document,
        revision: shortSkillRevision(document.revision),
      };
    const { refusal, listing } = reached;
    if (listing?.incomplete?.retryable === true)
      yield* reportUnread(listing.version, listing.incomplete.reason);
    return yield* refusal === undefined
      ? new SkillAccessFailed({
          reason: `Executor could not open the page. Next call: ${skillsCall({ app: slug })}, which lists the app's skills.`,
        })
      : failed(refusal);
  });
