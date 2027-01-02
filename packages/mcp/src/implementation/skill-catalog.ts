import { Cause, Clock, Effect, Exit, Option, Predicate, Schema, Semaphore } from "effect";
import { McpSchema, McpServer } from "effect/ai";
import {
  AccountRequired,
  AppSkillName,
  AppSlug,
  makeHandoff,
  SourceFilePath,
  type App,
  type AppId,
  type AppSkillBundle,
  type Handoff,
} from "@executor-js/sdk/core";
import type { McpBackend, SkillBundleOptions } from "../contracts/backend.ts";
import { defaultMcpRuntimeLimits } from "../contracts/execute.ts";
import { diagnosticSummary, failureReference, reportFailure } from "./diagnostics.ts";
import { skillAccounts } from "./skills.ts";

const scheme = "skill://";

export const skillListingMillis = 5_000;
const skillLoadMillis = 60_000;
const listingLoads = defaultMcpRuntimeLimits.discoveryConcurrency;

type ListedApp = Pick<App, "id" | "name" | "slug" | "activeVersion">;
type Skill = AppSkillBundle["skills"][number] & {
  readonly namespace?: string;
  readonly localName?: string;
};
type SkillAddress = {
  readonly slug: string;
  readonly name: string;
  readonly namespace?: string;
  readonly localName?: string;
  readonly file: string;
};

const namespaceOf = (skill: Skill) => {
  if (skill.namespace !== undefined && skill.namespace !== "") return skill.namespace;
  const separator = skill.name.indexOf(":");
  return separator === -1 ? undefined : skill.name.slice(0, separator);
};
const localNameOf = (skill: Skill) => {
  if (skill.localName !== undefined && skill.localName !== "") return skill.localName;
  const separator = skill.name.indexOf(":");
  return separator === -1 ? skill.name : skill.name.slice(separator + 1);
};
const skillPath = (skill: Skill) => {
  const namespace = namespaceOf(skill);
  return namespace === undefined ? skill.name : `${namespace}/${localNameOf(skill)}`;
};

const skillUri = (app: ListedApp, skill: Skill) =>
  `${scheme}${app.slug}/${skillPath(skill)}/SKILL.md`;
const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
const toOptions = (app: ListedApp, skill: Skill): McpServer.SkillOptions => ({
  uri: skillUri(app, skill),
  files: Object.fromEntries(skill.files.map((file) => [encodePath(file.path), file.content])) as {
    "SKILL.md": string;
  } & Record<string, string>,
});

const safeSegment = (segment: string) =>
  segment !== "" &&
  segment !== "." &&
  segment !== ".." &&
  !segment.includes("/") &&
  !segment.includes("\\") &&
  !segment.includes("\0");

const parse = (uri: string) => {
  if (!uri.startsWith(scheme)) return undefined;
  const [slug, ...path] = uri.slice(scheme.length).split("/");
  if (slug === undefined || path.length < 2) return undefined;
  const segments = Option.liftThrowable(() => path.map(decodeURIComponent))();
  if (Option.isNone(segments)) return undefined;
  if (!Schema.is(AppSlug)(slug)) return undefined;
  if (segments.value.some((segment) => segment.includes("/"))) return undefined;
  const [first, second, ...rest] = segments.value;
  if (first === undefined || second === undefined) return undefined;
  const readings: SkillAddress[] = [];
  if (rest.length > 0) {
    const file = rest.join("/");
    if (safeSegment(first) && Schema.is(AppSkillName)(second) && Schema.is(SourceFilePath)(file))
      readings.push({
        slug,
        name: `${first}:${second}`,
        namespace: first,
        localName: second,
        file,
      });
  }
  const file = [second, ...rest].join("/");
  if (Schema.is(AppSkillName)(first) && Schema.is(SourceFilePath)(file))
    readings.push({ slug, name: first, file });
  return readings.length === 0 ? undefined : readings;
};

const matches = (skill: Skill, address: SkillAddress) =>
  address.namespace === undefined
    ? skill.name === address.name
    : (namespaceOf(skill) === address.namespace && localNameOf(skill) === address.localName) ||
      skill.name === address.name;

const bySlug = (apps: ReadonlyArray<ListedApp>) => {
  const counts = new Map<string, number>();
  for (const app of apps) counts.set(app.slug, (counts.get(app.slug) ?? 0) + 1);
  return apps.filter((app) => counts.get(app.slug) === 1);
};

const leftOut = (error: Error) =>
  Effect.logWarning("Left an app's skills out of the MCP Skills extension").pipe(
    Effect.annotateLogs({ error: error.name }),
  );

interface ListingLoad {
  readonly until: number;
  readonly permissions: string;
  readonly listed: Handoff<ReadonlyArray<McpServer.CheckedSkill>>;
}

