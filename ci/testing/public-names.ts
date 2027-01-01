import { basename, dirname, join } from "node:path";
import { Effect, FileSystem, Schema, Sink, Stream } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { TestClock } from "effect/testing";
import { ProductManifest } from "../src/contracts/products.ts";
import { publicExportExcludeFile } from "../src/contracts/public-export.ts";
import { destinations } from "../src/contracts/release.ts";
import { patience } from "../src/implementation/patient.ts";
import { expectedAssets, formulaVersion } from "../src/implementation/publication.ts";
import { publisher } from "../src/implementation/publish.ts";
import { targets } from "../src/implementation/targets.ts";

const destination = destinations.public;
const commit = "c".repeat(40);

interface Asset {
  readonly id: number;
  readonly name: string;
  readonly size: number;
  readonly state: "uploaded";
  readonly text: string;
}
interface Release {
  readonly id: number;
  readonly tag_name: string;
  readonly target: string;
  draft: boolean;
  prerelease: boolean;
  assets: ReadonlyArray<Asset>;
}

const manifestOf = (version: string) => {
  const file = (path: string) => ({
    kind: "file",
    path,
    role: path === `executor-${version}.tgz` ? "npm-package" : "release-asset",
    bytes: 1,
    sha256: "a".repeat(64),
    sha512: `${"a".repeat(86)}==`,
  });
  const product = {
    key: "b".repeat(64),
    versioned: true,
    finish: "final",
    inputs: [],
    outcome: "built",
    seconds: 1,
    builtOn: "a-runner",
  };
  return Schema.decodeUnknownSync(ProductManifest)({
    format: 1,
    commit,
    tree: "clean",
    version,
    seconds: 1,
    missing: [],
    products: [
      {
        ...product,
        id: "assets",
        target: "neutral",
        files: expectedAssets(version).map(file),
      },
      ...targets.map((target) => ({
        ...product,
        id: `desktop@${target.name}`,
        target: target.name,
        files: [],
        details: { "update files": "[]" },
      })),
    ],
  });
};

const timePasses = TestClock.withLive(Effect.sleep("1 millis")).pipe(
  Effect.andThen(TestClock.adjust("1 second")),
  Effect.forever,
);

const optionValues = (args: ReadonlyArray<string>, names: ReadonlyArray<string>) =>
  args.flatMap((arg, index) => {
    if (names.includes(args[index - 1] ?? "")) return [arg];
    const name = names.find((option) => arg.startsWith(`${option}=`));
    return name === undefined ? [] : [arg.slice(name.length + 1)];
  });

const stampedSource = (version: string) => ({
  "apps/cli/package.json": `{\n  "name": "executor",\n  "version": "${version}"\n}\n`,
  "bun.lock": `{\n    "apps/cli": {\n      "name": "executor",\n      "version": "${version}",\n    },\n}\n`,
});

