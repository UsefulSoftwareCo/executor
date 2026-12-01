import { createHash } from "node:crypto";
import {
  Clock,
  Config,
  Console,
  Duration,
  Effect,
  FileSystem,
  Option,
  Path,
  Result,
  Schema,
  Stream,
} from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import {
  appsPlatformRequested,
  appsPlatformSetting,
} from "../infrastructure/apps-platform-setting.ts";
import { productionSocialCallbackOrigin } from "../infrastructure/deploy-settings.ts";
import { testStagePrefix } from "../infrastructure/stage.ts";
import {
  canDeployTestStage,
  isEvictableTestStage,
  isTestStageDue,
  stagesToEvict,
  testStageLimit,
  TestStageLease,
  testStageDeployMilliseconds,
  testStageLifetimeMilliseconds,
  TestStageFailed,
  TestStageSlug,
} from "../contracts/test-stage-lifetime.ts";
import { ReleaseRefusal, releaseRefusalReport } from "../contracts/release-guard.ts";
import { withStageAdmin } from "./test-stage-inventory.ts";
import { discoverTestStages } from "./test-stage-discovery.ts";
import { accountLimits, accountUsage, capacityCheck } from "./test-stage-capacity.ts";
import { findOrphanBranches } from "./test-stage-orphans.ts";
import { branchGone, branchOutcomeMessage, removeStageBranch } from "./test-stage-branch.ts";
import { awaitStageRollout } from "./test-stage-rollout.ts";
import { isDeployOutcomeLine, retrySignature } from "./test-stage-deploy-retry.ts";
import {
  destroyUnreadableStage,
  inventoryCount,
  recordBlockers,
  stageInventory,
  stageRecords,
} from "./test-stage-unreadable.ts";

const slug = Argument.String("slug").pipe(Argument.withSchema(TestStageSlug));
const owner = Flag.String("owner").pipe(Flag.withSchema(Schema.NonEmptyString), Flag.optional);
const json = Flag.Boolean("json").pipe(Flag.withDefault(false));
const failure = (message: string) => new TestStageFailed({ message });
const newFormatPlatformResources: ReadonlyArray<string> = [
  "AppsBuilder",
  "AppsCapabilities",
  "AppsControl",
  "AppsFiles",
  "AppsHost",
  "AppsHostAuth",
  "AppsOutbound",
  "AppsPlatform",
  "AppsSettingsKey",
];
const revision = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* spawner.string(ChildProcess.make("git", ["rev-parse", "HEAD"])).pipe(
    Effect.map((value) => value.trim()),
    Effect.flatMap(
      Schema.decodeUnknownEffect(Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/u))),
    ),
  );
});
const ownerName = (selected: Option.Option<string>) =>
  Effect.gen(function* () {
    if (Option.isSome(selected)) return selected.value;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return yield* spawner.string(ChildProcess.make("git", ["config", "user.name"])).pipe(
      Effect.map((name) => name.trim()),
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.NonEmptyString)),
      Effect.mapError(() => failure("Pass --owner or configure git user.name.")),
    );
  });
const runChild = (command: ChildProcess.Command) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const code = Number(yield* spawner.exitCode(command));
    if (code !== 0) return yield* failure(`The child command exited with status ${code}.`);
  });
const runChildReading = (command: ChildProcess.Command) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(command);
    const pass = <E>(stream: Stream.Stream<Uint8Array, E>, to: NodeJS.WriteStream) =>
      stream.pipe(
        Stream.tap((chunk) => Effect.sync(() => to.write(chunk))),
        Stream.decodeText(),
        Stream.splitLines,
        Stream.filter(isDeployOutcomeLine),
        Stream.runCollect,
      );
    const [out, err, code] = yield* Effect.all(
      [pass(child.stdout, process.stdout), pass(child.stderr, process.stderr), child.exitCode],
      { concurrency: "unbounded" },
    );
    return { code: Number(code), lines: [...out, ...err] };
  }).pipe(Effect.scoped);
