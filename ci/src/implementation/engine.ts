import { createHash } from "node:crypto";
import { hostname } from "node:os";
import {
  Cause,
  Clock,
  Console,
  Deferred,
  Effect,
  FileSystem,
  Option,
  Path,
  Schema,
  Semaphore,
} from "effect";
import {
  ProductKey,
  ProductManifestJson,
  type Finish,
  type ProductFile,
  type ProductId,
  type ProductInput,
  type ProductManifest,
  type ProductRecord,
} from "../contracts/products.ts";
import { ProductStore, type StoredProduct } from "../contracts/store.ts";
import { readSourceTree, type SourceTree } from "./inputs.ts";
import { capture, run } from "./proc.ts";
import { copyTree } from "./store-local.ts";
import { RecipeFailed, type BuildHost, type Recipe, type Tools } from "./recipe.ts";

export const keyFormat = 2;

class NeedFailed extends Schema.TaggedError<NeedFailed>()("NeedFailed", {
  product: Schema.String,
  need: Schema.String,
  reason: Schema.String,
}) {}

export interface Resolved {
  readonly recipe: Recipe;
  readonly key: ProductKey;
  readonly inputs: ReadonlyArray<ProductInput>;
  readonly sourceFiles: Readonly<Record<string, string>>;
}

export interface PlanEntry {
  readonly resolved: Resolved;
  readonly action: "reuse" | "build" | "blocked";
  readonly reasons: ReadonlyArray<string>;
}

export const buildHost = (): BuildHost | undefined =>
  process.platform === "linux" || process.platform === "darwin" || process.platform === "win32"
    ? process.platform
    : undefined;

export const closure = (
  recipes: ReadonlyMap<ProductId, Recipe>,
  selected: ReadonlyArray<ProductId>,
): ReadonlyArray<Recipe> => {
  const ordered: Array<Recipe> = [];
  const seen = new Set<ProductId>();
  const visit = (id: ProductId, path: ReadonlyArray<ProductId>) => {
    if (seen.has(id)) return;
    if (path.includes(id)) throw new Error(`Product cycle: ${[...path, id].join(" -> ")}`);
    const recipe = recipes.get(id);
    if (recipe === undefined) throw new Error(`Unknown product ${id}`);
    for (const need of recipe.needs) visit(need, [...path, id]);
    seen.add(id);
    ordered.push(recipe);
  };
  for (const id of selected) visit(id, []);
  return ordered;
};

const productKey = (recipe: Recipe, inputs: ReadonlyArray<ProductInput>) =>
  Schema.decodeUnknownSync(ProductKey)(
    createHash("sha256")
      .update(JSON.stringify({ format: keyFormat, id: recipe.id, target: recipe.target, inputs }))
      .digest("hex"),
  );

export const resolveKeys = (source: SourceTree, ordered: ReadonlyArray<Recipe>, version: string) =>
  Effect.gen(function* () {
    const resolved = new Map<ProductId, Resolved>();
    for (const recipe of ordered) {
      const inputs: Array<ProductInput> = [];
      let sourceFiles: Readonly<Record<string, string>> = {};
      if (recipe.sources.length > 0) {
        const digested = yield* source.digest(recipe.sources);
        inputs.push(digested.input);
        sourceFiles = digested.files;
      }
      for (const need of recipe.needs) {
        const dependency = resolved.get(need);
        if (dependency === undefined) return yield* Effect.die(new Error(`${need} unresolved`));
        inputs.push({ kind: "product", product: need, key: dependency.key });
      }
      for (const [name, value] of Object.entries(recipe.values).toSorted(([a], [b]) =>
        a.localeCompare(b),
      ))
        inputs.push({ kind: "value", name, value });
      if (recipe.versioned) inputs.push({ kind: "value", name: "version", value: version });
      resolved.set(recipe.id, { recipe, key: productKey(recipe, inputs), inputs, sourceFiles });
    }
    return resolved;
  });

const describeInput = (input: ProductInput) =>
  input.kind === "files"
    ? "source files"
    : input.kind === "product"
      ? `product ${input.product}`
      : `value ${input.name}`;