export const publicNames = (before: {
  readonly npm: Readonly<Record<string, string>>;
  readonly image: Readonly<Record<string, string>>;
  readonly formula: Readonly<Record<string, string>>;
  readonly githubLatest: string;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "public-names-" });
    const npm = new Map(Object.entries(before.npm));
    const images = new Map(Object.entries(before.image));
    const formulas = new Map(Object.entries(before.formula));
    const releases: Array<Release> = [];
    const refs = new Map<string, string>();
    const commits = new Map<string, { readonly message: string; readonly version: string }>();
    let githubLatest = before.githubLatest;
    let publishing = "";
    let fetched = "";
    let ids = 0;

    const imageTag = (reference: string) => reference.slice(reference.lastIndexOf(":") + 1);
    const shown = ({ id, draft, tag_name, assets }: Release) => ({ id, draft, tag_name, assets });
    const missing = (line: string) => Effect.fail(`HTTP 404: Not Found (${line})`);
    const json = (value: unknown) => Effect.succeed(JSON.stringify(value));
    const known = <A>(value: A | undefined, line: string): Effect.Effect<A, string> =>
      value === undefined ? missing(line) : Effect.succeed(value);

    const fieldsOf = (args: ReadonlyArray<string>) =>
      new Map(
        args.flatMap((arg, index) => {
          const flag = args[index - 1];
          const at = arg.indexOf("=");
          return flag === "-f" || flag === "-F" ? [[arg.slice(0, at), arg.slice(at + 1)]] : [];
        }),
      );
    const change = (release: Release, fields: ReadonlyMap<string, string>) => {
      release.draft = fields.get("draft") === "true";
      release.prerelease = fields.get("prerelease") === "true";
      if (release.draft) return;
      refs.set(`tags/${release.tag_name}`, release.target);
      if (!release.prerelease && fields.get("make_latest") !== "false")
        githubLatest = release.tag_name;
    };

    const github = (args: ReadonlyArray<string>, line: string) => {
      const [, rest = ""] =
        /^repos\/[^/]+\/[^/]+\/(.+)$/u.exec(args.find((arg) => arg.startsWith("repos/")) ?? "") ??
        [];
      if (rest === "releases/latest") return Effect.succeed(`${githubLatest}\n`);
      if (rest.startsWith("releases?")) return json([releases.map(shown)]);
      if (rest === "releases") {
        const fields = fieldsOf(args);
        const release: Release = {
          id: (ids += 1),
          tag_name: fields.get("tag_name") ?? "",
          target: fields.get("target_commitish") ?? "",
          draft: true,
          prerelease: true,
          assets: [],
        };
        releases.push(release);
        change(release, fields);
        return json(shown(release));
      }
      if (rest.startsWith("releases/assets/"))
        return known(
          releases.flatMap(({ assets }) => assets).find(({ id }) => rest.endsWith(`/${id}`))?.text,
          line,
        );
      const patched = releases.find(({ id }) => rest === `releases/${id}`);
      if (patched !== undefined) {
        change(patched, fieldsOf(args));
        return json(shown(patched));
      }
      if (rest.startsWith("git/ref/"))
        return known(refs.get(rest.slice("git/ref/".length)), line).pipe(
          Effect.flatMap((sha) => json({ object: { sha } })),
        );
      const sha = /[0-9a-f]{40}$/u.exec(rest)?.[0] ?? "";
      return known(commits.get(sha), line).pipe(
        Effect.flatMap(({ message, version }) =>
          rest.startsWith("contents/")
            ? Effect.succeed(stampedSource(version)["apps/cli/package.json"])
            : json({ sha, message, tree: { sha: "e".repeat(40) } }),
        ),
      );
    };

    const upload = (args: ReadonlyArray<string>, line: string) =>
      Effect.gen(function* () {
        const release = yield* known(
          releases.find(({ tag_name }) => tag_name === args[2]),
          line,
        );
        const files = args.slice(3).filter((arg) => arg.startsWith(scratch));
        for (const file of files) {
          const name = basename(file);
          const isRead = name === "SHA256SUMS" || name.endsWith(".yml");
          const text = isRead ? yield* fs.readFileString(file).pipe(Effect.orDie) : "";
          release.assets = [
            ...release.assets.filter((asset) => asset.name !== name),
            { id: (ids += 1), name, size: 1, state: "uploaded", text },
          ];
        }
        return "";
      });

    const tap = join(scratch, "work", "tap");
    const git = (args: ReadonlyArray<string>, line: string) =>
      Effect.gen(function* () {
        const source = stampedSource(publishing);
        if (args[0] === "clone") {
          yield* fs.makeDirectory(join(tap, "Formula"), { recursive: true });
          for (const [name, version] of formulas)
            yield* fs.writeFileString(
              join(tap, "Formula", `${name}.rb`),
              `  version "${version}"\n`,
            );
          return "";
        }
        if (args.includes(tap)) {
          if (!args.includes("push")) return "";
          for (const file of yield* fs.readDirectory(join(tap, "Formula"))) {
            const version = formulaVersion(yield* fs.readFileString(join(tap, "Formula", file)));
            formulas.set(basename(file, ".rb"), version ?? "none");
          }
          return "";
        }
        if (args.includes("ls-tree"))
          return Object.keys(source)
            .map((path) => `100644 blob ${"d".repeat(40)}\t${path}\0`)
            .join("");
        const [, shownFile] = args.at(-1)?.split(":") ?? [];
        if (args.includes("show"))
          return yield* known(source[shownFile as keyof typeof source], line);
        if (args.includes("hash-object")) return `${"d".repeat(40)}\n`;
        if (args.includes("write-tree")) return `${"e".repeat(40)}\n`;
        if (args.includes("log")) return "Someone\0someone@example.com\x002027-01-01T00:00:00Z\n";
        if (args.includes("commit-tree")) {
          const sha = String(commits.size + 1).padStart(40, "0");
          commits.set(sha, { message: args.at(-1) ?? "", version: publishing });
          return `${sha}\n`;
        }
        if (args.includes("fetch"))
          fetched = refs.get(args.at(-1)?.slice("refs/".length) ?? "") ?? "";
        if (args.includes("rev-parse")) return `${fetched}\n`;
        if (args.includes("push")) {
          const [sha = "", ref = ""] = args.at(-1)?.split(":refs/") ?? [];
          refs.set(ref, sha);
        }
        return "";
      }).pipe(Effect.catchTag("PlatformError", Effect.die));

    const npmCommand = (args: ReadonlyArray<string>, line: string) => {
      const [version = ""] = /\d+\.\d+\.\d+(?:-beta\.\d+)?/u.exec(basename(args[1] ?? "")) ?? [];
      if (args[0] === "publish") {
        npm.set(optionValues(args, ["--tag"]).at(-1) ?? "latest", version);
        return Effect.succeed("");
      }
      if (args[0] === "dist-tag") {
        npm.set(args[3] ?? "", args[2]?.slice("executor@".length) ?? "");
        return Effect.succeed("");
      }
      if (args[2] === "dist-tags") return Effect.succeed(JSON.stringify(Object.fromEntries(npm)));
      return missing(line);
    };

    const docker = (args: ReadonlyArray<string>, line: string) => {
      if (args[2] === "inspect")
        return known(images.get(imageTag(args[3] ?? "")), line).pipe(
          Effect.map((version) => `{"Env":["EXECUTOR_BUILD_VERSION=${version}"]}`),
        );
      for (const reference of optionValues(args, ["--tag", "-t"]))
        images.set(imageTag(reference), publishing);
      return Effect.succeed("");
    };

    const answer = (command: string, args: ReadonlyArray<string>) => {
      const line = [command, ...args].join(" ");
      if (command === "git") return git(args, line);
      if (command === "npm") return npmCommand(args, line);
      if (command === "docker") return docker(args, line);
      if (command === "curl") return Effect.succeed(args.at(-1) ?? "");
      if (command === "sh") return Effect.succeed("");
      if (command === "skopeo") {
        images.set(imageTag(args.at(-1) ?? ""), publishing);
        return Effect.succeed("");
      }
      if (command === "gh" && args[0] === "api") return github(args, line);
      if (command === "gh" && args[1] === "upload") return upload(args, line);
      if (command === "gh" && args[1] === "download")
        return known(
          releases
            .find(({ tag_name }) => tag_name === args[2])
            ?.assets.find(({ name }) => name === "SHA256SUMS")?.text,
          line,
        );
      return Effect.die(new Error(`nothing answers: ${line}`));
    };

    const commands = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        const [name, args] =
          command._tag === "StandardCommand"
            ? [command.command, command.args.map(String)]
            : ["", []];
        const result = yield* answer(name, args).pipe(
          Effect.map((stdout) => ({ code: 0, stdout, stderr: "" })),
          Effect.catch((stderr) => Effect.succeed({ code: 1, stdout: "", stderr })),
        );
        const encoded = (text: string) => Stream.make(new TextEncoder().encode(text));
        const code = ChildProcessSpawner.ExitCode(result.code);
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.succeed(code),
          exitStatus: Effect.succeed({ _tag: "Exited", code }),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: encoded(result.stdout),
          stderr: encoded(result.stderr),
          all: encoded(result.stdout + result.stderr),
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        });
      }),
    );

    const all = () =>
      Object.fromEntries([
        ...[...npm].map(([tag, version]) => [`npm ${tag}`, version] as const),
        ...[...images]
          .filter(([tag]) => !/^\d+\.\d+\.\d+/u.test(tag))
          .map(([tag, version]) => [`image ${tag}`, version] as const),
        ...[...formulas].map(([name, version]) => [`formula ${name}`, version] as const),
        ...releases
          .filter(({ tag_name }) => tag_name === destination.feedTag)
          .flatMap(({ assets }) => assets)
          .map(
            ({ name, text }) => [`feed ${name}`, /"version": "([^"]+)"/u.exec(text)?.[1]] as const,
          ),
        ["GitHub latest release", githubLatest],
      ]);

    const publish = (version: string) =>
      Effect.gen(function* () {
        publishing = version;
        const assets = join(scratch, "assets");
        const excluded = join(scratch, publicExportExcludeFile);
        yield* fs.makeDirectory(dirname(excluded), { recursive: true });
        yield* fs.writeFileString(excluded, "");
        yield* fs.makeDirectory(assets, { recursive: true });
        yield* fs.makeDirectory(join(scratch, "work"), { recursive: true });
        yield* fs.writeFileString(join(assets, `executor-${version}.tgz`), version);
        return yield* publisher({
          root: scratch,
          destination,
          manifest: manifestOf(version),
          assets,
          images: { "linux-x64": "x64.tar", "linux-arm64": "arm64.tar" },
          commit,
          work: join(scratch, "work"),
          interruptAfter: undefined,
          releaseNotes: "Notes",
          feedNotes: undefined,
          claim: Effect.void,
          held: Effect.succeed(true),
          patience: patience(0),
        }).pipe(
          Effect.as("published"),
          Effect.catchTag("PublishFailed", (error) => Effect.succeed(error.message)),
          Effect.raceFirst(timePasses),
        );
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, commands));

    const fullReleases = () =>
      releases.flatMap(({ draft, prerelease, tag_name }) =>
        draft || prerelease ? [] : [tag_name],
      );

    return { publish, all, fullReleases };
  });
