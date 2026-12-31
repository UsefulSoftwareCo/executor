import { spawn } from "node:child_process";
import { openSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Console, Duration, Effect, FileSystem, Layer, Option, Path, Schema, Stream } from "effect";
import { Command, Flag } from "effect/cli";
import { FetchHttpClient } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { objectKey, storePrefixes } from "../contracts/product-store.ts";
import { channelOf } from "../contracts/release-channels.ts";
import { failedChecks, previousOnChannel } from "../contracts/release-rules.ts";
import { ForgeFailed, patientCommand } from "../implementation/forge.ts";
import { hideSignIns } from "../implementation/hidden.ts";
import { jobPatience, publishWaitMinutes } from "../implementation/patient.ts";
import { DestinationName, destinations, rehearsalMirror } from "../contracts/release.ts";
import { remoteClient } from "../implementation/store-remote.ts";
import { evidencePlan, verifier, type VerifyPlatform } from "../implementation/verify.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url)).replace(/[\\/]$/u, "");
const destinationFlag = Flag.Literals("destination", ["public", "rehearsal"]).pipe(
  Flag.withDefault("rehearsal"),
);
const tarProgram = process.platform === "win32" ? "/c/Windows/System32/tar.exe" : "tar";
const destinationOf = (name: string) =>
  destinations[Schema.decodeUnknownSync(DestinationName)(name)];

const sh = (script: string, seconds = 300) =>
  Effect.scoped(
    Effect.gen(function* () {
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const child = yield* processes.spawn(
        ChildProcess.make(process.platform === "win32" ? "bash" : "/bin/bash", ["-c", script], {
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        }),
      );
      const [text, code] = yield* Effect.all(
        [child.all.pipe(Stream.decodeText(), Stream.mkString), child.exitCode],
        {
          concurrency: "unbounded",
        },
      );
      return { text, code: Number(code) };
    }),
  ).pipe(
    Effect.mapError((error) => new ForgeFailed({ reason: hideSignIns(error.message) })),
    Effect.timeoutOrElse({
      duration: Duration.seconds(seconds),
      orElse: () => Effect.succeed({ text: `no answer within ${seconds} s`, code: 124 }),
    }),
  );

const detached = (command: string, args: ReadonlyArray<string>, cwd: string, log: string) =>
  Effect.sync(() => {
    const output = openSync(log, "a");
    const child = spawn(command, [...args], {
      cwd,
      detached: true,
      stdio: ["ignore", output, output],
      shell: process.platform === "win32",
    });
    child.unref();
    return child.pid ?? 0;
  });

const waitingInJob = jobPatience(publishWaitMinutes, process.env.RUNNER_TEMP);

const must = (script: string, seconds = 300, shown = script) =>
  sh(script, seconds).pipe(
    Effect.flatMap((result) =>
      result.code === 0
        ? Effect.succeed(result.text)
        : Effect.die(
            new Error(
              `${hideSignIns(shown).slice(0, 200)} exited ${result.code}: ${hideSignIns(result.text).slice(-800)}`,
            ),
          ),
    ),
  );

