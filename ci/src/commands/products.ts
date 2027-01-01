import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Console, Effect, FileSystem, Layer, Option, Path, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { ReleaseVersion } from "@executor-js/utils/release-version";
import { ProductId } from "../contracts/products.ts";
import { ProductStore, StoredProduct } from "../contracts/store.ts";
import type { Channel } from "../contracts/release-channels.ts";
import { channelsMoved } from "../contracts/release-rules.ts";
import {
  feedFiles,
  feedNamesOf,
  feedNotesOf,
  NotesHistoryJson,
  formulaPath,
  homebrewFormula,
  launcherRuntimes,
  sha256Sums,
} from "../implementation/publication.ts";
import {
  closure,
  decodeManifest,
  encodeManifest,
  plan,
  resolveKeys,
  runProducts,
} from "../implementation/engine.ts";
import { readSourceTree } from "../implementation/inputs.ts";
import { allRecipes } from "../implementation/registry.ts";
import { nextBeta, releasedVersions } from "../implementation/version.ts";
import { copyTree, localStore } from "../implementation/store-local.ts";
import { remoteStoreLayer } from "../implementation/store-remote.ts";
import { sharedProductStore } from "../contracts/product-store.ts";

const storeAt = (
  location: string,
): Layer.Layer<
  ProductStore,
  never,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
> =>
  location === sharedProductStore
    ? Layer.orDie(remoteStoreLayer)
    : Layer.orDie(localStore(location));

const root = fileURLToPath(new URL("../../../", import.meta.url)).replace(/[\\/]$/u, "");

const version = Flag.String("version").pipe(
  Flag.withDescription("The release version the products are stamped with, such as 2.0.0-beta.79"),
);
const products = Flag.String("product").pipe(
  Flag.withDescription("A product to build, with everything it needs; repeat for several"),
  Flag.atLeast(0),
);
const store = Flag.String("store").pipe(
  Flag.withDescription(
    `The product store: "${sharedProductStore}" for the shared store every release uses, or a directory`,
  ),
  Flag.withDefault(
    process.env.EXECUTOR_PRODUCT_STORE ?? `${homedir()}/.cache/executor-products/store`,
  ),
);
const work = Flag.String("work").pipe(
  Flag.withDescription("Where logs and fetched products go"),
  Flag.withDefault(`${root}/.local/products`),
);

class NotAVersion extends Schema.TaggedError<NotAVersion>()("NotAVersion", {
  value: Schema.String,
}) {
  override get message() {
    return `${this.value} is not a release version`;
  }
}

const decodeVersion = (value: string) =>
  Schema.decodeUnknownEffect(ReleaseVersion)(value).pipe(
    Effect.mapError(() => new NotAVersion({ value })),
  );

const selection = (requested: ReadonlyArray<string>, known: ReadonlyArray<ProductId>) =>
  requested.length === 0 ? known : requested.map((id) => Schema.decodeUnknownSync(ProductId)(id));

const planCommand = Command.make("plan", { version, products, store }, (options) =>
  Effect.gen(function* () {
    const chosen = yield* decodeVersion(options.version);
    const recipes = yield* allRecipes(root);
    const source = yield* readSourceTree(root);
    const ordered = closure(recipes, selection(options.products, [...recipes.keys()]));
    const resolved = yield* resolveKeys(source, ordered, chosen);
    const entries = yield* plan(resolved).pipe(Effect.provide(storeAt(options.store)));
    yield* Console.log(`commit ${source.commit} (${source.tree}), version ${chosen}`);
    for (const entry of entries)
      yield* Console.log(
        `${entry.action.padEnd(7)} ${entry.resolved.recipe.id.padEnd(28)} ${entry.resolved.key.slice(0, 12)}  ${entry.reasons.join("; ")}`,
      );
    const count = (action: string) => entries.filter((entry) => entry.action === action).length;
    yield* Console.log(
      `${count("reuse")} reused, ${count("build")} to build, ${count("blocked")} blocked on this host`,
    );
  }),
).pipe(
  Command.withDescription("List what a build would reuse, build or cannot build here, and why"),
);