const changedFiles = (
  now: Readonly<Record<string, string>>,
  before: Readonly<Record<string, string>>,
) => {
  const changed = [
    ...Object.keys(now).filter((file) => before[file] !== now[file]),
    ...Object.keys(before).filter((file) => now[file] === undefined),
  ].toSorted();
  return changed.length === 0
    ? "source files changed"
    : `source files changed: ${changed.slice(0, 6).join(", ")}${changed.length > 6 ? ` and ${changed.length - 6} more` : ""}`;
};

const changedInputs = (now: ReadonlyArray<ProductInput>, before: ReadonlyArray<ProductInput>) => {
  const index = new Map(before.map((input) => [describeInput(input), input]));
  const reasons: Array<string> = [];
  for (const input of now) {
    const name = describeInput(input);
    const previous = index.get(name);
    if (previous === undefined) reasons.push(`new input: ${name}`);
    else if (JSON.stringify(previous) !== JSON.stringify(input))
      reasons.push(
        input.kind === "value" && previous.kind === "value"
          ? `${name} changed: ${previous.value} -> ${input.value}`
          : input.kind === "files"
            ? "source files changed"
            : `${name} changed`,
      );
    index.delete(name);
  }
  for (const name of index.keys()) reasons.push(`input removed: ${name}`);
  return reasons;
};

export const storedOf = (items: ReadonlyArray<Resolved>) =>
  Effect.gen(function* () {
    const store = yield* ProductStore;
    return yield* Effect.forEach(items, (item) => store.lookup(item.recipe.id, item.key), {
      concurrency: 16,
    });
  });

export const plan = (resolved: ReadonlyMap<ProductId, Resolved>) =>
  Effect.gen(function* () {
    const store = yield* ProductStore;
    const host = buildHost();
    const entries: Array<PlanEntry> = [];
    const actions = new Map<ProductId, PlanEntry["action"]>();
    const items = [...resolved.values()];
    const lookups = yield* Effect.forEach(
      items,
      (item) => Effect.all([store.lookup(item.recipe.id, item.key), store.latest(item.recipe.id)]),
      { concurrency: 16 },
    );
    for (const [index, item] of items.entries()) {
      const [stored, latest] = lookups[index] ?? [Option.none(), Option.none()];
      if (Option.isSome(stored)) {
        const entry = { resolved: item, action: "reuse" as const, reasons: ["stored"] };
        entries.push(entry);
        actions.set(item.recipe.id, entry.action);
        continue;
      }
      const reasons: Array<string> = [];
      if (Option.isNone(latest)) reasons.push("never built in this store");
      else if (latest.value.key === item.key)
        reasons.push(
          latest.value.archive === undefined && store.describe.startsWith("product store")
            ? "stored before archives carried a digest; rebuilt once so downloads can be checked"
            : `stored ${latest.value.storedAt.slice(0, 10)}, past the age at which products are rebuilt before the store expires them`,
        );
      else {
        const before = yield* store.sourceFiles(item.recipe.id, latest.value.key);
        for (const reason of changedInputs(item.inputs, latest.value.inputs))
          reasons.push(
            reason === "source files changed" ? changedFiles(item.sourceFiles, before) : reason,
          );
      }
      const blockedBy = item.recipe.needs.filter((need) => actions.get(need) === "blocked");
      const action =
        host === undefined || !item.recipe.buildsOn.includes(host) || blockedBy.length > 0
          ? "blocked"
          : "build";
      if (action === "blocked")
        reasons.push(
          blockedBy.length > 0
            ? `waits for ${blockedBy.join(", ")}`
            : `builds only on ${item.recipe.buildsOn.join(" or ")}`,
        );
      entries.push({ resolved: item, action, reasons });
      actions.set(item.recipe.id, action);
    }
    return entries;
  });

