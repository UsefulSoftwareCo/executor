import { createHash } from "node:crypto";
import { Clock, Console, Duration, Effect, FileSystem, Option, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type { ProductManifest } from "../contracts/products.ts";
import {
  docsSurface,
  type Destination,
  type Phase,
  type Surface,
  type Unmeasured,
} from "../contracts/release.ts";
import {
  channelOf,
  isPreview,
  previewChannels,
  releaseChannels,
  type Channel,
} from "../contracts/release-channels.ts";
import {
  channelMayMove,
  channelMove,
  channelsMoved,
  publishSteps,
  type PublishStep,
} from "../contracts/release-rules.ts";
import { hideSignIns } from "./hidden.ts";
import { npmPublish } from "./npm-publish.ts";
import { lostHold } from "./publication-hold.ts";
import {
  isLimited,
  limitReset,
  limitResetQuery,
  patiently,
  rerunFailedJobs,
  stoppedByLimit,
  type CommandResult,
  type Patience,
} from "./patient.ts";
import { findPublishedRelease, PublishedRelease } from "./published-releases.ts";
import {
  feedFiles,
  feedNamesOf,
  formulaPath,
  formulaVersion,
  homebrewFormula,
  publishedFiles,
  sha256Sums,
  type FeedNotes,
} from "./publication.ts";
import { exportTree } from "./public-export.ts";
import { dockerArch, imageArchitectures } from "./targets.ts";

export class PublishFailed extends Schema.TaggedError<PublishFailed>()("PublishFailed", {
  step: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return `${this.step}: ${this.reason}`;
  }
}

export { publishSteps, type PublishStep };

export interface PublishRequest {
  readonly root: string;
  readonly destination: Destination;
  readonly manifest: ProductManifest;
  readonly assets: string;
  readonly images: Readonly<Record<string, string>>;
  readonly commit: string;
  readonly work: string;
  readonly interruptAfter: PublishStep | undefined;
  readonly releaseNotes: string;
  readonly feedNotes: FeedNotes | undefined;
  readonly claim: Effect.Effect<void, PublishFailed>;
  readonly held: Effect.Effect<boolean, PublishFailed>;
  readonly patience: Patience;
}

export const publisher = (request: PublishRequest) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const { destination, manifest } = request;
    const version = manifest.version;
    const channel = channelOf(version);
    const names = releaseChannels[channel];
    const exportBranch = destination.exportBranches[channel];
    const tag = destination.releaseTag(version);
    const phases: Array<Phase> = [];
    const surfaces: Array<Surface> = [];
    const retries: Array<string> = [];
    const unmeasured: Array<Unmeasured> = [];

    const shell = (
      command: string,
      args: ReadonlyArray<string>,
      options: {
        readonly input?: string;
        readonly cwd?: string;
        readonly env?: Record<string, string>;
      } = {},
    ) =>
      Effect.scoped(
        Effect.gen(function* () {
          const child = yield* processes.spawn(
            ChildProcess.make(command, args, {
              ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
              env: options.env ?? {},
              extendEnv: true,
              stdin:
                options.input === undefined
                  ? "ignore"
                  : Stream.make(new TextEncoder().encode(options.input)),
              stdout: "pipe",
              stderr: "pipe",
            }),
          );
          const [stdout, stderr, code] = yield* Effect.all(
            [
              child.stdout.pipe(Stream.decodeText(), Stream.mkString),
              child.stderr.pipe(Stream.decodeText(), Stream.mkString),
              child.exitCode,
            ],
            { concurrency: "unbounded" },
          );
          return {
            stdout,
            stderr: hideSignIns(stderr),
            code: Number(code),
          } satisfies CommandResult;
        }),
      ).pipe(
        Effect.mapError((error) => new PublishFailed({ step: command, reason: error.message })),
      );

    let claimed = false;
    let running: PublishStep = "preflight";
    const stillHeld = Effect.suspend(() =>
      claimed && channel === "latest"
        ? ensureHeld(running === "export" || running === "draft" ? "image" : running)
        : Effect.void,
    );

    const retrying = (what: string, run: Effect.Effect<CommandResult, PublishFailed>) =>
      patiently(hideSignIns(what), run, {
        patience: request.patience,
        onRetry: (line) => void retries.push(line),
        beforeRetry: stillHeld,
      });

    const refused = (step: string, result: CommandResult, reason: string) =>
      Effect.gen(function* () {
        if (!isLimited(result)) return yield* new PublishFailed({ step, reason });
        const resetsAt = yield* limitReset(shell("gh", limitResetQuery));
        return yield* new PublishFailed({
          step,
          reason: `${stoppedByLimit(`the step ${step}`, request.patience, resetsAt, rerunFailedJobs)}\n${reason}`,
        });
      });

    const must = (
      step: string,
      command: string,
      args: ReadonlyArray<string>,
      options: {
        readonly input?: string;
        readonly cwd?: string;
        readonly env?: Record<string, string>;
      } = {},
    ) =>
      Effect.gen(function* () {
        const result = yield* retrying(
          `${step}: ${command} ${args.slice(0, 3).join(" ")}`,
          shell(command, args, options),
        );
        if (result.code === 0) return result.stdout;
        return yield* refused(
          step,
          result,
          `${command} ${hideSignIns(args.join(" ")).slice(0, 300)} exited ${result.code}: ${hideSignIns(`${result.stderr}\n${result.stdout}`).trim().slice(-1200)}`,
        );
      });

    const readIfThere = (step: string, args: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const found = yield* retrying(
          `${step}: gh api ${args.at(-1) ?? ""}`,
          shell("gh", ["api", ...args]),
        );
        if (found.code === 0) return found.stdout;
        if (/HTTP 404|Not Found/u.test(found.stderr)) return undefined;
        return yield* refused(
          step,
          found,
          `gh api ${args.join(" ").slice(0, 300)} could not be read: ${found.stderr.trim().slice(-400)}`,
        );
      });

    const api = (step: string, args: ReadonlyArray<string>) =>
      must(step, "gh", ["api", ...args]).pipe(
        Effect.map((text) => (text.trim() === "" ? undefined : (JSON.parse(text) as unknown))),
      );

    const now = Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms).toISOString());
    const surface = (name: string, evidence: string) =>
      Effect.gen(function* () {
        surfaces.push({ name, servingAt: yield* now, minutesAfterTrigger: 0, evidence });
        yield* Console.log(`serving ${name}: ${evidence}`);
      });

    const writeReport = (extra: Record<string, string> = {}) =>
      fs
        .writeFileString(
          path.join(request.work, "publish-report.json"),
          hideSignIns(JSON.stringify({ phases, surfaces, retries, unmeasured, ...extra }, null, 2)),
        )
        .pipe(Effect.ignore);

    const alsoNamed: Array<string> = [];
    const ensureHeld = (name: PublishStep) =>
      Effect.gen(function* () {
        const lost = yield* lostHold({
          version,
          step: name,
          held: request.held,
          reached: [
            ...surfaces.map((reached) => `${reached.name} (${reached.evidence})`),
            ...alsoNamed,
          ],
        });
        if (lost !== undefined) return yield* new PublishFailed({ step: name, reason: lost });
      });

    const claim = Effect.suspend(() =>
      claimed && channel === "latest" ? ensureHeld("image") : request.claim,
    ).pipe(Effect.tap(() => Effect.sync(() => (claimed = true))));

    let position = 0;
    const step = (name: PublishStep, body: Effect.Effect<string, PublishFailed>) =>
      Effect.gen(function* () {
        if (publishSteps[position] !== name)
          return yield* Effect.die(
            new Error(
              `publish step ${name} runs out of the declared order (expected ${publishSteps[position]})`,
            ),
          );
        position += 1;
        const startedAt = yield* now;
        const start = yield* Clock.currentTimeMillis;
        yield* Console.log(`publish ${name}`);
        running = name;
        const detail = yield* ensureHeld(name).pipe(
          Effect.andThen(body),
          Effect.mapError(
            (error) => new PublishFailed({ step: error.step, reason: hideSignIns(error.reason) }),
          ),
          Effect.tapError((error) => writeReport({ failedAt: name, reason: error.reason })),
        );
        if (name === "export" || name === "image") alsoNamed.push(`${name}: ${detail}`);
        const seconds = Math.round(((yield* Clock.currentTimeMillis) - start) / 100) / 10;
        phases.push({ name: `publish ${name}`, startedAt, seconds, detail });
        yield* Console.log(`done    ${name} in ${seconds}s: ${hideSignIns(detail)}`);
        if (request.interruptAfter === name) {
          yield* Console.log(`interrupting the publication after ${name}, as the rehearsal asked`);
          yield* writeReport({ interruptedAfter: name });
          return yield* Effect.sync(() => process.exit(75));
        }
      });

    const newer = (current: string | undefined) => !channelMayMove(channelMove(current, version));

    const unreadable = (step: string, name: string) =>
      new PublishFailed({
        step,
        reason: `${name} exists but names no version, so it cannot be told whether ${version} would move it back`,
      });

    const findRelease = (step: string, repository: string, wanted: string) =>
      findPublishedRelease((args) => api(step, args), repository, wanted);

    const sums = sha256Sums(manifest);
    if (sums.value === undefined)
      return yield* new PublishFailed({ step: "preflight", reason: sums.problems.join("; ") });
    const sumsText = sums.value;
    const assetFiles = [...publishedFiles(manifest).values()].filter(
      (file) => file.role === "release-asset",
    );

    const feedCurrent = Effect.gen(function* () {
      const release = yield* findRelease("feed", destination.feedRepository, destination.feedTag);
      const versions: Record<string, string> = {};
      if (Option.isNone(release)) return { release, versions };
      for (const asset of release.value.assets.filter((entry) => entry.name.endsWith(".yml"))) {
        const text = yield* must("feed", "gh", [
          "api",
          "-H",
          "accept: application/octet-stream",
          `repos/${destination.feedRepository}/releases/assets/${asset.id}`,
        ]);
        const found =
          /"version":\s*"([^"]+)"/u.exec(text)?.[1] ?? /^version:\s*(\S+)/mu.exec(text)?.[1];
        if (found !== undefined) versions[asset.name] = found;
        else if (channel === "latest") return yield* unreadable("feed", asset.name);
      }
      return { release, versions };
    });

    const tapDirectory = path.join(request.work, "tap");
    const tapUrl = `https://x-access-token:${process.env.GH_TOKEN ?? ""}@github.com/${destination.tapRepository}.git`;
    const readTap = Effect.gen(function* () {
      const cloned = yield* retrying(
        "homebrew: git clone the tap",
        fs
          .remove(tapDirectory, { recursive: true, force: true })
          .pipe(
            Effect.ignore,
            Effect.andThen(
              shell("git", [
                "clone",
                "--quiet",
                "--depth",
                "1",
                "--branch",
                destination.tapBranch,
                tapUrl,
                tapDirectory,
              ]),
            ),
          ),
      );
      if (cloned.code !== 0) {
        if (!/Remote branch .* not found/u.test(cloned.stderr))
          return yield* refused("homebrew", cloned, cloned.stderr.slice(-400));
        yield* must("homebrew", "git", [
          "init",
          "--quiet",
          "-b",
          destination.tapBranch,
          tapDirectory,
        ]);
        yield* must("homebrew", "git", ["-C", tapDirectory, "remote", "add", "origin", tapUrl]);
      }
      const named = (wanted: Channel) =>
        Effect.gen(function* () {
          const text = yield* fs
            .readFileString(path.join(tapDirectory, formulaPath(version, wanted)))
            .pipe(Effect.orElseSucceed(() => undefined));
          const found = text === undefined ? undefined : formulaVersion(text);
          if (text !== undefined && found === undefined && channel === "latest")
            return yield* unreadable("homebrew", formulaPath(version, wanted));
          return found;
        });
      return {
        beta: yield* named("beta"),
        next: yield* named("next"),
        latest: yield* named("latest"),
      };
    });

    const imageVersionOf = (reference: string) =>
      Effect.gen(function* () {
        const inspected = yield* shell("docker", [
          "buildx",
          "imagetools",
          "inspect",
          reference,
          "--format",
          "{{json .Image}}",
        ]);
        if (inspected.code !== 0) {
          if (channel === "latest" && !/not found|manifest unknown/iu.test(inspected.stderr))
            return yield* new PublishFailed({
              step: "image",
              reason: `${reference} could not be read: ${inspected.stderr.trim().slice(-300)}`,
            });
          return undefined;
        }
        const found = /EXECUTOR_BUILD_VERSION=([^"\\]+)/u.exec(inspected.stdout)?.[1];
        if (found === undefined && channel === "latest")
          return yield* unreadable("image", reference);
        return found;
      });

    const npmTags = shell("npm", [
      "view",
      "executor",
      "dist-tags",
      "--json",
      "--registry",
      destination.npmRegistry,
    ]).pipe(
      Effect.filterOrFail(
        (tags) => isPreview(version) || tags.code === 0,
        (tags) =>
          new PublishFailed({
            step: "npm",
            reason: `npm's tags could not be read: ${tags.stderr.trim().slice(-300)}`,
          }),
      ),
      Effect.map(
        (tags) => (name: string) =>
          tags.code === 0
            ? new RegExp(`"${name}":\\s*"([^"]+)"`, "u").exec(tags.stdout)?.[1]
            : undefined,
      ),
    );

    let moved: ReadonlyArray<Channel> = [channel];
    let stableOnNpm: string | undefined;

    const moveNpmTag = (tag: string) =>
      Effect.gen(function* () {
        const current = (yield* npmTags)(tag);
        if (current === version) return;
        if (newer(current))
          return yield* new PublishFailed({
            step: "npm",
            reason: `npm's ${tag} names ${current}, newer than ${version}`,
          });
        const added = yield* shell("npm", [
          "dist-tag",
          "add",
          `executor@${version}`,
          tag,
          "--registry",
          destination.npmRegistry,
        ]);
        for (let attempt = 0; added.code === 0 && attempt < 60; attempt += 1) {
          if ((yield* npmTags)(tag) === version) return;
          yield* Effect.sleep(Duration.seconds(5));
        }
        return yield* new PublishFailed({
          step: "npm",
          reason: `executor@${version} is published, but npm's ${tag} still names ${current ?? "nothing"}. Run npm dist-tag add executor@${version} ${tag}, then re-run this job: ${added.stderr.trim().slice(-300)}`,
        });
      });

    yield* step(
      "preflight",
      Effect.gen(function* () {
        const seen: Array<string> = [];
        const feed = yield* feedCurrent;
        const ownFeed = feedNamesOf(channel);
        for (const [name, current] of Object.entries(feed.versions)) {
          if (ownFeed.has(name) && newer(current))
            return yield* new PublishFailed({
              step: "preflight",
              reason: `the desktop feed's ${name} names ${current}, newer than ${version}; nothing was changed`,
            });
          seen.push(`${name}=${current}`);
        }
        const formulas = yield* readTap;
        const formula = formulas[channel];
        if (newer(formula))
          return yield* new PublishFailed({
            step: "preflight",
            reason: `the Homebrew formula names ${formula}, newer than ${version}; nothing was changed`,
          });
        seen.push(`formula=${formula ?? "none"}`);
        const image = yield* imageVersionOf(`${destination.image}:${names.image}`);
        if (newer(image))
          return yield* new PublishFailed({
            step: "preflight",
            reason: `${destination.image}:${names.image} is ${image}, newer than ${version}; nothing was changed`,
          });
        seen.push(`image=${image ?? "none"}`);
        if (channel === "latest") {
          const npm = (yield* npmTags)(names.npm);
          if (newer(npm))
            return yield* new PublishFailed({
              step: "preflight",
              reason: `npm's ${names.npm} names ${npm}, newer than ${version}; nothing was changed`,
            });
          seen.push(`npm=${npm ?? "none"}`);
          const tags = yield* npmTags;
          const namedBy = (preview: (typeof previewChannels)[number]) =>
            Effect.map(
              imageVersionOf(`${destination.image}:${releaseChannels[preview].image}`),
              (imageVersion) => [
                ...[...feedNamesOf(preview)].map((name) => feed.versions[name]),
                formulas[preview],
                imageVersion,
                tags(releaseChannels[preview].npm),
              ],
            );
          const previews = { beta: yield* namedBy("beta"), next: yield* namedBy("next") };
          moved = channelsMoved(version, previews);
          for (const preview of previewChannels)
            seen.push(
              `${preview} ${moved.includes(preview) ? "moves along" : "stays"} from ${[...new Set(previews[preview])].map((current) => current ?? "none").join("/")}`,
            );
        }
        return `every channel is at or behind ${version} (${seen.join(", ")})`;
      }),
    );

    let exported = "";
    const exportUrl = `https://x-access-token:${process.env.GH_TOKEN ?? ""}@github.com/${destination.exportRepository}.git`;
    const exportAuth = [
      "-c",
      `http.https://github.com/${destination.exportRepository}.git.extraheader=`,
    ];
    const GitObject = Schema.Struct({ object: Schema.Struct({ sha: Schema.String }) });
    const GitCommit = Schema.Struct({
      sha: Schema.String,
      message: Schema.String,
      tree: Schema.Struct({ sha: Schema.String }),
    });
    const refOf = (repository: string, ref: string) =>
      readIfThere("export", [`repos/${repository}/git/ref/${ref}`]).pipe(
        Effect.map((found) =>
          found === undefined
            ? undefined
            : Schema.decodeUnknownSync(Schema.fromJsonString(GitObject))(found).object.sha,
        ),
      );
    const commitOf = (repository: string, sha: string) =>
      api("export", [`repos/${repository}/git/commits/${sha}`]).pipe(
        Effect.map((value) => Schema.decodeUnknownSync(GitCommit)(value)),
      );
    const exportMessage = `Export ${request.commit}`;

    yield* step(
      "export",
      Effect.gen(function* () {
        const built = yield* exportTree(
          { must: (command, args, options) => must("export", command, args, options) },
          {
            root: request.root,
            commit: request.commit,
            version,
            work: path.join(request.work, "export"),
          },
        ).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.mapError((error) =>
            error instanceof PublishFailed
              ? error
              : new PublishFailed({ step: "export", reason: error.message }),
          ),
        );
        if (built.tree === undefined)
          return yield* new PublishFailed({
            step: "export",
            reason: `the public export is refused; nothing left this repository:\n  ${built.problems.join("\n  ")}`,
          });
        const tagged = yield* refOf(destination.releaseRepository, `tags/${tag}`);
        if (tagged !== undefined) {
          const commit = yield* commitOf(destination.releaseRepository, tagged);
          if (commit.tree.sha !== built.tree)
            return yield* new PublishFailed({
              step: "export",
              reason: `${tag} already names ${tagged}, whose tree is not this release's export`,
            });
          exported = tagged;
          return `${tag} already names the export ${tagged.slice(0, 12)} (${built.files} files)`;
        }
        const tip = yield* refOf(destination.exportRepository, `heads/${exportBranch}`);
        if (tip !== undefined) {
          const head = yield* commitOf(destination.exportRepository, tip);
          if (head.tree.sha === built.tree && head.message.trim() === exportMessage) {
            exported = tip;
            return `${destination.exportRepository}@${exportBranch} is already this export, ${tip.slice(0, 12)}`;
          }
          const tipPackage = yield* readIfThere("export", [
            "-H",
            "accept: application/vnd.github.raw+json",
            `repos/${destination.exportRepository}/contents/apps/cli/package.json?ref=${tip}`,
          ]);
          const tipVersion = /"version":\s*"([^"]+)"/u.exec(tipPackage ?? "")?.[1];
          if (newer(tipVersion))
            return yield* new PublishFailed({
              step: "export",
              reason: `${exportBranch} already holds ${tipVersion}, newer than ${version}; nothing was changed`,
            });
          yield* must("export", "git", [
            ...exportAuth,
            "-C",
            request.root,
            "fetch",
            "--quiet",
            "--depth=1",
            "--no-tags",
            exportUrl,
            `refs/heads/${exportBranch}`,
          ]);
          const fetched = (yield* must("export", "git", [
            "-C",
            request.root,
            "rev-parse",
            "FETCH_HEAD",
          ])).trim();
          if (fetched !== tip)
            return yield* new PublishFailed({
              step: "export",
              reason: `${exportBranch} moved during the export; run the job again`,
            });
        }
        const author = (yield* must("export", "git", [
          "-C",
          request.root,
          "log",
          "-1",
          "--format=%an%x00%ae%x00%aI",
          request.commit,
        ]))
          .trim()
          .split("\0");
        const identity = {
          GIT_AUTHOR_NAME: author[0] ?? "executor-release",
          GIT_AUTHOR_EMAIL: author[1] ?? "release@executor.sh",
          GIT_AUTHOR_DATE: author[2] ?? "",
          GIT_COMMITTER_NAME: author[0] ?? "executor-release",
          GIT_COMMITTER_EMAIL: author[1] ?? "release@executor.sh",
          GIT_COMMITTER_DATE: author[2] ?? "",
        };
        const created = (yield* must(
          "export",
          "git",
          [
            "-C",
            request.root,
            "commit-tree",
            built.tree,
            ...(tip === undefined ? [] : ["-p", tip]),
            "-m",
            exportMessage,
          ],
          { env: identity },
        )).trim();
        yield* claim;
        yield* must("export", "git", [
          ...exportAuth,
          "-C",
          request.root,
          "push",
          "--quiet",
          exportUrl,
          `${created}:refs/heads/${exportBranch}`,
        ]);
        exported = created;
        return `${destination.exportRepository}@${exportBranch} = ${created.slice(0, 12)}: ${built.files} files, ${built.excluded} kept private, stamped ${version}`;
      }),
    );

    yield* step(
      "draft",
      Effect.gen(function* () {
        yield* claim;
        const existing = yield* findRelease("draft", destination.releaseRepository, tag);
        const release = Option.isSome(existing)
          ? existing.value
          : Schema.decodeUnknownSync(PublishedRelease)(
              yield* api("draft", [
                "-X",
                "POST",
                `repos/${destination.releaseRepository}/releases`,
                "-f",
                `tag_name=${tag}`,
                "-f",
                `name=Executor ${version}`,
                "-f",
                `target_commitish=${exported}`,
                "-F",
                "draft=true",
                "-F",
                `prerelease=${names.prerelease}`,
                "-f",
                "make_latest=false",
                "-f",
                `body=${request.releaseNotes}`,
              ]),
            );
        const sumsFile = path.join(request.work, "SHA256SUMS");
        yield* fs.writeFileString(sumsFile, sumsText).pipe(Effect.orDie);
        const wanted = [
          ...assetFiles.map((file) => ({
            name: file.path,
            bytes: file.bytes,
            file: path.join(request.assets, file.path),
          })),
          { name: "SHA256SUMS", bytes: Buffer.byteLength(sumsText), file: sumsFile },
        ];
        let uploaded = 0;
        let kept = 0;
        yield* Effect.forEach(
          wanted,
          (asset) =>
            Effect.gen(function* () {
              const present = release.assets.find((entry) => entry.name === asset.name);
              if (
                present !== undefined &&
                present.state === "uploaded" &&
                present.size === asset.bytes
              ) {
                kept += 1;
                return;
              }
              if (present !== undefined) {
                if (!release.draft)
                  return yield* new PublishFailed({
                    step: "draft",
                    reason: `${asset.name} on the published release ${tag} differs from this build; published assets are never replaced`,
                  });
                yield* api("draft", [
                  "-X",
                  "DELETE",
                  `repos/${destination.releaseRepository}/releases/assets/${present.id}`,
                ]);
              }
              yield* must("draft", "gh", [
                "release",
                "upload",
                tag,
                asset.file,
                "--repo",
                destination.releaseRepository,
              ]);
              uploaded += 1;
            }),
          { concurrency: 6 },
        );
        return `${release.draft ? "draft" : "published"} release ${tag}: ${uploaded} uploaded, ${kept} already there`;
      }),
    );

    yield* step(
      "image",
      Effect.gen(function* () {
        const pushed = yield* Effect.forEach(
          imageArchitectures,
          (architecture) =>
            Effect.gen(function* () {
              const archive = request.images[architecture];
              if (archive === undefined)
                return yield* new PublishFailed({
                  step: "image",
                  reason: `no image archive for ${architecture}`,
                });
              const reference = `${destination.image}:${version}-${dockerArch(architecture)}`;
              yield* must("image", "skopeo", [
                "copy",
                "--quiet",
                "--all",
                `oci-archive:${archive}`,
                `docker://${reference}`,
              ]);
              return reference;
            }),
          { concurrency: 2 },
        );
        yield* must("image", "docker", [
          "buildx",
          "imagetools",
          "create",
          "--tag",
          `${destination.image}:${version}`,
          ...pushed,
        ]);
        const reported = yield* imageVersionOf(`${destination.image}:${version}`);
        return `${destination.image}:${version} = ${pushed.join(" + ")} (reports ${reported ?? "no version"})`;
      }),
    );

    yield* step(
      "release",
      Effect.gen(function* () {
        const existing = yield* findRelease("draft", destination.releaseRepository, tag);
        if (Option.isNone(existing))
          return yield* new PublishFailed({ step: "release", reason: `the draft ${tag} vanished` });
        const missing = [...assetFiles.map((file) => file.path), "SHA256SUMS"].filter(
          (name) =>
            !existing.value.assets.some(
              (asset) => asset.name === name && asset.state === "uploaded",
            ),
        );
        if (missing.length > 0)
          return yield* new PublishFailed({
            step: "release",
            reason: `the draft lacks ${missing.join(", ")}; it stays a draft`,
          });
        const githubLatest = readIfThere("release", [
          `repos/${destination.releaseRepository}/releases/latest`,
          "--jq",
          ".tag_name",
        ]).pipe(Effect.map((found) => found?.trim()));
        const latestBefore = channel === "latest" ? yield* githubLatest : undefined;
        if (existing.value.draft)
          yield* api("release", [
            "-X",
            "PATCH",
            `repos/${destination.releaseRepository}/releases/${existing.value.id}`,
            "-F",
            "draft=false",
            "-F",
            `prerelease=${names.prerelease}`,
            "-f",
            "make_latest=false",
          ]);
        const latestAfter = channel === "latest" ? yield* githubLatest : undefined;
        if (latestAfter === tag)
          return yield* new PublishFailed({
            step: "release",
            reason: `GitHub's Latest release is now ${tag}; Executor 1 reads it for its updates. Mark the newest Executor 1 release as latest again${latestBefore === undefined || latestBefore === tag ? "" : ` (gh release edit ${latestBefore} --latest --repo ${destination.releaseRepository})`}, then re-run this job`,
          });
        const served = yield* must("release", "gh", [
          "release",
          "download",
          tag,
          "--repo",
          destination.releaseRepository,
          "--pattern",
          "SHA256SUMS",
          "--output",
          "-",
        ]);
        if (served !== sumsText)
          return yield* new PublishFailed({
            step: "release",
            reason: "the served SHA256SUMS differs",
          });
        const released = yield* refOf(destination.releaseRepository, `tags/${tag}`);
        if (released !== exported)
          return yield* new PublishFailed({
            step: "release",
            reason: `${tag} names ${released ?? "nothing"}, not the export ${exported}`,
          });
        yield* surface(
          "GitHub Release with every archive and installer",
          `${tag} published, SHA256SUMS served`,
        );
        return `${tag} is published with ${existing.value.assets.length} assets`;
      }),
    );

    yield* step(
      "npm",
      Effect.gen(function* () {
        const launcher = [...publishedFiles(manifest).values()].find(
          (file) => file.role === "npm-package",
        );
        if (launcher === undefined)
          return yield* new PublishFailed({ step: "npm", reason: "no launcher" });
        const tarball = path.join(request.assets, launcher.path);
        const integrity = `sha512-${createHash("sha512")
          .update(yield* fs.readFile(tarball).pipe(Effect.orDie))
          .digest("base64")}`;
        const registry = destination.npmRegistry;
        const existing = yield* shell("npm", [
          "view",
          `executor@${version}`,
          "dist.integrity",
          "--registry",
          registry,
        ]);
        if (existing.code === 0 && existing.stdout.trim() !== "") {
          if (existing.stdout.trim() !== integrity)
            return yield* new PublishFailed({
              step: "npm",
              reason: `${registry} already holds executor@${version} with another archive; this release needs another version`,
            });
        } else {
          const current = (yield* npmTags)(names.npm);
          if (newer(current))
            return yield* new PublishFailed({
              step: "npm",
              reason: `npm's ${names.npm} names ${current}, newer than ${version}`,
            });
          yield* npmPublish({
            name: "executor",
            version,
            tag: names.npm,
            integrity,
            registry,
            target: tarball,
            args: ["--ignore-scripts", ...(destination.npmPublishes ? ["--access", "public"] : [])],
            env: {},
            storedToken: "NODE_AUTH_TOKEN",
          }).pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, processes),
            Effect.mapError((error) => new PublishFailed({ step: "npm", reason: error.reason })),
          );
        }
        for (let attempt = 0; attempt < 60; attempt += 1) {
          const tags = yield* shell("npm", [
            "view",
            "executor",
            "dist-tags",
            "--json",
            "--registry",
            registry,
          ]);
          if (
            new RegExp(`"${names.npm}":\\s*"${version.replaceAll(".", "\\.")}"`, "u").test(
              tags.stdout,
            )
          ) {
            yield* surface("npm launcher", `${registry} executor@${names.npm} = ${version}`);
            stableOnNpm = /"latest":\s*"(2\.[^"]+)"/u.exec(tags.stdout)?.[1];
            for (const wanted of moved)
              if (wanted !== channel) {
                yield* ensureHeld("npm");
                yield* moveNpmTag(releaseChannels[wanted].npm);
                alsoNamed.push(`npm ${releaseChannels[wanted].npm}`);
              }
            return `executor@${version} on ${registry} with integrity ${integrity.slice(0, 20)}…`;
          }
          yield* Effect.sleep(Duration.seconds(5));
        }
        return yield* new PublishFailed({
          step: "npm",
          reason: `executor@${names.npm} did not name ${version} within 5 minutes`,
        });
      }),
    );

    yield* step(
      "homebrew",
      Effect.gen(function* () {
        const current = yield* readTap;
        for (const wanted of moved)
          if (newer(current[wanted]))
            return yield* new PublishFailed({
              step: "homebrew",
              reason: `the formula ${releaseChannels[wanted].formula} names ${current[wanted]}, newer than ${version}`,
            });
        const written: Array<Channel> = [];
        for (const wanted of moved) {
          const formula = homebrewFormula(version, sumsText, wanted);
          if (formula.value === undefined)
            return yield* new PublishFailed({
              step: "homebrew",
              reason: formula.problems.join("; "),
            });
          const file = path.join(tapDirectory, formulaPath(version, wanted));
          const before = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
          if (before === formula.value) continue;
          yield* fs.makeDirectory(path.dirname(file), { recursive: true }).pipe(Effect.orDie);
          yield* fs.writeFileString(file, formula.value).pipe(Effect.orDie);
          written.push(wanted);
        }
        if (written.length === 0) {
          yield* surface(
            "Homebrew formula",
            `${destination.tapRepository}@${destination.tapBranch} already names ${version}`,
          );
          return "the formula already names this release";
        }
        const files = written.map((wanted) => formulaPath(version, wanted));
        const identity = [
          "-c",
          "user.name=executor-release",
          "-c",
          "user.email=release@executor.sh",
        ];
        yield* must("homebrew", "git", ["-C", tapDirectory, "add", ...files]);
        yield* must("homebrew", "git", [
          "-C",
          tapDirectory,
          ...identity,
          "commit",
          "--quiet",
          "-m",
          `${written.map((wanted) => releaseChannels[wanted].formula).join(" and ")} ${version}`,
        ]);
        yield* must("homebrew", "git", [
          "-C",
          tapDirectory,
          "push",
          "--quiet",
          "origin",
          `HEAD:refs/heads/${destination.tapBranch}`,
        ]);
        yield* surface(
          "Homebrew formula",
          `${destination.tapRepository}@${destination.tapBranch} ${files.join(" and ")} = ${version}`,
        );
        return `${files.join(" and ")} ${files.length === 1 ? "names" : "name"} ${version}`;
      }),
    );

    yield* step(
      "image-channel",
      Effect.gen(function* () {
        const tags = moved.map((wanted) => releaseChannels[wanted].image);
        for (const tag of tags) {
          const current = yield* imageVersionOf(`${destination.image}:${tag}`);
          if (newer(current))
            return yield* new PublishFailed({
              step: "image-channel",
              reason: `${destination.image}:${tag} is ${current}`,
            });
          yield* must("image-channel", "docker", [
            "buildx",
            "imagetools",
            "create",
            "--tag",
            `${destination.image}:${tag}`,
            `${destination.image}:${version}`,
          ]);
          const reported = yield* imageVersionOf(`${destination.image}:${tag}`);
          if (reported !== version)
            return yield* new PublishFailed({
              step: "image-channel",
              reason: `:${tag} reports ${reported}`,
            });
        }
        const listed = tags.map((tag) => `:${tag}`).join(" and ");
        yield* surface(
          "self-host image tags",
          `${destination.image}:${version} and ${listed} report ${version}`,
        );
        return `${destination.image}${listed} ${tags.length === 1 ? "names" : "name"} ${version}`;
      }),
    );

    yield* step(
      "feed",
      Effect.gen(function* () {
        const current = yield* feedCurrent;
        const movedFeed = new Set(moved.flatMap((wanted) => [...feedNamesOf(wanted)]));
        for (const [name, published] of Object.entries(current.versions))
          if (movedFeed.has(name) && newer(published))
            return yield* new PublishFailed({
              step: "feed",
              reason: `${name} names ${published}, newer than ${version}`,
            });
        const files = feedFiles({
          manifest,
          releaseDate: yield* now,
          notes: request.feedNotes,
          channels: moved,
        });
        if (files.value === undefined)
          return yield* new PublishFailed({ step: "feed", reason: files.problems.join("; ") });
        if (Option.isNone(current.release))
          yield* api("feed", [
            "-X",
            "POST",
            `repos/${destination.feedRepository}/releases`,
            "-f",
            `tag_name=${destination.feedTag}`,
            "-f",
            "name=Executor 2 desktop updates",
            "-f",
            `target_commitish=${exported}`,
            "-F",
            "prerelease=true",
            "-f",
            "make_latest=false",
            "-f",
            "body=The desktop app's update feed. Not a release.",
          ]);
        const directory = path.join(request.work, "feed");
        yield* fs.makeDirectory(directory, { recursive: true }).pipe(Effect.orDie);
        const written: Array<string> = [];
        for (const [name, content] of Object.entries(files.value)) {
          if (current.versions[name] === version) continue;
          yield* fs.writeFileString(path.join(directory, name), content).pipe(Effect.orDie);
          written.push(path.join(directory, name));
        }
        if (written.length > 0)
          yield* must("feed", "gh", [
            "release",
            "upload",
            destination.feedTag,
            ...written,
            "--clobber",
            "--repo",
            destination.feedRepository,
          ]);
        const after = yield* feedCurrent;
        const stale = Object.keys(files.value).filter((name) => after.versions[name] !== version);
        if (stale.length > 0)
          return yield* new PublishFailed({
            step: "feed",
            reason: `${stale.join(", ")} do not name ${version} after upload`,
          });
        yield* surface(
          "desktop update feed",
          `${Object.keys(files.value).join(", ")} name ${version}`,
        );
        return `${Object.keys(files.value).length} feed files name ${version}`;
      }),
    );

    yield* step(
      "docs",
      Effect.gen(function* () {
        const docs = destination.docs;
        if (docs.kind === "none") {
          unmeasured.push({ surface: docsSurface, why: docs.why });
          return `not measured: ${docs.why}`;
        }
        if (isPreview(version) && stableOnNpm !== undefined) {
          const why = `The docs name the stable release, ${stableOnNpm}, not a beta.`;
          unmeasured.push({ surface: docsSurface, why });
          return `not measured: ${why}`;
        }
        for (let attempt = 1; attempt <= 90; attempt += 1) {
          const page = yield* shell("curl", [
            "-fsS",
            "--max-time",
            "15",
            `${docs.url}?release=${version}`,
          ]);
          if (page.code === 0 && page.stdout.includes(version)) {
            yield* surface(docsSurface, `${docs.url} names ${version}`);
            return `${docs.url} names ${version}`;
          }
          yield* Effect.sleep(Duration.seconds(10));
        }
        const why = `${docs.url} did not name ${version} within 15 minutes of the other surfaces`;
        unmeasured.push({ surface: docsSurface, why });
        return why;
      }),
    );

    yield* writeReport();
    return { phases, surfaces, retries, unmeasured };
  });