const deployNewStage = (command: ChildProcess.Command, report: string) =>
  Effect.gen(function* () {
    const stopped = (code: number) =>
      Effect.gen(function* () {
        const refusal = yield* releaseRefusal(report);
        return yield* Option.isSome(refusal)
          ? refusal.value
          : failure(`The child command exited with status ${code}.`);
      });
    const first = yield* runChildReading(command);
    if (first.code === 0) return;
    const signature = retrySignature(first.lines);
    if (signature === undefined || Option.isSome(yield* releaseRefusal(report)))
      return yield* stopped(first.code);
    const wait = yield* Config.Duration("TEST_STAGE_DEPLOY_RETRY_WAIT").pipe(
      Config.withDefault(Duration.seconds(60)),
    );
    yield* Console.log(
      `Retrying the deploy once (${signature.name}): its first attempt failed only because ${signature.description}; waiting ${Duration.format(wait)} first.`,
    );
    yield* Effect.sleep(wait);
    const second = yield* runChildReading(command);
    if (second.code !== 0) return yield* stopped(second.code);
  });
const releaseRefusal = (report: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(report))) return Option.none();
    return Option.some(
      yield* Schema.decodeUnknownEffect(ReleaseRefusal)(yield* fs.readFileString(report)),
    );
  });
const PackedApps = Schema.fromJsonString(Schema.Struct({ version: Schema.NonEmptyString }));
const stageAppsFramework = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* path.fromFileUrl(new URL("../../../../..", import.meta.url));
  for (const script of ["apps:build", "e2e:apps"])
    yield* runChild(
      ChildProcess.make("bun", ["run", script], {
        cwd: root,
        extendEnv: true,
        stdout: "inherit",
        stderr: "inherit",
      }),
    );
  const packed = path.join(root, ".local/test-runtime/apps.tgz");
  const unpacked = yield* fs.makeTempDirectoryScoped();
  yield* runChild(ChildProcess.make("tar", ["-xzf", packed, "-C", unpacked]));
  const packageRoot = path.join(unpacked, "package");
  const files: Record<string, string> = {};
  for (const entry of yield* fs.readDirectory(packageRoot, { recursive: true })) {
    const file = path.join(packageRoot, entry);
    if ((yield* fs.stat(file)).type === "File")
      files[entry.split(path.sep).join("/")] = yield* fs.readFileString(file);
  }
  const { version } = yield* Schema.decodeUnknownEffect(PackedApps)(files["package.json"]);
  const content = JSON.stringify(files);
  const digest = createHash("sha256").update(content).digest("hex").slice(0, 16);
  const directory = path.join(root, ".local/stage-apps", `apps-${version}-${digest}`);
  yield* fs.makeDirectory(directory, { recursive: true });
  yield* fs.writeFileString(path.join(directory, "framework.json"), content);
  yield* Console.log(`Apps on this stage that declare apps@${version} use this checkout's build.`);
  return { EXECUTOR_APPS_FRAMEWORK: directory, EXECUTOR_APPS_VERSION: version };
}).pipe(Effect.scoped);
interface DestroyOptions {
  readonly automatic: boolean;
  readonly expectedOwner: Option.Option<string>;
  readonly byName: boolean;
  readonly evicting?: TestStageLease;
}
const destroy = (stageSlug: string, options: DestroyOptions) =>
  withStageAdmin((admin) =>
    Effect.gen(function* () {
      yield* admin.lock(stageSlug);
      const lease = yield* admin.get(stageSlug);
      const chosen = options.evicting;
      if (
        chosen !== undefined &&
        lease !== undefined &&
        (lease.createdAt !== chosen.createdAt ||
          lease.owner !== chosen.owner ||
          lease.database !== chosen.database ||
          lease.retention !== chosen.retention ||
          !isEvictableTestStage(lease))
      )
        return yield* failure(
          `test-${stageSlug}'s registry record changed since eviction chose it: its creation time, owner, database or retention differs, or it is no longer evictable. Nothing was torn down.`,
        );
      if (
        options.automatic &&
        (lease === undefined || !isTestStageDue(lease, yield* Clock.currentTimeMillis))
      )
        return;
      if (Option.isSome(options.expectedOwner) && lease?.owner !== options.expectedOwner.value)
        return yield* failure(
          `test-${stageSlug} is not registered to ${options.expectedOwner.value}. It was not destroyed.`,
        );
      const records = yield* stageRecords(stageSlug);
      if (!records.readable) {
        if (!options.byName)
          return yield* failure(
            `test-${stageSlug}'s Alchemy records predate the state store's current key, so Alchemy cannot destroy it. Run \`bun run test-stage inventory ${stageSlug}\`, then \`bun run test-stage destroy ${stageSlug} --by-name --yes\` to remove it by name.`,
          );
        if (lease === undefined)
          return yield* failure(
            `test-${stageSlug} has no record in the registry, so its database kind is unknown and removal by name does not start.`,
          );
        if (lease.database === "planetscale")
          return yield* failure(
            `test-${stageSlug} uses PlanetScale, which removal by name does not cover. It was not destroyed.`,
          );
        yield* destroyUnreadableStage(stageSlug, records.fqns);
        yield* admin.remove(stageSlug);
        return;
      }
      if (options.byName)
        return yield* failure(
          `test-${stageSlug}'s Alchemy records are readable; destroy it without --by-name.`,
        );
      yield* Console.log(`Removing test-${stageSlug} and its database branch.`);
      yield* runChild(
        ChildProcess.make(
          "alchemy",
          ["destroy", "alchemy.test-cleanup.ts", "--no-input", "--yes"],
          {
            env: { ALCHEMY_STAGE: `${testStagePrefix}${stageSlug}` },
            extendEnv: true,
            stdout: "inherit",
            stderr: "inherit",
          },
        ),
      ).pipe(Effect.timeout("10 minutes"));
      if (lease?.database === "planetscale") {
        const outcome = yield* removeStageBranch(stageSlug).pipe(
          Effect.catch((error) =>
            Effect.fail(
              failure(
                `Could not check PlanetScale branch test-${stageSlug} after the destroy (${"message" in error ? error.message : "configuration or request failed"}). No delete was sent. Its stage lease is kept, so scheduled cleanup tries again.`,
              ),
            ),
          ),
        );
        if (Option.isSome(outcome)) {
          const message = branchOutcomeMessage(`test-${stageSlug}`, outcome.value);
          if (!branchGone(outcome.value)) return yield* failure(message);
          yield* Console.log(message);
        }
      }
      yield* admin.remove(stageSlug);
    }),
  );
