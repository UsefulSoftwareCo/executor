import { Effect } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { fileCallUrl } from "../src/stores/file-paths.ts";
import { FILES_STALE_MS, filesLedger } from "../src/stores/files-ledger.ts";
import {
  FILE_PART_BYTES,
  SIZE_CHANGE_HEADER,
  r2FileStore,
  type R2FileObjectLike,
  type R2FilesBucketLike,
  type R2UploadedPartLike,
} from "../src/stores/r2-files.ts";

const MiB = 1024 * 1024;
const MIN_PART = 5 * MiB;

const memoryBucket = () => {
  const objects = new Map<string, { readonly bytes: Uint8Array; readonly uploaded: Date }>();
  const failPutOn = new Set<string>();
  const failDeleteOn = new Set<string>();
  let clock = 0;
  let multipartUploads = 0;
  const meta = (key: string, bytes: Uint8Array, uploaded: Date): R2FileObjectLike => ({
    key,
    size: bytes.length,
    uploaded,
  });
  const store = (key: string, bytes: Uint8Array) => {
    if (failPutOn.has(key)) throw new Error(`put refused for ${key}`);
    clock += 1;
    objects.set(key, { bytes, uploaded: new Date(clock * 1000) });
  };
  const bucket: R2FilesBucketLike = {
    get: async (key, options) => {
      const found = objects.get(key);
      if (found === undefined) return null;
      const offset = options?.range?.offset ?? 0;
      const length = options?.range?.length ?? found.bytes.length - offset;
      const slice = found.bytes.slice(offset, offset + length);
      return {
        ...meta(key, found.bytes, found.uploaded),
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            for (let at = 0; at < slice.length; at += 64 * 1024)
              controller.enqueue(slice.slice(at, at + 64 * 1024));
            controller.close();
          },
        }),
      };
    },
    head: async (key) => {
      const found = objects.get(key);
      return found === undefined ? null : meta(key, found.bytes, found.uploaded);
    },
    put: async (key, value) => {
      if (!(value instanceof Uint8Array))
        throw new TypeError("Provided readable stream must have a known length");
      store(key, value);
    },
    delete: async (keys) => {
      const all = typeof keys === "string" ? [keys] : keys;
      if (all.some((key) => failDeleteOn.has(key))) throw new Error("delete refused");
      for (const key of all) objects.delete(key);
    },
    list: async ({ prefix, delimiter, cursor }) => {
      const matching = [...objects.keys()].filter((key) => key.startsWith(prefix)).sort();
      const objectsOut: Array<R2FileObjectLike> = [];
      const prefixes = new Set<string>();
      for (const key of matching) {
        const rest = key.slice(prefix.length);
        const cut = delimiter === undefined ? -1 : rest.indexOf(delimiter);
        if (cut === -1) {
          const found = objects.get(key)!;
          objectsOut.push(meta(key, found.bytes, found.uploaded));
        } else prefixes.add(`${prefix}${rest.slice(0, cut + 1)}`);
      }
      const start = cursor === undefined ? 0 : Number(cursor);
      const page = objectsOut.slice(start, start + 2);
      const truncated = start + 2 < objectsOut.length;
      return {
        objects: page,
        delimitedPrefixes: start === 0 ? [...prefixes] : [],
        truncated,
        ...(truncated ? { cursor: String(start + 2) } : {}),
      };
    },
    createMultipartUpload: async (key) => {
      multipartUploads += 1;
      const parts = new Map<number, Uint8Array>();
      return {
        uploadPart: async (partNumber, value) => {
          if (!(value instanceof Uint8Array))
            throw new TypeError("Provided readable stream must have a known length");
          parts.set(partNumber, value);
          return { partNumber, etag: `e${partNumber}` } satisfies R2UploadedPartLike;
        },
        complete: async (uploaded) => {
          const ordered = [...uploaded].sort((a, b) => a.partNumber - b.partNumber);
          const sizes = ordered.map((part) => parts.get(part.partNumber)!.length);
          const body = sizes.slice(0, -1);
          if (body.some((size) => size < MIN_PART || size !== body[0]))
            throw new Error("All parts except the last must be the same size, at least 5 MiB");
          const total = sizes.reduce((a, b) => a + b, 0);
          const out = new Uint8Array(total);
          let at = 0;
          for (const part of ordered) {
            const bytes = parts.get(part.partNumber)!;
            out.set(bytes, at);
            at += bytes.length;
          }
          store(key, out);
        },
        abort: async () => {
          parts.clear();
        },
      };
    },
  };
  return {
    bucket,
    keys: () => [...objects.keys()].sort(),
    raw: (key: string) => objects.get(key)?.bytes ?? null,
    seed: (key: string, text: string) => store(key, new TextEncoder().encode(text)),
    failPutOn,
    failDeleteOn,
    multipartUploads: () => multipartUploads,
  };
};