const registryCommand = Command.make(
  "registry",
  {
    storage: Flag.String("storage"),
    restore: Flag.String("restore").pipe(Flag.optional),
    save: Flag.String("save").pipe(Flag.optional),
  },
  (options) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const store = yield* remoteClient.pipe(Effect.provide(FetchHttpClient.layer));
      const archive = path.join(path.dirname(options.storage), "npm-storage.tar");
      if (Option.isSome(options.save)) {
        yield* must(`${tarProgram} -cf '${archive}' -C '${options.storage}' .`);
        yield* store.upload(
          objectKey(`${storePrefixes.rehearsals}runs/${options.save.value}/npm-storage.tar`),
          archive,
        );
        yield* Console.log(`saved the registry's storage for run ${options.save.value}`);
        return;
      }
      yield* fs.makeDirectory(path.join(options.storage, "data"), { recursive: true });
      if (Option.isSome(options.restore)) {
        const found = yield* store.download(
          objectKey(`${storePrefixes.rehearsals}runs/${options.restore.value}/npm-storage.tar`),
          archive,
        );
        if (!found)
          return yield* Effect.die(
            new Error(`run ${options.restore.value} saved no registry storage`),
          );
        yield* must(`${tarProgram} -xf '${archive}' -C '${options.storage}'`);
      }
      yield* fs.writeFileString(
        path.join(options.storage, "config.yaml"),
        [
          `storage: ${path.join(options.storage, "data").replaceAll("\\", "/")}`,
          "auth:",
          "  htpasswd:",
          `    file: ${path.join(options.storage, "htpasswd").replaceAll("\\", "/")}`,
          "    max_users: 10",
          "uplinks: {}",
          "packages:",
          "  '**':",
          "    access: $all",
          "    publish: $authenticated",
          "log: { type: stdout, format: pretty, level: warn }",
          "",
        ].join("\n"),
      );
      const registryPid = yield* detached(
        "npx",
        [
          "--yes",
          "verdaccio@6.1.6",
          "--config",
          path.join(options.storage, "config.yaml"),
          "--listen",
          "127.0.0.1:4873",
        ],
        options.storage,
        path.join(options.storage, "verdaccio.log"),
      );
      yield* Console.log(`started the registry (pid ${registryPid})`);
      yield* must(
        `for i in $(seq 1 90); do curl -fsS http://127.0.0.1:4873/-/ping >/dev/null 2>&1 && exit 0; sleep 1; done; cat '${path.join(options.storage, "verdaccio.log")}'; exit 1`,
        120,
      );
      const created = yield* must(
        `curl -fsS -X PUT -H 'content-type: application/json' -d '{"name":"rehearsal","password":"rehearsal-only"}' http://127.0.0.1:4873/-/user/org.couchdb.user:rehearsal || curl -fsS -X PUT -H 'content-type: application/json' -d '{"name":"rehearsal","password":"rehearsal-only"}' -u rehearsal:rehearsal-only http://127.0.0.1:4873/-/user/org.couchdb.user:rehearsal`,
      );
      const token = /"token"\s*:\s*"([^"]+)"/u.exec(created)?.[1];
      if (token === undefined)
        return yield* Effect.die(new Error("the rehearsal registry gave no token"));
      yield* must(
        `npm config set //127.0.0.1:4873/:_authToken '${token}' 2>/dev/null`,
        300,
        "saving the rehearsal registry's sign-in",
      );
      yield* Console.log("the rehearsal npm registry answers at http://127.0.0.1:4873");
    }),
).pipe(Command.withDescription("Start the rehearsal's npm registry inside this job"));

const Release = Schema.Struct({ tag_name: Schema.String, draft: Schema.Boolean });

const mirrorCommand = Command.make(
  "mirror",
  {
    destination: destinationFlag,
    version: Flag.String("version"),
    root: Flag.String("root"),
    platforms: Flag.String("patterns").pipe(Flag.withDefault("*")),
  },
  (options) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const destination = destinationOf(options.destination);
      const patience = yield* waitingInJob;
      const gh = (args: ReadonlyArray<string>, doing: string) =>
        patientCommand({ command: "gh", args, doing, patience, seconds: 900 });
      const releases = ["api", `repos/${destination.releaseRepository}/releases?per_page=100`];
      const listed =
        channelOf(options.version) === "beta"
          ? Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Release)))(
              yield* gh(releases, "listing the releases"),
            )
          : Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.Array(Release))))(
              yield* gh([...releases, "--paginate", "--slurp"], "listing the releases"),
            ).flat();
      const prefix = destination.releaseTag("");
      const published = listed
        .filter((release) => !release.draft && release.tag_name.startsWith(prefix))
        .map((release) => release.tag_name.slice(prefix.length))
        .filter((version) => /^\d+\.\d+\.\d+(?:-beta\.\d+)?$/u.test(version));
      const previous = previousOnChannel(options.version, published);
      const download = path.join(options.root, "download");
      for (const tag of [
        destination.releaseTag(options.version),
        ...(previous === undefined ? [] : [destination.releaseTag(previous)]),
        destination.feedTag,
      ]) {
        const directory = path.join(download, tag);
        yield* fs.makeDirectory(directory, { recursive: true });
        const patterns = tag === destination.feedTag ? ["*.yml"] : options.platforms.split(",");
        yield* gh(
          [
            "release",
            "download",
            tag,
            "--repo",
            destination.releaseRepository,
            "--dir",
            directory,
            "--skip-existing",
            ...patterns.flatMap((pattern) => ["--pattern", pattern]),
          ],
          `downloading the files of ${tag}`,
        );
      }
      const alias = path.join(download, `executor@${options.version}`);
      yield* fs.makeDirectory(alias, { recursive: true });
      for (const name of yield* fs.readDirectory(
        path.join(download, destination.releaseTag(options.version)),
      ))
        if (name.endsWith(".tgz") || name === "SHA256SUMS")
          yield* fs.copyFile(
            path.join(download, destination.releaseTag(options.version), name),
            path.join(alias, name),
          );
      const python = process.platform === "win32" ? "python" : "python3";
      const mirrorPid = yield* detached(
        python,
        ["-m", "http.server", "47123", "--bind", "127.0.0.1", "--directory", options.root],
        options.root,
        path.join(options.root, "..", "mirror.log"),
      );
      yield* Console.log(`started the mirror (pid ${mirrorPid})`);
      yield* must(
        `for i in $(seq 1 30); do curl -fsS -o /dev/null ${rehearsalMirror}/download/ && exit 0; sleep 1; done; exit 1`,
        60,
      );
      yield* Console.log(
        `mirror at ${rehearsalMirror}: ${options.version}${previous === undefined ? "" : ` and ${previous}`} and the feed`,
      );
      const output = process.env.GITHUB_OUTPUT;
      if (output !== undefined)
        yield* fs.writeFileString(output, `previous=${previous ?? ""}\n`, { flag: "a" });
    }),
).pipe(
  Command.withDescription(
    "Serve a release's assets, the previous one's and the feed on 127.0.0.1:47123",
  ),
);