const oneLine = (text: string) => text.replaceAll(/[\r\n]+/gu, " ");
const annotation = (text: string) =>
  text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
const withoutIds = (text: string) =>
  text.replaceAll(/\/(accounts|zones|projects)\/[^/\s]+/gu, "/$1/…");
const warnNotEvicted = (message: string) =>
  Effect.gen(function* () {
    const line = oneLine(withoutIds(message));
    yield* Console.error(line);
    const actions = yield* Config.String("GITHUB_ACTIONS").pipe(Config.withDefault(""));
    if (actions !== "true") return;
    yield* Console.log(
      `::warning title=Test stage not evicted::${annotation(withoutIds(message))}`,
    );
    const summary = yield* Config.String("GITHUB_STEP_SUMMARY").pipe(Config.withDefault(""));
    if (summary !== "")
      yield* (yield* FileSystem.FileSystem)
        .writeFileString(summary, `- **Test stage not evicted:** ${line}\n`, { flag: "a" })
        .pipe(Effect.ignore);
  });
const reportEvictionFailure = (
  stage: TestStageLease,
  reason: string,
  after: ReadonlyArray<TestStageLease>,
) =>
  warnNotEvicted(
    `Could not evict ${stage.slug} (${stage.owner}): ${reason.replace(/\.?$/u, ".")} ${after.some((lease) => lease.slug === stage.slug) ? "Its record remains, so a later destroy retries it. " : ""}With ${after.length} test stages registered now, this deploy is projected to make ${after.length + 1}${after.length + 1 > testStageLimit ? `, over the limit of ${testStageLimit}` : ""}, before any further eviction or quota check.`,
  );