const unknownLength = (size: number, byte: (at: number) => number) =>
  new ReadableStream<Uint8Array>({
    pull(controller) {
      const sent = (this as unknown as { sent?: number }).sent ?? 0;
      if (sent >= size) return controller.close();
      const chunk = new Uint8Array(Math.min(64 * 1024, size - sent));
      for (let i = 0; i < chunk.length; i++) chunk[i] = byte(sent + i);
      (this as unknown as { sent?: number }).sent = sent + chunk.length;
      controller.enqueue(chunk);
    },
  });

const run = Effect.gen(function* () {
  const memory = memoryBucket();
  const limits = { writeBytes: 64 * MiB, appBytes: 256 * MiB };
  const store = r2FileStore(memory.bucket, limits);
  const tight = r2FileStore(memory.bucket, { writeBytes: 1 * MiB, appBytes: 3 * MiB });

  const call = (
    app: string,
    operation: string,
    query: Record<string, string | number | boolean | undefined>,
    body?: Uint8Array | ReadableStream<Uint8Array>,
    using = store,
  ) =>
    Effect.gen(function* () {
      const href = fileCallUrl(app, operation, query);
      const request = new Request(href, {
        method: body === undefined ? "POST" : "PUT",
        ...(body === undefined ? {} : { body, duplex: "half" }),
      } as RequestInit);
      const response = yield* using.handle(
        app,
        operation,
        new URL(href),
        HttpServerRequest.fromWeb(request),
      );
      const web = HttpServerResponse.toWeb(response);
      const change = web.headers.get(SIZE_CHANGE_HEADER);
      const failed = web.headers.get("x-apps-host-error") !== null;
      if (operation === "read" && !failed)
        return { bytes: new Uint8Array(yield* Effect.promise(() => web.arrayBuffer())), change };
      const answer = (yield* Effect.promise(() => web.json())) as {
        ok: boolean;
        value?: unknown;
        error?: { reason: string; message: string };
      };
      return { ...answer, change };
    });
  const text = (value: string) => new TextEncoder().encode(value);
  const readText = (app: string, path: string) =>
    Effect.map(call(app, "read", { path }), (result) =>
      "bytes" in result ? new TextDecoder().decode(result.bytes) : result,
    );

  memory.seed("builds/bld_secret.json", "platform build");
  memory.seed("vendor/org_b/set.json", "platform vendor set");
  yield* call("app_b", "write", { path: "/secret.txt" }, text("b's secret"));
  yield* call("app_b", "mkdir", { path: "/inner" });
  yield* call("app_b", "write", { path: "/inner/deep.txt" }, text("b deep"));

  const basics = {
    write: yield* call("app_a", "write", { path: "/hello.txt" }, text("hello")),
    read: yield* readText("app_a", "/hello.txt"),
    stat: yield* call("app_a", "stat", { path: "/hello.txt" }),
    rootStat: yield* call("app_a", "stat", { path: "/" }),
    missingParent: yield* call("app_a", "write", { path: "/nope/x.txt" }, text("x")),
    mkdir: yield* call("app_a", "mkdir", { path: "/d" }),
    mkdirAgain: yield* call("app_a", "mkdir", { path: "/d" }),
    mkdirDeepRefused: yield* call("app_a", "mkdir", { path: "/p/q/r" }),
    mkdirDeep: yield* call("app_a", "mkdir", { path: "/p/q/r", recursive: true }),
    inDir: yield* call("app_a", "write", { path: "/d/one.txt" }, text("1")),
    list: yield* call("app_a", "list", { path: "/" }),
    listDir: yield* call("app_a", "list", { path: "/d" }),
    listFile: yield* call("app_a", "list", { path: "/hello.txt" }),
    readDir: yield* call("app_a", "read", { path: "/d" }),
    readMissing: yield* call("app_a", "read", { path: "/missing" }),
    exclusive: yield* call("app_a", "write", { path: "/hello.txt", exclusive: true }, text("x")),
    unsupported: yield* call("app_a", "chmod", { path: "/hello.txt" }),
  };

  const big = 20 * MiB + 123;
  const byte = (at: number) => (at * 7) % 251;
  const beforeMultipart = memory.multipartUploads();
  const streamed = yield* call("app_a", "write", { path: "/big.bin" }, unknownLength(big, byte));
  const back = memory.raw("app_a/big.bin");
  const ranged = yield* call("app_a", "read", { path: "/big.bin", offset: 9 * MiB, length: 10 });
  const unknown = {
    answer: streamed,
    size: back?.length ?? null,
    exact: back !== null && back.every((value, at) => value === byte(at)),
    multipart: memory.multipartUploads() - beforeMultipart,
    partBytes: FILE_PART_BYTES,
    range:
      "bytes" in ranged
        ? [...ranged.bytes].every((value, i) => value === byte(9 * MiB + i)) &&
          ranged.bytes.length === 10
        : ranged,
  };

  yield* call("app_a", "write", { path: "/log.txt" }, text("one,"));
  const appended = yield* call("app_a", "write", { path: "/log.txt", append: true }, text("two"));
  const appendBig = yield* call(
    "app_a",
    "write",
    { path: "/big.bin", append: true },
    unknownLength(MiB, () => 9),
  );
  const afterAppend = memory.raw("app_a/big.bin");
  const appends = {
    small: appended,
    text: yield* readText("app_a", "/log.txt"),
    big: appendBig,
    bigSize: afterAppend?.length ?? null,
    bigTail: afterAppend !== null && afterAppend.subarray(big).every((value) => value === 9),
    bigHead:
      afterAppend !== null && afterAppend.subarray(0, big).every((value, at) => value === byte(at)),
  };

  const limitsSeen = {
    oneWrite: yield* call(
      "app_t",
      "write",
      { path: "/w.bin" },
      unknownLength(2 * MiB, () => 1),
      tight,
    ),
    leftNoPartial: memory.keys().filter((key) => key.startsWith("app_t/")),
    fits: yield* call(
      "app_t",
      "write",
      { path: "/a.bin" },
      unknownLength(MiB, () => 1),
      tight,
    ),
    fits2: yield* call(
      "app_t",
      "write",
      { path: "/b.bin" },
      unknownLength(MiB, () => 1),
      tight,
    ),
    fits3: yield* call(
      "app_t",
      "write",
      { path: "/c.bin" },
      unknownLength(MiB, () => 1),
      tight,
    ),
    appFull: yield* call("app_t", "write", { path: "/d.bin" }, text("x"), tight),
    roomFromHost: yield* call("app_r", "write", { path: "/r.bin", room: 3 }, text("four")),
    roomFromHostFits: yield* call("app_r", "write", { path: "/r.bin", room: 4 }, text("four")),
    usage: yield* call("app_t", "usage", {}, undefined, tight),
  };

  const injected = fileCallUrl("app_r", "write", { path: "/x.bin&room=99999999999", room: 2 });
  const parsed = new URL(injected);
  const roomInjection = {
    roomParams: parsed.searchParams.getAll("room"),
    path: parsed.searchParams.get("path"),
    write: yield* call(
      "app_r",
      "write",
      { path: "/x.bin&room=99999999999", room: 2 },
      text("toolong"),
    ),
    keysWithAmpersand: memory.keys().filter((key) => key.includes("&")),
  };

  const tricks = [
    "../x",
    "x",
    "",
    "/a/../../x",
    "/./x",
    "/..",
    "/../app_b/secret.txt",
    "/../../app_b/secret.txt",
    "/../../builds/bld_secret.json",
    "/../../../builds/bld_secret.json",
    "/../../vendor/org_b/set.json",
    "\\..\\app_b\\secret.txt",
    "/a\\..\\..\\app_b",
    "/a\0b",
    "/%2e%2e/app_b/secret.txt",
    "/%2E%2E%2Fapp_b%2Fsecret.txt",
    "//../app_b/secret.txt",
    `/${"a".repeat(1100)}`,
  ];
  const trickResults = [];
  for (const path of tricks) {
    const read = yield* call("app_a", "read", { path });
    const wrote = yield* call("app_a", "write", { path }, text("intruder"));
    trickResults.push({
      path: path.length > 40 ? `${path.slice(0, 12)}…(${path.length})` : path,
      read: "bytes" in read ? `read ${read.bytes.length} bytes` : (read.error?.reason ?? "ok"),
      wrote: "bytes" in wrote ? "?" : wrote.ok === true ? "ok" : (wrote.error?.reason ?? "?"),
    });
  }
  const copyOut = yield* call("app_a", "copy", { from: "/hello.txt", to: "/../app_b/hello.txt" });
  const renameIn = yield* call("app_a", "rename", {
    from: "/../app_b/secret.txt",
    to: "/stolen.txt",
  });
  const keysOutsideItsOwn = memory
    .keys()
    .filter((key) => !key.startsWith("app_a/") && key.includes("intruder"));
  const bStill = {
    secret: new TextDecoder().decode(memory.raw("app_b/secret.txt") ?? new Uint8Array()),
    build: new TextDecoder().decode(memory.raw("builds/bld_secret.json") ?? new Uint8Array()),
    vendor: new TextDecoder().decode(memory.raw("vendor/org_b/set.json") ?? new Uint8Array()),
    keys: memory.keys().filter((key) => key.startsWith("app_b/")),
  };
  const intruderKeys = memory
    .keys()
    .filter((key) => new TextDecoder().decode(memory.raw(key) ?? new Uint8Array()) === "intruder");

  yield* call("App_a", "write", { path: "/case.txt" }, text("upper"));
  yield* call("app_a1", "write", { path: "/near.txt" }, text("near"));
  const lookalikes = {
    caseRead: yield* readText("app_a", "/case.txt"),
    upperSeesOwn: yield* readText("App_a", "/case.txt"),
    nearRead: yield* readText("app_a", "/near.txt"),
    rootList: yield* call("app_a", "list", { path: "/" }),
    slashApp: yield* call("app_a/", "read", { path: "/hello.txt" }),
    dotApp: yield* call("..", "read", { path: "/secret.txt" }),
  };

  yield* call("app_a", "mkdir", { path: "/src" });
  yield* call("app_a", "write", { path: "/src/a.txt" }, text("A"));
  yield* call("app_a", "write", { path: "/src/b.txt" }, text("BB"));
  const moves = {
    copyFile: yield* call("app_a", "copy", { from: "/hello.txt", to: "/hello-copy.txt" }),
    copyExists: yield* call("app_a", "copy", { from: "/hello.txt", to: "/hello-copy.txt" }),
    copyDir: yield* call("app_a", "copy", { from: "/src", to: "/src-copy" }),
    copyDirList: yield* call("app_a", "list", { path: "/src-copy" }),
    renameFile: yield* call("app_a", "rename", { from: "/hello-copy.txt", to: "/renamed.txt" }),
    renamedText: yield* readText("app_a", "/renamed.txt"),
    oldGone: yield* call("app_a", "stat", { path: "/hello-copy.txt" }),
    intoItself: yield* call("app_a", "rename", { from: "/src", to: "/src/inner" }),
    ontoItself: yield* call("app_a", "rename", { from: "/renamed.txt", to: "/renamed.txt" }),
    ontoItselfText: yield* readText("app_a", "/renamed.txt"),
  };
  yield* call("app_a", "write", { path: "/spelled.txt" }, text("spelled"));
  yield* call("app_a", "write", { path: "/copied.txt" }, text("copied"));
  const sameEntry = {
    spelled: yield* call("app_a", "rename", { from: "/spelled.txt", to: "//spelled.txt" }),
    spelledText: yield* readText("app_a", "/spelled.txt"),
    copy: yield* call("app_a", "copy", { from: "/copied.txt", to: "/copied.txt", overwrite: true }),
    copyText: yield* readText("app_a", "/copied.txt"),
    missing: yield* call("app_a", "rename", { from: "/nothing.txt", to: "/nothing.txt" }),
  };

  memory.failPutOn.add("app_a/moved/b.txt");
  const stopped = yield* call("app_a", "rename", { from: "/src", to: "/moved" });
  const halfway = {
    answer: stopped,
    movedList: yield* call("app_a", "list", { path: "/moved" }),
    srcList: yield* call("app_a", "list", { path: "/src" }),
  };
  memory.failPutOn.clear();

  const removal = {
    nonEmpty: yield* call("app_a", "remove", { path: "/src-copy" }),
    recursive: yield* call("app_a", "remove", { path: "/src-copy", recursive: true }),
    file: yield* call("app_a", "remove", { path: "/renamed.txt" }),
    missing: yield* call("app_a", "remove", { path: "/renamed.txt" }),
  };
  const usageBefore = yield* call("app_a", "usage", {});
  const purged = yield* call("app_a", "purge", {});
  yield* store.removeApp("app_b");
  const afterRemoval = {
    usageBefore,
    purged,
    left: memory.keys(),
  };

  const ledgerLimits = { writeBytes: 4 * MiB, appBytes: 10 * MiB };
  const ledgerStore = r2FileStore(memory.bucket, ledgerLimits);
  const kv = new Map<string, unknown>();
  let now = 1_000_000;
  let ids = 0;
  const ledger = filesLedger({
    storage: {
      get: <A>(key: string) => kv.get(key) as A | undefined,
      put: (key, value) => kv.set(key, value),
      delete: (key) => kv.delete(key),
    },
    appBytes: ledgerLimits.appBytes,
    writeBytes: ledgerLimits.writeBytes,
    now: () => now,
    id: () => `t${++ids}`,
    recount: async () => {
      const answer = await Effect.runPromise(call("app_l", "usage", {}, undefined, ledgerStore));
      return "bytes" in answer || answer.ok !== true ? null : (answer.value as number);
    },
  });
  const stored = () =>
    memory
      .keys()
      .filter((key) => key.startsWith("app_l/"))
      .reduce((total, key) => total + (memory.raw(key)?.length ?? 0), 0);
  const writeAll = (path: string, room: number) =>
    call(
      "app_l",
      "write",
      { path, room },
      unknownLength(room, () => 3),
      ledgerStore,
    );
  const writeAsked = (path: string, room: number, size: number) =>
    call(
      "app_l",
      "write",
      { path, room },
      unknownLength(size, () => 3),
      ledgerStore,
    );

  const inFlight = [
    yield* Effect.promise(() => ledger.reserve(false)),
    yield* Effect.promise(() => ledger.reserve(false)),
    yield* Effect.promise(() => ledger.reserve(false)),
    yield* Effect.promise(() => ledger.reserve(false)),
  ];
  const rooms = inFlight.map((ticket) => ticket?.room ?? null);
  const overAsked = yield* writeAsked("/over.bin", inFlight[2]!.room, inFlight[2]!.room + 1);
  for (const [i, ticket] of inFlight.entries()) {
    if (i === 2) {
      ledger.settle(ticket!.id, Number(overAsked.change ?? 0));
      continue;
    }
    const wrote = yield* writeAll(`/f${i}.bin`, ticket!.room);
    ledger.settle(
      ticket!.id,
      "bytes" in wrote || wrote.ok !== true ? 0 : Number(wrote.change ?? 0),
    );
  }
  const afterConcurrent = { stored: stored(), counted: yield* Effect.promise(() => ledger.used()) };

  yield* call("app_l", "remove", { path: "/f0.bin" }, undefined, ledgerStore).pipe(
    Effect.tap((answer) => Effect.sync(() => ledger.settle(null, Number(answer.change ?? 0)))),
  );
  const lost = yield* Effect.promise(() => ledger.reserve(false));
  yield* writeAll("/lost.bin", lost!.room);
  const whileLost = yield* Effect.promise(() => ledger.reserve(false));
  ledger.settle(whileLost!.id, 0);
  now += FILES_STALE_MS + 1;
  const recounted = yield* Effect.promise(() => ledger.used());
  const afterLost = { stored: stored(), recounted, roomWhileLost: whileLost!.room };

  yield* call("app_l", "remove", { path: "/lost.bin" }, undefined, ledgerStore);
  kv.delete("files-used");
  const slow = yield* Effect.promise(() => ledger.reserve(false));
  now += FILES_STALE_MS + 1;
  const next = yield* Effect.promise(() => ledger.reserve(false));
  yield* writeAll("/next.bin", next!.room);
  ledger.settle(next!.id, next!.room);
  yield* writeAll("/slow.bin", slow!.room);
  ledger.settle(slow!.id, slow!.room);
  const worst = {
    stored: stored(),
    appBytes: ledgerLimits.appBytes,
    writeBytes: ledgerLimits.writeBytes,
    overBy: Math.max(0, stored() - ledgerLimits.appBytes),
  };
  const ledgerSeen = { rooms, overAsked, afterConcurrent, afterLost, worst };

  yield* call("app_a", "mkdir", { path: "/many" });
  for (let i = 0; i <= 1000; i++)
    yield* call("app_a", "write", { path: `/many/f${String(i).padStart(4, "0")}` }, text("x"));
  memory.failDeleteOn.add("app_a/many/f1000");
  const partialRemove = yield* call("app_a", "remove", { path: "/many", recursive: true });
  memory.failDeleteOn.clear();
  const leftAfterPartial = memory.keys().filter((key) => key.startsWith("app_a/many/")).length;

  yield* call("app_c", "mkdir", { path: "/kept" });
  for (let i = 0; i <= 1000; i++)
    yield* call("app_c", "write", { path: `/kept/f${String(i).padStart(4, "0")}` }, text("x"));
  const keptBefore = memory.keys().filter((key) => key.startsWith("app_c/")).length;
  memory.failDeleteOn.add("app_c/kept/f1000");
  const refusedPurge = yield* call("app_c", "purge", {});
  memory.failDeleteOn.clear();
  const keptAfter = memory.keys().filter((key) => key.startsWith("app_c/")).length;
  const purgedAgain = yield* call("app_c", "purge", {});
  const leftAfterRetry = memory.keys().filter((key) => key.startsWith("app_c/")).length;
  const refusedPurgeSeen = {
    refused: refusedPurge,
    keptBefore,
    keptAfter,
    purgedAgain,
    leftAfterRetry,
  };

  return {
    partialRemove,
    leftAfterPartial,
    refusedPurgeSeen,
    ledger: ledgerSeen,
    basics,
    unknown,
    appends,
    limitsSeen,
    roomInjection,
    tricks: trickResults,
    copyOut,
    renameIn,
    keysOutsideItsOwn,
    intruderKeys,
    bStill,
    lookalikes,
    moves,
    sameEntry,
    halfway,
    removal,
    afterRemoval,
  };
});

console.log(JSON.stringify(await Effect.runPromise(run)));