export const skillCatalog = <E extends Error>(
  backend: McpBackend<E>,
  caller: Effect.Effect<string>,
  permissions: Effect.Effect<string> = Effect.succeed(""),
): McpServer.SkillCatalog => {
  const loading = new Map<string, ListingLoad>();
  const apps = backend
    .listApps()
    .pipe(Effect.map((apps) => bySlug(apps).filter((app) => app.activeVersion !== null)));
  const bundle = (app: ListedApp, options?: SkillBundleOptions) =>
    skillAccounts(backend, app, app.activeVersion, options?.listedTogether !== undefined).pipe(
      Effect.flatMap((accounts) =>
        backend.bundleSkills(
          {
            app: app.id,
            accounts,
            ...(app.activeVersion === null ? {} : { version: app.activeVersion }),
          },
          options,
        ),
      ),
    );
  const listingLoad = (
    caller: string,
    permissions: string,
    app: ListedApp,
    turns: Semaphore.Semaphore,
    listedTogether: Array<AppId>,
    starts: Array<() => void>,
  ) =>
    Effect.gen(function* () {
      const context = yield* Effect.context<never>();
      const key = JSON.stringify([caller, app.id, app.activeVersion]);
      const now = yield* Clock.currentTimeMillis;
      const running = loading.get(key);
      if (running?.permissions === permissions && now < running.until) return running.listed;
      // external: a Workers request resumed by another request's fiber runs in that request's I/O
      // context, so listings share a running load through a native promise.
      const mark: ListingLoad = {
        until: now + skillLoadMillis,
        permissions,
        listed: makeHandoff(),
      };
      const load = turns
        .withPermits(1)(
          bundle(app, { refreshStale: false, listedTogether }).pipe(
            Effect.flatMap(({ skills }) =>
              Effect.forEach(skills, (skill) => McpServer.checkSkill(toOptions(app, skill))),
            ),
            Effect.map((checked) => checked.filter(Predicate.isNotUndefined)),
          ),
        )
        .pipe(
          Effect.timeoutOption(skillLoadMillis),
          Effect.map((listed) => (listed._tag === "Some" ? listed.value : [])),
          Effect.catchIf(Schema.is(AccountRequired), () => Effect.succeed([])),
          Effect.catch((error) => leftOut(error).pipe(Effect.as([]))),
          Effect.onExit((exit) =>
            Effect.gen(function* () {
              if (loading.get(key) === mark) loading.delete(key);
              yield* mark.listed.settle(Exit.isSuccess(exit) ? exit.value : []);
              if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause))
                yield* Effect.logWarning("An MCP skill listing load failed unexpectedly");
            }),
          ),
        );
      loading.set(key, mark);
      listedTogether.push(app.id);
      starts.push(() => Effect.runForkWith(context)(load));
      return mark.listed;
    });
  const appBySlug = (slug: string) =>
    apps.pipe(Effect.map((apps) => apps.find((app) => app.slug === slug)));
  const skillAt = (uri: string) =>
    Effect.gen(function* () {
      const addresses = parse(uri);
      if (addresses === undefined) return undefined;
      const [address] = addresses;
      if (address === undefined) return undefined;
      const app = yield* appBySlug(address.slug);
      if (app === undefined) return undefined;
      const { skills } = yield* bundle(app);
      for (const reading of addresses) {
        const skill = skills.find((skill) => matches(skill, reading));
        if (skill !== undefined) return { app, skill, file: reading.file };
      }
      return undefined;
    });
  return {
    list: Effect.all([caller, permissions, apps, Semaphore.make(listingLoads)]).pipe(
      Effect.flatMap(([caller, permissions, apps, turns]) => {
        const listedTogether: Array<AppId> = [];
        const starts: Array<() => void> = [];
        return Effect.forEach(apps, (app) =>
          listingLoad(caller, permissions, app, turns, listedTogether, starts),
        ).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              for (const start of starts) start();
            }),
          ),
          Effect.uninterruptible,
        );
      }),
      Effect.flatMap((loads) =>
        Effect.forEach(loads, (load) => load.await.pipe(Effect.timeoutOption(skillListingMillis)), {
          concurrency: "unbounded",
        }),
      ),
      Effect.tap((answers) =>
        Effect.annotateCurrentSpan({
          "executor.skills.apps": answers.length,
          "executor.skills.apps.still_loading": answers.filter(Option.isNone).length,
        }),
      ),
      Effect.map((answers) => answers.flatMap(Option.getOrElse(() => []))),
      Effect.catch((error) => leftOut(error).pipe(Effect.as([]))),
      Effect.withSpan("mcp.skills.extension.list"),
    ),
    get: (uri) =>
      (parse(uri)?.some((address) => address.file === "SKILL.md")
        ? skillAt(uri)
        : Effect.succeed(undefined)
      ).pipe(
        Effect.map((found) =>
          found === undefined || found.file !== "SKILL.md"
            ? undefined
            : toOptions(found.app, found.skill),
        ),
        Effect.catchIf(Schema.is(AccountRequired), () => Effect.succeed(undefined)),
        Effect.catch((error) => leftOut(error).pipe(Effect.as(undefined))),
        Effect.withSpan("mcp.skills.extension.get"),
      ),
    read: (uri) =>
      skillAt(uri).pipe(
        Effect.map((found) => found?.skill.files.find((file) => file.path === found.file)?.content),
        Effect.catchIf(Schema.is(AccountRequired), () => Effect.succeed(undefined)),
        Effect.catch((error) =>
          reportFailure(error).pipe(
            Effect.andThen(failureReference),
            Effect.flatMap((reference) =>
              Effect.fail(
                new McpSchema.InternalError({
                  message: diagnosticSummary(error, { operation: "discover", reference }),
                }),
              ),
            ),
          ),
        ),
        Effect.withSpan("mcp.skills.extension.read"),
      ),
  };
};