const operation = (name: "deploy" | "plan") =>
  Command.make(
    name,
    {
      slug,
      owner,
      database: Flag.Literals("database", ["neon", "planetscale"]).pipe(Flag.optional),
      retention: Flag.Literals("retention", ["retained", "temporary"]).pipe(Flag.optional),
      background: Flag.Literals("background", ["active", "paused"]).pipe(Flag.optional),
      telemetry: Flag.Literals("telemetry", ["export", "off"]).pipe(Flag.withDefault("off")),
      noInput: Flag.Boolean("no-input").pipe(Flag.withDefault(false)),
      yes: Flag.Boolean("yes").pipe(Flag.withDefault(false)),
      ...(name === "deploy"
        ? {
            noEvict: Flag.Boolean("no-evict").pipe(Flag.withDefault(false)),
            dropNewFormatApps: Flag.Boolean("drop-new-format-apps").pipe(Flag.withDefault(false)),
          }
        : {}),
    },
    (input) =>
      withStageAdmin((admin) =>
        Effect.gen(function* () {
          yield* admin.lock(input.slug);
          if (
            name === "deploy" &&
            !("dropNewFormatApps" in input && input.dropNewFormatApps === true) &&
            !(yield* appsPlatformRequested.pipe(
              Effect.mapError((rejected) => failure(rejected.message)),
            ))
          ) {
            const records = yield* stageRecords(input.slug);
            const held = records.fqns
              .filter((fqn) => newFormatPlatformResources.includes(fqn))
              .toSorted();
            if (held.length > 0)
              return yield* failure(
                `test-${input.slug} holds new-format apps' platform (${held.join(", ")}): their databases, files, builds and the key their settings are encrypted under. Deploying it with ${appsPlatformSetting} off would delete all of that, so nothing was planned, reserved, deployed or destroyed. Deploy it with ${appsPlatformSetting}=true to keep them, or pass --drop-new-format-apps to delete them.`,
              );
          }
          if ((yield* admin.get(input.slug)) === undefined) {
            const existing = (yield* discoverTestStages).find((stage) => stage.slug === input.slug);
            if (existing !== undefined) yield* admin.observe(existing);
          }
          const source = yield* revision;
          const now = yield* Clock.currentTimeMillis;
          const existing = yield* admin.get(input.slug);
          const metadata = {
            slug: input.slug,
            owner: yield* ownerName(input.owner),
            database: Option.getOrElse(input.database, () => existing?.database ?? "neon"),
            retention: Option.getOrElse(input.retention, () => existing?.retention ?? "retained"),
            background: Option.getOrElse(input.background, () => existing?.background ?? "active"),
          };
          if (metadata.retention === "temporary" && metadata.background !== "active")
            return yield* failure("Disposable test environments must run all background work.");
          if (
            existing !== undefined &&
            (metadata.database !== existing.database || metadata.retention !== existing.retention)
          )
            return yield* failure(
              "A preview's database and retention cannot change on redeploy. Use a new slug.",
            );
          if (
            existing !== undefined &&
            existing.retention === "retained" &&
            isEvictableTestStage(existing) &&
            metadata.owner !== existing.owner
          )
            return yield* failure(
              `test-${input.slug} is registered as ${oneLine(existing.owner)}, a PR preview that eviction may remove. Deploying it as ${oneLine(metadata.owner)} would leave that registration in place, so nothing was reserved, deployed or destroyed. Deploy under a new slug instead.`,
            );
          const { needed, evictions } =
            existing === undefined
              ? stagesToEvict(yield* admin.list, input.slug)
              : { needed: 0, evictions: [] };
          const kept =
            evictions.length < needed
              ? `${input.slug} needs ${needed} test stage${needed === 1 ? "" : "s"} evicted to stay within ${testStageLimit}, but ${evictions.length === 0 ? "no other registered stage is" : `only ${evictions.length} other registered stage${evictions.length === 1 ? " is" : "s are"}`} a PR preview or temporary stage, and eviction keeps every other stage.`
              : undefined;
          const appsPlatform = yield* appsPlatformRequested.pipe(
            Effect.mapError((rejected) => failure(rejected.message)),
          );
          const refusedBy =
            "noEvict" in input && input.noEvict === true
              ? "--no-evict refuses it"
              : appsPlatform
                ? `A deploy with ${appsPlatformSetting} on never evicts another stage`
                : undefined;
          if (refusedBy !== undefined && needed > 0)
            return yield* failure(
              `Deploying ${input.slug} would evict ${evictions.length} test stage${evictions.length === 1 ? "" : "s"} ${kept === undefined ? `to stay within ${testStageLimit}` : `and still go past ${testStageLimit}`}${evictions.length === 0 ? "" : `: ${evictions.map((stage) => `${stage.slug} (${oneLine(stage.owner)})`).join(", ")}`}. ${refusedBy}, so nothing was reserved, deployed or destroyed. Destroy test stages you own, then deploy again.`,
            );
          const usage = existing === undefined ? yield* accountUsage : undefined;
          const limits = yield* accountLimits;
          const capacity =
            usage === undefined
              ? undefined
              : capacityCheck(
                  usage,
                  limits,
                  input.slug,
                  evictions.map((stage) => stage.slug),
                );
          if (capacity?.refusal !== undefined) return yield* failure(capacity.refusal);
          if (capacity?.warning !== undefined) yield* Console.error(capacity.warning);
          const evicted: string[] = [];
          if (existing === undefined)
            for (const stage of evictions) {
              yield* Console.log(
                `${name === "deploy" ? "Evicting" : "Deploying will evict"} the oldest evictable test stage, ${stage.slug} (${oneLine(stage.owner)}), to stay within ${testStageLimit}.`,
              );
              if (name !== "deploy") continue;
              const outcome = yield* destroy(stage.slug, {
                automatic: false,
                expectedOwner: Option.none(),
                byName: false,
                evicting: stage,
              }).pipe(Effect.result);
              if (Result.isSuccess(outcome)) {
                evicted.push(stage.slug);
                yield* Console.log(`Evicted ${stage.slug}.`);
              } else
                yield* reportEvictionFailure(
                  stage,
                  Schema.is(TestStageFailed)(outcome.failure)
                    ? outcome.failure.message
                    : "its teardown failed",
                  yield* admin.list,
                );
            }
          if (name === "deploy" && usage !== undefined && evicted.length < evictions.length) {
            const again = capacityCheck(usage, limits, input.slug, evicted, true);
            if (again.refusal !== undefined) return yield* failure(again.refusal);
            if (again.warning !== undefined && capacity?.warning === undefined)
              yield* Console.error(again.warning);
          }
          if (kept !== undefined)
            yield* warnNotEvicted(
              `${kept} ${name === "deploy" ? `Unless other stages leave the registry first, this deploy is projected to go over the limit of ${testStageLimit}.` : `A deploy is projected to go past the limit of ${testStageLimit}.`}`,
            );
          const lease =
            name === "deploy"
              ? yield* admin.reserve(metadata)
              : (existing ??
                (yield* Schema.decodeUnknownEffect(TestStageLease)({
                  ...metadata,
                  createdAt: now,
                  expiresAt:
                    metadata.retention === "retained" ? null : now + testStageLifetimeMilliseconds,
                })));
          if (!canDeployTestStage(lease, now))
            return yield* failure(
              "This preview is nearing its three-hour deadline. Use a new slug; redeployment cannot extend its lifetime.",
            );
          const version = yield* Config.String("EXECUTOR_BUILD_VERSION").pipe(Config.option);
          const env = {
            ALCHEMY_STAGE: `${testStagePrefix}${input.slug}`,
            EXECUTOR_BUILD_VERSION: Option.isSome(version) ? version.value : source,
            TEST_STAGE_DATABASE_PROVIDER: lease.database,
            TEST_STAGE_RETENTION: lease.retention,
            TEST_STAGE_BACKGROUND: metadata.background,
            TEST_STAGE_TELEMETRY: input.telemetry,
            TEST_STAGE_EXPIRES_AT:
              lease.expiresAt === null ? "" : String(Math.floor(lease.expiresAt)),
            OAUTH_PROXY_PRODUCTION_URL: productionSocialCallbackOrigin,
          };
          yield* Console.log(
            lease.expiresAt === null
              ? `Retained ${lease.database} preview. Background work: ${metadata.background}. Destroy it explicitly when finished.`
              : `Preview expires at ${new Date(lease.expiresAt).toISOString()}.`,
          );
          yield* Effect.gen(function* () {
            if (name === "deploy")
              yield* runChild(
                ChildProcess.make("bun", ["run", "framework:build"], {
                  env,
                  extendEnv: true,
                  stdout: "inherit",
                  stderr: "inherit",
                }),
              );
            const apps = name === "deploy" ? yield* stageAppsFramework : {};
            const path = yield* Path.Path;
            const report = path.join(
              yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped(),
              "release-refusal.json",
            );
            const alchemy = (output: "inherit" | "pipe") =>
              ChildProcess.make(
                "alchemy",
                [
                  name,
                  ...(input.noInput ? ["--no-input"] : []),
                  ...(input.yes && name === "deploy" ? ["--yes"] : []),
                ],
                {
                  env: {
                    ...env,
                    ...apps,
                    ...(process.env.EXECUTOR_APPS_PLATFORM === "true"
                      ? {
                          NODE_OPTIONS: `--import=${path.resolve("scripts/apps-platform-loader.mjs")}`,
                        }
                      : {}),
                    [releaseRefusalReport]: report,
                  },
                  extendEnv: true,
                  stdin: "inherit",
                  stdout: output,
                  stderr: output,
                },
              );
            if (name === "deploy" && existing === undefined && process.stdout.isTTY !== true)
              yield* deployNewStage(alchemy("pipe"), report);
            else
              yield* runChild(alchemy("inherit")).pipe(
                Effect.catchTag("TestStageFailed", (failed) =>
                  Effect.gen(function* () {
                    const refusal = yield* releaseRefusal(report);
                    return yield* Option.isSome(refusal) ? refusal.value : failed;
                  }),
                ),
              );
          }).pipe(Effect.scoped, Effect.timeout(testStageDeployMilliseconds));
          if (name === "deploy") {
            const domain = yield* Config.String("TEST_STAGE_DOMAIN").pipe(
              Config.withDefault("executor.engineering"),
            );
            const origin = `https://${input.slug}.${domain}`;
            yield* awaitStageRollout(origin);
            yield* Console.log(`Ready: ${origin}`);
          }
        }),
      ),
  );