const buildCommand = Command.make(
  "build",
  {
    version,
    products,
    store,
    work,
    manifest: Flag.String("manifest").pipe(
      Flag.withDescription("Where to write the product manifest"),
      Flag.optional,
    ),
    output: Flag.String("output").pipe(
      Flag.withDescription("Copy every published file here under its public name"),
      Flag.optional,
    ),
    concurrency: Flag.String("concurrency").pipe(
      Flag.withDescription("How many products build at once"),
      Flag.withDefault("6"),
    ),
  },
  (options) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const chosen = yield* decodeVersion(options.version);
      const recipes = yield* allRecipes(root);
      const manifest = yield* runProducts({
        root,
        work: options.work,
        version: chosen,
        selected: selection(options.products, [...recipes.keys()]),
        recipes,
        concurrency: Number(options.concurrency),
        onlyBuildable: options.products.length === 0,
      }).pipe(Effect.provide(storeAt(options.store)));
      const text = yield* encodeManifest(manifest);
      const manifestFile = Option.getOrElse(options.manifest, () =>
        path.join(options.work, `manifest-${chosen}.json`),
      );
      yield* fs.writeFileString(manifestFile, `${text}\n`);
      if (Option.isSome(options.output)) {
        const output = options.output.value;
        yield* fs.makeDirectory(output, { recursive: true });
        const productStore = yield* ProductStore.pipe(Effect.provide(storeAt(options.store)));
        for (const record of manifest.products) {
          const published = record.files.filter((file) => file.role !== "intermediate");
          if (published.length === 0) continue;
          const fetched = path.join(options.work, "output", record.id);
          yield* productStore.fetch(record.id, record.key, fetched);
          for (const file of published) {
            yield* fs.remove(path.join(output, file.path), { force: true, recursive: true });
            yield* copyTree(path.join(fetched, file.path), path.join(output, file.path));
          }
        }
      }
      const built = manifest.products.filter((record) => record.outcome === "built").length;
      yield* Console.log(
        `${manifest.products.length} products (${built} built, ${manifest.products.length - built} reused) in ${manifest.seconds}s; manifest ${manifestFile}`,
      );
      for (const missing of manifest.missing)
        yield* Console.log(`missing ${missing.id}: ${missing.reason}`);
      if (manifest.missing.length > 0 && options.products.length > 0) process.exitCode = 1;
    }),
).pipe(Command.withDescription("Build products for a commit and version, reusing stored ones"));

const listCommand = Command.make("list", {}, () =>
  Effect.gen(function* () {
    const recipes = yield* allRecipes(root);
    for (const recipe of recipes.values())
      yield* Console.log(
        `${recipe.id.padEnd(28)} ${recipe.versioned ? "versioned " : "version-free"} builds on ${recipe.buildsOn.join(", ") || "no host yet"}${recipe.needs.length === 0 ? "" : `; needs ${recipe.needs.join(", ")}`}`,
      );
  }),
).pipe(Command.withDescription("List every product and what it needs"));

const importCommand = Command.make(
  "import",
  {
    store,
    from: Flag.String("from").pipe(
      Flag.withDescription("Another local product store to copy from"),
    ),
  },
  (options) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const target = yield* ProductStore.pipe(Effect.provide(storeAt(options.store)));
      let copied = 0;
      for (const relative of (yield* fs.readDirectory(options.from, {
        recursive: true,
      })).toSorted()) {
        if (path.basename(relative) !== "record.json") continue;
        const record = yield* fs
          .readFileString(path.join(options.from, relative))
          .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(StoredProduct))));
        const known = yield* target.lookup(record.id, record.key);
        if (Option.isSome(known)) continue;
        const directory = path.dirname(path.join(options.from, relative));
        const sources = path.join(directory, "sources.json");
        const sourceFiles = (yield* fs.exists(sources))
          ? Schema.decodeUnknownSync(
              Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
            )(yield* fs.readFileString(sources))
          : {};
        yield* target.put(record, path.join(directory, "files"), sourceFiles);
        copied += 1;
        yield* Console.log(
          `imported ${record.id} ${record.key.slice(0, 12)} (built on ${record.builtOn})`,
        );
      }
      yield* Console.log(`${copied} products imported into ${target.describe}`);
    }),
).pipe(Command.withDescription("Copy products another store holds and this one lacks"));

