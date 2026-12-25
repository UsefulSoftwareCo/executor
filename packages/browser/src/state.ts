import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { BrowserContext } from "playwright-core";
import { packFiles, SnapshotError, unpackFiles, type StoredFiles } from "./packed-files.ts";

export type State = Awaited<ReturnType<BrowserContext["storageState"]>> & {
  browserMajor?: number;
  nativeFiles: StoredFiles;
};
export type Session = Omit<State, "nativeFiles">;

// external: Chromium must close its LevelDB files before copying site storage. Playwright JSON loses native IndexedDB values.
const siteStorage = {
  directories: ["IndexedDB", "Local Storage", "File System", "WebStorage"],
  // external: LevelDB keeps superseded records on disk until it compacts, so a busy site can hold about three times its live data.
  limit: 256 * 1024 * 1024,
};
export const httpCacheBytes = 32 * 1024 * 1024;
const httpCache = { directories: ["Cache", "Code Cache"], limit: 2 * httpCacheBytes };
const maxFiles = 4096;
const stateBytes = 32 * 1024 * 1024;
const unpackedLimit = siteStorage.limit + stateBytes;
// external: Cloudflare refuses request bodies over 100 MB, so Cloud receives larger snapshots in parts.
const partBytes = 64 * 1024 * 1024;
const snapshotTransferMs = 30_000;
const cacheDownloadMs = 5000;
const cacheUploadMs = 10_000;
const storagePath = (profile: string, path: string, { directories } = siteStorage) => {
  const parts = path.split("/");
  if (
    parts.length < 2 ||
    !directories.includes(parts[0] ?? "") ||
    parts.some((part) => !part || part === "." || part === ".." || /[\\:\0]/u.test(part))
  )
    throw new Error("Invalid browser storage path");
  return join(profile, ...parts);
};
export const restoreFiles = async (profile: string, files: StoredFiles, storage = siteStorage) => {
  if (files.length > maxFiles) throw new Error("Too many storage files");
  for (const { path, data } of files) {
    const file = storagePath(profile, path, storage);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(file, data, { flag: "wx", mode: 0o600 });
  }
};
const mebibytes = (bytes: number) => Math.ceil(bytes / 1024 / 1024) + " MiB";
const collectFiles = async (profile: string, storage: typeof siteStorage) => {
  const found: string[] = [];
  let size = 0;
  const collect = async (dir: string): Promise<void> => {
    const items = await readdir(join(profile, dir), { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" && storage.directories.includes(dir)) return [];
        throw error;
      },
    );
    for (const item of items) {
      const path = dir + "/" + item.name;
      const file = storagePath(profile, path, storage);
      if (item.isDirectory()) await collect(path);
      else if (item.isFile() && !["LOCK", "LOG", "LOG.old"].includes(item.name)) {
        size += (await stat(file)).size;
        found.push(path);
      }
    }
  };
  for (const dir of storage.directories) await collect(dir);
  if (size > storage.limit || found.length > maxFiles)
    throw new SnapshotError(
      `Browser storage limit exceeded: ${mebibytes(size)} of ${mebibytes(storage.limit)} in ${found.length} of ${maxFiles} files`,
    );
  const files: StoredFiles = [];
  for (const path of found)
    files.push({ path, data: await readFile(storagePath(profile, path, storage)) });
  return files;
};
export const captureFiles = (profile: string) => collectFiles(profile, siteStorage);
export const restoreCache = (profile: string, files: StoredFiles) =>
  restoreFiles(profile, files, httpCache);
export const captureCache = (profile: string) => collectFiles(profile, httpCache);

const stateFile = "state.json";
const encodeSession = (session: Session) => Buffer.from(JSON.stringify(session));
const decodeSession = (bytes: Buffer): Session => JSON.parse(bytes.toString("utf8"));
const decodeState = async (bytes: Buffer) => {
  const [state, ...nativeFiles] = await unpackFiles(bytes, unpackedLimit);
  if (state?.path !== stateFile) throw new Error("Invalid browser snapshot");
  return { session: decodeSession(state.data), nativeFiles };
};
const sessionName = (id: string) => id + ".session";
const settle = async <A>(work: Promise<A>[]) => {
  await Promise.allSettled(work);
  return Promise.all(work);
};
export const digest = (s: string) => createHash("sha256").update(s).digest("hex");