const platformFlag = Flag.Literals("platform", ["linux-x64", "linux-arm64", "darwin", "win32"]);

const runCommand = Command.make(
  "run",
  {
    destination: destinationFlag,
    platform: platformFlag,
    version: Flag.String("version"),
    previous: Flag.String("previous").pipe(Flag.withDefault("")),
    evidence: Flag.String("evidence"),
    work: Flag.String("work"),
  },
  (options) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* fs.makeDirectory(options.work, { recursive: true });
      const check = yield* verifier({
        patience: yield* waitingInJob,
        version: options.version,
        previous: options.previous === "" ? undefined : options.previous,
        destination: destinationOf(options.destination),
        mirror: rehearsalMirror,
        evidence: options.evidence,
        work: options.work,
        root,
      });
      const results = yield* check.run(options.platform as VerifyPlatform);
      yield* Console.log(
        `${results.filter(Boolean).length} of ${results.length} checks passed on ${options.platform}`,
      );
      const failure = failedChecks(options.platform, results);
      if (failure !== undefined) return yield* Effect.die(new Error(failure));
    }),
).pipe(
  Command.withDescription(
    "Install a release the way users do on this platform and capture the evidence",
  ),
);

const planCommand = Command.make(
  "plan",
  {
    evidence: Flag.String("evidence"),
    platforms: Flag.String("platforms").pipe(
      Flag.withDefault("linux-x64,linux-arm64,darwin,win32"),
    ),
  },
  (options) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.makeDirectory(options.evidence, { recursive: true });
      const platforms = options.platforms.split(",") as Array<VerifyPlatform>;
      yield* fs.writeFileString(
        path.join(options.evidence, "plan.json"),
        JSON.stringify(evidencePlan(platforms), null, 2),
      );
      yield* Console.log(`planned ${evidencePlan(platforms).items.length} items`);
    }),
).pipe(Command.withDescription("Write the proof plan for a release's verification"));

const evidenceCommand = Command.make(
  "evidence",
  {
    run: Flag.String("run"),
    directory: Flag.String("directory"),
    save: Flag.String("save").pipe(Flag.optional),
    load: Flag.String("load").pipe(Flag.optional),
    saveFile: Flag.String("save-file").pipe(Flag.optional),
  },
  (options) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const store = yield* remoteClient.pipe(Effect.provide(FetchHttpClient.layer));
      const key = (name: string) =>
        objectKey(`${storePrefixes.rehearsals}runs/${options.run}/evidence-${name}.tar`);
      yield* fs.makeDirectory(options.directory, { recursive: true });
      const archive = path.join(path.dirname(options.directory), `evidence-${Date.now()}.tar`);
      if (Option.isSome(options.save)) {
        yield* fs.makeDirectory(path.join(options.directory, "items"), { recursive: true });
        yield* must(`${tarProgram} -cf '${archive}' -C '${options.directory}' items`);
        yield* store.upload(key(options.save.value), archive);
        yield* Console.log(`saved the ${options.save.value} evidence`);
      }
      if (Option.isSome(options.saveFile)) {
        yield* store.upload(
          objectKey(`${storePrefixes.proofs}${options.run}/bundle.tar`),
          options.saveFile.value,
        );
        yield* Console.log(
          `saved the proof bundle as ${storePrefixes.proofs}${options.run}/bundle.tar`,
        );
      }
      if (Option.isSome(options.load))
        for (const name of options.load.value.split(",")) {
          const found = yield* store.download(key(name), archive);
          if (!found) {
            yield* Console.log(`no ${name} evidence was saved; its items stay not-run`);
            continue;
          }
          yield* must(`${tarProgram} -xf '${archive}' -C '${options.directory}'`);
          yield* Console.log(`loaded the ${name} evidence`);
        }
    }),
).pipe(
  Command.withDescription("Keep one platform's evidence in the store, or gather every platform's"),
);

const cli = Command.make("verify").pipe(
  Command.withDescription("Verify a release on each platform and collect proof"),
  Command.withSubcommands([
    registryCommand,
    mirrorCommand,
    runCommand,
    planCommand,
    evidenceCommand,
  ]),
);

NodeRuntime.runMain(
  Command.run(cli, { version: "1" }).pipe(
    Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)),
  ),
);