const inspect = (name: "list" | "check") =>
  Command.make(name, { json }, ({ json }) =>
    withStageAdmin((admin) =>
      Effect.gen(function* () {
        const stages = yield* admin.list;
        const now = yield* Clock.currentTimeMillis;
        const report = stages.map((lease) => ({
          ...lease,
          createdAt: new Date(lease.createdAt).toISOString(),
          expiresAt: lease.expiresAt === null ? null : new Date(lease.expiresAt).toISOString(),
          status:
            lease.expiresAt === null
              ? "retained"
              : now >= lease.expiresAt
                ? "overdue"
                : isTestStageDue(lease, now)
                  ? "cleanup"
                  : "temporary",
        }));
        if (json) yield* Console.log(JSON.stringify({ stages: report }, null, 2));
        else {
          yield* Console.log("STAGE\tOWNER\tDATABASE\tEXPIRES\tBACKGROUND\tSTATUS");
          for (const stage of report)
            yield* Console.log(
              [
                stage.slug,
                stage.owner,
                stage.database,
                stage.expiresAt ?? "retained",
                stage.background,
                stage.status,
              ].join("\t"),
            );
        }
        if (name === "check" && report.some((stage) => stage.status === "overdue"))
          return yield* failure(
            "A preview passed its deadline. Run test-stage cleanup and inspect the scheduled cleanup job.",
          );
      }),
    ),
  );