export const snapshots = (
  root: string,
  masterKey: string,
  remote?: { url: string; secret: string; send?: (request: Request) => Promise<Response> },
) => {
  if (!/^[0-9a-f]{64}$/u.test(masterKey)) throw new Error("Expected a 256-bit hex snapshot key");
  const key = Buffer.from(masterKey, "hex");
  const limit = unpackedLimit;
  const versions = new Map<string, string>();
  const marker = (scope: string) => join(root, ".erased-" + scope);
  const exists = async (path: string) =>
    stat(path).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
      },
    );
  const erasing = new Set<string>();
  const operations = new Map<Promise<unknown>, string>();
  const blocked = async (id: string) => {
    const scope = id.split(".")[0] ?? id;
    return (
      erasing.has("all") ||
      erasing.has(scope) ||
      (await exists(marker("all"))) ||
      (await exists(marker(scope)))
    );
  };
  const run = async <A>(id: string, work: () => Promise<A>) => {
    const operation = (async () => {
      if (await blocked(id)) throw new Error("Deleted browser profile");
      return work();
    })();
    operations.set(operation, id);
    try {
      return await operation;
    } finally {
      operations.delete(operation);
    }
  };
  const send = async (name: string, ms: number, body?: Buffer, headers = {}) => {
    if (!remote || new URL(remote.url).protocol !== "https:")
      throw new Error("Invalid snapshot service");
    return (remote.send ?? fetch)(
      new Request(remote.url + "/" + name, {
        redirect: "error",
        signal: AbortSignal.timeout(ms),
        headers: {
          authorization: "Bearer " + remote.secret,
          ...(body ? { "content-length": String(body.length) } : {}),
          ...headers,
        },
        ...(body ? { method: "PUT", body: new Uint8Array(body) } : {}),
      }),
    );
  };
  const sendSnapshot = async (id: string, body: Buffer, expected = "absent") => {
    const version = { "x-snapshot-version": expected };
    if (body.length <= partBytes) return send(id, snapshotTransferMs, body, version);
    const upload = createHash("sha256").update(body).digest("hex").slice(0, 32);
    const count = Math.ceil(body.length / partBytes);
    for (let n = 1; n <= count; n++) {
      const part = body.subarray((n - 1) * partBytes, n * partBytes);
      const response = await send(`${id}.part.${upload}.${n}`, snapshotTransferMs, part);
      if (!response.ok) return response;
      await response.body?.cancel();
    }
    const parts = `${upload}.${count}`;
    return send(id, snapshotTransferMs, Buffer.from(parts), {
      ...version,
      "x-snapshot-parts": parts,
    });
  };
  const request = async (
    id: string,
    body?: Buffer,
    expected?: string,
  ): Promise<Buffer | undefined> => {
    const response = body
      ? await sendSnapshot(id, body, expected)
      : await send(id, snapshotTransferMs);
    if (response.status === 410) {
      versions.delete(id);
      await rm(pending(id), { force: true });
      throw new Conflict("Deleted browser profile");
    }
    if (body && response.status === 412) {
      const existing = await request(id);
      if (existing?.equals(body)) return existing;
      if (existing) {
        versions.delete(id);
        await rm(pending(id), { force: true });
      }
      throw new Conflict("Browser snapshot changed");
    }
    if (!body && response.status === 404) {
      versions.delete(id);
      return undefined;
    }
    if (!response.ok)
      throw new SnapshotError("Snapshot service unavailable (" + response.status + ")");
    const version = response.headers.get("x-snapshot-version");
    if (!version) throw new Error("Missing browser snapshot version");
    versions.set(id, version);
    return Buffer.from(await response.arrayBuffer());
  };
  class Conflict extends SnapshotError {}
  const pending = (id: string) => join(root, id + ".pending");
  const cached = (id: string) => join(root, id + ".cache");
  const readPending = (id: string) =>
    readFile(pending(id)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
  const flush = async (id: string, record: Buffer, recover = false) => {
    const split = record.indexOf(10);
    if (split < 1 || split > 256) throw new Error("Invalid checkpoint version");
    const expected = record.toString("utf8", 0, split);
    const bytes = record.subarray(split + 1);
    if (recover) decrypt(id, bytes);

    for (let attempt = 0; ; attempt++) {
      try {
        await request(id, bytes, expected);
        break;
      } catch (error) {
        if (error instanceof Conflict || attempt >= 2) throw error;
        await delay(100 * 2 ** attempt);
      }
    }
    await rm(pending(id));
  };
  const encrypt = (id: string, content: Buffer | string) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(id));
    const data = Buffer.concat([cipher.update(content), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]);
  };
  const replace = async (path: string, id: string, bytes: Buffer) => {
    const temp = join(root, id + "." + randomBytes(12).toString("hex"));
    try {
      await writeFile(temp, bytes, { mode: 0o600, flag: "wx", flush: true });
      await rename(temp, path);
    } finally {
      await rm(temp, { force: true });
    }
    if (await blocked(id)) {
      await rm(path, { force: true });
      throw new Error("Deleted browser profile");
    }
  };
  const decrypt = (id: string, bytes: Buffer) => {
    if (bytes.length < 28 || bytes.length > limit) throw new Error("Invalid snapshot size");
    const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(id));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]);
  };
  const read = async (id: string) => {
    const record = remote && (await readPending(id));
    if (record)
      await flush(id, record, true).catch(async (error) => {
        if (!(error instanceof Conflict) || (await exists(pending(id)))) throw error;
      });
    const bytes = remote
      ? await request(id)
      : await readFile(join(root, id)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return undefined;
        });
    return bytes && decrypt(id, bytes);
  };
  const load = async (id: string): Promise<State | undefined> => {
    const [pack, saved] = await settle([read(id), read(sessionName(id))]);
    const state = pack && (await decodeState(pack));
    const session = saved ? decodeSession(saved) : state?.session;
    return session && { ...session, nativeFiles: state?.nativeFiles ?? [] };
  };
  const write = async (contents: Record<string, Buffer>) => {
    const items = Object.entries(contents).map(([id, content]) => {
      const bytes = encrypt(id, content);
      if (bytes.length > limit)
        throw new SnapshotError(
          `Browser snapshot limit exceeded: ${mebibytes(bytes.length)} of ${mebibytes(limit)}`,
        );
      return { id, bytes };
    });
    await mkdir(root, { recursive: true, mode: 0o700 });
    if (!remote) {
      for (const { id, bytes } of items) await replace(join(root, id), id, bytes);
      return;
    }
    await settle(
      items.map(async ({ id }) => {
        const previous = await readPending(id);
        if (previous) await flush(id, previous, true);
      }),
    );
    const records = items.map(({ id, bytes }) => ({
      id,
      record: Buffer.concat([Buffer.from((versions.get(id) ?? "absent") + "\n"), bytes]),
    }));
    for (const { id, record } of records) await replace(pending(id), id, record);
    await settle(
      records.map(async ({ id, record }) => {
        await flush(id, record);
        versions.delete(id);
      }),
    );
  };
  const saveSession = (id: string, session: Session) =>
    write({ [sessionName(id)]: encodeSession(session) });
  const uploadCache = (id: string, bytes: Buffer) =>
    run(id, async () => {
      const response = await send(id + ".cache", cacheUploadMs, bytes);
      await response.body?.cancel();
    }).catch(() => undefined);
  const downloadCache = async (id: string) => {
    const response = await send(id + ".cache", cacheDownloadMs);
    if (!response.ok) throw new Error("Missing browser cache");
    return Buffer.from(await response.arrayBuffer());
  };
  return {
    async erase(scope?: string) {
      erasing.add(scope ?? "all");
      await mkdir(root, { recursive: true, mode: 0o700 });
      await writeFile(marker(scope ?? "all"), "", { mode: 0o600, flush: true });
      const matches = (id: string) => !scope || id.split(".")[0] === scope;
      await Promise.allSettled(
        [...operations].filter(([, id]) => matches(id)).map(([operation]) => operation),
      );
      for (const id of versions.keys()) if (matches(id)) versions.delete(id);
      for (const file of await readdir(root)) {
        if (
          /^[a-f0-9]{64}(?:\.[a-f0-9]{64})?(?:\.session)?(?:\.(?:pending|cache|[a-f0-9]{24}))?$/u.test(
            file,
          ) &&
          matches(file)
        ) {
          await rm(join(root, file), { force: true });
        }
      }
    },
    load(id: string) {
      return run(id, () => load(id));
    },
    session(id: string) {
      return run(id, async (): Promise<Session | undefined> => {
        const saved = await read(sessionName(id));
        if (saved) return decodeSession(saved);
        const pack = await read(id);
        if (!pack) return undefined;
        const { session } = await decodeState(pack);
        await saveSession(id, session).catch(() => undefined);
        return session;
      });
    },
    saveSession(id: string, session: Session) {
      return run(id, () => saveSession(id, session));
    },
    async loadCache(id: string): Promise<StoredFiles> {
      return run(id, async () => {
        const decode = (bytes: Buffer) =>
          unpackFiles(decrypt(id + ".cache", bytes), httpCache.limit);
        try {
          return await decode(await readFile(cached(id)));
        } catch {
          await rm(cached(id), { force: true });
        }
        if (!remote) return [];
        return downloadCache(id)
          .then(decode)
          .catch(() => []);
      });
    },
    async saveCache(id: string, files: StoredFiles) {
      if (!files.length) return;
      const bytes = encrypt(id + ".cache", await packFiles(files, httpCache.limit));
      await run(id, async () => {
        await mkdir(root, { recursive: true, mode: 0o700 });
        await replace(cached(id), id, bytes);
      });
      if (remote) void uploadCache(id, bytes);
    },
    async settled() {
      await Promise.allSettled(operations.keys());
    },
    async save(id: string, state: State) {
      return run(id, async () => {
        if (state.nativeFiles.length > maxFiles) throw new SnapshotError("Too many storage files");
        const { nativeFiles, ...session } = state;
        const data = encodeSession(session);
        await write({
          [id]: await packFiles([{ path: stateFile, data }, ...nativeFiles], unpackedLimit),
          [sessionName(id)]: data,
        });
      });
    },
  };
};
