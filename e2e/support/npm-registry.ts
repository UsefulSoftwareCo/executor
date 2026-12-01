import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { Console, Effect, FileSystem, Option, Path, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const upstream = "https://registry.npmjs.org";

export const registryForwardsLog = ".local/releases/registry-forwards.jsonl";
export const stalledPackage = "@executor-fixture/stalled-package";
const stalledPath = `/@${encodeURIComponent(stalledPackage.slice(1))}`;
export const slowPackage = "@executor-fixture/slow-package";
export const slowPackageSeconds = 55;
const slowPath = `/@${encodeURIComponent(slowPackage.slice(1))}`;
export const endlessPackage = "@executor-fixture/endless-package";
const endlessPath = `/@${encodeURIComponent(endlessPackage.slice(1))}`;
export const stalledTarballPackage = "@executor-fixture/stalled-tarball";
const stalledTarballPath = `/@${encodeURIComponent(stalledTarballPackage.slice(1))}`;

export const largeModulePackage = {
  name: "@executor-fixture/large-module",
  version: "1.0.0",
  bytes: 3_000_000,
} as const;
const largeModule = (() => {
  const entry = (at: number) =>
    `  { id: ${at}, name: "item ${at}", tags: ["a", "b"], nested: { x: ${at}, y: "z" } },\n`;
  const open = "const items = [\n";
  const close = "];\nexport const count = items.length;\n";
  const entries: string[] = [];
  let used = open.length + close.length + 3;
  while (used + entry(entries.length).length <= largeModulePackage.bytes) {
    used += entry(entries.length).length;
    entries.push(entry(entries.length));
  }
  return {
    source: `${open}${entries.join("")}${close}//${" ".repeat(largeModulePackage.bytes - used)}\n`,
    count: entries.length,
  };
})();
export const largeModuleCount = largeModule.count;
const packArchive = (files: Readonly<Record<string, string>>) => {
  const blocks: Buffer[] = [];
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text);
    const header = Buffer.alloc(512);
    header.write(`package/${name}`, 0, 100);
    header.write("0000644\0", 100);
    header.write("0000000\0", 108);
    header.write("0000000\0", 116);
    header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
    header.write("00000000000\0", 136);
    header.fill(" ", 148, 156);
    header.write("0", 156);
    header.write("ustar\0", 257);
    header.write("00", 263);
    const sum = header.reduce((total, byte) => total + byte, 0);
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    blocks.push(header, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  const tar = Buffer.concat(blocks);
  return Effect.promise(() =>
    new Response(new Blob([tar]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer(),
  ).pipe(Effect.map((gzipped) => new Uint8Array(gzipped)));
};
const largeModuleArchive = packArchive({
  "package.json": JSON.stringify({
    name: largeModulePackage.name,
    version: largeModulePackage.version,
    type: "module",
    main: "index.js",
    exports: { ".": "./index.js" },
  }),
  "index.js": largeModule.source,
});
const slowArchive = packArchive({
  "package.json": JSON.stringify({
    name: slowPackage,
    version: "1.0.0",
    type: "module",
    main: "index.js",
    exports: { ".": "./index.js" },
  }),
  "index.js": 'export default "arrived slowly";\n',
});
const JsonObject = Schema.Record(Schema.String, Schema.Json);
const Manifest = Schema.Struct({ name: Schema.Literal("apps"), version: Schema.NonEmptyString });
class RegistryFailed extends Schema.TaggedError<RegistryFailed>()("RegistryFailed", {
  reason: Schema.String,
}) {}

const Lock = Schema.Struct({
  packages: Schema.Record(
    Schema.String,
    Schema.Struct({
      distTags: Schema.Record(Schema.String, Schema.String),
      versions: Schema.Record(
        Schema.String,
        Schema.Struct({
          integrity: Schema.String,
          dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
          optionalDependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
          os: Schema.optional(Schema.Array(Schema.String)),
          cpu: Schema.optional(Schema.Array(Schema.String)),
          libc: Schema.optional(Schema.Array(Schema.String)),
        }),
      ),
    }),
  ),
});
type Lock = typeof Lock.Type;

const integrityOf = (bytes: Uint8Array) =>
  `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

const lockedPackages = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.resolve(".local/test-runtime/npm");
  if (!(yield* fs.exists(directory)))
    return yield* new RegistryFailed({
      reason: "Run bun run e2e:prepare, or node scripts/e2e-npm-packages.ts, to download them.",
    });
  const lock = yield* fs
    .readFileString(path.resolve("e2e/npm-packages.json"))
    .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Lock))));
  const read = (name: string, version: string) =>
    Effect.gen(function* () {
      const integrity = lock.packages[name]?.versions[version]?.integrity;
      if (integrity === undefined)
        return yield* new RegistryFailed({
          reason: `${name}@${version} is not in e2e/npm-packages.json`,
        });
      const bytes = yield* fs.readFile(
        path.join(directory, `${name.replace("/", "+")}-${version}.tgz`),
      );
      if (integrityOf(bytes) !== integrity)
        return yield* new RegistryFailed({
          reason: `${name}@${version} does not match its pinned integrity; run bun run e2e:prepare`,
        });
      return bytes;
    });
  return { lock, read };
});

export const lockedArchive = (name: string, version: string) =>
  lockedPackages.pipe(Effect.flatMap(({ read }) => read(name, version)));

type Reply = { readonly status: number; readonly type: string; readonly body: Uint8Array };

const json = (status: number, value: unknown): Reply => ({
  status,
  type: "application/json",
  body: new TextEncoder().encode(JSON.stringify(value)),
});

const tarballPath = (name: string, version: string) =>
  `/${name}/-/${name.slice(name.lastIndexOf("/") + 1)}-${version}.tgz`;

interface StagedArchive {
  readonly version: string;
  readonly bytes: Uint8Array;
  readonly tarballPath: string;
  readonly entry: (base: string) => typeof JsonObject.Type;
}

interface Staged {
  readonly archives: ReadonlyArray<StagedArchive>;
  readonly at: (url: string) => StagedArchive | undefined;
  readonly entries: (base: string) => Record<string, typeof JsonObject.Type>;
}

const lockedReply = (staged: Staged) =>
  Effect.gen(function* () {
    const { lock, read } = yield* lockedPackages;
    const archives = new Map(
      Object.entries(lock.packages).flatMap(([name, entry]) =>
        Object.keys(entry.versions).map(
          (version) => [tarballPath(name, version), { name, version }] as const,
        ),
      ),
    );
    const packument = (
      name: string,
      base: string,
      pinned: Lock["packages"][string] | undefined,
    ) => ({
      name,
      "dist-tags": pinned?.distTags ?? {},
      versions: {
        ...Object.fromEntries(
          Object.entries(pinned?.versions ?? {}).map(([version, entry]) => [
            version,
            {
              name,
              version,
              ...(entry.dependencies === undefined ? {} : { dependencies: entry.dependencies }),
              ...(entry.optionalDependencies === undefined
                ? {}
                : { optionalDependencies: entry.optionalDependencies }),
              ...(entry.os === undefined ? {} : { os: entry.os }),
              ...(entry.cpu === undefined ? {} : { cpu: entry.cpu }),
              ...(entry.libc === undefined ? {} : { libc: entry.libc }),
              dist: { tarball: `${base}${tarballPath(name, version)}`, integrity: entry.integrity },
            },
          ]),
        ),
        ...(name === "apps" ? staged.entries(base) : {}),
      },
    });
    const largeArchivePath = tarballPath(largeModulePackage.name, largeModulePackage.version);
    const largeArchive = yield* largeModuleArchive;
    const replies: Replies = (url, base) => {
      const own = staged.at(url);
      if (own !== undefined)
        return Effect.succeed({
          status: 200,
          type: "application/octet-stream",
          body: own.bytes,
        });
      if (url === largeArchivePath)
        return Effect.succeed({
          status: 200,
          type: "application/octet-stream",
          body: largeArchive,
        });
      if (decodeURIComponent(url.slice(1)) === largeModulePackage.name)
        return Effect.succeed(
          json(200, {
            name: largeModulePackage.name,
            "dist-tags": { latest: largeModulePackage.version },
            versions: {
              [largeModulePackage.version]: {
                name: largeModulePackage.name,
                version: largeModulePackage.version,
                dist: {
                  tarball: `${base}${largeArchivePath}`,
                  integrity: integrityOf(largeArchive),
                },
              },
            },
          }),
        );
      const archive = archives.get(url);
      if (archive !== undefined)
        return read(archive.name, archive.version).pipe(
          Effect.map((body) => ({ status: 200, type: "application/octet-stream", body })),
          Effect.catch((error) =>
            Console.error(`e2e npm registry: ${error.message}`).pipe(
              Effect.as(json(500, { error: error.message })),
            ),
          ),
        );
      const name = decodeURIComponent(url.slice(1));
      const pinned = lock.packages[name];
      if (pinned !== undefined || name === "apps")
        return Effect.succeed(json(200, packument(name, base, pinned)));
      const error = `${name} is not in e2e/npm-packages.json. Add it to the roots in scripts/e2e-npm-packages.ts and run node scripts/e2e-npm-packages.ts --update.`;
      return Console.error(`e2e npm registry: ${error}`).pipe(Effect.as(json(404, { error })));
    };
    return replies;
  });

type Outcome = { ms?: number; status?: number; bytes?: number; error?: string };

type Forward = { at: string; url: string; started: number } & Outcome;

const forwardingReply = (staged: Staged, fetches: Array<Forward> = [], mirrors = false) =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        const now = Date.now();
        const unfinished = fetches.filter((fetch) => fetch.ms === undefined);
        yield* Console.log(
          `Forwarding registry: ${fetches.length - unfinished.length} upstream fetches finished, ${unfinished.length} never finished.`,
        );
        const slowest = fetches
          .filter((fetch) => fetch.ms !== undefined)
          .sort((a, b) => (b.ms ?? 0) - (a.ms ?? 0))
          .slice(0, 5);
        for (const fetch of slowest)
          yield* Console.log(`  ${fetch.ms} ms ${fetch.error ?? fetch.status} ${fetch.url}`);
        for (const fetch of unfinished)
          yield* Console.log(
            `  NEVER FINISHED: waited ${now - fetch.started} ms when the registry stopped: ${fetch.url}`,
          );
        if (fetches.length === 0) return;
        const lines = fetches
          .map(({ started, ...fetch }) =>
            JSON.stringify(fetch.ms === undefined ? { ...fetch, waitedMs: now - started } : fetch),
          )
          .join("\n");
        const written = yield* fs
          .makeDirectory(path.dirname(registryForwardsLog), { recursive: true })
          .pipe(
            Effect.andThen(fs.writeFileString(registryForwardsLog, `${lines}\n`, { flag: "a" })),
            Effect.interruptible,
            Effect.timeoutOption("2 seconds"),
            Effect.map(
              Option.match({
                onNone: () => "it took longer than 2 seconds",
                onSome: () => undefined,
              }),
            ),
            Effect.catch((error) => Effect.succeed(error.message)),
          );
        if (written !== undefined)
          yield* Console.error(
            `Forwarding registry: could not write ${registryForwardsLog} (${written}); its records:\n${lines}`,
          );
      }),
    );
    const forward = (url: string, accept?: string) =>
      Effect.suspend(() => {
        const started = Date.now();
        const fetch = { at: new Date(started).toISOString(), url: `${upstream}${url}`, started };
        fetches.push(fetch);
        const end = (outcome: Omit<Outcome, "ms">) =>
          Object.assign(fetch, { ms: Date.now() - started, ...outcome });
        return Effect.gen(function* () {
          const response = yield* http.get(
            fetch.url,
            mirrors && accept !== undefined ? { headers: { accept } } : undefined,
          );
          const body = new Uint8Array(yield* response.arrayBuffer);
          end({ status: response.status, bytes: body.byteLength });
          return {
            status: response.status,
            type: response.headers["content-type"] ?? "application/json",
            body,
          } satisfies Reply;
        }).pipe(
          Effect.scoped,
          Effect.catch((error) =>
            Effect.sync(() => {
              end({ error: error._tag });
              return { status: 502, type: "text/plain", body: new Uint8Array() } satisfies Reply;
            }),
          ),
        );
      });
    const replies: Replies = (url, base, accept) =>
      Effect.gen(function* () {
        const own = staged.at(url);
        if (own !== undefined)
          return {
            status: 200,
            type: "application/octet-stream",
            body: own.bytes,
          } satisfies Reply;
        if (url !== "/apps") {
          const forwarded = yield* forward(url, accept);
          return mirrors ? yield* servedHere(forwarded, base) : forwarded;
        }
        const published = yield* forward(url);
        const packument: typeof JsonObject.Type =
          published.status === 200
            ? yield* Schema.decodeUnknownEffect(Schema.fromJsonString(JsonObject))(
                new TextDecoder().decode(published.body),
              ).pipe(Effect.orElseSucceed((): typeof JsonObject.Type => ({})))
            : {};
        const versions = Schema.is(JsonObject)(packument.versions) ? packument.versions : {};
        const answer = json(200, {
          ...packument,
          name: "apps",
          versions: { ...versions, ...staged.entries(base) },
        });
        return mirrors ? yield* servedHere(answer, base) : answer;
      });
    return replies;
  });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const servedHere = (reply: Reply, base: string) =>
  Effect.gen(function* () {
    if (reply.status !== 200 || !reply.type.includes("json")) return reply;
    const packument = yield* Effect.try((): unknown =>
      JSON.parse(new TextDecoder().decode(reply.body)),
    ).pipe(Effect.option);
    if (Option.isNone(packument) || !isRecord(packument.value)) return reply;
    const versions = packument.value.versions;
    if (!isRecord(versions)) return reply;
    for (const entry of Object.values(versions)) {
      const dist = isRecord(entry) ? entry.dist : undefined;
      if (
        isRecord(dist) &&
        typeof dist.tarball === "string" &&
        dist.tarball.startsWith(`${upstream}/`)
      )
        dist.tarball = `${base}${dist.tarball.slice(upstream.length)}`;
    }
    return json(200, packument.value);
  });

type Replies = (url: string, base: string, accept?: string) => Effect.Effect<Reply>;

const serveRegistry = Effect.fnUntraced(function* <E, R>(
  hostname: string,
  replies: (staged: Staged) => Effect.Effect<Replies, E, R>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
  const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(JsonObject));
  const stage = (file: string, prepare: string) =>
    Effect.gen(function* () {
      const archive = path.resolve(file);
      if (!(yield* fs.exists(archive)))
        return yield* new RegistryFailed({
          reason: `Run bun run e2e:prepare, or ${prepare}, to stage apps first (${file} is missing).`,
        });
      const text = yield* processes.string(
        ChildProcess.make("tar", ["-xzOf", path.basename(archive), "package/package.json"], {
          cwd: path.dirname(archive),
        }),
      );
      const raw = yield* decodeJson(text);
      const manifest = yield* Schema.decodeUnknownEffect(Manifest)(raw);
      const bytes = yield* fs.readFile(archive);
      return {
        version: manifest.version,
        bytes,
        tarballPath: tarballPath("apps", manifest.version),
        entry: (base: string) => ({
          ...raw,
          dist: {
            tarball: `${base}${tarballPath("apps", manifest.version)}`,
            integrity: integrityOf(bytes),
            shasum: createHash("sha1").update(bytes).digest("hex"),
          },
        }),
      } satisfies StagedArchive;
    });
  const today = yield* stage(
    ".local/test-runtime/apps.tgz",
    "bun run apps:build && bun run e2e:apps",
  );
  const appsTwo = yield* stage(".local/test-runtime/apps-next.tgz", "bun run e2e:apps");
  const archives = [today, appsTwo];
  const staged: Staged = {
    archives,
    at: (url) => archives.find((archive) => archive.tarballPath === url),
    entries: (base) =>
      Object.fromEntries(archives.map((archive) => [archive.version, archive.entry(base)])),
  };
  const reply = yield* replies(staged);
  const slowBytes = yield* slowArchive;
  const slowArchivePath = tarballPath(slowPackage, "1.0.0");
  const stalledArchivePath = tarballPath(stalledTarballPackage, "1.0.0");

  const server = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        new Promise<ReturnType<typeof createServer>>((resolve, reject) => {
          const server = createServer((request, response) => {
            const url = request.url ?? "/";
            if (url.toLowerCase() === stalledPath.toLowerCase()) {
              response.writeHead(200, { "Content-Type": "application/json" });
              response.write("{");
              return;
            }
            const base = `http://${request.headers.host ?? ""}`;
            if (url.toLowerCase() === endlessPath.toLowerCase()) {
              response.writeHead(200, { "Content-Type": "application/json" });
              response.write("{");
              const drip = setInterval(() => {
                if (response.destroyed) return clearInterval(drip);
                response.write(" ");
              }, 5_000);
              return;
            }
            if (url === stalledArchivePath) {
              response.writeHead(200, { "Content-Type": "application/octet-stream" });
              return;
            }
            if (url.toLowerCase() === stalledTarballPath.toLowerCase()) {
              response.writeHead(200, { "Content-Type": "application/json" });
              response.end(
                JSON.stringify({
                  name: stalledTarballPackage,
                  "dist-tags": { latest: "1.0.0" },
                  versions: {
                    "1.0.0": {
                      name: stalledTarballPackage,
                      version: "1.0.0",
                      dist: {
                        tarball: `${base}${stalledArchivePath}`,
                        integrity: integrityOf(slowBytes),
                      },
                    },
                  },
                }),
              );
              return;
            }
            if (url === slowArchivePath) {
              response.writeHead(200, { "Content-Type": "application/octet-stream" });
              response.end(slowBytes);
              return;
            }
            if (url.toLowerCase() === slowPath.toLowerCase()) {
              const text = JSON.stringify({
                name: slowPackage,
                "dist-tags": { latest: "1.0.0" },
                versions: {
                  "1.0.0": {
                    name: slowPackage,
                    version: "1.0.0",
                    dist: {
                      tarball: `${base}${slowArchivePath}`,
                      integrity: integrityOf(slowBytes),
                    },
                  },
                },
              });
              const pieces = slowPackageSeconds / 5;
              const size = Math.ceil(text.length / pieces);
              response.writeHead(200, { "Content-Type": "application/json" });
              response.write(text.slice(0, size));
              let sent = 1;
              const drip = setInterval(() => {
                if (response.destroyed) return clearInterval(drip);
                const piece = text.slice(sent * size, (sent + 1) * size);
                sent += 1;
                if (sent >= pieces) {
                  clearInterval(drip);
                  response.end(piece);
                } else response.write(piece);
              }, 5_000);
              return;
            }
            // oxlint-disable-next-line executor/no-manual-effect-runtime-in-tests -- node:http request handlers are plain callbacks
            Effect.runPromise(reply(url.split("?")[0] ?? "/", base, request.headers.accept)).then(
              (result) => {
                response.writeHead(result.status, { "Content-Type": result.type });
                response.end(result.body);
              },
              () => {
                response.writeHead(500);
                response.end();
              },
            );
          });
          server.once("error", reject);
          server.listen(0, hostname, () => resolve(server));
        }),
      catch: () => new RegistryFailed({ reason: "registry listener" }),
    }),
    (server) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
          }),
      ),
  );
  const address = server.address();
  if (address === null || typeof address === "string")
    return yield* new RegistryFailed({ reason: "registry address" });
  return { port: address.port, version: today.version };
});