const cleanup = Command.make("cleanup", {}, () =>
  Effect.gen(function* () {
    const discovery = yield* discoverTestStages.pipe(Effect.result);
    const stages = yield* withStageAdmin((admin) =>
      Effect.gen(function* () {
        if (Result.isSuccess(discovery))
          yield* Effect.forEach(discovery.success, (stage) => admin.observe(stage), {
            discard: true,
          });
        else
          yield* Console.error(
            "Preview discovery failed; cleaning known leases. Check Cloudflare access.",
          );
        return yield* admin.list;
      }),
    );
    const now = yield* Clock.currentTimeMillis;
    const results = yield* Effect.forEach(
      stages.filter((stage) => isTestStageDue(stage, now)),
      (stage) =>
        destroy(stage.slug, { automatic: true, expectedOwner: Option.none(), byName: false }).pipe(
          Effect.as(true),
          Effect.catch((error) =>
            Console.error(
              `Cleanup failed for ${stage.slug}; its lease remains for retry.${Schema.is(TestStageFailed)(error) ? ` ${error.message}` : ""}`,
            ).pipe(Effect.as(false)),
          ),
        ),
      { concurrency: 4 },
    );
    const failures = results.filter((success) => !success).length;
    const orphans = yield* findOrphanBranches(new Set(stages.map((stage) => stage.slug)), now).pipe(
      Effect.result,
    );
    if (failures > 0)
      return yield* failure(
        `Could not remove ${failures} preview(s). Other due previews were still processed.`,
      );
    if (Result.isFailure(discovery)) return yield* discovery.failure;
    if (Result.isFailure(orphans)) return yield* failure(orphans.failure.message);
    if (Option.isSome(orphans.success) && orphans.success.value.length > 0)
      return yield* failure(
        `PlanetScale branches of deployed E2E runs with no stage lease, older than the 3-hour lease: ${orphans.success.value.join(", ")}. Nothing was deleted. Their stages are gone from the registry and \`destroy --by-name\` refuses PlanetScale stages; check that nothing uses them, then delete them in PlanetScale.`,
      );
    yield* Console.log("Preview cleanup complete.");
  }),
);
export const testStageCommand = Command.make("test-stage").pipe(
  Command.withDescription(
    "Deploy isolated Neon previews or disposable PlanetScale release checks.",
  ),
  Command.withSubcommands([
    inspect("list"),
    inspect("check"),
    operation("plan"),
    operation("deploy"),
    cleanup,
    Command.make("inventory", { slug }, ({ slug }) =>
      Effect.gen(function* () {
        const records = yield* stageRecords(slug);
        const found = yield* stageInventory(slug);
        yield* Console.log(
          JSON.stringify(
            {
              stage: `test-${slug}`,
              state: { records: records.fqns.length, readable: records.readable },
              count: inventoryCount(found),
              ...found,
              blockers: [...recordBlockers(slug, records.fqns), ...found.blockers],
            },
            null,
            2,
          ),
        );
      }),
    ),
    Command.make(
      "destroy",
      {
        slug,
        expectedOwner: Flag.String("expected-owner").pipe(
          Flag.withSchema(Schema.NonEmptyString),
          Flag.optional,
        ),
        byName: Flag.Boolean("by-name").pipe(Flag.withDefault(false)),
        noInput: Flag.Boolean("no-input").pipe(Flag.withDefault(false)),
        yes: Flag.Boolean("yes").pipe(Flag.withDefault(false)),
      },
      (input) =>
        input.yes
          ? destroy(input.slug, {
              automatic: false,
              expectedOwner: input.expectedOwner,
              byName: input.byName,
            })
          : Effect.fail(
              failure("Destruction removes this preview and its data. Pass --yes to proceed."),
            ),
    ),
  ]),
);