export const treeDigest = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const lines: Array<string> = [];
    let bytes = 0;
    const names = (yield* fs.readDirectory(directory, { recursive: true }))
      .map((name) => name.split(path.sep).join("/"))
      .toSorted();
    const linked: Array<string> = [];
    for (const name of names) {
      if (linked.some((prefix) => name.startsWith(prefix))) continue;
      const absolute = path.join(directory, name);
      const link = yield* fs.readLink(absolute).pipe(Effect.option);
      if (Option.isSome(link)) {
        lines.push(`${name} link ${link.value}`);
        linked.push(`${name}/`);
        continue;
      }
      const info = yield* fs.stat(absolute);
      if (info.type !== "File") continue;
      const content = yield* fs.readFile(absolute);
      bytes += content.byteLength;
      const executable = (Number(info.mode) & 0o111) !== 0 ? "x" : "-";
      lines.push(`${name} ${executable} ${createHash("sha256").update(content).digest("hex")}`);
    }
    return {
      files: lines.length,
      bytes,
      sha256: createHash("sha256").update(lines.join("\n")).digest("hex"),
    };
  });

export const describeFiles = (recipe: Recipe, directory: string, version: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const files: Array<ProductFile> = [];
    for (const output of recipe.outputs(version)) {
      const absolute = path.join(directory, output.path);
      if (!(yield* fs.exists(absolute)))
        return yield* new RecipeFailed({
          product: recipe.id,
          reason: `The build did not produce ${output.path}`,
        });
      if (output.kind === "tree") {
        files.push({
          kind: "tree",
          path: output.path,
          role: "intermediate",
          ...(yield* treeDigest(absolute)),
        });
        continue;
      }
      const content = yield* fs.readFile(absolute);
      files.push({
        kind: "file",
        path: output.path,
        role: output.role,
        bytes: content.byteLength,
        sha256: createHash("sha256").update(content).digest("hex"),
        sha512: createHash("sha512").update(content).digest("base64"),
      });
    }
    return files;
  }).pipe(
    Effect.mapError((error) =>
      error instanceof RecipeFailed
        ? error
        : new RecipeFailed({ product: recipe.id, reason: String(error) }),
    ),
  );

export interface RunSettings {
  readonly root: string;
  readonly work: string;
  readonly version: string;
  readonly selected: ReadonlyArray<ProductId>;
  readonly recipes: ReadonlyMap<ProductId, Recipe>;
  readonly concurrency: number;
  readonly onlyBuildable: boolean;
}

const elapsed = (start: number) =>
  Effect.map(Clock.currentTimeMillis, (now) => Math.round(now - start) / 1000);