const publicationCommand = Command.make(
  "publication",
  {
    manifest: Flag.String("manifest").pipe(Flag.withDescription("The product manifest")),
    output: Flag.String("output").pipe(Flag.withDescription("Where to write the files")),
    releaseDate: Flag.String("release-date").pipe(
      Flag.withDescription("The feed's releaseDate, the time the release is published"),
    ),
    notes: Flag.String("notes").pipe(
      Flag.withDescription("Release notes history (release-notes.ts --json)"),
      Flag.optional,
    ),
    published: Flag.String("published").pipe(
      Flag.withDescription("<feed file>=<version> the feed now names; repeat per file"),
      Flag.atLeast(0),
    ),
  },
  (options) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const manifest = yield* fs
        .readFileString(options.manifest)
        .pipe(Effect.flatMap(decodeManifest));
      const notes = yield* Option.match(options.notes, {
        onNone: () => Effect.succeed(undefined),
        onSome: (file) =>
          fs.readFileString(file).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(NotesHistoryJson)),
            Effect.flatMap((history) => {
              const converted = feedNotesOf(history, manifest.version);
              return converted.value === undefined
                ? Effect.fail(
                    new PublicationFailed({
                      problems: converted.problems.map((problem) => `${file}: ${problem}`),
                    }),
                  )
                : Effect.succeed(converted.value);
            }),
          ),
      });
      const sums = sha256Sums(manifest);
      const formula =
        sums.value === undefined ? undefined : homebrewFormula(manifest.version, sums.value);
      const publishedOn = (channel: Channel) =>
        options.published
          .map((entry) => entry.split("=", 2))
          .filter(([name = ""]) => feedNamesOf(channel).has(name))
          .map(([, published]) => published);
      const feed = feedFiles({
        manifest,
        releaseDate: options.releaseDate,
        notes,
        channels: channelsMoved(manifest.version, {
          beta: publishedOn("beta"),
          next: publishedOn("next"),
        }),
      });
      const launcher = launcherRuntimes(manifest);
      const problems = [
        ...sums.problems,
        ...(formula?.problems ?? []),
        ...feed.problems,
        ...launcher.problems,
      ];
      if (problems.length > 0)
        return yield* new PublicationFailed({ problems: [...new Set(problems)] });
      yield* fs.makeDirectory(path.join(options.output, "Formula"), { recursive: true });
      yield* fs.writeFileString(path.join(options.output, "SHA256SUMS"), sums.value ?? "");
      yield* fs.writeFileString(
        path.join(options.output, formulaPath(manifest.version)),
        formula?.value ?? "",
      );
      for (const [name, content] of Object.entries(feed.value ?? {}))
        yield* fs.writeFileString(path.join(options.output, name), content);
      yield* fs.writeFileString(
        path.join(options.output, "launcher-runtimes.json"),
        `${JSON.stringify(launcher.value, null, 2)}\n`,
      );
      yield* Console.log(
        `Wrote SHA256SUMS, ${formulaPath(manifest.version)} and ${Object.keys(feed.value ?? {}).join(", ")}`,
      );
    }),
).pipe(
  Command.withDescription(
    "Write SHA256SUMS, the Homebrew formula and the desktop update feed from a final manifest",
  ),
);

class PublicationFailed extends Schema.TaggedError<PublicationFailed>()("PublicationFailed", {
  problems: Schema.Array(Schema.String),
}) {
  override get message() {
    return `The manifest cannot be published yet:\n${this.problems.join("\n")}`;
  }
}

const NpmVersions = Schema.Struct({ versions: Schema.Record(Schema.String, Schema.Unknown) });

const nextVersionCommand = Command.make("next-version", {}, () =>
  Effect.gen(function* () {
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const tags = (yield* processes.string(
      ChildProcess.make(
        "git",
        ["ls-remote", "--tags", "--refs", "origin", "refs/tags/executor@*"],
        {
          cwd: root,
        },
      ),
    ))
      .split("\n")
      .map((line) => line.split("refs/tags/")[1] ?? "")
      .filter((name) => name !== "");
    const npm = yield* HttpClient.HttpClient.pipe(
      Effect.flatMap((client) => client.get("https://registry.npmjs.org/executor")),
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.json),
      Effect.flatMap(Schema.decodeUnknownEffect(NpmVersions)),
    );
    const released = [...tags, ...Object.keys(npm.versions)];
    const next = nextBeta(released);
    yield* Console.log(
      `${releasedVersions(tags).length} release tags, ${releasedVersions(Object.keys(npm.versions)).length} release versions on npm; next beta: ${next ?? "none (no beta has been released; choose a version)"}`,
    );
  }),
).pipe(Command.withDescription("Print the next beta version from release tags and npm"));

const cli = Command.make("products").pipe(
  Command.withDescription("Build Executor's release products"),
  Command.withSubcommands([
    planCommand,
    buildCommand,
    listCommand,
    importCommand,
    publicationCommand,
    nextVersionCommand,
  ]),
);

NodeRuntime.runMain(
  Command.run(cli, { version: "1" }).pipe(
    Effect.provide([NodeServices.layer, FetchHttpClient.layer]),
  ),
);