const loopback = ({ port, version }: { readonly port: number; readonly version: string }) => ({
  url: `http://127.0.0.1:${port}`,
  version,
});

export const lockedNpmRegistry = serveRegistry("127.0.0.1", lockedReply).pipe(Effect.map(loopback));

export const localNpmRegistry = serveRegistry("127.0.0.1", forwardingReply).pipe(
  Effect.map(loopback),
);

export const mirroringNpmRegistry = serveRegistry("127.0.0.1", (staged: Staged) =>
  forwardingReply(staged, [], true),
).pipe(Effect.map(loopback));

export const pinnedDownloadCommand = (file: string) =>
  `node scripts/e2e-npm-packages.ts --only ${file}`;

export const desktopReleasePackagesFile = "e2e/desktop-release-packages.json";

export interface PinnedRegistryRecord {
  readonly forwards: ReadonlyArray<string>;
  readonly archives: Readonly<Record<string, number>>;
}

export const pinnedNpmRegistry = (file: string, required: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const { lock, read } = yield* lockedPackages;
    for (const pinned of required) {
      const at = pinned.lastIndexOf("@");
      yield* read(pinned.slice(0, at), pinned.slice(at + 1)).pipe(
        Effect.mapError(
          (error) =>
            new RegistryFailed({
              reason: `${pinned} is not ready to serve (${error._tag === "RegistryFailed" ? error.reason : error.message}). Download it before the scenario: ${pinnedDownloadCommand(file)}`,
            }),
        ),
      );
    }
    const forwards: Array<Forward> = [];
    const archives: Record<string, number> = {};
    const archivePaths = new Map(
      Object.entries(lock.packages).flatMap(([name, entry]) =>
        Object.keys(entry.versions).map(
          (version) => [tarballPath(name, version), `${name}@${version}`] as const,
        ),
      ),
    );
    const registry = yield* serveRegistry("127.0.0.1", (staged) =>
      Effect.gen(function* () {
        const locked = yield* lockedReply(staged);
        const forwarded = yield* forwardingReply(staged, forwards);
        const replies: Replies = (url, base) => {
          const archive = archivePaths.get(url);
          if (archive !== undefined) archives[archive] = (archives[archive] ?? 0) + 1;
          const name = decodeURIComponent(url.slice(1));
          return archive !== undefined ||
            staged.at(url) !== undefined ||
            name === "apps" ||
            lock.packages[name] !== undefined
            ? locked(url, base)
            : forwarded(url, base);
        };
        return replies;
      }),
    ).pipe(Effect.map(loopback));
    return {
      ...registry,
      record: Effect.sync((): PinnedRegistryRecord => ({
        forwards: forwards.map((fetch) => fetch.url),
        archives: { ...archives },
      })),
    };
  });

const gatewayHost = "npm-registry.e2e.internal";

export const containerNpmRegistry = serveRegistry("0.0.0.0", forwardingReply).pipe(
  Effect.provide(FetchHttpClient.layer),
  Effect.map(({ port, version }) => {
    const url = `http://${gatewayHost}:${port}`;
    return {
      url,
      version,
      docker: [
        "--add-host",
        `${gatewayHost}:host-gateway`,
        "--env",
        `EXECUTOR_NPM_REGISTRY=${url}`,
      ] as const,
    };
  }),
);