export const runProducts = (settings: RunSettings) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const store = yield* ProductStore;
    const started = yield* Clock.currentTimeMillis;
    const source = yield* readSourceTree(settings.root);
    const ordered = closure(settings.recipes, settings.selected);
    const resolved = yield* resolveKeys(source, ordered, settings.version);
    const planned = yield* plan(resolved);
    const runnable = settings.onlyBuildable
      ? planned.filter((entry) => entry.action !== "blocked")
      : planned;
    const blocked = planned.filter((entry) => entry.action === "blocked");
    if (!settings.onlyBuildable && blocked.length > 0)
      return yield* new RecipeFailed({
        product: blocked[0]?.resolved.recipe.id ?? "",
        reason: blocked
          .map((entry) => `${entry.resolved.recipe.id}: ${entry.reasons.join("; ")}`)
          .join("\n"),
      });
    const logs = path.join(settings.work, "logs");
    const materialized = path.join(settings.work, "products");
    yield* fs.makeDirectory(logs, { recursive: true });
    yield* fs.makeDirectory(materialized, { recursive: true });
    const done = new Map<ProductId, Deferred.Deferred<ProductRecord, RecipeFailed>>();
    for (const entry of runnable)
      done.set(entry.resolved.recipe.id, yield* Deferred.make<ProductRecord, RecipeFailed>());
    const fetched = new Map<ProductId, Effect.Effect<string, RecipeFailed>>();
    const treeLock = yield* Semaphore.make(1);
    const slots = yield* Semaphore.make(settings.concurrency);
    const host = `${hostname()} ${process.platform}-${process.arch}`;

    const fetchProduct = (id: ProductId) => {
      const known = fetched.get(id);
      if (known !== undefined) return known;
      const item = resolved.get(id);
      const destination = path.join(materialized, `${id}-${item?.key.slice(0, 16) ?? ""}`);
      const effect = Effect.gen(function* () {
        if (item === undefined) return yield* Effect.die(new Error(`${id} unresolved`));
        if (!(yield* fs.exists(destination)))
          yield* store
            .fetch(id, item.key, destination)
            .pipe(
              Effect.mapError((error) => new RecipeFailed({ product: id, reason: error.reason })),
            );
        return destination;
      }).pipe(
        Effect.mapError((error) =>
          error instanceof RecipeFailed
            ? error
            : new RecipeFailed({ product: id, reason: String(error) }),
        ),
      );
      const cached = Effect.runSync(Effect.cached(effect));
      fetched.set(id, cached);
      return cached;
    };

    const finishOf = (recipe: Recipe, needs: ReadonlyArray<ProductRecord>): Finish =>
      recipe.needsSigning
        ? "needs-signing"
        : recipe.signs === true
          ? needs.some((need) => need.finish === "depends-on-signing")
            ? "depends-on-signing"
            : "final"
          : needs.some((need) => need.finish !== "final")
            ? "depends-on-signing"
            : "final";

    const recordOf = (
      stored: StoredProduct,
      outcome: "built" | "reused",
      seconds: number,
      finish: Finish,
    ): ProductRecord => ({
      id: stored.id,
      target: stored.target,
      key: stored.key,
      versioned: stored.versioned,
      finish,
      inputs: stored.inputs,
      files: stored.files,
      outcome,
      seconds,
      builtOn: stored.builtOn,
      ...(stored.details === undefined ? {} : { details: stored.details }),
    });

    const produce = (entry: PlanEntry) =>
      Effect.gen(function* () {
        const { recipe, key, inputs } = entry.resolved;
        const needs = yield* Effect.forEach(recipe.needs, (need) => {
          const deferred = done.get(need);
          return deferred === undefined
            ? Effect.fail(
                new NeedFailed({ product: recipe.id, need, reason: "blocked on this host" }),
              )
            : Deferred.await(deferred).pipe(
                Effect.mapError(
                  (error) => new NeedFailed({ product: recipe.id, need, reason: error.reason }),
                ),
              );
        });
        const start = yield* Clock.currentTimeMillis;
        if (entry.action === "reuse") {
          const stored = yield* store.lookup(recipe.id, key).pipe(
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.die(new Error(`${recipe.id} vanished from the store`)),
                onSome: Effect.succeed,
              }),
            ),
          );
          yield* Console.log(`reused  ${recipe.id} ${key.slice(0, 12)}`);
          return recordOf(stored, "reused", yield* elapsed(start), finishOf(recipe, needs));
        }
        const log = path.join(logs, `${recipe.id}.log`);
        yield* fs.writeFileString(log, "");
        const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "executor-product-" });
        const out = path.join(scratch, "out");
        yield* fs.makeDirectory(out);
        const dependencies = new Map<ProductId, string>();
        if (recipe.fetchesNeeds !== false)
          for (const need of recipe.needs) dependencies.set(need, yield* fetchProduct(need));
        const lookupDependency = (id: ProductId) => {
          const found = dependencies.get(id);
          if (found === undefined)
            throw new Error(`${recipe.id} read ${id}, which it does not declare`);
          return found;
        };
        const fail = (reason: string) => new RecipeFailed({ product: recipe.id, reason });
        yield* Console.log(
          `build   ${recipe.id} ${key.slice(0, 12)} (${entry.reasons.join("; ")})`,
        );
        const tools: Tools = {
          root: settings.root,
          scratch,
          version: recipe.versioned ? settings.version : undefined,
          key,
          id: recipe.id,
          product: lookupDependency,
          record: (id) => {
            const found = needs.find((need) => need.id === id);
            if (found === undefined)
              throw new Error(`${recipe.id} read ${id}, which it does not declare`);
            return found;
          },
          log,
          fail,
          run: (command, args, options) => run(recipe.id, log, command, args, options),
          capture: (command, args, options) => capture(recipe.id, command, args, options),
        };
        const building = recipe.build({ ...tools, out });
        const built = yield* recipe.writesSourceTree ? treeLock.withPermit(building) : building;
        if (process.platform !== "win32")
          yield* tools.run("chmod", ["-R", "u+rwX,go+rX,go-w", out]);
        if (process.platform === "darwin") yield* tools.run("xattr", ["-cr", out]);
        const files = yield* describeFiles(recipe, out, settings.version);
        const facts = yield* recipe.check({ ...tools, files: out });
        const seconds = yield* elapsed(start);
        const details = { ...built, ...facts };
        const stored = yield* store
          .put(
            {
              id: recipe.id,
              target: recipe.target,
              key,
              versioned: recipe.versioned,
              finish: finishOf(recipe, needs),
              inputs,
              files,
              seconds,
              builtOn: host,
              storedAt: new Date().toISOString(),
              ...(Object.keys(details).length === 0 ? {} : { details }),
            },
            out,
            entry.resolved.sourceFiles,
          )
          .pipe(Effect.mapError((error) => fail(error.reason)));
        const kept = path.join(materialized, `${recipe.id}-${key.slice(0, 16)}`);
        if (!(yield* fs.exists(kept))) yield* copyTree(out, kept).pipe(Effect.orDie);
        yield* Console.log(`built   ${recipe.id} in ${seconds}s`);
        return {
          ...recordOf(stored, "built", seconds, finishOf(recipe, needs)),
          startedAt: new Date(start).toISOString(),
        };
      }).pipe(
        Effect.scoped,
        Effect.mapError((error) =>
          error instanceof RecipeFailed || error instanceof NeedFailed
            ? error
            : new RecipeFailed({ product: entry.resolved.recipe.id, reason: String(error) }),
        ),
      );

    const failures: Array<RecipeFailed> = [];
    const records = yield* Effect.forEach(
      runnable,
      (entry) => {
        const deferred = done.get(entry.resolved.recipe.id);
        if (deferred === undefined) return Effect.die(new Error("missing deferred"));
        const limited =
          entry.action === "build" ? slots.withPermit(produce(entry)) : produce(entry);
        const id = entry.resolved.recipe.id;
        return limited.pipe(
          Effect.catchCause((cause) => {
            const failed = Cause.findErrorOption(cause);
            if (Option.isSome(failed) && failed.value instanceof NeedFailed)
              return Effect.fail(
                new RecipeFailed({ product: id, reason: `${failed.value.need} failed` }),
              );
            const squashed = Cause.squash(cause);
            const reason = Option.isSome(failed)
              ? failed.value.reason
              : squashed instanceof RecipeFailed
                ? squashed.reason
                : Cause.pretty(cause).split("\n").slice(0, 6).join("\n");
            return Effect.sync(() => failures.push(new RecipeFailed({ product: id, reason }))).pipe(
              Effect.andThen(Console.error(`failed  ${id}: ${reason}`)),
              Effect.andThen(Effect.fail(new RecipeFailed({ product: id, reason }))),
            );
          }),
          Effect.exit,
          Effect.tap((exit) => Deferred.done(deferred, exit)),
        );
      },
      { concurrency: "unbounded" },
    );
    const succeeded = records.flatMap((exit) => (exit._tag === "Success" ? [exit.value] : []));
    const missing = [
      ...blocked.map((entry) => ({
        id: entry.resolved.recipe.id,
        reason: entry.reasons.join("; "),
      })),
      ...runnable
        .filter((entry) => !succeeded.some((record) => record.id === entry.resolved.recipe.id))
        .map((entry) => ({
          id: entry.resolved.recipe.id,
          reason:
            failures.find((failure) => failure.product === entry.resolved.recipe.id)?.reason ??
            "a product it needs failed",
        })),
    ];
    const manifest: ProductManifest = {
      format: 1,
      commit: source.commit,
      tree: source.tree,
      version: settings.version,
      products: ordered.flatMap((recipe) => succeeded.filter((record) => record.id === recipe.id)),
      missing,
      seconds: yield* elapsed(started),
    };
    return manifest;
  });

export const encodeManifest = (manifest: ProductManifest) =>
  Schema.encodeEffect(ProductManifestJson)(manifest);

export const decodeManifest = (text: string) =>
  Schema.decodeUnknownEffect(ProductManifestJson)(text);
